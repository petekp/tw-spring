// Test for src/spring/baker.js — the solver → linear() sampler.
//
// Proves: (1) the baked piecewise-linear curve stays within ε of the exact
// analytic curve at dense check points; (2) endpoints are pinned; (3) the stops
// are curvature-adaptive (bouncy needs more than gentle, all fewer than the old
// uniform 71); (4) physical params are preserved exactly vs the old motion path;
// (5) a velocity-carrying handoff arc bakes and round-trips.
//
// Run: node scripts/verify-baker.mjs

import { seed, evalAt } from "../src/spring/solver.ts";
import { bake, bakePreset, resolveSpringParams } from "../src/spring/baker.ts";
import { SPRING_PRESETS } from "../src/spring/presets.ts";

let failed = false;
const assert = (cond: boolean, msg: string, detail: string = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

type LinearStop = { y: number; x: number | null };

// Parse a CSS linear() string into stops with explicit input positions, matching
// how a browser reads it: bare entries are spread uniformly across the gaps
// between positioned entries; endpoints default to 0% and 100%.
function parseLinear(str: string): LinearStop[] {
  const items = str.replace(/^linear\(|\)$/g, "").split(",").map((s) => s.trim());
  const out: LinearStop[] = items.map((it) => {
    const [val, pct] = it.split(/\s+/);
    return { y: parseFloat(val), x: pct != null ? parseFloat(pct) / 100 : null };
  });
  out[0].x ??= 0;
  out[out.length - 1].x ??= 1;
  // fill any null inputs uniformly between known anchors
  let i = 0;
  while (i < out.length) {
    if (out[i].x != null) { i++; continue; }
    let j = i;
    while (j < out.length && out[j].x == null) j++;
    const lo = out[i - 1].x!, hi = out[j].x!, n = j - (i - 1);
    for (let k = i; k < j; k++) out[k].x = lo + ((k - (i - 1)) / n) * (hi - lo);
    i = j;
  }
  return out;
}
// Sample the piecewise-linear easing at input p.
function evalLinear(stops: LinearStop[], p: number): number {
  if (p <= stops[0].x!) return stops[0].y;
  for (let i = 1; i < stops.length; i++) {
    if (p <= stops[i].x!) {
      const t = (p - stops[i - 1].x!) / (stops[i].x! - stops[i - 1].x! || 1);
      return stops[i - 1].y + t * (stops[i].y - stops[i - 1].y);
    }
  }
  return stops[stops.length - 1].y;
}

// --- 1) Baked curve approximates the exact analytic curve within ε ----------
for (const [name, params] of Object.entries(SPRING_PRESETS)) {
  const { easing, phys, durationMs } = bakePreset(params);
  const stops = parseLinear(easing);
  const s = seed({ ...phys, from: 0, target: 1, velocity: 0 });
  const durSec = durationMs / 1000;
  let maxErr = 0;
  for (let p = 0; p <= 1; p += 0.001) maxErr = Math.max(maxErr, Math.abs(evalLinear(stops, p) - evalAt(s, p * durSec).x));
  assert(maxErr < 0.004, `baked linear() ≈ analytic curve: ${name}`, `max err ${maxErr.toFixed(5)}, ${stops.length} stops, ${durationMs}ms`);
}

// --- 2) Endpoints pinned ----------------------------------------------------
for (const [name, params] of Object.entries(SPRING_PRESETS)) {
  const stops = parseLinear(bakePreset(params).easing);
  assert(stops[0].y === 0 && Math.abs(stops[stops.length - 1].y - 1) < 1e-9, `endpoints pinned 0→1: ${name}`);
}

// --- 3) Curvature-adaptive: bouncier ⇒ more stops, all under the old 71 -----
{
  const counts = Object.fromEntries(Object.entries(SPRING_PRESETS).map(([n, p]) => [n, parseLinear(bakePreset(p).easing).length]));
  console.log("    stop counts:", counts);
  assert(Object.values(counts).every((c) => c < 71), "all presets use fewer stops than the old uniform 71");
  assert(counts.bouncy > counts.gentle, "bouncy (oscillatory) keeps more stops than gentle (smooth settle)", `${counts.bouncy} > ${counts.gentle}`);
}

// --- 4) Physical params identical to the old motion-derived mapping ---------
// (resolveSpringParams is the same formula, just with no motion import.)
{
  const g = resolveSpringParams({ bounce: 0.0, visualDuration: 0.5 });
  assert(Math.abs(g.stiffness - 109.662) < 0.01 && Math.abs(g.damping - 20.944) < 0.01, "gentle phys params match prior pipeline", `k=${g.stiffness.toFixed(3)} c=${g.damping.toFixed(3)}`);
  const b = resolveSpringParams({ bounce: 0.5, visualDuration: 0.6 });
  assert(Math.abs(b.stiffness - 76.154) < 0.01 && Math.abs(b.damping - 8.727) < 0.01, "bouncy phys params match prior pipeline", `k=${b.stiffness.toFixed(3)} c=${b.damping.toFixed(3)}`);
}

// --- 5) A velocity-carrying handoff arc bakes and round-trips ---------------
// Seed an interrupted arc (moving fast toward a new target); the baked easing,
// de-normalized back to pixels, must track the analytic trajectory.
{
  const s = seed({ stiffness: 170, damping: 14, mass: 1, from: 120, target: 40, velocity: -600 });
  const { linear, durationMs, from, to } = bake(s, { restDist: 0.1, restVel: 2 });
  const stops = parseLinear(linear);
  const durSec = durationMs / 1000;
  let maxErr = 0;
  for (let p = 0; p <= 1; p += 0.001) {
    const px = from + evalLinear(stops, p) * (to - from); // de-normalize
    maxErr = Math.max(maxErr, Math.abs(px - evalAt(s, p * durSec).x));
  }
  // Inherited velocity makes the arc leave the simple [from,to] interval (here it
  // carries past the target ⇒ o>1); pure h_p never would. linear() must allow it.
  const excursion = stops.some((st) => st.y > 1.001 || st.y < -0.001);
  assert(maxErr < 0.6, "handoff arc bakes within sub-pixel of the analytic trajectory", `max err ${maxErr.toFixed(3)}px, ${stops.length} stops`);
  assert(excursion, "handoff easing captures the velocity-driven excursion (o leaves [0,1])", `peak ${Math.max(...stops.map((s) => s.y)).toFixed(3)}`);
}

console.log(failed ? "\n✗ baker verification FAILED" : "\n✓ baker verification passed");
process.exit(failed ? 1 : 0);
