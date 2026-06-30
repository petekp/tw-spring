# tw-spring: Feasibility & Design Exploration

*A Tailwind-class interface to motion.dev — definitive architecture document*

---

## 1. Executive Summary & Headline Verdict

**`tw-spring` is feasible and worth building — but only if you are honest about the two halves of motion.dev that behave completely differently, and you stop trying to make one mechanism serve both.**

motion.dev is really two libraries wearing one name:

1. **An imperative animation engine** (`animate`, `spring`, `inView`, `stagger`, `hover`, `press`, `frame`, `motionValue`) that is fully framework-agnostic, runs on any DOM node, and bypasses React entirely. *Everything here is reachable from a class-based vocabulary on static/SSR HTML.*
2. **A reconciliation-coupled declarative layer** (`AnimatePresence` exit-from-DOM, `layout`/`layoutId` FLIP, `LayoutGroup`, `Reorder`, drag) that fundamentally needs to know *"this node is leaving the element tree"* or *"this node mounted as that one unmounted"* — facts that only React's render/commit cycle produces. *None of this is cleanly reachable from a passive DOM scan.*

The entire design problem is that **Tailwind is build-time static CSS and motion.dev is a runtime JS engine that measures the DOM.** A class can only ever *declare intent*; it can never *execute physics* or *defer an unmount*. So the product is not "motion.dev as classes." It is **a vocabulary (Tailwind plugin) + a runtime that interprets that vocabulary**, with the runtime's ceiling set by what platform primitives the host environment exposes.

**Who it's for, in priority order:**
- **SSR/MPA developers (Astro, Rails, Laravel, htmx, plain HTML)** — the genuinely underserved audience. No existing class library gives them real springs, gesture physics, in-view stagger, or same-parent FLIP. This is the defensible whitespace.
- **React developers who want className-authored motion** — well-served *if* we delegate to motion.dev's own React layer rather than reimplementing it. The value here is ergonomic, not capability-expanding.
- **Teams that want tasteful default motion with zero JS** — served by a CSS-first tier (`linear()` springs, `@starting-style`, view transitions, scroll timelines) that ships no runtime at all.

**Verdict: build it, as three thin layers over one shared vocabulary, and market it to its real ceiling — not as a universal "motion.dev in classes" unlock.** The single most important engineering discipline is refusing to fake the three platform walls (true exit-from-DOM, shared-element `layoutId`, interruptible cross-container layout). The proposals that fake them produce demos that work and edges that bleed.

---

## 2. The Core Tension: Static CSS vs. a Runtime That Measures the DOM

Tailwind v4, after compilation, **is not on the page.** Every `@utility`, `@theme`, `@custom-variant`, and `--value()` resolves to plain CSS text at build time. A class can therefore only ever do one of three things:

1. Set CSS properties / custom properties.
2. Declare `@keyframes`/transitions the *browser* runs.
3. Define selectors that react to attributes/state the browser already knows (`data-[state=open]`, `:hover`, `:popover-open`).

It **cannot** compute spring physics, measure layout (`getBoundingClientRect`), sequence based on sibling count, gesture-track, hold state, or defer a DOM removal.

motion.dev is the opposite: a runtime that reads the DOM, integrates physics functions over time, batches reads/writes through a `frame` scheduler, and writes inline styles every frame.

**The bridge** is therefore a *handoff of intent across the build-time/runtime boundary.* The research establishes exactly three channels for that handoff, in increasing robustness:

| Channel | How class→runtime works | Verdict |
|---|---|---|
| **Class-string parsing** | runtime does `querySelectorAll('[class*="motion-"]')` and re-parses Tailwind's token grammar | Brittle, untyped, cascade-blind. Avoid as the *contract* (fine as a *discovery* selector). |
| **`data-*` attributes** | runtime writes them; CSS variants react (the Radix pattern). A class **cannot set an attribute.** | Runtime→CSS direction only. Use for live, MutationObserver-observable reconfig. |
| **CSS custom properties** (`--tw-spring-*`) read via `getComputedStyle` | a `@utility` plants a typed `--tw-spring-duration: 250ms`; runtime reads it **once at setup** | **The clean contract.** Typed, cascade-aware (dark mode, responsive, media queries free), and reading *only* a custom property forces no reflow. |

**Where the bridge is leaky — five precise points:**

1. **CSS can hide statically but presets are dynamic.** A FOUC guard like `html[data-tw-spring] [class*="motion-enter-"] { opacity:0 }` can only hide *opacity*. A `slide-up` preset needs an initial `translateY(16px)` too. The browser paints before any runtime can set that transform, so on a passive-scanner path the slide silently collapses to a fade unless the plugin **statically mirrors each preset's initial state in generated CSS** (this is the central abstraction leak the agnostic-runtime critique correctly flagged).

2. **You cannot `querySelector` by custom-property value.** CSS custom props are invisible to selectors and to MutationObserver. So *discovery* must ride on the class string or on `data-*`, while *config* rides on the custom property — two channels, by necessity.

3. **Custom properties inherit by default.** Without `@property { inherits: false }` registration (which Tailwind core does for every `--tw-*`), a parent's `--tw-spring-duration` pollutes every descendant's read.

4. **Detached nodes lose the cascade.** Once a node leaves the DOM, `getComputedStyle` no longer resolves its inherited values. Any config needed for an **exit** animation must be cached *while the node is still connected.*

5. **Removal cannot be intercepted.** This is the platform-level wall, not a Tailwind quirk: `MutationObserver` fires *after* detachment, in a microtask, holding only weak references. Observing a node neither prevents nor vetoes its removal.

---

## 3. Capability Matrix

For each motion.dev feature: reachable via a class vocabulary? pure-CSS or needs the JS runtime? framework-agnostic or React-only?

| Feature | Reachable via classes? | Pure-CSS possible? | Needs JS runtime? | Framework-agnostic? | Notes |
|---|---|---|---|---|---|
| **Enter / appear** | ✅ Yes | ✅ `@starting-style` + `allow-discrete` (Baseline) | Only for springs/stagger/interruption | ✅ Yes | CSS path loses dynamic per-preset initial transform unless statically mirrored. |
| **Exit (node stays mounted)** — display toggle, popover, `<dialog>` | ✅ Yes | ✅ Yes (Baseline; top-layer `::backdrop` exit needs `overlay` = Chromium-only) | No | ✅ Yes | The "don't unmount, toggle a state attribute" path. **Strongly preferred.** |
| **Exit (true unmount from DOM)** | ⚠️ Partial | ❌ No | ✅ **Mandatory** | ⚠️ Approximation in vanilla; real in React | Vanilla = AutoAnimate "re-insert the corpse" trick (siblings reflow immediately). React = `AnimatePresence` (genuine). |
| **Springs (one-shot, visual)** | ✅ Yes | ✅ `linear()` baked stops (Baseline) | For velocity/interruption only | ✅ Yes | CSS spring "hits a wall" on interrupt — no inertia. |
| **Springs (interruptible / velocity-aware)** | ✅ Yes | ❌ No | ✅ Yes | ✅ Yes | Vanilla `animate(el,{...},{type:spring})` carries velocity. |
| **Layout / FLIP (same parent, reorder/resize)** | ✅ Yes | ⚠️ View Transitions (snapshot, non-interruptible) or `interpolate-size` (Chromium, height-auto only) | ✅ For interruptible general FLIP | ⚠️ Vanilla via cached-rect FLIP; cleanest in React | Needs a continuously-cached "First" rect since a passive scanner sees mutations only *after* reflow. |
| **Layout (cross-container / interruptible)** | ❌ Effectively no in vanilla | ❌ No | ✅ Yes | React-only (real `layout` engine) | Vanilla cannot distinguish a cross-parent *move* from remove+add → animates as exit+enter. |
| **Shared-element / `layoutId`** | ⚠️ Partial | ⚠️ `view-transition-name` (discrete, one-shot, single-flight) | ✅ For interruptible/multi | ⚠️ React real; vanilla only via intercepted nav swap (`startViewTransition`) | A passive scanner cannot coordinate mount-of-one with unmount-of-another. |
| **Gestures — hover / press / focus** | ✅ Yes | ✅ Trivial states via `:hover`/`:active` | ✅ For spring-backed states | ✅ Yes | Vanilla `hover()`/`press()`; `press` is keyboard-accessible automatically. |
| **Gesture — drag + inertia** | ⚠️ React-only as a primitive | ❌ No | ✅ Yes | ❌ **No vanilla `drag()` exists** | Must be hand-rolled (pointer events + `inertia`) for non-React. Do not advertise it as "imported from motion." |
| **Scroll-linked (progress, parallax, reveal visual)** | ✅ Yes | ✅ `animation-timeline: scroll()/view()` (NOT Baseline — no stable Firefox) | For Firefox guarantee / callbacks | ✅ Yes | `@supports` guard mandatory; degrade to content-visible. |
| **Scroll milestone callbacks / logic** | ⚠️ Limited | ❌ No | ✅ Yes | ✅ Yes | `inView()`/`scroll()` callbacks. |
| **Stagger (one-shot enter/exit)** | ✅ Yes | ❌ (CSS has no stagger primitive) | ✅ Yes | ✅ Yes | Vanilla `stagger()`; React via `staggerChildren` variant propagation. |
| **Variants / label propagation (`animate={state}`)** | ❌ No | ❌ No | ✅ Yes | React-only (MotionContext) | Static class can't express a runtime state machine. |
| **Timelines / sequences / scroll-scrubbing** | ❌ No | ❌ No | ✅ Yes | ✅ Yes (vanilla API) but not class-expressible | Escape hatch to raw motion.dev. |

**The headline reading:** classes can fully reach the *imperative* engine (springs, gestures, scroll, in-view, stagger, same-parent FLIP, enter, mounted-node exit) on **any** framework. Classes **cannot** reach the *declarative/lifecycle* engine (true-unmount exit, shared-element, cross-container layout, variant state machines) without owning reconciliation — which means React, or a deliberate scanner approximation with documented seams.

---

## 4. Recommended Architecture

**Synthesize a three-layer design: a CSS-first Tailwind v4 plugin that owns the vocabulary *and* zero-JS defaults, a small vanilla runtime over motion.dev core for framework-agnostic reach, and an optional React adapter that delegates to motion.dev's own React layer for the reconciliation-coupled features.**

This is **`agnostic-runtime` corrected by its own critique, with `css-maximal`'s CSS tier promoted to the default and `react-native`'s delegation model adopted wholesale for the React adapter.** Let me argue it against the alternatives rather than assert it.

### Why not `react-native` alone (the highest-scoring single proposal, 8.5)
It is the strongest *if you only care about React.* By wrapping `motion.*` and parsing className into genuine props, it delegates every hard reconciliation-coupled feature to the library that legitimately owns reconciliation — no faking, hydration-safe by construction. **But it is React-only by design, which abandons the actual whitespace** (SSR/MPA developers have no class-based way to get real springs today). It also oversells: a static className can never express `animate={dynamicState}`, scroll-linked transforms, or timelines, so it unlocks only motion's *declarative subset*. We **adopt it verbatim as our React adapter** — it is the correct answer for that layer — but it cannot be the whole product.

### Why not `css-maximal` alone (most platform-honest, but leaky thesis)
Its CSS tier is genuinely excellent and shippable: `linear()` springs, `@starting-style` enter/exit, `view-transition-name`, scroll timelines — mostly zero-runtime, hydration-safe, Baseline. **We promote this tier to be our default.** But as a *class interface to motion.dev* its thesis inverts at the interesting boundary: every feature that distinguishes motion.dev from CSS (velocity springs, interruptible FLIP, VT triggering, true exit) is reached by **hand-writing imperative JS plus an author-supplied `data-motion` attribute**, not by classes. It also factually overstates drag (no vanilla `drag()` to import) and risks three parallel spring implementations drifting apart. So: **steal the CSS tier as the default; do not accept "drop to hand-written JS" as the answer for the powerful half.**

### Why the corrected `agnostic-runtime` is the spine
It is the only proposal that targets the real audience *and* refuses to fake the three walls. Its critique did not invalidate the thesis — it rejected the *discovery-and-initial-state mechanism*. We adopt the fixes the critique prescribed:

- **Replace the `animationstart` probe with a one-time `querySelectorAll('[class*="motion-"]')` scan at `init()`** for all SSR/initial content (the probe doesn't compose across utilities, misses gesture/layout-only SSR nodes, collides with author animations, and is nuked by a standard `prefers-reduced-motion` reset). Reserve MutationObserver `childList` for *dynamically inserted* nodes (htmx/Turbo swaps) and *removals* (exit).
- **Statically mirror each preset's `initial` state in generated CSS**, keyed on the substring class (`[class*="motion-enter-slide-up"] { opacity:0; translate:0 16px }`), emitted by the plugin from the **same shared registry** the runtime uses, kept in lockstep by codegen + snapshot tests. This closes the central abstraction leak.
- **Register every `--tw-spring-*` via `@property` with explicit `inherits` flags** (`false` for duration/ease/enter/exit/spring/delay; `true` only for `stagger`, which intentionally inherits).
- **Gate the hidden initial state on a flag the runtime sets *after* successful init, with a watchdog timeout** that clears it if init never completes — so a 404'd bundle degrades to a flash, not permanent invisibility.

### The shared core (the thing that makes three layers one product)
One package — `@tw-spring/core` — owns the `PRESETS` registry (each preset as `{ initial, animate, exit }`), the spring/ease tables, and **two readers that produce the identical `SpringIntent`**: `fromComputedStyle(el)` for the scanner and `fromClassName(str)` for React. A class means the same thing in both targets; vocabulary cannot drift. A cross-target snapshot suite renders the same class set in both layers and diffs emitted transitions on every CI run (this is the mitigation for the genuine two-driver divergence risk, especially motion.dev's documented spring defaults differing from legacy Framer Motion).

### Package layout
- **`@tw-spring/plugin`** — Tailwind v4, CSS-first, zero runtime. `@theme` tokens + `linear()` spring easings; functional `@utility motion-*` rules that emit typed `--tw-spring-*` props **and** the statically-mirrored preset initial states; `@property` registrations; `@custom-variant` state hooks; the CSS-first default tier.
- **`@tw-spring/core`** — isomorphic shared brain (above).
- **`@tw-spring/runtime`** — `initTwSpring(root)`, built on `motion` hybrid (`animate`/`spring`/`inView`/`stagger`/`hover`/`press`/`frame`). One-time scan + scoped MutationObserver + IntersectionObserver + ResizeObserver; WeakMap state; all reads/writes batched through `frame.read`/`frame.render`.
- **`@tw-spring/react`** — the `react-native` proposal: `<m.div className="...">` parses its own className (pure, deterministic, hydration-safe) into real `motion.*` props; re-exports `AnimatePresence`/`LayoutGroup`; the scanner hard-skips any subtree under a `data-tw-spring-react` boundary so the two never fight.

**Default-to-CSS, escalate-to-JS, delegate-in-React.** That is the whole philosophy.

---

## 5. Proposed Class DSL

Concrete vocabulary. Tokens resolve through `@theme` and plant `--tw-spring-*` custom properties; the runtime (or React adapter) interprets them.

### Simple enter
```html
<div class="motion-enter-fade-up motion-duration-300 motion-ease-snappy">…</div>
```

### Exit
```html
<!-- intent cached at discovery so a detached node can still read it -->
<div class="motion-enter-scale motion-exit-fade motion-duration-200">…</div>
```

### Spring config (designer-friendly bounce/visualDuration OR raw physics)
```html
<!-- preset: bounce + visualDuration -->
<button class="motion-press motion-spring-bouncy">Save</button>

<!-- arbitrary physics via bracket values -->
<div class="motion-enter-pop motion-spring-[stiffness:400,damping:30]">…</div>
```
`motion-spring-bouncy` plants `--tw-spring-spring: 0.6` (a `bounce` value) **and** sets the matching `linear()` CSS easing var, so the pure-CSS fallback and the JS spring derive from one canonical spec.

### Layout animation (same-parent FLIP)
```html
<ul class="motion-layout motion-spring-gentle">
  <li>…</li>  <!-- reorder/resize animates via cached-rect FLIP -->
</ul>
```

### Shared-element transition
```html
<!-- React: genuine layoutId. Vanilla: only when a nav swap is intercepted. -->
<img class="motion-layout-id-[hero] motion-duration-400" />
```

### Stagger
```html
<ul class="motion-stagger-50 motion-stagger-from-center">
  <li class="motion-enter-fade-up">…</li>
</ul>
```

### Scroll reveal
```html
<!-- CSS-native via animation-timeline; runtime upgrades on Firefox -->
<section class="motion-view-reveal motion-inview-once" data-motion>…</section>
```

### Hover / press gesture
```html
<button class="motion-hover-grow motion-press-shrink motion-spring-snappy">…</button>
```

### THE SAME ENTER+EXIT, both targets — so the capability difference is visible

**(a) Vanilla / SSR HTML** — exit is the AutoAnimate "re-insert the corpse" approximation:
```html
<!-- The runtime scans this at init(). On enter: animate from the
     statically-mirrored initial state. On removal (MutationObserver):
     re-insert the detached node, pin position:absolute at its frozen
     last rect, run the exit preset, then really remove on finish.
     LIMIT: siblings reflow into the gap immediately. -->
<ul id="list">
  <li class="motion-enter-fade-up motion-exit-fade motion-duration-200">Item</li>
</ul>
<script type="module">
  import { initTwSpring } from "@tw-spring/runtime";
  initTwSpring(document.getElementById("list"));
</script>
```

**(b) React** — exit is *genuine* deferred-unmount via `AnimatePresence`:
```jsx
import { m, AnimatePresence } from "@tw-spring/react";

<AnimatePresence mode="popLayout">
  {items.map((i) => (
    <m.li
      key={i.id}                                  // stable key required
      className="motion-enter-fade-up motion-exit-fade motion-duration-200"
    />
  ))}
</AnimatePresence>
```
The difference is the whole point: in (a) the node is already gone before we hear about it, so we re-insert a corpse and accept immediate sibling reflow; in (b) React keeps the node mounted, runs the exit, then calls `safeToRemove` — siblings hold their layout (with `popLayout`) and cross-parent moves are coherent.

---

## 6. How the Bridge Works Mechanically

### Channel choice: custom properties for config, class string for discovery, `data-*` for live state
- **Config** → `--tw-spring-*` read once at setup via `getComputedStyle` (typed, cascade-aware, no reflow for pure custom-prop reads).
- **Discovery** → `querySelectorAll('[class*="motion-"]')` once at init (you cannot select on a custom-property value).
- **Live reconfiguration / runtime-owned reactive state** → `data-*` attributes, observable via `MutationObserver({ attributeFilter })` (custom-prop reads are *not* observable).

### The plugin side (build-time)
```css
@theme {
  --motion-duration-fast: 150ms; --motion-duration: 300ms;
  --motion-ease-snappy: cubic-bezier(.2,0,0,1);
  --motion-spring-bouncy: 0.6;            /* a bounce value */
  --ease-spring-bouncy: linear(0, .06, .3, .63, .9, 1.08, 1.12, 1.06, .98, 1);
}

/* typed intent the runtime reads */
@utility motion-enter-* { --tw-spring-enter: --value([*],"fade","slide-up","scale","blur"); }
@utility motion-duration-* {
  --tw-spring-duration: --value(--motion-duration-*,[duration]);
  --tw-spring-duration: calc(--value(integer) * 1ms);
}

/* CODEGEN'd from the shared PRESETS registry — closes the FOUC leak */
[class*="motion-enter-slide-up"] { opacity: 0; translate: 0 16px; }
[class*="motion-enter-scale"]    { opacity: 0; scale: .95; }

/* @property registration stops inheritance pollution */
@property --tw-spring-enter    { syntax: "*"; inherits: false; }
@property --tw-spring-duration { syntax: "*"; inherits: false; }
@property --tw-spring-stagger  { syntax: "*"; inherits: true;  }  /* intentional */
```

### The vanilla runtime: scan → enter → MutationObserver → exit/FLIP loop
1. **Init.** `initTwSpring(root)` sets a hidden-state flag, registers `matchMedia('(prefers-reduced-motion: reduce)')`, and does **one** `querySelectorAll('[class*="motion-"]')`. For each element: read+**cache** `SpringIntent` via `fromComputedStyle` (cache is mandatory — a detached node loses cascade resolution, so `exit` config must be captured now).
2. **Enter.** `trigger:'mount'` → `animate(el, PRESETS[enter].animate, toVanillaOptions(intent))` from the statically-mirrored initial state. `trigger:'in-view'` → register `inView(el, () => animate(...))`. After successful init, clear the hidden-state flag (watchdog clears it anyway after N ms).
3. **Dynamic inserts.** A scoped `MutationObserver(root, { childList, subtree })` catches htmx/Turbo/innerHTML swaps; new nodes run through the same discover path (deduped via WeakSet).
4. **FLIP loop.** A shared `ResizeObserver` + the MutationObserver mark tracked elements dirty. Because a passive scanner only sees mutations *after* reflow, we continuously cache each tracked element's `lastRect` (the **First**), refreshed after every settle. On dirty: `frame.read` measures the **Last** rect; `frame.render` writes the inverse `transform: translate(dx,dy)`; then `animate(el, { transform: 'translate(0,0)' })` plays it to identity. Reads batched before writes — one layout per frame.
5. **Exit (the corpse trick).** MutationObserver `removedNodes` → for each tracked node with `intent.exit` and no `DEL` flag: set `node[DEL] = true` (so the re-insertion mutation is a no-op), `parent.insertBefore(node, savedNextSibling)`, freeze with `position:absolute` + cached `lastRect` coords + `pointer-events:none`, then `animate(node, PRESETS[exit].exit, opts).then(() => { node.remove(); delete node[DEL]; })`. **If the removed node's parent is itself disconnected, skip the exit** (documented limit — re-inserting into a detached parent never paints).
6. **Gestures.** `hover(el, ...)` / `press(el, ...)` return cancel callbacks; trivial non-spring states stay pure-CSS `:hover`.

### The React token→prop mapping
`<m.div>` is `forwardRef((p) => { const mp = useMotionClass(p.className); return <motion.div {...mp} {...rest} /> })`. `useMotionClass` calls `fromClassName` — **a pure deterministic function of `(className, contextLabel)`** — so SSR and CSR emit byte-identical props (the one hydration-safe path). It **never** reads `getComputedStyle`/`getBoundingClientRect` at render; any measurement is deferred to motion.dev's own `useLayoutEffect`-timed engine. Tokens map to genuine props: `motion-enter-fade-up` → `initial/animate`, `motion-exit-fade` → `exit`, `motion-hover-grow` → `whileHover`, `motion-layout-id-[hero]` → `layoutId`, `motion-spring-bouncy` → `transition:{type:'spring',bounce:.6}`. Stagger orchestrators provide a `MotionGroupContext` that switches descendants to variant-mode (emitting `variants` instead of inline `animate`) so motion.dev's own MotionContext label propagation drives them.

---

## 7. Phased Roadmap

**v0 — POC (smallest thing that proves the bridge).** Prove that a static class plants a typed custom property and a runtime reads it and animates. Scope: `@tw-spring/plugin` emitting `motion-enter-*` + `motion-duration-*` + `motion-ease-*` as `--tw-spring-*` props with `@property` registration and codegen'd preset initial-state CSS; `@tw-spring/core` with `PRESETS` + `fromComputedStyle`; `@tw-spring/runtime` with one-time scan + mount-trigger `animate()`. Deliverable: a fade-up and a slide-up enter on plain SSR HTML, with the FOUC guard correctly planting the slide's initial transform (proving leak #1 is closed) and degrading to a flash (not invisibility) when the bundle fails to load.

**v1 — Shippable (framework-agnostic, the real value).** Add in-view trigger (`inView`), stagger (`stagger`), spring presets + arbitrary physics (`spring`), hover/press gestures, same-parent FLIP, and the vanilla true-unmount exit (corpse trick) with documented limits. Add the CSS-first default tier (`linear()` springs, `@starting-style`, scroll timelines with `@supports` guards) so most pages ship zero JS. Add the cross-target snapshot CI suite. Ship dev-mode warnings for unrecognized tokens and a per-element escape hatch (`el.__twSpring` → live `AnimationControls`). **This is the launch.**

**Later — Layout / shared-element / React adapter.** Ship `@tw-spring/react` (the `react-native` design) for genuine `AnimatePresence`, `mode=wait/popLayout`, `layoutId` shared elements, and interruptible `layout` — with a `LazyMotion`-backed bundle path and the proxy renamed off `m` to avoid the motion.dev collision. Add vanilla shared-element support *only* via intercepted nav-library swaps (`turbo:before-render`, Astro view-transitions, `htmx:beforeSwap`) wrapped in `startViewTransition`. Add framework wrappers (Vue/Svelte) that inject `data-motion` and own state.

---

## 8. Risk Register

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| 1 | **CSS FOUC guard cannot plant dynamic per-preset initial transform** — slide/scale/blur enters silently collapse to fades on the vanilla path | High | Codegen per-preset initial-state CSS from the shared `PRESETS` registry, keyed on substring class; lock to core via snapshot tests. |
| 2 | **Discovery mechanism brittleness** — `animationstart` probe doesn't compose across utilities, misses non-enter SSR nodes, collides with author animations, killed by `prefers-reduced-motion` resets | High | One-time `querySelectorAll('[class*="motion-"]')` at init; reserve MutationObserver for dynamic inserts/removals; drive reduced-motion from runtime `matchMedia`, not CSS animations. |
| 3 | **Permanent invisibility on JS failure** — hidden state decoupled from confirmed runtime load | High | Gate hidden state on a post-init flag with a watchdog timeout; degrade to a brief flash, never invisible content. |
| 4 | **Custom-property inheritance pollution** | Medium | `@property { inherits: false }` per prop (true only for `stagger`); measure main-thread cost of many registered props before shipping. |
| 5 | **Exit-from-DOM is a vanilla approximation** — corpse re-insert reflows siblings immediately; cross-parent moves animate as exit+enter; detached-parent removal never paints | Medium | Document honestly; steer authors to "don't unmount, toggle state" for the 80% case; skip exit when parent is disconnected; offer React adapter for genuine presence. |
| 6 | **Drag is factually unreachable by lazy-import** — no vanilla `drag()` exists in motion.dev | Medium | Drop drag from the advertised vanilla surface OR commit to hand-rolling a pointer+inertia module; never imply motion provides it. React adapter gets real drag. |
| 7 | **Two-driver visual divergence** — vanilla `animate()` vs React `motion.*`, plus spring-default drift from legacy Framer Motion | Medium | Single shared core owns presets + spring/ease tables + compiler; cross-target snapshot diff on every CI run. |
| 8 | **React dual-context desync** — `MotionGroupContext` propagates through any wrapper but motion's `MotionContext` breaks across non-motion/inline/SVG nodes → child stuck at `opacity:0` (silent invisible content) | Medium | In variant mode always emit a self-sufficient fallback; dev-warn when `inGroup` is true but no motion ancestor found. |
| 9 | **React adapter bundle cost** — full `motion[tag]` forfeits `LazyMotion` tree-shaking (~30–50kb), plus `m`-name collision | Medium | Ship a `LazyMotion`-backed feature-gated build; rename the proxy; document real installed cost; position adapter as opt-in for shared SSR/React markup, not a default. |
| 10 | **Global subtree MutationObserver cost** on large/virtualized DOMs | Low | Scope observer to a configurable root; per-region init; opt-out attribute; batch through `frame`. |
| 11 | **Cross-browser CSS gaps** — `animation-timeline` (no stable Firefox), `overlay` + `interpolate-size` (Chromium-only) | Low | `@supports` guards that reset to a visible end-state (not just set a flag); test JS-disabled Firefox specifically; degrade to instant, never hide content. |
| 12 | **DX cliff** — classes can't express timelines, scroll-scrub, variant state machines, drag (vanilla) | Low | Per-element escape hatch to live controls; document the exact boundary where users should drop to raw motion.dev. |

---

## 9. What This Will NOT Do Well

Be honest about the ceiling. Reach for raw motion.dev (or just don't unmount) in these cases:

- **True-unmount exit with held layout, in vanilla.** The corpse trick reflows siblings the instant the node is pinned `position:absolute`; it cannot hold the gap, and a node moved to a different parent animates as exit+enter, not a continuous move. If you need genuine deferred-unmount with sibling layout preservation, use the **React adapter** (`AnimatePresence` + `popLayout`) or restructure to toggle a `data-state` instead of unmounting.

- **Shared-element transitions outside React or outside an intercepted navigation.** A passive scanner cannot coordinate one node mounting as another unmounts. Standalone vanilla `layoutId` degrades to independent enter/exit. Use React, or pair with a nav library whose swap you can wrap in `startViewTransition` (accepting its single-flight, snaps-on-interrupt, blocks-pointer constraints).

- **Interruptible / multi-element / gesture-driven layout.** Vanilla FLIP handles same-parent reorder/resize well; it does **not** do interruptible cross-container layout. That is the React `layout` engine's job.

- **Runtime-dynamic state machines.** `animate={someState}` variant labels, scroll/motion-value-linked transforms, imperative timelines and sequences, per-value transitions, and scroll-scrubbing are **not expressible in a static class string** — by definition. Use `useMotionClass` + raw props (React) or call `animate()`/`scroll()` directly (vanilla). A class is a declaration, not a program.

- **Drag and drag-to-reorder in vanilla.** There is no vanilla `drag()` to lean on; you would be hand-rolling pointer + inertia + constraints. If drag is central, use React (real `drag`/`useDragControls`/`Reorder`) or build it bespoke and own the maintenance.

- **Pixel-perfect cross-tier spring identity under interruption.** The CSS `linear()` fallback "hits a wall" on interrupt while the JS spring carries velocity; they are the same *curve* (generated from one spec) but not the same *interruption behavior*. Interruption-heavy UIs should opt into the JS tier explicitly rather than expecting the CSS default to feel identical.

- **Guaranteed uniform motion across all browsers for the zero-JS tier.** `animation-timeline`, `overlay`, and `interpolate-size` are not Baseline; they degrade to instant (content always correct) but the *motion* is not uniform. If uniformity matters more than bundle size, escalate to the JS runtime, which normalizes via `inView()`/WAAPI.

**The one-line rule of thumb:** if the animation depends on *when a node enters or leaves the React tree, on continuous interruptible physics across containers, or on runtime state* — write motion.dev directly. If it depends on *declaring how an element should appear, respond to a gesture, react to the viewport, or move within its own parent* — `tw-spring` is the right tool, and on SSR/MPA it is the *only* tool that does it with real physics.

---

*Recommendation: approve the three-layer direction; build v0/v1 on the corrected vanilla path first (it owns the real whitespace); ship the React adapter as the `react-native` design later; market the product to its actual ceiling — a CSS-first motion vocabulary with a real-physics runtime for SSR HTML and a delegation adapter for React — not as "motion.dev in classes."*
