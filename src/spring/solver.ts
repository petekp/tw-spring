// ============================================================================
// @tw-spring/solver  —  the analytical (closed-form) spring core
//
// This is Phase 1 of the "Continuum" plan (docs/spring-dynamics-research.md):
// the exact solution of the damped harmonic oscillator, replacing the
// semi-implicit Euler loop in spring-core.js. It is pure and headless — no DOM,
// no rAF, no shared state — so it is trivially testable and frame-rate
// independent. The runtime layers (a ticker, transform binding, gesture handling)
// sit ON TOP of this; the physics itself never integrates step-by-step again.
//
// THE EQUATION.  A spring measured RELATIVE to its target, y = x - target, obeys
//     y'' + 2ζω₀·y' + ω₀²·y = 0
// where ω₀ = √(k/m) is the natural frequency and ζ = c/(2√(km)) is the damping
// ratio. This linear ODE has an exact solution for y(t) AND y'(t) given the
// initial conditions (y₀, v₀) — three closed forms depending on the regime:
//   ζ < 1  underdamped   → decaying oscillation (the bouncy, "springy" case)
//   ζ = 1  critical      → fastest settle with no overshoot
//   ζ > 1  overdamped    → two real decay modes, sluggish, no overshoot
//
// THE TWO-BASIS INSIGHT (§5.4).  Because the system is linear, its response to
// ANY (y₀, v₀) is a linear combination of just two basis curves that depend only
// on (ω₀, ζ):
//     y(t) = y₀·h_p(t) + v₀·h_v(t)
//   h_p = response to unit displacement, zero velocity  (= the static settle easing)
//   h_v = response to unit velocity, zero displacement  (= the impulse response)
// So `evalAt` evaluates the folded form directly (fast), and `basis` exposes the
// two curves for the compositor baker (Phase 2): a velocity-carrying handoff is
// then a scalar-weighted blend of two precomputed curves, not a fresh integration.
// Verified in scripts/verify-interruption-superposition.mjs.
// ============================================================================

/** Physical spring parameters. `mass` defaults to 1 wherever it is read. */
export interface Phys {
  stiffness: number;
  damping: number;
  mass?: number;
}

/** Canonical form: natural frequency (rad/s) and damping ratio. */
export interface Canonical {
  w0: number;
  zeta: number;
}

export type Regime = "under" | "critical" | "over";

/** Options accepted by `seed`. */
export interface SeedOptions extends Phys {
  /** initial position x(0) (default 0) */
  from?: number;
  /** where it settles (default 0) */
  target?: number;
  /** initial velocity x'(0) (default 0) */
  velocity?: number;
}

/** A captured closed-form spring state (canonical params + initial conditions). */
export interface Seed {
  w0: number;
  zeta: number;
  regime: Regime;
  target: number;
  /** displacement relative to target, x(0) − target */
  y0: number;
  /** initial velocity (target-invariant) */
  v0: number;
}

/** Position + velocity at an instant. */
export interface State {
  x: number;
  v: number;
}

// Within |ζ − 1| < CRITICAL_BAND we use the critically-damped form. The
// underdamped (÷ω_d) and overdamped (÷β) forms both have a removable singularity
// at ζ = 1 where ω_d → 0 and β → 0; the band avoids 0/0 and catastrophic
// cancellation in the neighbourhood. Widen if you see a seam near ζ ≈ 1.
const CRITICAL_BAND = 1e-3;

/**
 * Convert physical parameters to the canonical (ω₀, ζ).
 * @returns natural frequency (rad/s) and damping ratio
 */
export function toCanonical({ stiffness, damping, mass = 1 }: Phys): Canonical {
  const m = mass > 0 ? mass : 1;
  const w0 = Math.sqrt(stiffness / m);
  // ζ = c / (2√(km)) = c / (2·m·ω₀). Guard ω₀ = 0 (zero stiffness ⇒ no spring).
  const zeta = w0 > 0 ? damping / (2 * m * w0) : 0;
  return { w0, zeta };
}

function regimeOf(zeta: number): Regime {
  if (Math.abs(zeta - 1) < CRITICAL_BAND) return "critical";
  return zeta < 1 ? "under" : "over";
}

/**
 * The heart: solve the homogeneous ODE for target-relative position y and its
 * derivative v = dy/dt at time t (seconds), given initial (y0, v0).
 * Pure function of (w0, zeta) and the initial conditions — this is `solveIC`.
 */
function solveIC(w0: number, zeta: number, y0: number, v0: number, t: number): { y: number; v: number } {
  const sigma = zeta * w0; // envelope decay rate (real part of the eigenvalues)
  const regime = regimeOf(zeta);

  if (regime === "under") {
    const wd = w0 * Math.sqrt(1 - zeta * zeta); // damped frequency
    const e = Math.exp(-sigma * t);
    const c = Math.cos(wd * t);
    const s = Math.sin(wd * t);
    const A = y0;
    const B = (v0 + sigma * y0) / wd;
    const y = e * (A * c + B * s);
    // v = d/dt[e(Ac+Bs)] = e[ -σ(Ac+Bs) + ω_d(-As + Bc) ]
    const v = e * (-sigma * (A * c + B * s) + wd * (-A * s + B * c));
    return { y, v };
  }

  if (regime === "critical") {
    // Repeated root −ω₀: y = (C1 + C2·t)·e^(−ω₀t), C1 = y0, C2 = v0 + ω₀·y0.
    const e = Math.exp(-w0 * t);
    const C1 = y0;
    const C2 = v0 + w0 * y0;
    const y = e * (C1 + C2 * t);
    // v = e[C2 − ω₀(C1 + C2·t)] = e[v0 − ω₀·C2·t]
    const v = e * (v0 - w0 * C2 * t);
    return { y, v };
  }

  // overdamped: two real negative roots r1 > r2 ; no oscillation.
  const beta = w0 * Math.sqrt(zeta * zeta - 1);
  const r1 = -sigma + beta;
  const r2 = -sigma - beta;
  // y = C1·e^(r1 t) + C2·e^(r2 t), with C1+C2 = y0 and r1·C1 + r2·C2 = v0.
  const C1 = (v0 - r2 * y0) / (r1 - r2);
  const C2 = y0 - C1;
  const e1 = Math.exp(r1 * t);
  const e2 = Math.exp(r2 * t);
  return { y: C1 * e1 + C2 * e2, v: C1 * r1 * e1 + C2 * r2 * e2 };
}

/**
 * Capture a spring's closed-form state. Cheap: just stores the canonical params,
 * target, and initial conditions measured relative to that target. Re-seed on
 * every interrupt with the current (position, velocity) — that is the entire
 * interruption story (§5.1), and because the velocity is exact there is no seam.
 */
export function seed(o: SeedOptions = { stiffness: 0, damping: 0 }): Seed {
  const { w0, zeta } = toCanonical(o);
  const from = o.from ?? 0;
  const target = o.target ?? 0;
  return {
    w0,
    zeta,
    regime: regimeOf(zeta),
    target,
    y0: from - target, // displacement relative to target
    v0: o.velocity ?? 0, // velocity is target-invariant (d/dt of a constant is 0)
  };
}

/**
 * Exact position AND velocity at time t (seconds) since the seed instant.
 * O(1), no integration, identical at any frame rate or after any stall.
 */
export function evalAt(s: Seed, t: number): State {
  const { y, v } = solveIC(s.w0, s.zeta, s.y0, s.v0, t);
  return { x: s.target + y, v };
}

/**
 * The two basis curves of §5.4 at time t, for the seed's params:
 *   hp = response to unit displacement (the static settle easing)
 *   hv = response to unit velocity     (the impulse response)
 * Any trajectory is `target + y0·hp + v0·hv`. The Phase-2 baker samples these
 * ONCE per preset so a handoff is a scalar-weighted combine of two stop-arrays.
 */
export function basis(s: Seed, t: number): { hp: number; hv: number } {
  return {
    hp: solveIC(s.w0, s.zeta, 1, 0, t).y,
    hv: solveIC(s.w0, s.zeta, 0, 1, t).y,
  };
}

// Upper-bound envelopes on |y(t)| and |v(t)| — analytic, used only by settleTime.
// Each is ≥ the true |value|, so a settle time derived from them is conservative
// (it will never sleep a spring EARLY, only ever a hair late).
function envelopeAt(s: Seed, t: number): { ex: number; ev: number } {
  const { w0, zeta, y0, v0 } = s;
  const sigma = zeta * w0;

  if (s.regime === "under") {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const A = y0;
    const B = (v0 + sigma * y0) / wd;
    const e = Math.exp(-sigma * t);
    // |Ac+Bs| ≤ hypot(A,B); velocity sinusoid amplitude = hypot(P,Q).
    const P = -sigma * A + wd * B;
    const Q = -sigma * B - wd * A;
    return { ex: Math.hypot(A, B) * e, ev: Math.hypot(P, Q) * e };
  }

  if (s.regime === "critical") {
    const C2 = v0 + w0 * y0;
    const e = Math.exp(-w0 * t);
    return {
      ex: (Math.abs(y0) + Math.abs(C2) * t) * e,
      ev: (Math.abs(v0) + w0 * Math.abs(C2) * t) * e,
    };
  }

  const beta = w0 * Math.sqrt(zeta * zeta - 1);
  const r1 = -sigma + beta;
  const r2 = -sigma - beta;
  const C1 = (v0 - r2 * y0) / (r1 - r2);
  const C2 = y0 - C1;
  const e1 = Math.exp(r1 * t);
  const e2 = Math.exp(r2 * t);
  return {
    ex: Math.abs(C1) * e1 + Math.abs(C2) * e2,
    ev: Math.abs(C1 * r1) * e1 + Math.abs(C2 * r2) * e2,
  };
}

/**
 * Time (seconds) at which BOTH |x − target| < restDist AND |v| < restVel, and
 * stay there — the dual rest test, used to pick a bake duration and to know when
 * to sleep. Returns a conservative upper bound (never early). Infinity for an
 * undamped (ζ = 0) spring, which never settles.
 *
 * Computed off the analytic envelope: bracket a time past settle by doubling,
 * then scan for the last envelope crossing. One-time, not per-frame, so a fine
 * scan is free and is robust to the non-monotone (critical) envelope.
 */
export function settleTime(s: Seed, restDist = 0.1, restVel = 2): number {
  const sigmaDom = s.zeta > 1 ? s.w0 * (s.zeta - Math.sqrt(s.zeta * s.zeta - 1)) : s.zeta * s.w0;
  if (!(sigmaDom > 0)) return Infinity; // undamped or zero-stiffness: never rests

  // Already at rest?
  const e0 = envelopeAt(s, 0);
  if (e0.ex <= restDist && e0.ev <= restVel) return 0;

  // Bracket: double until the envelope is under both thresholds.
  let T = Math.max(1e-3, 1 / sigmaDom);
  for (let i = 0; i < 256; i++) {
    const e = envelopeAt(s, T);
    if (e.ex <= restDist && e.ev <= restVel) break;
    T *= 2;
  }

  // Last time either envelope exceeds its threshold, on a fine grid.
  const N = 1024;
  let last = 0;
  for (let i = 0; i <= N; i++) {
    const t = (T * i) / N;
    const e = envelopeAt(s, t);
    if (e.ex > restDist || e.ev > restVel) last = t;
  }
  return last + T / N; // one grid step past the last violation
}
