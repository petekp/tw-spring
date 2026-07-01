// ============================================================================
// @tw-spring/baker  —  solver → CSS linear() / WAAPI keyframes
//
// Phase 2 of the "Continuum" plan: turn a closed-form spring (solver.js) into a
// STATIC artifact the compositor can replay without us — a CSS `linear()` timing
// function (for the 0 KB build-time tier) or the easing of a WAAPI animation (for
// the runtime handoff). Crucially this is the SAME sampler for both tiers, so the
// static curve and the live runtime are generated from one source of truth and
// cannot silently diverge (they were two codepaths when the build used motion's
// solver and the runtime used hand-written Euler).
//
// Two things make the output good:
//   1. ANALYTIC samples — we read evalAt(t) exactly, not a numerical integration,
//      so the baked curve is the true spring to floating point.
//   2. CURVATURE-ADAPTIVE stops — instead of N uniform points we keep only the
//      stops a piecewise-linear reading needs to stay within ε of the real curve
//      (Ramer–Douglas–Peucker on the value axis). A gentle exponential settle
//      bakes to a handful of stops; a bouncy spring spends its stops on the
//      overshoot where the curve actually bends. Each kept stop carries its input
//      position (`value input%`), which CSS linear() supports natively.
// ============================================================================
import { seed, evalAt, settleTime, type Seed } from "./solver.ts";

/** Physical params, fully resolved (mass present). */
export interface ResolvedPhys {
  stiffness: number;
  damping: number;
  mass: number;
}

/**
 * Loose spring-parameter bag accepted by the baker: either physical
 * { stiffness, damping, mass } or designer { bounce, visualDuration }. Kept
 * structurally permissive to match the runtime's duck-typing.
 */
export interface SpringParams {
  stiffness?: number;
  damping?: number;
  mass?: number;
  bounce?: number;
  visualDuration?: number;
}

export interface BakeOptions {
  /** settle threshold for |x−target| (seed units) */
  restDist?: number;
  /** settle threshold for |v| */
  restVel?: number;
  /** max linear() value error (default 0.0025) */
  eps?: number;
  /** dense sample count before simplification */
  maxSamples?: number;
}

export interface BakeResult {
  linear: string;
  durationMs: number;
  from: number;
  to: number;
  stops: number;
}

export interface PresetBakeOptions {
  restDist?: number;
  restVel?: number;
  eps?: number;
}

export interface PresetBakeResult {
  easing: string;
  durationMs: number;
  phys: ResolvedPhys;
  stops: number;
}

interface Pt {
  x: number;
  y: number;
}

const clamp = (min: number, max: number, v: number): number => Math.min(Math.max(v, min), max);
const round = (n: number, dp = 5): number => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

// Normalized settle thresholds for a 0→1 preset curve (travel = 1). Position is
// the last channel to settle for these springs, so restDist drives the duration;
// 0.5% of travel lands snappy at ~455ms (motion: 450) and keeps the rest within
// ~16%, all in the already-arrived tail. This is THE single documented duration
// definition the runtime mirrors (dual rest test), not motion's idiosyncratic one.
//
// NB: crispness on the landing page does NOT come from raising this — the demo
// grid plays each baked SHAPE over a duration it sets directly (see landing.ts),
// so tightening this threshold would only trade away baked-curve fidelity (the
// "faithful to a fraction of a percent" guarantee verify-baker.ts asserts) for a
// shorter tail nothing there actually reads.
const PRESET_REST_DIST = 0.005;
const PRESET_REST_VEL_FACTOR = 0.05; // × ω₀ (frequency-scaled velocity floor)

/**
 * Resolve motion's designer params { bounce, visualDuration } to the physical
 * { stiffness, damping, mass } the solver/runtime need. Pure arithmetic — this
 * reimplements motion's mapping (so presets keep their meaning) with NO motion
 * import. { stiffness, damping, mass } passes through untouched.
 */
export function resolveSpringParams(params: SpringParams): ResolvedPhys {
  if (params.stiffness != null) {
    return { stiffness: params.stiffness, damping: params.damping ?? 0, mass: params.mass ?? 1 };
  }
  const root = (2 * Math.PI) / ((params.visualDuration ?? 0) * 1.2);
  const stiffness = root * root;
  const damping = 2 * clamp(0.05, 1, 1 - (params.bounce || 0)) * Math.sqrt(stiffness);
  return { stiffness, damping, mass: 1 };
}

// Ramer–Douglas–Peucker keeping endpoints, error measured VERTICALLY (in the
// output/value axis) because that is exactly the error a linear() reader incurs:
// it interpolates output linearly between stops as input advances.
function rdp(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts.slice();
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  let idx = -1;
  let maxErr = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const t = dx === 0 ? 0 : (pts[i].x - a.x) / dx;
    const yOnLine = a.y + t * (b.y - a.y);
    const err = Math.abs(pts[i].y - yOnLine);
    if (err > maxErr) {
      maxErr = err;
      idx = i;
    }
  }
  if (maxErr > eps && idx > 0) {
    const left = rdp(pts.slice(0, idx + 1), eps);
    const right = rdp(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right); // drop the shared midpoint
  }
  return [a, b];
}

/**
 * Bake an arbitrary closed-form arc (a solver seed — which carries its own
 * initial position, velocity AND target) into a normalized CSS linear() easing
 * plus its duration. Output `o(p)` maps animation progress p∈[0,1] to fraction of
 * travel (from → target); o may exceed [0,1] for overshoot or velocity-carry,
 * which linear() permits. This is what the runtime handoff (Phase 3) bakes.
 */
export function bake(s: Seed, opts: BakeOptions = {}): BakeResult {
  const eps = opts.eps ?? 0.0025;
  const N = opts.maxSamples ?? 300;
  const restDist = opts.restDist ?? 0.1;
  const restVel = opts.restVel ?? 2;

  const durSec = settleTime(s, restDist, restVel);
  const from = evalAt(s, 0).x;
  const to = s.target;
  const span = to - from;

  // Degenerate arc (no travel): a trivial two-stop ramp.
  if (!Number.isFinite(durSec) || Math.abs(span) < 1e-9) {
    return { linear: "linear(0, 1)", durationMs: Number.isFinite(durSec) ? Math.round(durSec * 1000) : 0, from, to, stops: 2 };
  }

  const dense: Pt[] = [];
  for (let i = 0; i <= N; i++) {
    const p = i / N;
    dense.push({ x: p, y: (evalAt(s, p * durSec).x - from) / span });
  }
  dense[0].y = 0;
  dense[N].y = 1; // pin endpoints exactly

  const kept = rdp(dense, eps);
  const body = kept
    .map((pt, i) => {
      if (i === 0) return "0";
      if (i === kept.length - 1) return "1";
      return `${round(pt.y)} ${round(pt.x * 100, 2)}%`;
    })
    .join(",");

  return { linear: `linear(${body})`, durationMs: Math.round(durSec * 1000), from, to, stops: kept.length };
}

/**
 * Bake a PRESET (designer or physical params) into the normalized 0→1 settle
 * curve used by the static CSS tier. This is the build-time entry point.
 */
export function bakePreset(params: SpringParams, opts: PresetBakeOptions = {}): PresetBakeResult {
  const phys = resolveSpringParams(params);
  const w0 = Math.sqrt(phys.stiffness / phys.mass);
  const s = seed({ ...phys, from: 0, target: 1, velocity: 0 });
  const { linear, durationMs, stops } = bake(s, {
    restDist: opts.restDist ?? PRESET_REST_DIST,
    restVel: opts.restVel ?? PRESET_REST_VEL_FACTOR * w0,
    eps: opts.eps,
  });
  return { easing: linear, durationMs, phys, stops };
}
