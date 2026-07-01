// Canonical spring presets, in motion.dev's designer-friendly params.
// bounce ∈ [0,1] (0 = no overshoot, higher = bouncier);
// visualDuration = perceived time-to-target in seconds.
// Both the build-time linear() generator AND the live motion reference read
// from here, so the two are driven by identical physics.

/** Designer-facing spring parameters (motion.dev convention). */
export interface DesignerParams {
  /** bounce ∈ [0,1]: 0 = no overshoot, higher = bouncier */
  bounce: number;
  /** perceived time-to-target, in seconds */
  visualDuration: number;
}

// Following Apple's SwiftUI convention: `.smooth` has NO overshoot (bounce 0) —
// "smooth" names the absence of bounce, not a small amount of it. `gentle` keeps
// the slower no-bounce feel, distinguished from `smooth` by duration, not bounce.
export const SPRING_PRESETS = {
  gentle: { bounce: 0.0, visualDuration: 0.6 },
  smooth: { bounce: 0.0, visualDuration: 0.5 }, // = Apple .smooth (no overshoot, response ~0.5)
  snappy: { bounce: 0.1, visualDuration: 0.35 },
  bouncy: { bounce: 0.5, visualDuration: 0.6 },
} satisfies Record<string, DesignerParams>;

export type SpringPresetName = keyof typeof SPRING_PRESETS;
