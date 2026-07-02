// ============================================================================
// @tw-spring/runtime  (v0)
//
// The RUNTIME half of the bridge. It is the only place motion.dev is called.
// Flow (FEASIBILITY.md §6):
//   1. Announce readiness (cancels the inline-<head> watchdog).
//   2. ONE querySelectorAll scan to DISCOVER elements (class substring).
//   3. For each, READ intent from custom properties via core.fromComputedStyle.
//   4. PIN the hidden initial state inline so it survives disarming + so
//      in-view elements stay hidden until triggered.
//   5. DISARM the document (remove the global guard); tracked elements keep
//      their inline hidden state, everything else is revealed.
//   6. DRIVE: mount enters now; in-view enters via inView(); stagger groups;
//      press gestures via press().
//
// Why scan-once instead of an animationstart probe: the probe doesn't compose
// across utilities, misses gesture/layout-only nodes, and is wiped by a
// standard prefers-reduced-motion reset. A scan sees everything, once.
// ============================================================================

import { animate, inView, press, stagger } from "motion";
import { fromComputedStyle, layoutIntent, staggerSeconds, type Preset, type SpringIntent } from "./core.ts";
import { bindFlip } from "../spring/flip.ts";

// `Preset` and `SpringIntent` are defined in ./core.ts (the isomorphic brain)
// and imported above, so the vanilla runtime and the React adapter resolve a
// class to the exact same shape — the vocabulary cannot drift.

const ENTER_SELECTOR = '[class*="spring-enter-"]';
const LAYOUT_SELECTOR = '[class*="spring-layout"]';
const tracked = new WeakSet(); // de-dupe across the initial scan + future inserts
const layoutTracked = new WeakSet(); // de-dupe layout binds (a re-scan must not double-bind)

function prefersReducedMotion(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

// Apply a preset's initial style object directly to el.style (inline).
function pinInitial(el: HTMLElement, preset: Preset | null): void {
  if (!preset) return;
  for (const [prop, value] of Object.entries(preset.initial)) {
    // initial.opacity is a number (e.g. 0); setProperty wants a string, so
    // stringify explicitly (matches the browser's implicit coercion before).
    el.style.setProperty(camelToKebab(prop), String(value));
  }
}

function camelToKebab(s: string): string {
  return s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

// Play a single element's enter. Returns the motion AnimationPlaybackControls.
function playEnter(el: HTMLElement, intent: SpringIntent): ReturnType<typeof animate> {
  const controls = animate(el, intent.preset!.keyframes as any, {
    duration: intent.duration,
    delay: intent.delay,
    ease: intent.ease,
  } as any);
  // Escape hatch: live controls for anyone who needs to drop below the classes.
  (el as any).__twSpring = controls;
  return controls;
}

// Reveal an element with no animation (reduced motion / no preset).
function revealInstant(el: HTMLElement): void {
  el.style.opacity = "1";
  el.style.transform = "none";
}

// Layout auto-driver (Phase 2): bind every spring-layout element to a PASSIVE
// FLIP controller and start observing. Height mode springs the element's own
// height when its content changes; position-only mode is bound-and-ready (the
// reorder trigger arrives in Phase 3). The live controller is exposed on
// el.__twSpringLayout as the escape hatch — drop below the classes to call
// animate()/cancel()/dispose() directly. reduced-motion is handled INSIDE the
// controller (observe() jumps instead of arcing), so no branch is needed here.
function initLayout(root: ParentNode): number {
  let n = 0;
  for (const el of root.querySelectorAll<HTMLElement>(LAYOUT_SELECTOR)) {
    if (layoutTracked.has(el)) continue;
    const intent = layoutIntent(el);
    if (intent.layout !== "flip") continue; // a spring-layout-* utility without the base marker
    layoutTracked.add(el);
    const controller = bindFlip(el, { axes: intent.axes });
    controller.observe();
    (el as any).__twSpringLayout = controller;
    n++;
  }
  return n;
}

export function initTwSpring(root: ParentNode = document): { count: number; layoutCount: number } {
  // (1) Tell the watchdog the runtime is alive.
  (window as any).__twSpringReady = true;

  const reduce = prefersReducedMotion();

  // (2) Discover.
  const elements = Array.from(root.querySelectorAll<HTMLElement>(ENTER_SELECTOR));

  // Collect enough to drive everything, but PIN hidden state before we disarm.
  const plan: { el: HTMLElement; intent: SpringIntent }[] = [];
  for (const el of elements) {
    if (tracked.has(el)) continue;
    tracked.add(el);

    const intent: SpringIntent = fromComputedStyle(el);
    if (!intent.preset) continue; // unknown preset → leave visible

    if (reduce) {
      revealInstant(el);
      continue;
    }

    // (4) Pin the hidden initial state inline so it survives disarming and
    // (for in-view) persists until the element is scrolled into view.
    pinInitial(el, intent.preset);
    plan.push({ el, intent });
  }

  // (3 cont.) Stagger roots: read the interval off the container and let it
  // override the per-child delay so children cascade. A stagger container is
  // discovered via its --tw-spring-stagger custom property.
  const staggerGroups: { container: Element; interval: number; children: { el: HTMLElement; intent: SpringIntent }[] }[] = [];
  for (const container of root.querySelectorAll('[class*="spring-stagger-"]')) {
    const interval = staggerSeconds(container);
    if (interval == null) continue;
    const children = plan.filter((p) => container.contains(p.el) && p.el !== container);
    if (children.length) staggerGroups.push({ container, interval, children });
  }
  const staggeredEls = new Set(staggerGroups.flatMap((g) => g.children.map((c) => c.el)));

  // (5) Disarm — tracked elements keep their inline hidden state; anything the
  // scan didn't claim is now fully visible.
  document.documentElement.removeAttribute("data-tw-spring");

  // (6) Drive.
  for (const { el, intent } of plan) {
    if (staggeredEls.has(el)) continue; // handled as part of a stagger group

    if (intent.trigger === "in-view") {
      // Stay hidden (already pinned) until it crosses into view, then play once.
      inView(el, () => {
        playEnter(el, intent);
        return () => {}; // run once; don't re-hide on leave
      }, { amount: 0.2 });
    } else {
      playEnter(el, intent); // mount: play immediately
    }
  }

  // Stagger groups: if the container is an in-view trigger, wait for it; else play now.
  for (const group of staggerGroups) {
    const containerIntent: SpringIntent = fromComputedStyle(group.container);
    const run = () => {
      const els = group.children.map((c) => c.el);
      const first = group.children[0].intent;
      animate(els, first.preset!.keyframes as any, {
        duration: first.duration,
        delay: stagger(group.interval),
        ease: first.ease,
      } as any);
    };
    if (containerIntent.trigger === "in-view") {
      inView(group.container, () => {
        run();
        return () => {};
      }, { amount: 0.2 });
    } else {
      run();
    }
  }

  // Gestures: press springs. Discovered via --tw-spring-gesture.
  for (const el of root.querySelectorAll('[class*="spring-press"]')) {
    press(el, (element) => {
      animate(element, { scale: 0.92 }, { type: "spring", stiffness: 500, damping: 25 });
      return () =>
        animate(element, { scale: 1 }, { type: "spring", stiffness: 400, damping: 12 });
    });
  }

  // (7) Layout auto-driver — passive FLIP on every spring-layout element.
  const layoutCount = initLayout(root);

  return { count: plan.length, layoutCount };
}

// Dev/testing helper: re-run every enter from its initial state, no reload.
// (Replays fire simultaneously — reload the page to see true stagger timing.)
export function replay(root: ParentNode = document): number {
  let n = 0;
  for (const el of root.querySelectorAll<HTMLElement>(ENTER_SELECTOR)) {
    const intent: SpringIntent = fromComputedStyle(el);
    if (!intent.preset) continue;
    pinInitial(el, intent.preset);
    void el.offsetWidth; // force the reset to take before re-animating
    playEnter(el, intent);
    n++;
  }
  return n;
}
