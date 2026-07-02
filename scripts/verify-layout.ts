// Browser integration suite for the Phase 2 layout stack — real Chrome, real
// ResizeObserver, real reflow. The Node twin (verify-flip-clock.ts) is the
// precise closed-form oracle with a FAKE ResizeObserver; THIS suite pins the one
// thing a fake cannot: that a REAL ResizeObserver delivers PRE-PAINT, so the
// passive driver's microtask flush repaints the inverted pose in the same frame
// — no pop — against a live rendering pipeline. It also exercises the runtime
// auto-bind path (spring-layout → bindFlip().observe()) end-to-end.
//
// House rule throughout: assert on painted geometry (getBoundingClientRect),
// never on animator internals.
//
// Run: node scripts/verify-layout.ts
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

const root = fileURLToPath(new URL("..", import.meta.url));
const esbuild = `${root}node_modules/.bin/esbuild`;
const flipBundle = execFileSync(
  esbuild,
  [`${root}src/spring/flip.ts`, "--bundle", "--format=iife", "--global-name=TWFlip"],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
);
assert(flipBundle.includes("bindFlip"), "esbuild bundle contains bindFlip", `${flipBundle.length} bytes`);
const runtimeBundle = execFileSync(
  esbuild,
  [`${root}src/tw-spring/runtime.ts`, "--bundle", "--format=iife", "--global-name=TWRuntime"],
  { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }
);
assert(runtimeBundle.includes("initTwSpring"), "esbuild bundle contains initTwSpring (runtime + flip + motion)", `${runtimeBundle.length} bytes`);

// --- static vocabulary check (styles.css is the build-time contract) -----------
{
  const css = readFileSync(`${root}src/styles.css`, "utf8");
  const has = (s: string) => css.includes(s);
  assert(has("@utility spring-layout ") || has("@utility spring-layout "), "styles.css declares spring-layout utility");
  assert(has("--tw-spring-layout: \"flip\""), "spring-layout plants --tw-spring-layout: \"flip\"");
  assert(has("@utility spring-layout-height"), "styles.css declares spring-layout-height");
  assert(has("--tw-spring-layout-axes: \"height\""), "spring-layout-height plants axes: \"height\"");
  assert(has("@utility spring-layout-size"), "styles.css declares spring-layout-size (Phase 6, warns before then)");
  assert(has("@utility spring-presence"), "styles.css declares spring-presence");
  assert(has("@property --tw-spring-layout ") && has("@property --tw-spring-layout-axes"), "layout intent props are @property-registered (inherits:false)");
  assert(has("[data-spring-exiting]") && has("[data-spring-entering]"), "presence stacking CSS ships (data-spring-entering/-exiting)");
}

// natural height is content-driven (no explicit height → auto → tracks child)
const html = `<!doctype html><html><head><style>
  body { margin: 0; }
  .box { position: absolute; width: 200px; background: #8cf; }
</style></head><body>
  <div id="grow" class="box" style="left:20px; top:20px"><div id="growc" style="height:100px"></div></div>
  <div id="mid" class="box" style="left:260px; top:20px"><div id="midc" style="height:100px"></div></div>
  <div id="echo" class="box" style="left:500px; top:20px"><div id="echoc" style="height:100px"></div></div>
  <div id="rm" class="box" style="left:20px; top:420px"><div id="rmc" style="height:100px"></div></div>
  <div id="pos" class="box" style="left:260px; top:420px; height:60px"></div>
  <div id="hgt" class="box" style="left:500px; top:420px"><div id="hgtc" style="height:100px"></div></div>
</body></html>`;

interface Flight {
  first: number;
  heights: number[];
  final: number;
  min: number;
  max: number;
  maxDrop: number; // largest frame-to-frame DECREASE (feedback/oscillation detector)
  distinctMid: boolean; // saw a value strictly between old and new (animated, not jumped)
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 760, height: 640 } });
  await page.setContent(html, { waitUntil: "load" });
  await page.addScriptTag({ content: flipBundle });

  // === 1) content growth animates height; first observation does NOT pop =========
  const grow: Flight = await page.evaluate(async () => {
    const TW = (window as any).TWFlip;
    const el = document.getElementById("grow") as HTMLElement;
    const child = document.getElementById("growc") as HTMLElement;
    const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
    const h = () => el.getBoundingClientRect().height;
    const f = TW.bindFlip(el, { axes: "height", params: { stiffness: 170, damping: 20, mass: 1 } });
    f.observe();
    await raf(); // let the initial RO delivery settle (no-op)
    const OLD = h(); // ~100
    child.style.height = "220px"; // content grows → natural height 100 → 220
    const heights: number[] = [];
    for (let i = 0; i < 90 && (i < 5 || f.running); i++) {
      await raf();
      heights.push(h());
    }
    const NEW = h();
    let maxDrop = 0;
    for (let i = 1; i < heights.length; i++) maxDrop = Math.max(maxDrop, heights[i - 1] - heights[i]);
    const mid = (OLD + NEW) / 2;
    return {
      first: heights[0],
      heights,
      final: NEW,
      min: Math.min(...heights),
      max: Math.max(...heights),
      maxDrop,
      distinctMid: heights.some((v) => v > OLD + 2 && v < NEW - 2),
    };
  });
  // A pop would make the FIRST painted frame jump to ~220. The cached-First invert
  // keeps it near the OLD height (100) and springs UP.
  assert(grow.first < 140, "1. passive first observation: NO pop — first painted frame stays near the OLD height", `first ${grow.first.toFixed(1)}px`);
  assert(grow.distinctMid, "1. height ANIMATES through mid-flight values (not an instant jump)", `min ${grow.min.toFixed(1)} max ${grow.max.toFixed(1)}`);
  assert(Math.abs(grow.final - 220) < 1.5, "1. settles at the new natural height", `${grow.final.toFixed(1)}px`);
  assert(grow.max < 224, "1. never overshoots past the target enough to pop (spring, overdamped-ish)", `max ${grow.max.toFixed(1)}px`);

  // === 2) mid-flight SECOND resize: seam-continuous, no pop (settle-gated killer) =
  const mid: { seamJump: number; final: number } = await page.evaluate(async () => {
    const TW = (window as any).TWFlip;
    const el = document.getElementById("mid") as HTMLElement;
    const child = document.getElementById("midc") as HTMLElement;
    const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
    const h = () => el.getBoundingClientRect().height;
    const f = TW.bindFlip(el, { axes: "height", params: { stiffness: 170, damping: 20, mass: 1 } });
    f.observe();
    await raf();
    child.style.height = "220px"; // growth 1
    for (let i = 0; i < 8; i++) await raf(); // fly partway (override live, mid-flight)
    const before = h();
    child.style.height = "340px"; // growth 2 — MASKED (override live); child-RO catches it
    await raf(); // RO delivers pre-paint; driver reinverts same frame
    const after = h();
    for (let i = 0; i < 90 && (i < 5 || f.running); i++) await raf();
    return { seamJump: Math.abs(after - before), final: h() };
  });
  // A settle-gated cache would rebase from the ORIGINAL rect and pop by growth-1's
  // ~120px delta at the seam. The continuously-refreshed box moves only ~one frame
  // of spring motion (a few px). Threshold sits well below the pop, above jitter.
  assert(mid.seamJump < 20, "2. mid-flight second resize is seam-continuous (no ~120px pop)", `Δ${mid.seamJump.toFixed(2)}px`);
  assert(Math.abs(mid.final - 340) < 1.5, "2. the resize sequence settles at the final natural height", `${mid.final.toFixed(1)}px`);

  // === 3) echo storm: our own height writes never feed back into oscillation =====
  const echo: { maxDrop: number; final: number; frames: number } = await page.evaluate(async () => {
    const TW = (window as any).TWFlip;
    const el = document.getElementById("echo") as HTMLElement;
    const child = document.getElementById("echoc") as HTMLElement;
    const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
    const h = () => el.getBoundingClientRect().height;
    const f = TW.bindFlip(el, { axes: "height", params: { stiffness: 170, damping: 20, mass: 1 } });
    f.observe();
    await raf();
    child.style.height = "260px"; // one growth; every subsequent frame our writer moves the height →
    const heights: number[] = []; // a REAL RO fires each frame (an echo) and MUST be skipped
    for (let i = 0; i < 120 && (i < 5 || f.running); i++) {
      await raf();
      heights.push(h());
    }
    let maxDrop = 0;
    for (let i = 1; i < heights.length; i++) maxDrop = Math.max(maxDrop, heights[i - 1] - heights[i]);
    return { maxDrop, final: h(), frames: heights.length };
  });
  // Feedback from un-skipped echoes would show as non-monotonic jitter (drops) or a
  // flight that never settles. A clean spring climbs monotonically to rest.
  assert(echo.maxDrop < 1.5, "3. echo storm does NOT cause oscillation (height climbs monotonically)", `maxDrop ${echo.maxDrop.toFixed(2)}px`);
  assert(Math.abs(echo.final - 260) < 1.5 && echo.frames < 120, "3. echo-stormed flight still settles at rest", `${echo.final.toFixed(1)}px in ${echo.frames}f`);

  // === 4) reduced-motion: content change JUMPS to the new height, no arc =========
  await page.emulateMedia({ reducedMotion: "reduce" });
  const rm: { framesToTarget: number; overrideCleared: boolean } = await page.evaluate(async () => {
    const TW = (window as any).TWFlip;
    const el = document.getElementById("rm") as HTMLElement;
    const child = document.getElementById("rmc") as HTMLElement;
    const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
    const h = () => el.getBoundingClientRect().height;
    const f = TW.bindFlip(el, { axes: "height", params: { stiffness: 170, damping: 20, mass: 1 } });
    f.observe();
    await raf();
    child.style.height = "180px";
    let framesToTarget = -1;
    for (let i = 0; i < 30; i++) {
      await raf();
      if (framesToTarget < 0 && Math.abs(h() - 180) < 1) framesToTarget = i;
    }
    return { framesToTarget, overrideCleared: el.style.height === "" };
  });
  await page.emulateMedia({ reducedMotion: null });
  assert(rm.framesToTarget >= 0 && rm.framesToTarget <= 1, "4. reduced-motion lands at the new height within a frame (no arc)", `${rm.framesToTarget} frames`);
  assert(rm.overrideCleared, "4. reduced-motion leaves no inline height override");

  // === 5) position + height concurrent (two independent controllers) =============
  const concurrent: { posSettled: number; hgtSettled: number; posAnimated: boolean; hgtAnimated: boolean } = await page.evaluate(async () => {
    const TW = (window as any).TWFlip;
    const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
    const pos = document.getElementById("pos") as HTMLElement;
    const hgt = document.getElementById("hgt") as HTMLElement;
    const hgtc = document.getElementById("hgtc") as HTMLElement;
    const P = { stiffness: 170, damping: 20, mass: 1 };
    const fp = TW.bindFlip(pos, { axes: "position", params: P });
    const fh = TW.bindFlip(hgt, { axes: "height", params: P });
    fh.observe();
    await raf();
    // fire both at once: pos MOVES (imperative), hgt GROWS (passive)
    void fp.animate(() => {
      pos.style.left = "360px";
    });
    hgtc.style.height = "240px";
    let posMoved = false;
    let hgtGrew = false;
    for (let i = 0; i < 90 && (fp.running || fh.running); i++) {
      await raf();
      const px = pos.getBoundingClientRect().left;
      const hh = hgt.getBoundingClientRect().height;
      if (px > 265 && px < 355) posMoved = true; // caught it mid-travel
      if (hh > 105 && hh < 235) hgtGrew = true; // caught it mid-growth
    }
    return {
      posSettled: pos.getBoundingClientRect().left,
      hgtSettled: hgt.getBoundingClientRect().height,
      posAnimated: posMoved,
      hgtAnimated: hgtGrew,
    };
  });
  assert(concurrent.posAnimated && Math.abs(concurrent.posSettled - 360) < 1.5, "5. concurrent POSITION channel animates and settles", `left ${concurrent.posSettled.toFixed(1)}px`);
  assert(concurrent.hgtAnimated && Math.abs(concurrent.hgtSettled - 240) < 1.5, "5. concurrent HEIGHT channel animates and settles", `h ${concurrent.hgtSettled.toFixed(1)}px`);

  // === 6) runtime auto-bind via inline custom props (bypass the Tailwind build) ==
  await page.addScriptTag({ content: runtimeBundle });
  const rt: { bound: boolean; first: number; final: number; animated: boolean } = await page.evaluate(async () => {
    const RT = (window as any).TWRuntime;
    const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
    // Build an element the way the compiled plugin would: the spring-layout class
    // for discovery + the resolved custom props inline (bypassing Tailwind).
    const host = document.createElement("div");
    host.className = "box spring-layout";
    host.style.position = "absolute";
    host.style.left = "20px";
    host.style.top = "560px";
    host.style.setProperty("--tw-spring-layout", "flip");
    host.style.setProperty("--tw-spring-layout-axes", "height");
    const inner = document.createElement("div");
    inner.style.height = "80px";
    host.appendChild(inner);
    document.body.appendChild(host);
    document.documentElement.setAttribute("data-tw-spring", "");

    const res = RT.initTwSpring(document);
    const bound = !!(host as any).__twSpringLayout && res.layoutCount >= 1;
    await raf();
    const OLD = host.getBoundingClientRect().height;
    inner.style.height = "200px"; // grow content — the auto-driver should spring it
    const heights: number[] = [];
    const ctrl = (host as any).__twSpringLayout;
    for (let i = 0; i < 90 && (i < 5 || (ctrl && ctrl.running)); i++) {
      await raf();
      heights.push(host.getBoundingClientRect().height);
    }
    const NEW = host.getBoundingClientRect().height;
    return {
      bound,
      first: heights[0],
      final: NEW,
      animated: heights.some((v) => v > OLD + 2 && v < NEW - 2),
    };
  });
  assert(rt.bound, "6. runtime scan binds a spring-layout element and exposes the escape hatch (el.__twSpringLayout)");
  assert(rt.first < 130, "6. runtime-bound element inverts on content growth (no pop)", `first ${rt.first.toFixed(1)}px`);
  assert(rt.animated && Math.abs(rt.final - 200) < 1.5, "6. runtime-bound element springs its height to the new natural height", `${rt.final.toFixed(1)}px`);
} finally {
  await browser.close();
}

console.log(`\n${failed ? "✗ verify-layout FAILED" : "✓ verify-layout passed"}`);
process.exit(failed ? 1 : 0);
