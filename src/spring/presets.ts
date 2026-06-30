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

export const SPRING_PRESETS = {
  gentle: { bounce: 0.0, visualDuration: 0.5 },
  snappy: { bounce: 0.1, visualDuration: 0.35 },
  smooth: { bounce: 0.2, visualDuration: 0.5 },
  bouncy: { bounce: 0.5, visualDuration: 0.6 },
} satisfies Record<string, DesignerParams>;

export type SpringPresetName = keyof typeof SPRING_PRESETS;
