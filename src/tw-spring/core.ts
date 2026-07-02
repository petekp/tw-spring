// ============================================================================
// @tw-spring/core  (v0)
//
// The isomorphic "brain" — the single source of truth a class resolves to.
// In the full design this package is shared by BOTH the vanilla runtime
// (reading getComputedStyle) and a React adapter (reading className), so a
// class means the exact same thing in either target and the vocabulary can't
// drift. For the POC only the getComputedStyle reader exists.
// ============================================================================

// ----- PRESETS registry -----------------------------------------------------
// Each preset is { initial, keyframes }:
//   - initial: the hidden start state. The Tailwind plugin's FOUC-guard CSS
//     MIRRORS these values statically (in v1, codegen'd from this object).
//   - keyframes: explicit from->to arrays handed to motion.dev's animate().
// We pass explicit two-value arrays rather than relying on motion reading the
// computed start, so a CSS transform matrix can never be mis-interpolated.
export interface Preset {
  initial: { opacity?: number; transform?: string };
  keyframes: { opacity?: number[]; transform?: string[] };
}

export const PRESETS: Record<string, Preset> = {
  fade: {
    initial: { opacity: 0 },
    keyframes: { opacity: [0, 1] },
  },
  "fade-up": {
    initial: { opacity: 0, transform: "translateY(16px)" },
    keyframes: { opacity: [0, 1], transform: ["translateY(16px)", "translateY(0px)"] },
  },
  "slide-up": {
    initial: { opacity: 0, transform: "translateY(28px)" },
    keyframes: { opacity: [0, 1], transform: ["translateY(28px)", "translateY(0px)"] },
  },
  scale: {
    initial: { opacity: 0, transform: "scale(0.94)" },
    keyframes: { opacity: [0, 1], transform: ["scale(0.94)", "scale(1)"] },
  },
};

// ----- Easing table ---------------------------------------------------------
// Custom property carries the token NAME; we resolve it to something motion.dev
// accepts (a cubic-bezier array, or a named easing). This avoids parsing a
// cubic-bezier() string out of CSS at runtime.
export type Easing = number[] | string;

export const EASES: Record<string, Easing> = {
  snappy: [0.2, 0, 0, 1],
  smooth: [0.4, 0, 0.2, 1],
  linear: "linear",
};

const DEFAULT_DURATION = 0.4; // seconds
const DEFAULT_EASE: number[] = [0.4, 0, 0.2, 1];

// Parse a CSS time token ("300ms" | "0.3s" | "") into seconds for motion.dev.
function parseSeconds(raw: string, fallback: number): number {
  const v = (raw || "").trim();
  if (!v) return fallback;
  if (v.endsWith("ms")) return parseFloat(v) / 1000;
  if (v.endsWith("s")) return parseFloat(v);
  const n = parseFloat(v);
  return Number.isNaN(n) ? fallback : n / 1000; // bare number = ms
}

// Strip the quotes Tailwind emits around string custom-property values.
function unquote(raw: string): string {
  return (raw || "").trim().replace(/^["']|["']$/g, "");
}

// ----- The reader: a DOM element -> a normalized SpringIntent ---------------
// This is the heart of the bridge. We read the resolved --tw-spring-* custom
// properties (NOT the class string) for all config. Reading only custom
// properties forces no layout/reflow.
export interface SpringIntent {
  presetName: string;
  preset: Preset | null;
  duration: number;
  delay: number;
  ease: Easing;
  trigger: string;
  gesture: string | null;
}

export function fromComputedStyle(el: Element): SpringIntent {
  const cs = getComputedStyle(el);
  const presetName = unquote(cs.getPropertyValue("--tw-spring-enter"));
  const preset = PRESETS[presetName] || null;

  const easeName = unquote(cs.getPropertyValue("--tw-spring-ease"));
  const ease = EASES[easeName] || DEFAULT_EASE;

  // Typed <time> props compute to "0ms" when unset (the @property initial-value),
  // so we treat a non-positive duration as "unset → use the default".
  const durRaw = parseSeconds(cs.getPropertyValue("--tw-spring-duration"), DEFAULT_DURATION);
  const duration = durRaw > 0 ? durRaw : DEFAULT_DURATION;

  return {
    presetName,
    preset,
    duration,
    delay: parseSeconds(cs.getPropertyValue("--tw-spring-delay"), 0), // 0 delay is valid
    ease,
    trigger: unquote(cs.getPropertyValue("--tw-spring-trigger")) || "mount",
    gesture: unquote(cs.getPropertyValue("--tw-spring-gesture")) || null,
  };
}

// Read a stagger interval (seconds) off a container, or null if it isn't a
// stagger root. Typed <time> props read "0ms" when unset, so 0 == not a root.
export function staggerSeconds(el: Element): number | null {
  const secs = parseSeconds(getComputedStyle(el).getPropertyValue("--tw-spring-stagger"), 0);
  return secs > 0 ? secs : null;
}

// ----- Layout / FLIP intent (Phase 2) ---------------------------------------
// The layout channel resolves like the enter channel: read the resolved
// --tw-spring-* props, never the class string. `layout` is the driver marker
// (only the base spring-layout utility sets it), `axes` selects the channel set,
// and `presence` flags a keyed enter/exit container.
export interface LayoutIntent {
  layout: string | null; // "flip" when spring-layout is present, else null
  axes: "position" | "height" | "size";
  presence: boolean;
}

export function layoutIntent(el: Element): LayoutIntent {
  const cs = getComputedStyle(el);
  const layout = unquote(cs.getPropertyValue("--tw-spring-layout")) || null;
  const axesRaw = unquote(cs.getPropertyValue("--tw-spring-layout-axes"));
  const axes = axesRaw === "height" || axesRaw === "size" ? axesRaw : "position";
  const presence = unquote(cs.getPropertyValue("--tw-spring-presence")) === "1";
  return { layout, axes, presence };
}
