// Headless integration test for src/spring/spring-core.js after the Euler→analytic
// swap. Fakes requestAnimationFrame with a manual clock so we can drive the real
// makeSpring deterministically in node — no browser — and assert the PAINTED
// values (what onChange emits) match the analytic reference, settle, carry
// velocity through an interrupt, and are frame-rate independent.
//
// Run: node scripts/verify-spring-core.mjs

import { seed, evalAt } from "../src/spring/solver.ts";

let failed = false;
const assert = (cond: boolean, msg: string, detail: string = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

// --- fake rAF clock ---------------------------------------------------------
let CLOCK = 0; // ms, advanced one frame at a time
let pending: FrameRequestCallback | null = null;
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback): number => { pending = cb; return 1; };
(globalThis as any).performance = (globalThis as any).performance ?? { now: () => CLOCK };

function pumpTo(limitMs: number, fps: number): void {
  const dt = 1000 / fps;
  let guard = 0;
  while (pending && CLOCK < limitMs && guard++ < 200000) {
    const cb = pending; pending = null;
    CLOCK += dt;
    cb(CLOCK);
  }
}
function reset(): void { CLOCK = 0; pending = null; }

// import AFTER the rAF shim is installed (module doesn't call rAF at load, but be safe)
const { makeSpring } = await import("../src/spring/spring-core.ts");

// === 1) Faithfulness + settle: painted values track evalAt, then it sleeps ===
{
  reset();
  const cfg = { stiffness: 170, damping: 12, mass: 1 };
  const samples: { t: number; x: number }[] = [];
  const sp = makeSpring({ ...cfg, from: 0, onChange: (x: number) => samples.push({ t: CLOCK, x }) });
  sp.set(100);
  pumpTo(5000, 60);

  const t0 = samples[0].t;
  const ref = seed({ ...cfg, from: 0, target: 100, velocity: 0 });
  // Exclude the final sample: the runtime snaps it exactly to target (within
  // restDist) and sleeps — a deliberate ≤0.1px correction, not analytic drift.
  let maxErr = 0;
  for (let i = 0; i < samples.length - 1; i++) maxErr = Math.max(maxErr, Math.abs(samples[i].x - evalAt(ref, (samples[i].t - t0) / 1000).x));
  assert(maxErr < 1e-9, "painted trajectory == analytic evalAt (60fps)", `max err ${maxErr.toExponential(2)}`);

  const overshoot = Math.max(...samples.map((s) => s.x));
  assert(overshoot > 100.5, "underdamped spring overshoots its target (velocity is real)", `peak ${overshoot.toFixed(1)}`);
  assert(Math.abs(sp.value - 100) < 0.1 && sp.velocity === 0, "settles exactly on target");
  assert(pending === null, "ticker sleeps when settled (no pending frame)");
}

// === 2) Frame-rate independence: 30fps and 144fps trace the SAME curve =======
// A semi-implicit Euler core would diverge between these rates on a stiff spring;
// the closed form cannot. Compare both painted trajectories to the same analytic
// reference by elapsed time.
{
  const cfg = { stiffness: 900, damping: 18, mass: 1 }; // stiff + springy = worst case for Euler
  const ref = seed({ ...cfg, from: 0, target: 50, velocity: 0 });
  const run = (fps: number): { t: number; x: number }[] => {
    reset();
    const s: { t: number; x: number }[] = [];
    const sp = makeSpring({ ...cfg, from: 0, onChange: (x: number) => s.push({ t: CLOCK, x }) });
    sp.set(50);
    pumpTo(3000, fps);
    return s;
  };
  const a = run(30), b = run(144);
  // Exclude each run's final snapped-to-target sample (see check 1).
  const err = (s: { t: number; x: number }[]): number => { const t0 = s[0].t; let m = 0; for (let i = 0; i < s.length - 1; i++) m = Math.max(m, Math.abs(s[i].x - evalAt(ref, (s[i].t - t0) / 1000).x)); return m; };
  assert(err(a) < 1e-9 && err(b) < 1e-9, "30fps and 144fps both match the analytic curve exactly",
    `30→${err(a).toExponential(1)}, 144→${err(b).toExponential(1)}`);
  // Both settle to the same place regardless of cadence.
  assert(Math.abs(a[a.length - 1].x - b[b.length - 1].x) < 1e-9, "identical settled value across frame rates");
}

// === 3) Interrupt mid-flight carries velocity (no seam, settles at new target) =
{
  reset();
  const cfg = { stiffness: 170, damping: 14, mass: 1 };
  const samples: { t: number; x: number }[] = [];
  const sp = makeSpring({ ...cfg, from: 0, onChange: (x: number) => samples.push({ t: CLOCK, x }) });
  sp.set(300);
  pumpTo(180, 60); // partway — still moving fast
  const vAtInterrupt = sp.velocity;
  const xAtInterrupt = sp.value;
  const nBefore = samples.length;
  sp.set(80); // redirect to a new target mid-flight
  pumpTo(5000, 60);

  // Continuity: the first post-interrupt sample is adjacent to the last pre-interrupt one.
  const gap = Math.abs(samples[nBefore].x - samples[nBefore - 1].x);
  assert(gap < Math.abs(vAtInterrupt) / 60 + 0.5, "no positional jump at the interrupt", `gap ${gap.toFixed(2)}px`);

  // The post-interrupt arc is exactly the closed form seeded from (x,v) at the interrupt.
  const tI = samples[nBefore].t;
  const ref = seed({ ...cfg, from: xAtInterrupt, target: 80, velocity: vAtInterrupt });
  let maxErr = 0;
  for (let i = nBefore; i < samples.length - 1; i++) maxErr = Math.max(maxErr, Math.abs(samples[i].x - evalAt(ref, (samples[i].t - tI) / 1000).x));
  assert(maxErr < 1e-9, "post-interrupt arc == closed form seeded from live (x,v)", `max err ${maxErr.toExponential(2)}`);
  assert(vAtInterrupt > 50, "carried a real velocity into the redirect", `${vAtInterrupt.toFixed(0)} px/s`);
  assert(Math.abs(sp.value - 80) < 0.1, "settles on the new target");
}

console.log(failed ? "\n✗ spring-core verification FAILED" : "\n✓ spring-core verification passed");
process.exit(failed ? 1 : 0);
