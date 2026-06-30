// ============================================================================
// spring → linear()  (compat shim)
//
// This module USED to sample motion.dev's spring solver to produce the static
// CSS curve. As of Phase 2 the sampler is our own analytic baker (baker.js),
// driven by the closed-form solver (solver.js) — so the build-time curve and the
// live runtime now come from ONE source of truth and cannot diverge, and the
// shipped curve-generation path no longer depends on `motion`.
//
// The original API is preserved as a thin re-export so existing callers
// (spring-lab.js, trace-compile.mjs, gen-springs.mjs) keep working unchanged.
// ============================================================================
import { bakePreset, resolveSpringParams, type SpringParams } from "./baker.ts";

export { resolveSpringParams };

/**
 * @param {object} params - { bounce, visualDuration } or { stiffness, damping, mass }
 * @returns {{ easing: string, durationMs: number }}
 */
export function springToLinear(params: SpringParams): { easing: string; durationMs: number } {
  const { easing, durationMs } = bakePreset(params);
  return { easing, durationMs };
}
