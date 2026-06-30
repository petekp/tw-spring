// Browser verification for the compositor handoff (bindTransform { compositor:true }).
//
// Proves in a real Chrome: (1) set() hands the arc to a WAAPI keyframe animation
// and the rAF spring sleeps; (2) the baked keyframes match the analytic arc;
// (3) the animation advances on the document/compositor timeline independent of
// our rAF loop; (4) interrupting mid-flight re-bakes seamlessly from the exact
// analytic (x,v) — no jump — and settles at the new target.
//
// Run (dev server on :5173):  node scripts/verify-handoff.mjs
import { chromium } from "playwright-core";

const url = process.argv[2] || "http://localhost:5173/showcase.html";
const errors: string[] = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
await page.goto(url, { waitUntil: "load" });

const results: { name: string; pass: boolean; detail: string }[] = [];
const ok = (name: string, cond: unknown, detail = "") => results.push({ name, pass: !!cond, detail });

// Set up a fresh element + binder in the page, importing the runtime modules
// straight off the dev server (same origin), with explicit params so the test
// can rebuild the same analytic seed.
const PARAMS = { stiffness: 170, damping: 18, mass: 1 }; // underdamped → visible overshoot
await page.evaluate(async (params) => {
  // These run in the browser: Vite's dev server transpiles the .ts modules on
  // request. The specifiers are string variables (not literals) so the in-page
  // native import() resolves them at runtime and tsc types them as Promise<any>
  // rather than trying to resolve a filesystem-absolute "/src/..." path itself.
  const corePath = "/src/spring/spring-core.ts";
  const solverPath = "/src/spring/solver.ts";
  const core = await import(corePath);
  const solver = await import(solverPath);
  (window as any).__h = { core, solver, params };
  const mk = (id: string) => {
    const el = document.createElement("div");
    el.id = id;
    el.style.cssText = "position:absolute;left:0;top:0;width:40px;height:40px;background:red";
    document.body.appendChild(el);
    return el;
  };
  (window as any).__h.compEl = mk("comp-el");
  (window as any).__h.rafEl = mk("raf-el");
  (window as any).__h.comp = core.bindTransform((window as any).__h.compEl, { params, compositor: true });
  (window as any).__h.raf = core.bindTransform((window as any).__h.rafEl, { params, compositor: false });
}, PARAMS);

const tx = (el: string) => `(new DOMMatrixReadOnly(getComputedStyle(${el}).transform)).m41`;

// --- 1) handoff mechanism ---------------------------------------------------
const m = await page.evaluate(() => {
  const { comp, compEl } = (window as any).__h;
  comp.set(200, 0);
  const anims = compEl.getAnimations();
  return {
    composited: comp.composited,
    nAnims: anims.length,
    springAsleep: comp.x._alive === false,
    dur: anims[0]?.effect?.getTiming()?.duration ?? null,
    onlyTransform: anims[0] ? (anims[0].effect.getKeyframes().every((k: any) => "transform" in k)) : false,
  };
});
ok("set() creates exactly one WAAPI animation", m.nAnims === 1, `${m.nAnims}`);
ok("binder reports composited", m.composited);
ok("rAF spring slept (no per-frame loop)", m.springAsleep);
ok("animation drives transform only (compositor-eligible)", m.onlyTransform);
ok("animation has a finite baked duration", Number.isFinite(m.dur) && m.dur > 200, `${Math.round(m.dur as number)}ms`);

// --- 2) baked keyframes match the analytic arc ------------------------------
const curve = await page.evaluate(async () => {
  const { compEl, solver, params } = (window as any).__h;
  const s = solver.seed({ ...params, from: 0, target: 200, velocity: 0 });
  const anim = compEl.getAnimations()[0];
  const dur = anim.effect.getTiming().duration / 1000;
  anim.pause();
  const out = [];
  for (const frac of [0.1, 0.25, 0.5, 0.75]) {
    anim.currentTime = frac * dur * 1000;
    const painted = new DOMMatrixReadOnly(getComputedStyle(compEl).transform).m41;
    const analytic = solver.evalAt(s, frac * dur).x;
    out.push({ frac, painted, analytic, err: Math.abs(painted - analytic) });
  }
  // does the underdamped arc actually overshoot past 200 somewhere?
  let peak = 0;
  for (let i = 0; i <= 100; i++) peak = Math.max(peak, solver.evalAt(s, (i / 100) * dur).x);
  anim.play();
  return { out, peak };
});
const maxCurveErr = Math.max(...curve.out.map((r) => r.err));
ok("baked keyframes track the analytic arc (<1px)", maxCurveErr < 1, `max ${maxCurveErr.toFixed(3)}px @ ${JSON.stringify(curve.out.map((r) => +r.err.toFixed(2)))}`);
ok("underdamped arc overshoots the target (real spring, not a ramp)", curve.peak > 201, `peak ${curve.peak.toFixed(1)}px`);

// --- 3) the motion is driven by the browser's timeline, not our rAF loop ----
// This is the observable form of the off-main-thread claim. The element advances
// over wall-clock while our rAF spring stays asleep the WHOLE time — so it is the
// browser's (compositor) animation timeline painting it, not our main-thread loop.
// (The stronger "pixels keep updating even while the main thread is synchronously
// blocked" is true for transform-only animations by the compositor-thread property
// we satisfy above — but getComputedStyle/currentTime only re-sample at frame
// boundaries, so a busy-wait can't observe it; we don't assert a measurement we
// can't make.)
const indep = await page.evaluate(async () => {
  const { comp, compEl } = (window as any).__h;
  comp.jump(0, 0);
  comp.set(300, 0);
  const read = () => new DOMMatrixReadOnly(getComputedStyle(compEl).transform).m41;
  const start = read();
  let everAlive = comp.x._alive; // must stay false: our rAF loop never enrolled it
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 20)); // yield so the browser samples frames
    everAlive = everAlive || comp.x._alive;
  }
  return { delta: Math.abs(read() - start), everAlive };
});
ok("browser timeline advances the element over wall-clock", indep.delta > 50, `Δ${indep.delta.toFixed(1)}px`);
ok("our rAF spring never ran during the composited arc", indep.everAlive === false);

// --- 4) seamless interrupt (re-bake from analytic state) --------------------
const seam = await page.evaluate(async () => {
  const { comp, compEl, solver, params } = (window as any).__h;
  comp.jump(0, 0);
  comp.set(300, 0);
  const a0 = compEl.getAnimations()[0];
  await new Promise((r) => setTimeout(r, 120)); // let it fly partway
  const posAtInterrupt = new DOMMatrixReadOnly(getComputedStyle(compEl).transform).m41;
  comp.set(80, 0); // redirect mid-flight
  const a1 = compEl.getAnimations()[0];
  const firstKf = a1.effect.getKeyframes()[0].transform;
  const startX = parseFloat(firstKf.match(/translate\(([-\d.]+)px/)?.[1] ?? "NaN");
  await new Promise((r) => setTimeout(r, 1500)); // let it settle
  const settled = new DOMMatrixReadOnly(getComputedStyle(compEl).transform).m41;
  return { posAtInterrupt, startX, settled, reArmed: a1 !== a0, composited: comp.composited };
});
ok("interrupt re-baked a new animation", seam.reArmed);
ok("new arc starts at the live position (no jump at the seam)", Math.abs(seam.startX - seam.posAtInterrupt) < 1.5, `seam Δ${Math.abs(seam.startX - seam.posAtInterrupt).toFixed(2)}px`);
ok("redirect settles at the new target (80px)", Math.abs(seam.settled - 80) < 1.5, `${seam.settled.toFixed(2)}px`);

// --- report -----------------------------------------------------------------
console.log("");
for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  (" + r.detail + ")" : ""}`);
if (errors.length) console.log("\npage errors:\n" + errors.map((e) => "  " + e).join("\n"));
const failed = results.some((r) => !r.pass) || errors.length > 0;
console.log(`\n${failed ? "✗" : "✓"} ${results.filter((r) => r.pass).length}/${results.length} handoff checks passed`);
await browser.close();
process.exit(failed ? 1 : 0);
