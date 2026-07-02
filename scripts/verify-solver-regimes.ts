// Extreme-regime robustness pins for src/spring/solver.ts — the closed-form core.
//
// scripts/verify-solver.ts covers the everyday configs (and one straddle of the
// critical band at k=100, damping 19.99/20/20.01). This suite pins the regimes
// it does NOT touch:
//   1. deep overdamping (ζ = 5–50× critical) — catastrophic-cancellation
//      territory: r1 = −σ+β subtracts two nearly-equal numbers as ζ grows;
//   2. the critical seam (ζ ≈ 1) from BOTH sides at many stiffness/mass scales,
//      continuity of x AND v across the branch switches at ζ = 1 ± 1e-3;
//   3. very stiff + tiny mass (ω₀ up to ~3×10⁴ rad/s) — no NaN/Inf, sane settle;
//   4. gesture-release velocity seeds (|v0| = 5000 px/s) in every regime;
//   5. the settleTime contract (rested at ts, STAYS rested after) for every
//      config exercised above.
//
// Oracle: the independent RK4 integrator copied verbatim from verify-solver.ts,
// with dt chosen per-config from the fastest eigenvalue so it stays stable AND
// accurate in the stiff/overdamped cases (see rk4At).
//
// Run: node scripts/verify-solver-regimes.ts

import { toCanonical, seed, evalAt, settleTime, type SeedOptions } from "../src/spring/solver.ts";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

// A solver config with the initial conditions filled in (used everywhere + RK4).
type Case = SeedOptions & { from: number; target: number };

// Independent ground truth: integrate m·x'' = −k(x−target) − c·x' with tiny fixed
// steps (RK4) so its error is far below the tolerances we assert. This shares NO
// code with the closed form, so agreement is real corroboration.
// (Copied verbatim from scripts/verify-solver.ts, which owns the round-1 suite;
// this file only adds the per-config dt selection in rk4At below.)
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

// The fastest rate (rad/s) in the config: |r2| = ω₀(ζ+√(ζ²−1)) when overdamped,
// ω₀ otherwise. RK4 stability AND accuracy are governed by rate·dt, so pick
// dt so that rate·dt = 0.01 (local error ~(rate·dt)⁵ ≈ 1e-12 relative), and make
// dt divide t EXACTLY so the integration lands ON the sample instant — at stiff
// scales an endpoint slop of dt/2 would otherwise swamp the tolerances.
function rk4At(cfg: Case, t: number): { x: number; v: number } {
  if (t <= 0) return { x: cfg.from, v: cfg.velocity ?? 0 };
  const { w0, zeta } = toCanonical(cfg);
  const rate = zeta > 1 ? w0 * (zeta + Math.sqrt(zeta * zeta - 1)) : w0;
  const n = Math.max(64, Math.ceil((t * rate) / 0.01));
  return rk4Reference(cfg, t, t / n);
}

// Position scale of a trajectory (px): the initial displacement or how far the
// velocity seed can carry it (~|v0|/ω₀). All tolerances are relative to this so
// the same asserts are meaningful at every stiffness/mass scale.
const posScale = (cfg: Case): number => {
  const { w0 } = toCanonical(cfg);
  return Math.max(Math.abs(cfg.from - cfg.target), Math.abs(cfg.velocity ?? 0) / w0, 1);
};

const finite = (st: { x: number; v: number }): boolean => Number.isFinite(st.x) && Number.isFinite(st.v);

// Every config exercised in sections 1–4 is enrolled here; section 5 then
// proves the settleTime contract for ALL of them, grouped by section.
const roster: { name: string; cfg: Case }[] = [];
const enroll = (name: string, cfg: Case): Case => {
  roster.push({ name, cfg });
  return cfg;
};

// --- 1) Deep overdamping: ζ = 5–50× critical --------------------------------
// The overdamped closed form computes r1 = −σ+β where β → σ as ζ grows — the
// classic catastrophic-cancellation setup — and C1 = (v0 − r2·y0)/(r1 − r2)
// mixes a huge |r2| with a small denominator gap. Pin: finite, agrees with RK4
// through BOTH the fast and slow decay modes, and monotone toward the target
// (physics: an overdamped spring released from rest can never overshoot).
{
  const combos = [
    { k: 100, m: 1 },
    { k: 1000, m: 0.5 },
    { k: 40, m: 3 },
    { k: 10000, m: 0.1 },
  ];
  for (const { k, m } of combos) {
    let maxDx = 0, maxDv = 0, allFinite = true, mono = true;
    let worst = "";
    let w0ref = 0;
    for (const mult of [5, 10, 20, 50]) {
      const cCrit = 2 * Math.sqrt(k * m);
      const cfg = enroll(`deep-over ${mult}x k=${k} m=${m}`, { stiffness: k, damping: mult * cCrit, mass: m, from: 120, target: 20 });
      const s = seed(cfg);
      const { w0, zeta } = toCanonical(cfg);
      w0ref = w0;
      const disc = Math.sqrt(zeta * zeta - 1);
      const rFast = w0 * (zeta + disc); // |r2| — dies almost immediately
      const rSlow = w0 * (zeta - disc); // |r1| — the mode that lingers
      // Sample through the fast transient AND well into the slow tail.
      for (const t of [0.5 / rFast, 2 / rFast, 10 / rFast, 0.05 / rSlow, 0.2 / rSlow, 0.5 / rSlow]) {
        const a = evalAt(s, t), b = rk4At(cfg, t);
        allFinite &&= finite(a);
        const dx = Math.abs(a.x - b.x), dv = Math.abs(a.v - b.v);
        if (dx > maxDx) { maxDx = dx; worst = `${mult}x @t=${t.toExponential(1)}`; }
        maxDv = Math.max(maxDv, dv);
      }
      // Monotone decay: |y| never grows, sign never flips, v always points at target.
      const P = posScale(cfg);
      let lastAbs = Math.abs(s.y0);
      for (let i = 1; i <= 240; i++) {
        const t = (i / 240) * (6 / rSlow);
        const { x, v } = evalAt(s, t);
        const y = x - s.target;
        if (!Number.isFinite(x) || !Number.isFinite(v)) mono = false;
        if (y * s.y0 < 0) mono = false; // overshoot = sign flip
        if (Math.abs(y) > lastAbs + 1e-9 * P) mono = false; // moved AWAY from target
        if (v * Math.sign(s.y0) > 1e-9 * P * w0) mono = false; // v must point at target
        lastAbs = Math.abs(y);
      }
    }
    const P = 100; // |from − target| for every combo above
    assert(allFinite && maxDx < 1e-6 * P && maxDv < 1e-6 * P * w0ref,
      `deep-overdamped 5–50x: finite + evalAt ≈ RK4 (k=${k}, m=${m})`,
      `Δx≤${maxDx.toExponential(2)}, Δv≤${maxDv.toExponential(2)}, worst ${worst}`);
    assert(mono, `deep-overdamped 5–50x: monotone decay, no overshoot (k=${k}, m=${m})`);
  }
}

// --- 2) The critical seam (ζ ≈ 1) at many scales -----------------------------
// Under/over closed forms have a removable singularity at ζ = 1 (÷ω_d and ÷β
// both → ÷0); the solver papers over it with a ±1e-3 critical band. Pin, at
// stiffness 1→10000 and mass 0.1→10:
//   (a) OUTSIDE the band (exact forms at their numerically worst) → tight RK4
//       agreement for x and v;
//   (b) INSIDE the band (critical form approximating ζ≠1 physics) → bounded,
//       small model error vs RK4;
//   (c) continuity of x AND v across BOTH branch switches at ζ = 1 ± 1e-3,
//       at several times (δζ = 1e-4 of physics must not produce a jump).
{
  const scales = [
    { k: 1, m: 1 },       // ω₀ = 1
    { k: 1, m: 10 },      // ω₀ ≈ 0.32 — slow + heavy
    { k: 100, m: 1 },     // ω₀ = 10
    { k: 10000, m: 10 },  // ω₀ ≈ 31.6
    { k: 10000, m: 0.1 }, // ω₀ ≈ 316 — fast + light
  ];
  const outsideEps = [-5e-3, -2e-3, -1.1e-3, 1.1e-3, 2e-3, 5e-3];
  const insideEps = [-9e-4, -5e-4, -1e-5, 0, 1e-5, 5e-4, 9e-4];
  for (const { k, m } of scales) {
    const w0 = Math.sqrt(k / m);
    const cCrit = 2 * Math.sqrt(k * m);
    const times = [0.3, 1, 2, 4, 8].map((f) => f / w0);
    // Damping scales ζ linearly, so c = cCrit·(1+ε) puts ζ exactly at 1+ε.
    const mk = (eps: number): Case => ({ stiffness: k, damping: cCrit * (1 + eps), mass: m, from: 100, target: 0 });
    for (const eps of [-2e-3, -5e-4, 0, 5e-4, 2e-3]) enroll(`near-critical k=${k} m=${m} ζ=1${eps < 0 ? "" : "+"}${eps}`, mk(eps));
    const P = 100, V = 100 * w0;

    const worstVsRk4 = (epss: number[]): { dx: number; dv: number } => {
      let dx = 0, dv = 0;
      for (const eps of epss) {
        const cfg = mk(eps), s = seed(cfg);
        for (const t of times) {
          const a = evalAt(s, t), b = rk4At(cfg, t);
          if (!finite(a)) return { dx: Infinity, dv: Infinity };
          dx = Math.max(dx, Math.abs(a.x - b.x));
          dv = Math.max(dv, Math.abs(a.v - b.v));
        }
      }
      return { dx, dv };
    };

    const out = worstVsRk4(outsideEps);
    assert(out.dx < 1e-5 * P && out.dv < 1e-5 * V,
      `near-critical, outside band (ζ = 1±[1.1e-3..5e-3]) ≈ RK4: k=${k}, m=${m}`,
      `Δx≤${out.dx.toExponential(2)}, Δv≤${out.dv.toExponential(2)}`);

    // Inside the band the critical form is a deliberate approximation of ζ≠1
    // physics; observed model error is ~3.5e-4·P — pin it under 1.5e-3·P.
    const ins = worstVsRk4(insideEps);
    assert(ins.dx < 1.5e-3 * P && ins.dv < 1.5e-3 * V,
      `near-critical, inside band (|ζ−1| ≤ 9e-4, critical form) ≈ RK4: k=${k}, m=${m}`,
      `Δx≤${ins.dx.toExponential(2)}, Δv≤${ins.dv.toExponential(2)}`);

    // Continuity across the two branch switches: ζ just outside vs just inside.
    for (const side of [-1, 1] as const) {
      const a = seed(mk(side * 1.05e-3)); // exact under/over form
      const b = seed(mk(side * 0.95e-3)); // critical form
      let jx = 0, jv = 0;
      for (const t of times) {
        const ea = evalAt(a, t), eb = evalAt(b, t);
        jx = Math.max(jx, Math.abs(ea.x - eb.x));
        jv = Math.max(jv, Math.abs(ea.v - eb.v));
      }
      assert(jx < 1.5e-3 * P && jv < 1.5e-3 * V,
        `no seam at ζ = 1${side < 0 ? "−" : "+"}1e-3 (x and v continuous): k=${k}, m=${m}`,
        `jump x≤${jx.toExponential(2)}, v≤${jv.toExponential(2)}`);
    }
  }

  // Velocity-seeded through the band at two scales (the interrupt/handoff shape).
  for (const { k, m } of [{ k: 100, m: 1 }, { k: 10000, m: 0.1 }]) {
    const w0 = Math.sqrt(k / m);
    const cCrit = 2 * Math.sqrt(k * m);
    const times = [0.3, 1, 2, 4, 8].map((f) => f / w0);
    let dx = 0, dv = 0;
    for (const eps of [-2e-3, -9e-4, 0, 9e-4, 2e-3]) {
      const cfg: Case = { stiffness: k, damping: cCrit * (1 + eps), mass: m, from: 0, target: 120, velocity: -30 * w0 };
      const s = seed(cfg);
      for (const t of times) {
        const a = evalAt(s, t), b = rk4At(cfg, t);
        dx = Math.max(dx, Math.abs(a.x - b.x));
        dv = Math.max(dv, Math.abs(a.v - b.v));
      }
    }
    assert(dx < 1.5e-3 * 120 && dv < 1.5e-3 * 120 * w0,
      `near-critical with velocity seed ≈ RK4 across the band: k=${k}, m=${m}`,
      `Δx≤${dx.toExponential(2)}, Δv≤${dv.toExponential(2)}`);
  }
}

// --- 3) Very stiff + tiny mass: ω₀ up to ~3.2×10⁴ rad/s ----------------------
// The gesture runtime lets users pick absurd stiffness; the solver must not
// emit NaN/Inf anywhere on the time axis (including deep exp-underflow times)
// and settleTime must stay finite and physically sane (these springs settle in
// milliseconds, so anything over ~2 s would mean the envelope logic broke).
{
  const combos = [
    { k: 1e5, m: 0.01 },  // ω₀ ≈ 3162
    { k: 5e4, m: 0.05 },  // ω₀ = 1000
    { k: 1e6, m: 0.001 }, // ω₀ ≈ 31623
  ];
  const tGrid = [0, 1e-9, 1e-6, 1e-4, 1e-3, 0.01, 0.1, 1, 10, 1e4, 1e8];
  for (const { k, m } of combos) {
    const w0 = Math.sqrt(k / m);
    let allFinite = true, dx = 0, dv = 0;
    let tsMin = Infinity, tsMax = 0;
    for (const z of [0.25, 1.0, 6.0]) {
      const cCrit = 2 * Math.sqrt(k * m);
      const cfg = enroll(`stiff w0=${w0.toFixed(0)} ζ=${z}`, { stiffness: k, damping: z * cCrit, mass: m, from: 200, target: 0, velocity: -4500 });
      const s = seed(cfg);
      for (const t of tGrid) allFinite &&= finite(evalAt(s, t));
      for (const f of [0.3, 1, 3, 8]) {
        const t = f / w0;
        const a = evalAt(s, t), b = rk4At(cfg, t);
        dx = Math.max(dx, Math.abs(a.x - b.x));
        dv = Math.max(dv, Math.abs(a.v - b.v));
      }
      const ts = settleTime(s);
      tsMin = Math.min(tsMin, ts);
      tsMax = Math.max(tsMax, ts);
    }
    assert(allFinite, `stiff+tiny-mass: no NaN/Inf for t ∈ [0, 1e8] s (ω₀≈${w0.toFixed(0)}, ζ ∈ {0.25, 1, 6})`);
    assert(dx < 1e-5 * 200 && dv < 1e-5 * 200 * w0,
      `stiff+tiny-mass ≈ RK4 (ω₀≈${w0.toFixed(0)})`, `Δx≤${dx.toExponential(2)}, Δv≤${dv.toExponential(2)}`);
    assert(tsMin > 0 && Number.isFinite(tsMax) && tsMax < 2,
      `stiff+tiny-mass settleTime finite and sane (ω₀≈${w0.toFixed(0)})`,
      `ts ∈ [${tsMin.toExponential(2)}, ${tsMax.toExponential(2)}] s`);
  }
}

// --- 4) Gesture release: |v0| = 5000 px/s in every regime --------------------
// The whole point of the momentum runtime is seeding a spring with a flick's
// velocity. Pin evalAt against RK4 with |v0| = 5000 in the under, critical,
// over, and deep-over regimes, flung both away from and toward/past the target.
{
  const flings: (Case & { name: string })[] = [
    { name: "fling underdamped, away", stiffness: 170, damping: 12, mass: 1, from: 0, target: 0, velocity: 5000 },
    { name: "fling underdamped, toward+past", stiffness: 220, damping: 14, mass: 1, from: 300, target: 0, velocity: -5000 },
    { name: "fling critical, toward", stiffness: 100, damping: 20, mass: 1, from: 0, target: 100, velocity: 5000 },
    { name: "fling critical, away", stiffness: 100, damping: 20, mass: 1, from: 0, target: 0, velocity: -5000 },
    { name: "fling overdamped (ζ=3), toward+past", stiffness: 100, damping: 60, mass: 1, from: 0, target: 80, velocity: -5000 },
    { name: "fling deep-overdamped (ζ=25), away", stiffness: 100, damping: 500, mass: 1, from: 0, target: 0, velocity: 5000 },
  ];
  for (const f of flings) {
    enroll(f.name, f);
    const s = seed(f);
    const { w0 } = toCanonical(f);
    let ok = true, dx = 0, dv = 0;
    for (const t of [0.005, 0.02, 0.05, 0.1, 0.2, 0.4, 0.8, 1.5]) {
      const a = evalAt(s, t), b = rk4At(f, t);
      ok &&= finite(a);
      dx = Math.max(dx, Math.abs(a.x - b.x));
      dv = Math.max(dv, Math.abs(a.v - b.v));
    }
    const P = posScale(f), V = Math.max(Math.abs(f.velocity ?? 0), P * w0);
    assert(ok && dx < 1e-5 * P && dv < 1e-5 * V, `${f.name} ≈ RK4, finite`,
      `Δx≤${dx.toExponential(2)}, Δv≤${dv.toExponential(2)}`);
  }
}

// --- 5) settleTime contract for EVERY config above ---------------------------
// The dual rest test must hold AT ts and KEEP holding after (the runtime sleeps
// forever at ts — a later wobble past the threshold would freeze mid-motion).
// settleTime is envelope-derived and conservative, so this must be exact.
{
  const restDist = 0.1, restVel = 2;
  const groups = new Map<string, { name: string; cfg: Case }[]>();
  for (const entry of roster) {
    const key = entry.name.split(" ")[0];
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }
  for (const [group, entries] of groups) {
    let ok = true, worst = "", worstOver = 0;
    for (const { name, cfg } of entries) {
      const s = seed(cfg);
      const ts = settleTime(s, restDist, restVel);
      if (!(Number.isFinite(ts) && ts > 0)) {
        ok = false;
        worst = `${name}: ts=${ts}`;
        continue;
      }
      for (const t of [ts, ts * 1.05, ts * 1.3, ts * 2, ts * 5, ts + 0.25, ts + 1]) {
        const { x, v } = evalAt(s, t);
        const over = Math.max((Math.abs(x - s.target) - restDist) / restDist, (Math.abs(v) - restVel) / restVel);
        if (over > 1e-9) {
          ok = false;
          if (over > worstOver) { worstOver = over; worst = `${name} @t=${t.toFixed(3)}s, over=${over.toExponential(2)}`; }
        }
      }
    }
    assert(ok, `settleTime: rested at ts AND stays rested after — all ${entries.length} "${group}" configs`, worst);
  }
}

console.log(failed ? "\n✗ solver extreme-regime verification FAILED" : "\n✓ solver extreme-regime verification passed");
process.exit(failed ? 1 : 0);
