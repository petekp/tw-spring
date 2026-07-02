// Browser integration suite for src/spring/flip.ts (Phase 1) — real Chrome,
// real layout engine. The Node twin (verify-flip-clock.ts) is the precise
// closed-form oracle; THIS suite pins what fakes cannot: real gBCR recovery
// across real reflow, the same-task no-flash invert against a live rendering
// pipeline, reduced-motion media emulation, and true rAF-ticker sleep.
//
// House rule throughout: assert on painted geometry (getBoundingClientRect /
// computed transform), never on animator internals.
//
// Run: node scripts/verify-flip.ts
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

const root = fileURLToPath(new URL("..", import.meta.url));
const bundle = execFileSync(
  `${root}node_modules/.bin/esbuild`,
  [`${root}src/spring/flip.ts`, "--bundle", "--format=iife", "--global-name=TWFlip"],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
);
assert(bundle.includes("bindFlip"), "esbuild bundle contains bindFlip", `${bundle.length} bytes`);

const html = `<!doctype html><html><head><style>
  body { margin: 0; }
  .abs { position: absolute; background: rebeccapurple; }
</style></head><body>
  <div id="a" class="abs" style="left:100px; top:100px; width:60px; height:60px"></div>
  <div id="b" class="abs" style="left:100px; top:220px; width:60px; height:60px"></div>
  <div id="parent" class="abs" style="left:50px; top:340px; width:240px; height:160px; background:#ddd">
    <div id="child" class="abs" style="left:20px; top:10px; width:60px; height:30px"></div>
  </div>
  <div id="rm" class="abs" style="left:400px; top:100px; width:60px; height:60px"></div>
  <div id="snap" class="abs" style="left:400px; top:220px; width:60px; height:60px"></div>
  <div id="bounce" class="abs" style="left:400px; top:340px; width:60px; height:60px"></div>
</body></html>`;

interface InPage {
  invert: {
    frame0: { x: number; y: number };
    before: { x: number; y: number };
    transitionProperty: string;
    transformOrigin: string;
    willChange: string;
    settled: { x: number; y: number };
    transformAtRest: string;
    resolved: boolean;
  };
  redirect: {
    seamDelta: number;
    keptDirection: boolean;
    settledX: number;
  };
  nested: {
    childFrame0: { x: number; y: number };
    childBefore: { x: number; y: number };
    childSettled: { x: number; y: number };
    parentSettled: { x: number; y: number };
  };
  sleep: { outstanding: number };
  snap: { resolvedFast: boolean };
  bounce: { peak: number; target: number };
  observeOk: boolean;
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
let r: InPage;
let rm: { painted: { x: number }; transform: string; resolvedFast: boolean };
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
  await page.setContent(html, { waitUntil: "load" });
  // Count outstanding rAF callbacks BEFORE the bundle loads, so the ticker's
  // scheduling is observable from outside (the sleep test's ground truth).
  await page.evaluate(() => {
    const w = window as any;
    w.__rafOutstanding = 0;
    const orig = w.requestAnimationFrame.bind(w);
    w.requestAnimationFrame = (cb: FrameRequestCallback) => {
      w.__rafOutstanding++;
      return orig((t: number) => {
        w.__rafOutstanding--;
        cb(t);
      });
    };
  });
  await page.addScriptTag({ content: bundle });

  r = await page.evaluate(async (): Promise<InPage> => {
    const TW = (window as any).TWFlip;
    const $ = (id: string) => document.getElementById(id) as HTMLElement;
    const painted = (el: Element) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top };
    };
    const raf = () => new Promise<number>((res) => requestAnimationFrame(res));
    const withTimeout = <T>(p: Promise<T>, ms: number): Promise<boolean> =>
      Promise.race([p.then(() => true), new Promise<boolean>((res) => setTimeout(() => res(false), ms))]);
    const PARAMS = { stiffness: 170, damping: 20, mass: 1 };

    // --- 1) same-task invert on a REAL reflow --------------------------------
    const a = $("a");
    const fa = TW.bindFlip(a, { params: PARAMS });
    const before = painted(a);
    const done = fa.animate(() => {
      a.style.left = "500px";
      a.style.top = "40px";
    });
    const frame0 = painted(a); // same task — not even a microtask has run
    const transitionProperty = getComputedStyle(a).transitionProperty;
    const transformOrigin = getComputedStyle(a).transformOrigin;
    const willChange = getComputedStyle(a).willChange;
    const resolved = await withTimeout(done, 8000);
    const invert = {
      frame0,
      before,
      transitionProperty,
      transformOrigin,
      willChange,
      settled: painted(a),
      transformAtRest: a.style.transform,
      resolved,
    };

    // --- 2) redirect mid-flight: seam continuity + banked momentum ------------
    const b = $("b");
    const fb = TW.bindFlip(b, { params: PARAMS });
    void fb.animate(() => {
      b.style.left = "500px"; // long move → real velocity
    });
    for (let i = 0; i < 10; i++) await raf(); // fly partway
    const pBefore = painted(b).x;
    void fb.animate(() => {
      b.style.left = "150px"; // redirect back, mid-flight
    });
    const pAfter = painted(b).x;
    // Carried momentum: the element was moving RIGHT; velocity:0 would head
    // straight back left. Assert it keeps moving right for at least one frame.
    let keptDirection = false;
    let prev = pAfter;
    for (let i = 0; i < 4; i++) {
      await raf();
      const now = painted(b).x;
      if (now > prev + 0.5) keptDirection = true;
      prev = now;
    }
    const settledOk = await withTimeout(fb.settle(), 8000);
    const redirect = {
      seamDelta: Math.abs(pAfter - pBefore),
      keptDirection,
      settledX: settledOk ? painted(b).x : NaN,
    };

    // --- 3) nested: tracked ancestor + descendant in ONE mutation --------------
    const parent = $("parent");
    const child = $("child");
    const fn = TW.bindFlip([parent, child], { params: PARAMS });
    const childBefore = painted(child);
    const nestedDone = fn.animate(() => {
      parent.style.left = "150px"; // parent +100x (child follows in layout)
      child.style.top = "40px"; //   child +30y within the parent
    });
    const childFrame0 = painted(child);
    await withTimeout(nestedDone, 8000);
    const nested = {
      childFrame0,
      childBefore,
      childSettled: painted(child),
      parentSettled: painted(parent),
    };

    // --- 4) sleep: ticker idles after everything settled -----------------------
    await new Promise((res) => setTimeout(res, 120)); // give any stray frame time to drain
    const sleep = { outstanding: (window as any).__rafOutstanding as number };

    // --- 5) snap: sub-restDist reflow must resolve, not hang -------------------
    const snapEl = $("snap");
    const fs = TW.bindFlip(snapEl, { params: PARAMS });
    const resolvedFast = await withTimeout(
      fs.animate(() => {
        snapEl.style.left = "400.05px";
      }),
      500
    );
    const snap = { resolvedFast };

    // --- 6) trajectory shape: bouncy params really overshoot -------------------
    const bounceEl = $("bounce");
    const fbounce = TW.bindFlip(bounceEl, { params: { stiffness: 170, damping: 8, mass: 1 } });
    const target = 100;
    void fbounce.animate(() => {
      bounceEl.style.left = `${target}px`; // moving LEFT from 400 → overshoot goes past 100
    });
    let peak = Infinity; // leftmost painted x
    const t0 = performance.now();
    while (fbounce.running && performance.now() - t0 < 8000) {
      await raf();
      peak = Math.min(peak, painted(bounceEl).x);
    }
    const bounce = { peak, target };

    // --- 7) the Phase 2 passive driver: observe()/disconnect() are live ---------
    // (Comprehensive passive behaviour — cached-First no-pop, height trajectory,
    //  echo rule — lives in verify-layout.ts with a REAL ResizeObserver.) Here we
    //  just confirm the API is wired: neither call throws, and observe() is
    //  idempotent + safe to disconnect.
    let observeOk = false;
    try {
      fa.observe();
      fa.observe(); // idempotent
      fa.disconnect();
      fa.disconnect(); // safe to double-disconnect
      observeOk = true;
    } catch {
      observeOk = false;
    }

    return { invert, redirect, nested, sleep, snap, bounce, observeOk };
  });

  // --- reduced motion (separate emulation state) ---------------------------------
  await page.emulateMedia({ reducedMotion: "reduce" });
  rm = await page.evaluate(async () => {
    const TW = (window as any).TWFlip;
    const el = document.getElementById("rm") as HTMLElement;
    const f = TW.bindFlip(el, { params: { stiffness: 170, damping: 20, mass: 1 } });
    const done: Promise<void> = f.animate(() => {
      el.style.left = "40px";
    });
    const resolvedFast = await Promise.race([
      done.then(() => true),
      new Promise<boolean>((res) => setTimeout(() => res(false), 300)),
    ]);
    return { painted: { x: el.getBoundingClientRect().left }, transform: el.style.transform, resolvedFast };
  });
} finally {
  await browser.close();
}

console.log("--- 1) same-task invert on a real reflow ---");
assert(
  Math.abs(r.invert.frame0.x - r.invert.before.x) < 0.02 && Math.abs(r.invert.frame0.y - r.invert.before.y) < 0.02,
  "painted position unchanged in the same task as the mutation (no-flash invert)",
  `(${r.invert.frame0.x.toFixed(2)}, ${r.invert.frame0.y.toFixed(2)}) vs (${r.invert.before.x}, ${r.invert.before.y})`
);
assert(r.invert.transitionProperty === "none", "CSS transitions killed on the bound element", r.invert.transitionProperty);
assert(r.invert.transformOrigin === "0px 0px", "committed transform-origin 0 0 applied", r.invert.transformOrigin);
assert(r.invert.willChange === "transform", "bound element promoted via will-change (§3.1 conformance)", r.invert.willChange);
assert(r.invert.resolved, "animate() promise resolved");
assert(
  r.invert.settled.x === 500 && r.invert.settled.y === 40,
  "settles EXACTLY at the new layout",
  `(${r.invert.settled.x}, ${r.invert.settled.y})`
);
assert(r.invert.transformAtRest === "", 'transform cleared to "" at identity', JSON.stringify(r.invert.transformAtRest));

console.log("--- 2) redirect: seam continuity + banked momentum ---");
assert(r.redirect.seamDelta < 0.5, "painted position continuous across the redirect seam", `Δ${r.redirect.seamDelta.toFixed(3)}px`);
assert(
  r.redirect.keptDirection,
  "carried momentum keeps the element moving PAST the seam (velocity:0 would reverse instantly)"
);
assert(r.redirect.settledX === 150, "redirected flip settles at the new layout", `${r.redirect.settledX}`);

console.log("--- 3) nested tracked ancestor + descendant ---");
assert(
  Math.abs(r.nested.childFrame0.x - r.nested.childBefore.x) < 0.02 &&
    Math.abs(r.nested.childFrame0.y - r.nested.childBefore.y) < 0.02,
  "child painted position does NOT double-count the ancestor delta at frame 0",
  `(${r.nested.childFrame0.x.toFixed(2)}, ${r.nested.childFrame0.y.toFixed(2)}) vs (${r.nested.childBefore.x}, ${r.nested.childBefore.y})`
);
assert(
  r.nested.childSettled.x === 170 && r.nested.childSettled.y === 380,
  "child settles exactly at its new layout (150+20, 340+40)",
  `(${r.nested.childSettled.x}, ${r.nested.childSettled.y})`
);
assert(
  r.nested.parentSettled.x === 150 && r.nested.parentSettled.y === 340,
  "parent settles exactly at its new layout",
  `(${r.nested.parentSettled.x}, ${r.nested.parentSettled.y})`
);

console.log("--- 4) ticker sleep ---");
assert(r.sleep.outstanding === 0, "zero outstanding rAF after everything settled (engine idles)", `${r.sleep.outstanding}`);

console.log("--- 5) snap contract ---");
assert(r.snap.resolvedFast, "sub-restDist reflow resolves settle() promptly (no hang on the snap path)");

console.log("--- 6) trajectory shape ---");
assert(
  r.bounce.peak < r.bounce.target - 2,
  "bouncy params overshoot PAST the new layout (real spring feel, not a ramp)",
  `leftmost ${r.bounce.peak.toFixed(1)}px vs target ${r.bounce.target}px`
);

console.log("--- 7) honest phase boundaries ---");
assert(r.observeOk, "observe()/disconnect() are live (Phase 2) — idempotent and double-disconnect-safe");

console.log("--- 8) reduced motion ---");
assert(rm.resolvedFast, "reduced-motion animate() resolves immediately");
assert(rm.painted.x === 40, "reduced-motion lands INSTANTLY at the new layout (correctness preserved)", `${rm.painted.x}`);
assert(rm.transform === "", "reduced-motion leaves no transform behind", JSON.stringify(rm.transform));

console.log(`\n${failed ? "✗ verify-flip FAILED" : "✓ verify-flip passed"}`);
process.exit(failed ? 1 : 0);
