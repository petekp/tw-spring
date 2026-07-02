// Ground-truth test for makeVelocityTracker (src/spring/spring-core.ts) — the
// windowed release-velocity estimator behind every fling in the showcase.
//
// The tracker timestamps samples internally via performance.now(), so we swap
// in a manual clock and feed SYNTHETIC pointer streams whose analytic velocity
// we know exactly. What the estimator IS (from reading the source): keep a
// trailing window of {t,x,y} samples (default 60ms, never trimmed below 2),
// report the secant slope oldest→newest, and return {0,0} when the baseline
// spans <4ms (coalesced-event spike guard). Every tolerance below follows from
// that model:
//   • linear motion  → secant slope == true v EXACTLY (float noise only)
//   • const accel    → secant == instantaneous v at the window's temporal
//                      MIDPOINT, so the endpoint estimate lags by a·span/2,
//                      span ≤ windowMs ⇒ |err| ≤ a·windowMs/2000 (inherent
//                      estimator lag, not noise — that IS the tolerance)
//   • stall→flick    → once ≥2 flick samples land, trimming evicts the stall
//
// Run: node scripts/verify-velocity-tracker.ts

import type { VelocityTracker } from "../src/spring/spring-core.ts";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};
// Non-fatal characterization of a known defect: print expected vs actual, never fail the run.
const knownBug = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "KNOWN-BUG"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
};

// --- manual clock (tracker reads performance.now() inside add()) -------------
let CLOCK = 0; // ms
(globalThis as any).requestAnimationFrame = (): number => 1; // inert; tracker never ticks, shim only so the module import is safe
(globalThis as any).performance = { now: () => CLOCK };

// import AFTER the shims so module-load code sees the fake clock
const { makeVelocityTracker } = await import("../src/spring/spring-core.ts");

const WINDOW_MS = 60; // the default the whole showcase uses
const FRAME = 1000 / 60;

/** Feed absolute-time samples: sets the clock, then adds. */
const feed = (tr: VelocityTracker, samples: { t: number; x: number; y?: number }[]): void => {
  for (const s of samples) {
    CLOCK = s.t;
    tr.add(s.x, s.y ?? 0);
  }
};
const relErr = (got: number, want: number): number => Math.abs(got - want) / Math.abs(want);

// mulberry32 — deterministic jitter so the irregular-rate test is reproducible
const mulberry32 = (seed: number) => (): number => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let z = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
  return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
};

// === 1) Constant velocity — the secant of a line IS its slope ================
{
  // 60Hz, both channels at different rates. Exact modulo float division.
  const tr = makeVelocityTracker();
  const VX = 850, VY = -430; // px/s
  feed(tr, Array.from({ length: 31 }, (_, i) => ({ t: i * FRAME, x: (VX * i * FRAME) / 1000, y: (VY * i * FRAME) / 1000 })));
  const { vx, vy } = tr.velocity();
  assert(relErr(vx, VX) < 1e-9 && relErr(vy, VY) < 1e-9, "constant velocity @60Hz recovered exactly (x and y)",
    `vx=${vx.toFixed(6)} want ${VX}, vy=${vy.toFixed(6)} want ${VY}`);
}
{
  // Irregular 30–120Hz jitter: linearity makes the estimator spacing-blind.
  const tr = makeVelocityTracker();
  const rnd = mulberry32(0xC0FFEE);
  const VX = -640, VY = 350;
  const samples: { t: number; x: number; y: number }[] = [];
  for (let t = 0; t <= 500; t += 1000 / 120 + rnd() * (1000 / 30 - 1000 / 120)) {
    samples.push({ t, x: (VX * t) / 1000, y: (VY * t) / 1000 });
  }
  feed(tr, samples);
  const { vx, vy } = tr.velocity();
  assert(relErr(vx, VX) < 1e-9 && relErr(vy, VY) < 1e-9, "constant velocity at 30–120Hz jitter recovered exactly",
    `vx=${vx.toFixed(6)} want ${VX}, vy=${vy.toFixed(6)} want ${VY}`);
}
{
  // velocity() is a pure read — asking twice must not change the answer.
  const tr = makeVelocityTracker();
  feed(tr, [{ t: 0, x: 0 }, { t: 16, x: 8 }, { t: 32, x: 16 }]);
  assert(tr.velocity().vx === tr.velocity().vx, "velocity() is idempotent (no hidden state mutation)");
}

// === 2) Constant acceleration — endpoint velocity within half-window lag =====
// For x = ½at², the secant over [t₀,t₁] equals the TRUE velocity at (t₀+t₁)/2.
// So the endpoint estimate is biased low by exactly a·span/2, and the trim
// guarantees span ≤ windowMs ⇒ tolerance a·windowMs/2000 = a·0.03 px/s. That
// bound is the estimator's designed smoothing lag, so we assert the error is
// (a) an underestimate and (b) inside it — anything tighter would be asserting
// luck, anything looser would miss a regression in the trim.
{
  const A = 4000; // px/s²
  const tr = makeVelocityTracker();
  const N = 24; // t = 0..400ms @60Hz
  feed(tr, Array.from({ length: N + 1 }, (_, i) => {
    const t = i * FRAME;
    return { t, x: 0.5 * A * (t / 1000) ** 2 };
  }));
  const vEnd = (A * (N * FRAME)) / 1000; // 1600 px/s instantaneous at the last sample
  const { vx } = tr.velocity();
  const lag = vEnd - vx;
  const maxLag = (A * WINDOW_MS) / 2000; // 120 px/s
  assert(lag > 0 && lag <= maxLag + 1e-6, "constant accel: endpoint v within half-window lag a·window/2",
    `got ${vx.toFixed(1)}, true ${vEnd.toFixed(1)}, lag ${lag.toFixed(1)} ≤ ${maxLag} px/s (${((lag / vEnd) * 100).toFixed(1)}%)`);

  // The windowMs parameter is honored: a wider window must lag MORE under accel.
  const tr120 = makeVelocityTracker(120);
  feed(tr120, Array.from({ length: N + 1 }, (_, i) => {
    const t = i * FRAME;
    return { t, x: 0.5 * A * (t / 1000) ** 2 };
  }));
  const lag120 = vEnd - tr120.velocity().vx;
  assert(lag120 > lag && lag120 <= (A * 120) / 2000 + 1e-6, "custom windowMs=120 widens the window (larger accel lag, still bounded)",
    `lag ${lag120.toFixed(1)} vs ${lag.toFixed(1)} px/s`);
}

// === 3) Stall → flick: recent window wins, stale samples get evicted =========
{
  // Stationary for 500ms, then a flick LONGER than the window (64ms @2000px/s).
  // Every retained sample is flick motion → exact recovery, zero stall drag.
  const tr = makeVelocityTracker();
  feed(tr, Array.from({ length: 31 }, (_, i) => ({ t: i * FRAME, x: 100 })));
  feed(tr, Array.from({ length: 9 }, (_, k) => ({ t: 508 + 8 * k, x: 116 + 16 * k }))); // 16px / 8ms = 2000 px/s
  const { vx } = tr.velocity();
  assert(relErr(vx, 2000) < 1e-9, "stall → flick (flick > window): stall fully evicted, flick v exact",
    `vx=${vx.toFixed(3)} want 2000`);
}
{
  // Flick SHORTER than the window (24ms): trailing stall samples legitimately
  // share the window, so the report is the window MEAN — bounded below by
  // (flick displacement)/window and above by the flick's instantaneous speed.
  // That dilution is the design ("smooth release velocity"), so we pin the
  // principled bounds rather than a magic number.
  const tr = makeVelocityTracker();
  feed(tr, Array.from({ length: 31 }, (_, i) => ({ t: i * FRAME, x: 100 })));
  feed(tr, [{ t: 508, x: 116 }, { t: 516, x: 132 }, { t: 524, x: 148 }]); // 48px of flick at 2000 px/s
  const { vx } = tr.velocity();
  const floor = (48 / WINDOW_MS) * 1000; // 800 px/s — all displacement over the max span
  assert(vx >= floor - 1e-6 && vx <= 2000 + 1e-6, "stall → short flick: window-mean, bounded [disp/window, flick speed]",
    `vx=${vx.toFixed(1)} ∈ [${floor}, 2000]`);
}
{
  // Event GAP then flick (pointer frozen → no events → burst). The trim keeps a
  // ≥2-sample baseline, so the FIRST post-gap sample computes against a 500ms-old
  // anchor (diluted by design — the alternative is reporting 0 from one point).
  // From the SECOND flick sample on, the stale anchor is evicted: pure flick v.
  const tr = makeVelocityTracker();
  feed(tr, Array.from({ length: 13 }, (_, i) => ({ t: i * FRAME, x: 0.5 * i * FRAME }))); // 500 px/s ending t=200, x=100
  feed(tr, [{ t: 700, x: 130 }]);
  const first = tr.velocity().vx; // (130-100)px / 500ms = 60 px/s — keep-2 fallback
  assert(Math.abs(first - 60) < 1e-6, "gap → 1st flick sample: keep-2 fallback secants a stale anchor (documented dilution)",
    `vx=${first.toFixed(2)} want 60`);
  feed(tr, [{ t: 708, x: 146 }]); // +16px/8ms = 2000 px/s
  const second = tr.velocity().vx;
  assert(relErr(second, 2000) < 1e-9, "gap → 2nd flick sample: stale anchor evicted, flick v exact",
    `vx=${second.toFixed(3)} want 2000`);
}
{
  // Converse: fast motion, then stationary SAMPLES for > window → the fast
  // history must wash out completely and report zero.
  const tr = makeVelocityTracker();
  feed(tr, Array.from({ length: 13 }, (_, i) => ({ t: i * FRAME, x: 2 * i * FRAME }))); // 2000 px/s
  feed(tr, Array.from({ length: 7 }, (_, i) => ({ t: 216 + i * FRAME, x: 400 }))); // still for 100ms > window
  assert(tr.velocity().vx === 0, "fast motion → stationary samples > window: velocity decays to exactly 0",
    `vx=${tr.velocity().vx}`);
}
{
  // Regression pin (round-2 bug, FIXED): velocity() must consult the clock —
  // a fast drag followed by a motionless hold (a truly stationary pointer fires
  // NO pointermove events) must release at 0, not the 1s-old flick velocity.
  const tr = makeVelocityTracker();
  feed(tr, Array.from({ length: 13 }, (_, i) => ({ t: i * FRAME, x: 2 * i * FRAME }))); // 2000 px/s, last sample t=200
  CLOCK = 1200; // pointer held motionless for 1s — no events, then pointerup queries
  const { vx } = tr.velocity();
  assert(Math.abs(vx) < 1, "release after 1s motionless hold reports ~0",
    `|vx| < 1 wanted, got vx=${vx.toFixed(1)} px/s`);
}

// === 4) Sample-time edge cases: never NaN/Inf/throw ==========================
{
  const tr = makeVelocityTracker();
  const v0 = tr.velocity(); // zero samples
  assert(v0.vx === 0 && v0.vy === 0, "zero samples → {0,0}");
  tr.add(50, 50); // single sample
  const v1 = tr.velocity();
  assert(v1.vx === 0 && v1.vy === 0, "single sample → {0,0}");
}
{
  // All samples share one timestamp (coalesced burst): dt=0 would be ÷0 — the
  // guard must return {0,0}, not Infinity/NaN, even with real displacement.
  const tr = makeVelocityTracker();
  CLOCK = 100;
  tr.add(0, 0); tr.add(25, -10); tr.add(50, -20);
  const { vx, vy } = tr.velocity();
  assert(vx === 0 && vy === 0 && Number.isFinite(vx) && Number.isFinite(vy),
    "duplicate timestamps only → {0,0}, no Inf/NaN", `vx=${vx}, vy=${vy}`);
}
{
  // Duplicates EMBEDDED in a real stream (the common coalesced case): the
  // windowed secant must shrug them off and still recover the true velocity.
  const tr = makeVelocityTracker();
  const V = 1000;
  feed(tr, [
    { t: 0, x: 0 }, { t: 16, x: 16 }, { t: 16, x: 16 }, // duplicate mid-stream
    { t: 32, x: 32 }, { t: 48, x: 48 }, { t: 48, x: 48 }, // duplicate at the end, same position
  ]);
  const { vx } = tr.velocity();
  assert(Number.isFinite(vx) && relErr(vx, V) < 1e-9, "duplicate timestamps inside a moving stream: exact v, finite",
    `vx=${vx.toFixed(3)} want ${V}`);
}
{
  // The <4ms spike guard: a 2-sample baseline of 3ms reads as {0,0}; 5ms is real.
  const trShort = makeVelocityTracker();
  feed(trShort, [{ t: 0, x: 0 }, { t: 3, x: 30 }]); // would be 10000 px/s — spike
  assert(trShort.velocity().vx === 0, "baseline < 4ms → spike guard returns {0,0}");
  const trOk = makeVelocityTracker();
  feed(trOk, [{ t: 0, x: 0 }, { t: 5, x: 5 }]);
  assert(relErr(trOk.velocity().vx, 1000) < 1e-9, "baseline ≥ 4ms → real velocity", `vx=${trOk.velocity().vx}`);
}
{
  // reset() wipes history; omitted y defaults to 0.
  const tr = makeVelocityTracker();
  feed(tr, [{ t: 0, x: 0, y: 0 }, { t: 16, x: 20, y: 20 }]);
  tr.reset();
  const v = tr.velocity();
  assert(v.vx === 0 && v.vy === 0, "reset() → {0,0}");
  CLOCK = 100; tr.add(0); CLOCK = 116; tr.add(16);
  assert(tr.velocity().vx > 0 && tr.velocity().vy === 0, "add(x) without y → vy stays 0",
    `vx=${tr.velocity().vx.toFixed(1)}, vy=${tr.velocity().vy}`);
}

// === 5) Direction reversal mid-stream ========================================
{
  // Right at 1200 px/s for 300ms, hard reverse to −800 px/s for 300ms @60Hz.
  const tr = makeVelocityTracker();
  const xAt = (t: number): number => (t <= 300 ? 1.2 * t : 360 - 0.8 * (t - 300));
  feed(tr, Array.from({ length: 19 }, (_, i) => ({ t: i * FRAME, x: xAt(i * FRAME) })));

  // Walk the reversal one frame at a time, watching the estimate turn over.
  let flipAt = Infinity;
  let firstAfter = NaN;
  for (let i = 19; i * FRAME <= 600; i++) {
    const t = i * FRAME;
    feed(tr, [{ t, x: xAt(t) }]);
    const { vx } = tr.velocity();
    if (Number.isNaN(firstAfter)) firstAfter = vx;
    if (vx < 0 && flipAt === Infinity) flipAt = t - 300;
  }
  const { vx } = tr.velocity();
  assert(relErr(vx, -800) < 1e-9, "after the window clears the turn, leftward v recovered exactly",
    `vx=${vx.toFixed(3)} want -800`);
  assert(firstAfter > -800 && firstAfter < 1200, "first post-reversal estimate is a blend, no spike past either speed",
    `vx=${firstAfter.toFixed(1)}`);
  // Mixed-window algebra says the sign crosses at 0.6·span ≈ 36ms; a full
  // window + 2 frames is the hard ceiling for any correct trim.
  assert(flipAt <= WINDOW_MS + 2 * FRAME, "sign flips within one window (+2 frames) of the reversal",
    `flipped ${flipAt.toFixed(1)}ms after the turn`);
}

console.log(failed ? "\n✗ velocity-tracker verification FAILED" : "\n✓ velocity-tracker verification passed");
process.exit(failed ? 1 : 0);
