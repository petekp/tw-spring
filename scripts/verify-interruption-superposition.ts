// Proof that spring interruptibility precompiles to TWO basis curves.
//
// A linear spring is an LTI system, so its response to ANY interrupt state
// (x*, v*) toward ANY target is a linear combination of two fixed curves that
// depend only on the spring params (zeta, w0) -- not on target or interrupt state:
//
//   h_p(t) = e^{-z w0 t}[cos(wd t) + (z w0/wd) sin(wd t)]   unit displacement, v=0
//            (this is exactly the spring-easing curve we already bake)
//   h_v(t) = e^{-z w0 t} sin(wd t)/wd                        unit velocity, x=0  (impulse response)
//
//   x(t) = newTarget + (x* - newTarget)*h_p(t) + v*·h_v(t)
//
// Therefore: precompile two curves per spring preset; reconstruct every possible
// interruption (incl. interruptions of interruptions) by a scalar-weighted blend.
// The only runtime quantity is the live velocity coefficient v*.
//
// Run: node scripts/verify-interruption-superposition.mjs   (exits non-zero on failure)

const z = 0.35, w0 = 12;                       // underdamped spring
const wd = w0 * Math.sqrt(1 - z * z);

const hp = (t: number): number => Math.exp(-z * w0 * t) * (Math.cos(wd * t) + (z * w0 / wd) * Math.sin(wd * t));
const hv = (t: number): number => Math.exp(-z * w0 * t) * Math.sin(wd * t) / wd;

// Closed-form solution for arbitrary initial (y0, v0), measured relative to target.
const exactY = (t: number, y0: number, v0: number): number => {
  const A = y0, B = (v0 + z * w0 * y0) / wd;
  return Math.exp(-z * w0 * t) * (A * Math.cos(wd * t) + B * Math.sin(wd * t));
};
const exactV = (t: number, y0: number, v0: number): number => {
  const A = y0, B = (v0 + z * w0 * y0) / wd;
  const e = Math.exp(-z * w0 * t);
  return e * (-z * w0 * (A * Math.cos(wd * t) + B * Math.sin(wd * t))
            + (-A * wd * Math.sin(wd * t) + B * wd * Math.cos(wd * t)));
};
const fromBasis = (t: number, y0: number, v0: number): number => y0 * hp(t) + v0 * hv(t);   // the precompiled blend

let failed = false;
const assert = (cond: boolean, msg: string): void => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };

// 1) Superposition: blend of two basis curves == direct closed form, for any (y0,v0).
let maxErr = 0;
for (const [y0, v0] of [[37, -540], [-12, 880], [100, 0], [0, 1000], [-5.5, -33]])
  for (let t = 0; t <= 1.2; t += 0.01)
    maxErr = Math.max(maxErr, Math.abs(exactY(t, y0, v0) - fromBasis(t, y0, v0)));
assert(maxErr < 1e-10, `basis blend reconstructs closed form (max err ${maxErr.toExponential(2)})`);

// 2) Recursive composition: retarget twice mid-flight, reconstruct from the basis,
//    compare to a brute-force numerical integration through the same retargets.
const TA = 100, TB = 40, TC = 70, t1 = 0.18, t2 = 0.13;
const a1 = { x: TA + exactY(t1, 0 - TA, 0), v: exactV(t1, 0 - TA, 0) };          // interrupt 1
const b2 = { x: TB + exactY(t2, a1.x - TB, a1.v), v: exactV(t2, a1.x - TB, a1.v) }; // interrupt 2
const segC = (t: number): number => TC + fromBasis(t, b2.x - TC, b2.v);                          // final segment via basis

const integrate = (): [number, number][] => {
  let x = 0, v = 0, T = TA, seg = 0, clock = 0; const dt = 1e-5; const out: [number, number][] = [];
  for (let i = 0; i < 200000; i++) {
    if (seg === 0 && clock >= t1) { T = TB; seg = 1; clock = 0; }
    else if (seg === 1 && clock >= t2) { T = TC; seg = 2; clock = 0; }
    v += (-2 * z * w0 * v - w0 * w0 * (x - T)) * dt; x += v * dt; clock += dt;
    if (seg === 2) { out.push([clock, x]); if (clock >= 0.5) break; }
  }
  return out;
};
let segErr = 0;
for (const [t, x] of integrate()) segErr = Math.max(segErr, Math.abs(segC(t) - x));
assert(segErr < 0.05, `twice-retargeted: basis reconstruction matches numerical truth (max err ${segErr.toFixed(4)} px)`);

// 3) Velocity-carry is load-bearing: ignoring inherited velocity diverges visibly.
const naive = (t: number): number => TC + (b2.x - TC) * hp(t);   // drops v* -> "restart from rest"
const gap = Math.abs(segC(0.05) - naive(0.05));
assert(gap > 5, `dropping inherited velocity (${b2.v.toFixed(0)} px/s) causes a ${gap.toFixed(1)} px seam in 50 ms`);

process.exit(failed ? 1 : 0);
