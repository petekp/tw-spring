// Reference test for src/spring/solver.js — the Phase-1 analytic core.
//
// Strategy (per MEMORY: "test the view, not the model"): the solver claims to be
// the EXACT solution of the spring ODE, so we check it against an INDEPENDENT
// ground truth — a high-resolution numerical integration of that same ODE — plus
// the §5.4 two-basis identity, velocity-as-derivative, settle correctness, and
// frame-rate independence. Plain node, pass/fail, non-zero exit on failure.
//
// Run: node scripts/verify-solver.mjs

import { toCanonical, seed, evalAt, basis, settleTime, type SeedOptions } from "../src/spring/solver.ts";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

// A solver config with the initial conditions filled in (used by CASES + RK4).
type Case = SeedOptions & { from: number; target: number };

// Independent ground truth: integrate m·x'' = −k(x−target) − c·x' with tiny fixed
// steps (RK4) so its error is far below the tolerances we assert. This shares NO
// code with the closed form, so agreement is real corroboration.
function rk4Reference({ stiffness: k, damping: c, mass: m = 1, from, target, velocity = 0 }: Case, t: number, dt = 2e-5): { x: number; v: number } {
  let x = from, v = velocity;
  const acc = (x: number, v: number): number => (-k * (x - target) - c * v) / m;
  const n = Math.round(t / dt);
  for (let i = 0; i < n; i++) {
    const ax1 = acc(x, v);
    const x2 = x + 0.5 * dt * v, v2 = v + 0.5 * dt * ax1, ax2 = acc(x2, v2);
    const x3 = x + 0.5 * dt * v2, v3 = v + 0.5 * dt * ax2, ax3 = acc(x3, v3);
    const x4 = x + dt * v3, v4 = v + dt * ax3, ax4 = acc(x4, v4);
    x += (dt / 6) * (v + 2 * v2 + 2 * v3 + v4);
    v += (dt / 6) * (ax1 + 2 * ax2 + 2 * ax3 + ax4);
  }
  return { x, v };
}

// Three regimes (+ seeded velocity) chosen to straddle ζ<1, ζ=1, ζ>1.
const CASES: (Case & { name: string })[] = [
  { name: "underdamped, from-rest", stiffness: 170, damping: 12, mass: 1, from: 100, target: 0 },
  { name: "underdamped, seeded velocity", stiffness: 220, damping: 14, mass: 1, from: 0, target: 200, velocity: -900 },
  { name: "critically damped", stiffness: 100, damping: 20, mass: 1, from: 50, target: 0 }, // c=2√(km)=20
  { name: "overdamped", stiffness: 100, damping: 40, mass: 1, from: 0, target: 80, velocity: 50 },
];

// --- 1) Canonical conversion sanity ----------------------------------------
{
  const { w0, zeta } = toCanonical({ stiffness: 100, damping: 20, mass: 1 });
  assert(Math.abs(w0 - 10) < 1e-9 && Math.abs(zeta - 1) < 1e-9, "toCanonical: k=100,c=20,m=1 → ω₀=10, ζ=1", `ω₀=${w0}, ζ=${zeta}`);
}

// --- 2) evalAt matches the independent RK4 integration, every regime --------
for (const cfg of CASES) {
  const s = seed(cfg);
  let maxPos = 0, maxVel = 0;
  for (let t = 0; t <= 1.5; t += 0.02) {
    const a = evalAt(s, t);
    const b = rk4Reference(cfg, t);
    maxPos = Math.max(maxPos, Math.abs(a.x - b.x));
    maxVel = Math.max(maxVel, Math.abs(a.v - b.v));
  }
  // Span is up to 200px; 0.02px / 0.5(px/s) is ~1e-4 relative — pure numerical noise.
  assert(maxPos < 0.02 && maxVel < 0.5, `evalAt ≈ RK4 truth: ${cfg.name}`, `Δx≤${maxPos.toExponential(2)}, Δv≤${maxVel.toExponential(2)}`);
}

// --- 3) The §5.4 two-basis identity: x(t) == target + y0·hp + v0·hv ---------
for (const cfg of CASES) {
  const s = seed(cfg);
  let maxErr = 0;
  for (let t = 0; t <= 1.5; t += 0.02) {
    const { hp, hv } = basis(s, t);
    const blended = s.target + s.y0 * hp + s.v0 * hv;
    maxErr = Math.max(maxErr, Math.abs(evalAt(s, t).x - blended));
  }
  assert(maxErr < 1e-9, `two-basis blend ≡ evalAt: ${cfg.name}`, `max err ${maxErr.toExponential(2)}`);
}

// --- 4) Velocity is the exact derivative of position (central difference) ---
for (const cfg of CASES) {
  const s = seed(cfg);
  const h = 1e-6;
  let maxErr = 0;
  for (let t = 0.05; t <= 1.0; t += 0.05) {
    const fd = (evalAt(s, t + h).x - evalAt(s, t - h).x) / (2 * h);
    maxErr = Math.max(maxErr, Math.abs(fd - evalAt(s, t).v));
  }
  assert(maxErr < 1e-3, `evalAt.v == d/dt evalAt.x: ${cfg.name}`, `max err ${maxErr.toExponential(2)}`);
}

// --- 5) Frame-rate independence: per-frame re-seeding ≡ one direct evalAt ---
// The runtime (src/spring/spring-core.ts) advances a spring two ways:
//   • between interrupts _step() just EVALUATES evalAt(seed, now − t₀), so the
//     frame rate only picks sample points — trivially cadence-proof;
//   • every set()/setParams()/interrupt calls _reseed(), which captures a FRESH
//     seed from the live (x, v) and restarts the clock at t = 0.
// The property the runtime actually relies on is that re-seeding COMPOSES: a
// chain of re-seeds from the exact (x, v) must stay on the same trajectory as a
// single direct evaluation (the flow's semigroup property — exact velocity is
// what makes interruption seamless). So: advance frame-by-frame, re-seeding from
// the previous frame's (x, v) every frame — the way an interrupt storm would —
// at coarse 12fps and fine 240fps, and demand both land on evalAt(s, 0.7).x.
// A stepped integrator (Euler etc.) drifts with dt here; the closed form cannot.
for (const cfg of CASES) {
  const T = 0.7;
  const direct = evalAt(seed(cfg), T).x;
  const stepped = (fps: number): number => {
    const dt = 1 / fps;
    let x = cfg.from, v = cfg.velocity ?? 0, elapsed = 0;
    while (elapsed < T - 1e-12) {
      const h = Math.min(dt, T - elapsed); // last partial frame lands exactly on T
      const s = seed({ ...cfg, from: x, velocity: v }); // the same call _reseed() makes
      ({ x, v } = evalAt(s, h));
      elapsed += h;
    }
    return x;
  };
  const a = stepped(12), b = stepped(240);
  const errA = Math.abs(a - direct), errB = Math.abs(b - direct);
  assert(errA < 1e-9 && errB < 1e-9,
    `frame-rate independent: per-frame re-seed at 12fps & 240fps ≡ direct evalAt(${T}): ${cfg.name}`,
    `12fps Δ=${errA.toExponential(2)}, 240fps Δ=${errB.toExponential(2)}`);
}

// --- 6) settleTime is finite, conservative, and the dual rest test holds ----
for (const cfg of CASES) {
  const s = seed(cfg);
  const restDist = 0.1, restVel = 2;
  const ts = settleTime(s, restDist, restVel);
  const atSettle = evalAt(s, ts);
  const rested = Math.abs(atSettle.x - s.target) < restDist && Math.abs(atSettle.v) < restVel;
  // Conservative: a little BEFORE settle, at least one condition should still fail.
  const before = evalAt(s, ts * 0.6);
  const stillMoving = Math.abs(before.x - s.target) >= restDist || Math.abs(before.v) >= restVel;
  assert(Number.isFinite(ts) && rested, `settleTime: dual rest test holds at t=${ts.toFixed(3)}s: ${cfg.name}`,
    `|Δx|=${Math.abs(atSettle.x - s.target).toExponential(2)}, |v|=${Math.abs(atSettle.v).toExponential(2)}`);
  assert(stillMoving, `settleTime not premature: ${cfg.name}`);
}

// --- 7) Near-ζ=1 continuity: under/critical/over agree across the band ------
// k=100,m=1 ⇒ ζ=1 at c=20. Nudge ±0.05% around it; trajectories must be close.
{
  const t = 0.3;
  const xs = [19.99, 20.0, 20.01].map((c) => evalAt(seed({ stiffness: 100, damping: c, mass: 1, from: 50, target: 0 }), t).x);
  const spread = Math.max(...xs) - Math.min(...xs);
  assert(spread < 0.05, "no seam crossing ζ=1: trajectories continuous through the critical band", `spread ${spread.toExponential(2)}px`);
}

console.log(failed ? "\n✗ solver verification FAILED" : "\n✓ solver verification passed");
process.exit(failed ? 1 : 0);
