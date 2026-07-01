# Layout & presence animation for tw-spring

*Reverse-engineering OpenAI's `apps-sdk-ui` `Animate` family, and a design to match it and beat it
on the four axes CSS transitions structurally cannot express — **Continuity, Measurement, Ownership,
Coordination** (§0) — led by the form of Continuity users actually feel: momentum carried **out of a gesture**
(drag-to-fling, swipe-to-dismiss), with momentum carried **through a layout redirect** as the
connoisseur bonus, not the headline.*

---

## 0. Governing principle — the runtime's permission slip

> **tw-spring is a CSS-first spring system with a FLIP runtime — not a FLIP engine with springs.**
> The 0 KB CSS tier is the identity; the JS runtime is an upgrade that each feature must *earn*.

A scenario is allowed into the JS runtime **only if it needs at least one** of four things the CSS
tier structurally cannot provide:

1. **Continuity** — velocity carried across a discontinuity. A CSS transition, retargeted mid-flight,
   restarts from the current *value* at *zero velocity*; preserving rate-of-change is the one thing CSS
   cannot do. **Two forms, and they are not equally valuable** (this is the correction a prior-art +
   platform de-risk pass forced):
   - **Gesture continuity** *(the headline)* — momentum handed off from a pointer/drag into the settle:
     drag-to-fling, swipe-to-dismiss, pull-to-refresh. The velocity is large, physical, and the user
     *authored* it, so preserving it is unmistakably felt. This is what tw-spring already ships in
     `showcase.ts`, and it is the runtime's clearest reason to exist.
   - **Layout-redirect continuity** *(the connoisseur bonus — perceptible, and free)* — momentum
     preserved when a *layout* animation is interrupted and re-targeted mid-flight. Subtle but **real
     and measurable** (spike #3, §5): carried vs from-rest diverge a **target-independent ~28 px**
     (linearity: the gap is `v₀·impulseResponse`), momentum **banks a 90° redirect** into a visible
     arc, and from-rest carries a **velocity-discontinuity "hitch"** (speed slams to 0) even when the
     paths overlap. The field declines it anyway: Motion has the machinery and **hardcodes
     `velocity: 0`** ("velocity" appears once in ~2,460 lines of `create-projection-node.ts`),
     Vaul/Sonner drop velocity even at gesture release. But note the **inverted cost** — our analytical
     solver *carries* velocity by default (`set()` preserves it, the no-seam property); `velocity: 0`
     is the code you'd *add*. So this isn't a costly flag we might flip on; it's the **free default**,
     with a `velocity:0` opt-out for Motion-parity. Still not the headline (perceptibility ∝ redirect
     velocity, which gestures guarantee and layout-vs-layout interrupts rarely reach) — but no longer
     "maybe not worth it." *(Continuity subsumes "interruption": a redirect only forces the runtime if
     you want it continuous — otherwise CSS interrupts fine, just from rest.)*
2. **Measurement** — a computed pixel geometry you must read yourself (`getBoundingClientRect`). CSS
   has no eyes: it cannot measure a rect, diff two of them, or react to a structural DOM change.
3. **Ownership** — lifecycle control: deferring an unmount so an exit can play, or coordinating one
   element's mount with another's unmount (shared element).
4. **Coordination** — N elements animating as *one interruptible system*: a shared scheduler, true
   sibling-move FLIP, per-item stagger that survives an interrupt, N morphs on one clock. CSS can only
   fire fixed per-item delays (no measurement, no shared physics); and — crucially — a single global
   **View Transition is one-at-a-time** (§0.1), so this is the axis that most sharply separates the
   runtime from Tier 1.5, not just from CSS. *(Added by the de-risk over-correction pass: an earlier
   draft of §0.1 wrongly implied the runtime's only remaining job was Continuity — it also owns this.)*

**Need none of the four → it stays in the 0 KB CSS tier** (baked `linear()` spring curve +
`@starting-style` + `transition-behavior: allow-discrete` + `interpolate-size`).

Three consequences that make this a *rule*, not a slogan:

- **Applied per (feature × scenario), not per feature name.** "Enter" is not CSS-or-runtime:
  *enter-that-can't-be-interrupted* is CSS (`@starting-style` + baked `linear()`);
  *enter-that-can-be-interrupted-mid-flight* trips **Continuity** → runtime. The same class exposes a
  CSS fast-path *and* a runtime upgrade-path; the gate picks per interaction.
- **The boundary is dynamic — re-run the gate as the platform evolves.** The frontier features are
  the platform absorbing whole axes. `interpolate-size` / `calc-size()` now do the **Measurement** for
  an auto-height (Chromium-only for now). Bigger: the **same-document View Transitions API** (broadly
  shipping — Chrome 111+, Safari 18+, Firefox 144 stable since Oct 2025; cross-document `@view-transition`
  is still Chromium-only) does **Measurement *and* Ownership** for you — it snapshots the old and new
  DOM, cross-fades and *moves* matched `view-transition-name`d elements, and owns the mount/unmount
  window (the shared-element and enter/exit gates) **for one page-global, render-blocking transition at
  a time**. So scenarios that used to trip Measurement or Ownership **graduate down** — not to the raw
  CSS tier, but to a new **Tier 1.5** (below — and mind its sharp edges). The disclosure-height case
  already graduated (it *would* need Measurement to animate to a computed `auto`, except the browser now
  measures) — back to 0 KB. Reapply the gate as the walls move.
- **Tie-break: when a scenario passes for more than one tier, default to the cheaper tier** (CSS, then
  Tier 1.5, then the runtime). Every feature promoted into the runtime forfeits the 0 KB / JS-off
  guarantee. Resist pulling CSS- or VT-eligible features up "for one code path" — the runtime is the
  upgrade you reach for *only* when a real **Continuity or Coordination** need appears, or when VT's
  snapshot/global-lock model breaks the content (live media, interrupt, concurrency — §0.1).

### 0.1 Tier 1.5 — the View Transitions lane

Between the 0 KB CSS tier and the runtime sits a lane the platform only recently opened.
`startViewTransition()` + `view-transition-name`, styled with our **already-baked `linear()` spring
curves** (`::view-transition-group(*) { animation-timing-function: … }`), is *almost* free — one API
call wrapped around a DOM mutation, no per-frame JS, no measurement code we own — and for a **single,
top-level, one-shot** morph it covers the two gates we'd otherwise hand-roll a runtime for:
**Measurement** (it diffs the rects) and **Ownership** (it defers the unmount).

But it buys those on strict terms — and the terms are exactly where a spring library's hardest cases
live. A View Transition **(a)** is a **fixed-duration snapshot tween**: it captures each named element
as a *static image* and animates that, so retargeting mid-flight restarts from rest (no **Continuity**)
and a live `<video>`/`<input>`/`<canvas>`/`<iframe>`/scrolling list **freezes** on one frame for the
duration (no **Liveness**). **(b)** It holds a **single, document-global, render-blocking lock**: one
transition at a time, no per-item stagger, a second one mid-flight hard-cuts the first (no
**Coordination**; rapid re-fires stutter). **(c)** It lifts snapshots into a document-level top-layer
pseudo-tree, so it **flattens z-index/stacking, ignores `overflow:clip` / `clip-path` / `border-radius`
on ancestors, and breaks under `mix-blend-mode`, 3D transforms, and fixed/sticky ancestors** — none of
which you can patch, because you don't own the overlay.

So the honest split is **co-primary, routed by case** — *not* "VT primary, runtime fallback":

- **Shared-element morph** (§3.3, §4, Phase 5): send to **VT** the cases it's genuinely best at —
  *static, leaf, top-level, one-at-a-time, non-interruptible* swaps (a thumbnail image → detail image).
  Send to the **`register`/`claim` registry** everything VT's model breaks: a **live** hero (video,
  input, canvas, iframe, mid-scroll), an **interruptible/continuous** morph (grab the card back
  mid-flight — the iOS move, and the most on-brand thing a momentum library does), or **concurrent**
  morphs. The registry keeps the *real* element live and merely transforms it — the better tool for
  those cases, not a consolation prize. Neither path is "the fallback."
- **Self-resize** (AnimateLayout): **VT only for a discrete, user-initiated, one-shot** expand/collapse.
  A `ResizeObserver`-driven container resizing several times a second under streaming content is VT's
  *worst* case (render-freeze per capture + hard-cut on re-fire), so continuous resize stays on the
  `bindFlip` passive driver. Crossfade (Animate) is the same story: VT for the one-shot, `bindFlip` for
  spring feel or gesture continuity.
- **The runtime's charter is Continuity + Coordination + Liveness** — *not* "Continuity only," as an
  earlier draft of this section claimed (the over-correction the de-risk pass caught) — plus
  high-fidelity morphs under clipped/nested/blended/sticky ancestors. That is a *sharper* charter, and
  still a smaller engine than pre-VT: the platform now takes the easy single-shot Measurement/Ownership
  cases off our plate, and we keep exactly the ones that need real physics or a real scheduler.

**Fidelity, honestly.** The "~90% for ~zero code" figure holds **only for static, leaf, top-level
elements**; it drops sharply under the clipped / overflow / nested-stacking / blend / 3D / fixed-sticky
conditions above. Run the tie-break against *that* number, not the headline one — it is why the registry
stays co-primary rather than demoted.

*Tier map (this doc is self-contained on it):* **T1** = 0 KB baked CSS (`linear()` + `@starting-style`);
**T1.5** = View Transitions (this section); **T2** = the motion.dev-driven entrance/gesture vocab (mostly
out of scope for layout); **T3** = the momentum runtime (`bindFlip` + the springs). "Tier 1.5" names
VT's *cost* — almost-free, just above raw CSS — not its power. `linear()` support (Chrome 113 / FF 112 /
Safari 17.2, ~88%) is *broader* than View Transitions, so **T1 stays the floor**: the baked spring curve
animates rest-to-rest even where `startViewTransition` is absent.

The rest of this doc is an application of this gate: §1–2 show OpenAI paying the JS/lifecycle cost for
things that don't all need it; §3 onward routes each capability to the tier the gate assigns.

---

## 1. What OpenAI actually built

Cloned `openai/apps-sdk-ui`, read `src/components/Transition/` end to end (~2,000 lines). The
headline finding:

> **There is no animation library and there are no springs.** No framer-motion, no motion, no WAAPI,
> no rAF physics. The entire family is a **CSS-transition state machine that React only orchestrates**
> — JavaScript's only jobs are toggling `data-*` attributes and running `setTimeout`s. The browser
> does every tween via plain CSS `transition` with fixed `cubic-bezier` easing.

### The engine: `TransitionGroup`

A keyed-children reconciler with **deferred unmount**:

1. Keeps its *own* child list (a superset of React's children). When a key leaves props it is **not**
   unmounted — it's marked `shouldRender:false` and kept in the DOM to play an exit first
   (`computeNextRenderChildren`, `shared.ts`).
2. Each child runs a `useLayoutEffect` state machine (`transitionReducer.ts`):
   `enter-before` → **double-`requestAnimationFrame`** → `enter-active` → `setTimeout(enterDuration)`
   → `done`. Exit mirrors it, ending in the real `removeChild()` unmount.
3. State is emitted purely as DOM attributes: `data-entering`, `data-entering-active`,
   `data-exiting`, `data-exiting-active`, `data-interrupted`.
4. **Motion is 100% CSS.** In `Animate.module.css`: `[data-entering]` sets the *from* pose with no
   transition; `[data-entering-active]` sets the *to* pose **with** `transition: transform/opacity/
   filter var(--tg-enter-duration) var(--tg-enter-timing-function)`. Flip the attribute across the
   rAF boundary → the browser interpolates.

### The three public components (thin shells that compute `--tg-*` custom properties)

| Component | What it does | Mechanism |
|---|---|---|
| **`Animate`** | single-element enter/exit + two-child crossfade | exiting node gets `position:absolute` so in/out overlap; transform + opacity + filter CSS transition |
| **`AnimateLayout`** | container smoothly resizes as content mounts/swaps | measures `container.getBoundingClientRect().height`, pins it inline, transitions **`height`** to the new child size or `0`; a "captain" ref arbitrates concurrent transitions; a 50 ms `exitTimestamp` window distinguishes *move* from *exit* |
| **`AnimateLayoutGroup`** | keyed list; each item expands/collapses its **own** height 0↔natural | per-item `height` CSS transition; **siblings just reflow — this is *not* real shared-element FLIP** despite the name |

Ergonomic props (`{ x, y, scale, rotate, skewX, skewY, blur, opacity, duration, delay,
timingFunction }`, `shared.ts`) compile to `transform`/`filter` strings + a cubic-bezier. The four
curves live in `variables-semantic.css`:
`--cubic-enter: cubic-bezier(0.19,1,0.22,1)`, `--cubic-exit`, `--cubic-move`, `--cubic-exit-snappy`.
Durations are 200–500 ms hardcoded defaults. **Nothing overshoots; there is no spring anywhere.**

### Interruption, precisely

Handled by the reducer's `interrupted` flag → the CSS selectors `[data-entering][data-interrupted]`
/ `[data-exiting][data-interrupted]` jump straight to the target pose *with* the transition attached
and force `transition-delay:0ms`. This gives graceful **direction reversal**, but a CSS transition
**always starts from velocity 0** — so an interrupted-then-reversed motion visibly decelerates to a
stop and re-accelerates. This is a *structural* limit of CSS transitions, not a tuning gap.

---

## 2. Where it's limited — and where tw-spring wins

These are the design's structural ceilings, and they map one-to-one onto what tw-spring's analytic
core exists to do:

1. **No velocity carried across a discontinuity** *(the big one — but see §0 on *which* form)* —
   `[data-interrupted]` only swaps the curve; momentum is discarded, so a gesture can hand nothing off
   to the settle. tw-spring re-seeds the closed-form spring from the live `(x, v)`. **The felt win is
   gesture continuity** (drag-to-fling, swipe-to-dismiss — already shipping in `showcase.ts`);
   layout-redirect continuity is the same mechanism applied to an interrupted *layout* move — a genuine
   bonus, but the subtle one, and the leg Motion itself declines (hardcoded `velocity: 0`).
2. **No spring feel** — every motion is a non-overshooting bezier. tw-spring gives real damped-
   oscillator character with the same `bounce`/`visualDuration` vocabulary.
3. **Layout = main-thread `height` transitions** — relayout every frame, can't composite. And
   `AnimateLayoutGroup` is *not* transform-FLIP / shared-element — that's a genuine feature gap to
   fill and legitimately claim as "better."
4. **Hard React lock-in** — hooks, reducers, `Children` reconciliation, deferred-unmount state;
   unusable in plain HTML, Vue, Svelte, or SSR-only.
5. **`setTimeout`-driven completion** — fragile vs the real settle; requires the documented
   "keep in sync" duplicated-duration constants.
6. **Distance-blind** — spends the same fixed 300 ms on a 20 px reorder and a full-height expand.

---

## 3. The design: a spring-FLIP primitive, then orchestration around it

### 3.1 `bindFlip` — the centerpiece (new `src/spring/flip.ts`)

A thin **geometry front-end** over the existing per-frame transform springs in `spring-core.ts`.
**No new physics.** Each element owns four scalar springs from `makeSpring` — `dx`, `dy`, `scaleX`,
`scaleY` (plus an optional `opacity` spring for crossfade) — but for a **nested** tree those per-element
springs sit behind a **per-frame `applyTreeDeltas` reconciliation walk** (top-down, divide out each
parent's accumulated transform): the spike below proved that letting CSS compose independent per-element
transforms drifts 24 px on a 3-level tree, while the reconciled hybrid is machine-exact *and* keeps each
axis's velocity for gesture continuity (§7 Q8). So `flip.ts` owns a small projection tree, not a bag of
independent transforms. It reuses `bindTransform`'s guarantees (`transition-property:none`,
`will-change:transform`), sets `transform-origin: 0 0` (FLIP needs the top-left origin; the default
`50% 50%` breaks the invert math), and reads physics with the library's existing `readSpringParams(el)`
so `class="spring-layout spring-bouncy"` is a bouncy FLIP with zero new curve plumbing.

> ✅ **Fork RESOLVED by the nested-tree spike (2026-07-01, §7 Q8) — it is the hybrid.** The spike put
> both poles on one 3-level tree (G→P→C) with per-axis physics (x snappy, y gentle) and measured two
> orthogonal numbers. **Neither pole is adequate:**
> - **Naive "four springs, let CSS compose the tree"** (each node springs its own local FLIP invert,
>   the browser nests the transforms) — the child's painted anchor **drifted 24 px** off its intended
>   path mid-flight, because an ancestor's *live* scale multiplies the child's translate every frame.
>   Cheap, but visibly wrong on a nested tree.
> - **One scalar `progress` 0→1 + `applyTreeDeltas`** (Motion) — nesting is *exact*, but the single
>   clock **cannot express per-axis physics** (its child sat 37 px off an anisotropic target because Y
>   can't run slower than X), and on a mid-flight layout redirect it **destroyed ~1120 px/s of momentum**
>   (velocity → 0, Motion's hardcoded default) — fatal for the gesture-continuity headline.
> - **Four per-axis springs *plus* a per-frame `applyTreeDeltas` reconciliation pass** — child anchor
>   error **2.8e-14 px** (machine-zero) *and* momentum preserved through the redirect to within ~1 %.
>
> So the four-spring representation is right (per-axis physics + per-element velocity are exactly what
> B forecloses and the headline needs), but "let CSS compose it" is **not** — `flip.ts` must own a
> **projection-tree walk that reconciles each element against its parent's accumulated transform every
> frame** (divide out the parent, the same top-down pass Motion runs — we just drive it with four
> velocity-carrying springs per node instead of one scalar). This is the one line of §3.1 below that
> changes: bindFlip is *not* "independent transforms per element," it is **per-element springs behind a
> shared per-frame tree reconciliation.** See §7 Q8 for the spike's full numbers.

**The invariant that makes fresh and interrupted FLIP the same code path:**
the spring VALUE is `paintedPosition − layoutPosition`, the spring TARGET is always identity
`(0,0,1,1)`, and a layout change only ever moves the *layout frame*. So to keep the painted position
continuous we **rebase the spring POSITION by the frame jump and never touch spring VELOCITY.**

```ts
// First: snapshot the untransformed layout box. Because WE wrote every px of the
// transform, recover it analytically from the painted rect — no reflow, no transform-strip hack.
function first() {
  const r = el.getBoundingClientRect();
  L0x = r.left - dx.value;  L0y = r.top - dy.value;
  L0w = r.width / scaleX.value;  L0h = r.height / scaleY.value;
}

// (caller mutates the DOM: reorder, mount/unmount a sibling, toggle a size class, swap routes)

// Last: recover the new box, rebase position by the reflow delta, release toward identity.
function last() {
  const r = el.getBoundingClientRect();
  const L1x = r.left - dx.value, L1y = r.top - dy.value;
  // set(target, { from }) moves position AND target in one call; velocity is PRESERVED (not passed).
  dx.set(0, { from: dx.value + (L0x - L1x) });   // classic invert delta when at rest; momentum-carrying when mid-flight
  dy.set(0, { from: dy.value + (L0y - L1y) });
  // (size axes analogous, via scaleX/scaleY ratios — position-only by default; see §3.4)
}
```

- **Fresh case** (springs at rest, `dx.value === 0`): `from` becomes `L0−L1`, the classic FLIP invert
  delta; `target 0` releases it — a normal spring FLIP.
- **Interrupt case** (springs mid-flight at `(x, v)`): the *same* two lines run. `set()` preserves
  velocity unless you pass one, so the closed-form solver re-seeds from the live `(x, v)` with **no
  seam** (the interruption story already proven in `solver.ts`/`spring-core.ts`). OpenAI's
  `[data-interrupted]` path restarts a cubic from the current *value* at *zero* velocity; we continue
  from value **and** velocity.

Because `last()` writes the inverse transform **synchronously before the browser repaints** since the
mutation, a single synchronous pass hides the reflow. The entire apparatus OpenAI needs — the 2-rAF
paint gate, `[data-interrupted]` + `transition-delay:0ms`, the `captainRef`, the 50 ms
`exitTimestamp` window, two separate interrupted attributes — **evaporates**.

> **Verified against the real API.** `Spring` exposes mutable `x`/`v` fields *and* `readonly value`/
> `velocity` getters, and `set(target, { from, velocity })` sets position + target while preserving
> velocity when `velocity` is omitted (`spring-core.ts:60-63, 166-178`). So the rebase needs **no new
> primitive** — the mechanism is implementable with today's surface. (Watch the `restDist` snap at
> `spring-core.ts:170`: a sub-`restDist` delta with ~0 velocity snaps to rest instead of animating —
> desirable for tiny shifts, but `restDist` must be px-appropriate for transforms.)

### 3.2 Three interruption modes, all from the analytic core

1. **Redirect mid-move** — `last()` rebase keeps velocity (above).
2. **Drag-to-reorder release** — `makeVelocityTracker` gives the throw velocity, `project()` picks
   the destination slot the flick projects to, and the settle inherits it via `dx.set(target, {velocity})`.
3. **Composited-arc interrupt** — a fire-and-forget settle handed to WAAPI via `commit()` can be
   pulled back mid-flight by `absorb()`, which reads the exact analytic `(x, v)` at `anim.currentTime`
   and re-seeds the rAF springs with no seam.

### 3.3 Class / attribute API (Tailwind-native, framework-agnostic)

Same mechanism as today: `@utility` markers plant `--tw-spring-*` custom properties discovered by
substring; **FLIP feel reuses the existing PHYSICAL-param utilities verbatim** — `spring-bouncy`,
`spring-snappy`, `spring-stiffness-*` / `-damping-*` / `-mass-*` — read through the library's own
`readSpringParams(el)`, one source of truth for feel.

> ⚠️ **`spring-duration-*` does not tune a FLIP.** `readSpringParams` (`spring-core.ts:231`) reads
> *only* `--tw-spring-stiffness` / `-damping` / `-mass` (fallback `{170, 26, 1}`). `spring-duration-*`
> plants `--tw-spring-duration`, which is consumed exclusively by the motion.dev **entrance** layer
> (`styles.css:53` → `resolveSpringParams` in `baker.ts`), never by the transform springs. A spring's
> duration is *emergent* from its physics and displacement, not a set number, so it is intentionally
> absent from the FLIP path. If we later want a duration knob for layout springs, it needs a **new
> reader** that maps `visualDuration + bounce` → physical params via the existing `resolveSpringParams`
> — tracked as an explicit extension (§7), not implied by the class today.

```html
<!-- Animate: enter + exit, physics read off the class -->
<div class="spring-enter-scale spring-exit-fade spring-bouncy">…</div>

<!-- AnimateLayout: container springs its own HEIGHT when content changes (ResizeObserver auto-driver).
     PASSIVE path — the runtime must continuously cache this element's lastRect as the "First"
     (see §3.4 contract). v1 = position + main-thread height, NO child distortion.
     Scale-based size-FLIP (spring-layout-size) is deferred to Phase 6; it warns/no-ops before then. -->
<div class="spring-layout spring-layout-height spring-snappy">…swappable content…</div>

<!-- AnimateLayoutGroup: keyed list; same-parent reorder + insert all FLIP; siblings truly MOVE.
     EXIT of a truly-unmounted node is NOT class-only (a MutationObserver fires AFTER detachment,
     FEASIBILITY.md:57) — it needs the presence adapter or an explicit springExit (§3.4). -->
<ul class="spring-presence">
  <li class="spring-layout spring-snappy" data-key="a">…</li>
  <li class="spring-layout spring-snappy" data-key="b">…</li>
</ul>

<!-- Shared element (thumbnail → detail morph): the class only MARKS identity. A passive scanner
     CANNOT coordinate mount-of-one with unmount-of-another (FEASIBILITY.md:74), so this is NOT a
     vanilla class-only feature. Two CO-PRIMARY drivers, routed by case (§0.1): for a STATIC, leaf,
     top-level, one-shot swap → an intercepted navigation / startViewTransition (Tier-1.5, cheapest).
     For a LIVE (video/input/canvas/iframe/scroll), INTERRUPTIBLE, or CONCURRENT morph → the driven
     register/claim registry (§3.4). This <img> is the static case → VT is the natural driver. -->
<img class="spring-layout-id-hero spring-smooth" src="thumb.jpg" data-shared>  <!-- static, top-level, one-shot → VT lane -->
```

```css
/* Plugin additions (src/styles.css) — same pattern as --tw-spring-enter today */
@utility spring-layout        { --tw-spring-layout: "flip"; }        /* default axes = position-only */
@utility spring-layout-height { --tw-spring-layout-axes: "height"; } /* main-thread height, no distortion (Phase 2) */
@utility spring-layout-size   { --tw-spring-layout-axes: "size"; }   /* scale-based size-FLIP — warns/no-ops before Phase 6 */
@utility spring-layout-id-*   { --tw-spring-layout-id: --value([*]); } /* identity marker only — swap must be driven (§3.4) */
@utility spring-exit-fade   { --tw-spring-exit: "fade"; }
@utility spring-presence    { --tw-spring-presence: "1"; }
@property --tw-spring-layout      { syntax: "*"; inherits: false; }
@property --tw-spring-layout-axes { syntax: "*"; inherits: false; }
@property --tw-spring-layout-id   { syntax: "*"; inherits: false; }
@property --tw-spring-exit        { syntax: "*"; inherits: false; }
```

Runtime writes observability/stacking attributes the way OpenAI does: `data-spring-flip` (present
while a layout animation runs), `data-spring-entering`, `data-spring-exiting` (CSS makes it
`position:absolute` to stack a crossfade). `fromComputedStyle` (`src/tw-spring/core.ts`) is extended
to read the new intent props; the runtime scan (`src/tw-spring/runtime.ts`) also grabs
`[class*=spring-layout]` and `[class*=spring-exit-]`.

### 3.4 Imperative runtime API (the real engine — vanilla)

```ts
// Phase 0 — bindTransform gains non-uniform scale + origin (backward-compatible)
const t = bindTransform(el, { origin: "0 0" });
t.setScaleXY(sx, sy);                 // two springs; setScale(s) still sets both (existing demos unaffected)

// Phase 1 — the FLIP-spring driver. TWO distinct drivers, because the platform gives us
// two very different amounts of information (see §3.4.1).
export interface FlipController {
  // (a) IMPERATIVE — the caller owns the mutation; First is captured synchronously right before it.
  animate(mutate: () => void): Promise<void>;   // first() → mutate() → last() in one sync pass
  // (b) PASSIVE — no mutation callback; the driver reacts to observed geometry changes and must
  //     therefore carry the previous rect itself (the cached-lastRect contract, §3.4.1).
  observe(): void;                              // start ResizeObserver/MutationObserver-driven FLIP
  disconnect(): void;
  cancel(): void;
  settle(): Promise<void>;                      // resolves on rest — SEE settle() semantics below
  readonly running: boolean;
}
export function bindFlip(el: HTMLElement, opts?: {
  params?: Phys;                       // else readSpringParams(el) — physical params only (no duration)
  axes?: "position" | "height" | "size"; // default "position"; "height" = main-thread (Phase 2);
                                          // "size" = scale-based, Phase 6 (warns/no-ops before then)
  compositor?: boolean;                // hand the settle arc to WAAPI (animation.finished drives unmount)
  crossfade?: boolean;                 // spring an opacity channel too
}): FlipController;

// settle() must resolve even when the spring never emits onRest. set()'s snap-to-rest early-return
// (spring-core.ts:170) fires onChange but NOT onRest, and reduced-motion jumps bypass the eval loop
// entirely — so a naive `new Promise(res => onRest(res))` HANGS. Contract:
//   settle() = already at rest (|to−x| < restDist && |v| < restVel)  →  resolve synchronously (microtask)
//            = otherwise                                              →  resolve on the next onRest
// Every awaitable below (animate, springExit) is built on this helper, never on a bare onRest.

// Group scheduler (AnimateLayoutGroup) — thrash-safe batched measure/invert (imperative)
const group = createLayoutGroup(listEl);
group.mutate(() => reorderDom());      // read ALL First → mutate → read ALL Last → write ALL inverses → play all

// Presence (Animate exit) — a real promise, not a setTimeout guess
await springExit(el);                  // plays the exit-pose spring; resolves via settle() (snap/reduced-motion safe)
el.remove();

// Shared element (layoutId) — the REGISTRY lane, co-primary with VT (§0.1). This lane owns the cases
// VT's static-snapshot / global-lock model breaks: LIVE elements (video/input/canvas/iframe/scroll),
// INTERRUPTIBLE/continuous morphs, and CONCURRENT morphs. It keeps the REAL element live and transforms
// it. NOT a passive scanner (a passive observer cannot pair a mount with a remote unmount; FEASIBILITY.md:74).
const shared = createSharedLayout();
shared.register("hero", elA);          // explicit lifecycle hook: on unmount, elA's last rect is RETAINED
shared.claim("hero", elB);             // explicit lifecycle hook: elB FLIPs from elA's retained rect
//   ── or ── a framework adapter calls register/claim from unmount/mount effects
// (For a STATIC, leaf, top-level, one-shot swap, prefer the cheaper VT lane: startViewTransition() +
//  view-transition-name, styled with baked linear(). Route by case, not by default — §0.1.)

// Thin React adapter (engine stays vanilla; ~30 lines; Vue/Svelte mirror it)
<SpringPresence>{open && <Panel key="p" className="spring-enter-scale spring-exit-fade spring-bouncy" />}</SpringPresence>
```

#### 3.4.1 The two FLIP paths, and why the passive one needs a cached "First"

FLIP needs a *First* rect (before) and a *Last* rect (after). Where the First comes from is what
separates the two drivers — and it is the single subtlety a passive layout engine lives or dies on:

- **Imperative FLIP** (`animate(mutate)`, `createLayoutGroup.mutate`): the caller hands us the
  mutation, so we call `first()` **synchronously in the same frame, immediately before** running it.
  First is fresh by construction. This is the easy, exact path — reorders, expand/collapse toggles,
  route swaps.
- **Passive FLIP** (`observe()`, the `spring-layout` / `ResizeObserver` / `MutationObserver`
  auto-driver): the observer fires **after** the geometry already changed — by the time we look, the
  element is *already* at its Last rect and the First is gone. So the passive driver **must
  continuously cache each tracked element's last-known rect (the First) and refresh that cache after
  every settle** (mirroring `FEASIBILITY.md:248`). Miss this and the very first animation of every
  element has no origin to invert from and simply pops. This cached-lastRect contract is a hard
  requirement of the passive path, not an optimization — it is called out again in Phase 2 (§5).

### 3.5 Degradation

- **JS disabled:** layout/FLIP is inherently runtime (you cannot measure geometry in CSS), so a
  layout change simply happens instantly — no breakage, the same honest limit as every FLIP library.
- **Enters** get a genuine **0 KB Tier-1 path**: `@starting-style` + the baked `linear()` spring
  curve, so rest-to-rest enters animate with **zero JS** and survive JS-off entirely — a strict
  improvement over OpenAI's always-React engine. (Runtime path remains the fallback for older engines
  and anything needing velocity.)
- **`prefers-reduced-motion`:** existing `@media` block neutralizes enter initial states; the FLIP
  driver `jump()`s springs straight to identity. Because a jump bypasses the eval loop and never fires
  `onRest`, `springExit` must resolve through the **`settle()` helper** (§3.4) — which sees the spring
  is already at rest and resolves on the next microtask — *not* through a bare `onRest` listener that
  would never fire. Crossfades become instant opacity swaps. Motion removed, correctness + unmount
  timing preserved.

---

## 4. Component-by-component mapping

| OpenAI | tw-spring approach | Tier | New work |
|---|---|---|---|
| **Animate** (enter/exit + crossfade) | Enter: 0 KB `@starting-style` + baked `linear()`, upgrading to Tier-3 spring only when velocity matters. Exit: scalar opacity/scale spring whose `settle()`/`animation.finished` resolves a real Promise driving unmount (via the snap-safe helper, §3.4 — never a bare `onRest`). Crossfade: a **one-shot** crossfade can ship as Tier-1.5 VT; for spring feel or an *interruptible* crossfade, absolute-stack the exiting node and cross-spring two opacity channels. | T1 enter · T1.5 one-shot crossfade · T3 exit/interruptible | `spring-exit-*` vocab; `springExit(el)→Promise`; opacity-spring wiring; `@starting-style` emitter |
| **AnimateLayout** (self size) | `spring-layout` on the container; the **passive** `ResizeObserver` driver **continuously caches the previous box as the First** (refreshed after every settle — §3.4.1), reads the new box as Last, and `bindFlip` springs it. **v1 default = position + main-thread `spring-layout-height` (no child distortion).** Compositor-friendly scale-based size-FLIP (`spring-layout-size`) is **deferred to Phase 6** and warns/no-ops before then. Captain/50 ms/two-interrupted choreography **gone**. A **discrete, user-initiated one-shot** resize may instead ship as Tier-1.5 VT; the `ResizeObserver` passive driver owns **continuous** resize — VT's worst case (render-freeze per capture, hard-cut on re-fire). | T1.5 one-shot · T3 continuous/spring | `ResizeObserver` driver + cached-lastRect; height-spring (Phase 2); non-uniform `scaleX/scaleY` + `origin` + child inverse-scale (Phase 6) |
| **AnimateLayoutGroup** (per-item height) | `createLayoutGroup(root)` batched scheduler drives one `bindFlip` per child → **true sibling-MOVE FLIP** (the piece OpenAI never shipped) + velocity-aware drag-to-reorder via `makeVelocityTracker`+`project`. | T3 | batched measure/invert scheduler (thrash-safe); `MutationObserver` reorder detection; per-key tracking; detent wiring |
| **TransitionGroup / SlotTransitionGroup** (keyed keep-alive, deferred unmount) | Split honestly: keyed diff + deferred unmount is a **framework** concern → ~30-line `<SpringPresence>` adapter; physics + `data-*` state is the **vanilla** engine. Shared-element identity is **co-primary, routed by case** (§0.1): **Tier-1.5 View Transitions** for *static, leaf, top-level, one-shot, non-interruptible* swaps; the `spring-layout-id-*` **`register`/`claim` registry** for **live** heroes (video/input/canvas/iframe/scroll), **interruptible/continuous** morphs, and **concurrent** morphs — driven by explicit hooks, an adapter, or an intercepted nav (never a passive scanner, `FEASIBILITY.md:74`). | T1.5 + T3 co-primary + adapter | VT wiring (name assignment + curve CSS); `layout-id` registry + snapshot store (co-primary — live/interruptible/concurrent); presence lifecycle (React adapter + vanilla equivalent) |

---

## 5. Phased implementation plan

| Phase | Deliverable | Effort |
|---|---|---|
| **−1** | **De-risk prototype gate — throwaway spikes, run before any `flip.ts` code.** (1) ✅ **size-morph A/B/C — RUN** (real content: main-thread `height` vs naive compositor `scale()` vs `scale` + child inverse-scale). Result: naive scale visibly distorts (avatar → ellipse, text vertically crushed); inverse-scale keeps content crisp but lays it out at *final* size and **clips instead of reflowing**; only main-thread `height` is correct at every size for reflowing content. ⇒ **`spring-layout-height` is the right default; Phase 6 inverse-scale is worth it ONLY for scale-as-a-unit content (media/icons/graphics), never text cards.** (2) ✅ **nested-tree fork — RUN.** four-springs vs one-scalar-`progress` + `applyTreeDeltas` on a 3-level tree. Result: **neither pole; the hybrid.** Naive four-springs drift 24 px (CSS composition drags the child by the ancestor's live scale); Motion's single scalar is exact but loses per-axis physics (37 px off an anisotropic target) and **destroys ~1120 px/s of momentum on a mid-flight redirect**; four per-axis springs **+ per-frame `applyTreeDeltas`** = machine-zero drift *and* momentum preserved. ⇒ **`flip.ts` owns a projection tree (per-element springs reconciled top-down each frame), not independent per-element transforms.** Settles §7 Q8. (3) ✅ **layout-velocity discrimination — RUN.** carried (re-seed live *x,v*) vs from-rest (Motion's `velocity:0`) on an interrupted move, only the redirect seed differing. Result: **perceptible, and carrying it is FREE.** Spatial divergence is **target-independent ~28 px** (linearity: carried−rest = `v₀·impulseResponse`, independent of new target); momentum overshoots a reversal by ~19 px and **banks a 90° turn** (visible arc); from-rest has a **full velocity-discontinuity "hitch"** (1075→0 px/s) even when the paths nearly overlap. All effects ∝ |v| at redirect ⇒ big for gestures (guaranteed high-v release), small near settle. **Cost is inverted:** the analytical solver carries velocity by *default* (`set()` preserves it — the no-seam property); Motion's `velocity:0` is the *extra* code. ⇒ **keep velocity-carry as the default; gesture velocity stays the headline (§0); a `velocity:0` opt-out is the only thing worth adding, for Motion-parity.** Settles the connoisseur flag: it's not opt-in cost, it's the free default. | S (~2–3 d; gates everything below) — ALL THREE RUN |
| **0** | Non-uniform scale (`scaleX`/`scaleY`) + `origin` option in `bindTransform`; keep `setScale(s)=setScaleXY(s,s)` so existing centered demos (`showcase.ts`, `landing.ts`) are untouched. Regenerate `verify-handoff` assertions. | S–M (~1–2 d) |
| **1** | **`bindFlip` position-only FLIP driver** (the centerpiece): `first()`/`last()`/`animate(mutate)`, untransformed-box recovery, rebase-position/keep-velocity via `set(0,{from})`, `readSpringParams` wiring, reduced-motion jump. Verify per "test the view, not the model": assert invert delta = `firstLeft−lastLeft`, and assert **velocity continuity** across an interrupt seam (no first-derivative discontinuity in painted position). | M (~2–3 d) |
| **2** | Plugin vocabulary (`spring-layout` / `spring-layout-height` / `spring-presence` `@utility`+`@property`) + `ResizeObserver` **passive auto-driver** (AnimateLayout) shipping **position + main-thread height only (no distortion)** + crossfade stacking CSS. **Hard requirement:** the passive driver continuously caches each tracked element's last-known rect (the First) and refreshes it after every settle (§3.4.1) — without it, first-animation-per-element pops. `spring-layout-size` is registered but **warns/no-ops until Phase 6**. | M (~2–3 d) |
| **3** | `createLayoutGroup` **batched scheduler** + `MutationObserver` reorder → true sibling-move FLIP (AnimateLayoutGroup) + velocity-aware drag-to-reorder. | M–L (~3–4 d) |
| **4** | **Presence**: `spring-exit-*` + `springExit()→Promise` built on the **snap/reduced-motion-safe `settle()` helper** (§3.4 — resolves synchronously when already at rest, so it never hangs on `set()`'s snap-to-rest or a reduced-motion jump) + deferred-unmount `<SpringPresence>` React adapter + vanilla imperative equivalent. | M–L (~3–4 d) |
| **5** | **Shared-element morph — two co-primary paths** (§0.1). *VT lane* (cheap, for static/leaf/top-level/one-shot swaps): assign `view-transition-name`s, wrap the swap in `startViewTransition()`, style `::view-transition-group(*)` with baked `linear()`. *Registry lane* (for the live/interruptible/concurrent morphs VT can't serve): `layoutId` registry (`src/tw-spring/shared-layout.ts`), **driven** by `register`/`claim` hooks (adapter or intercepted nav), *not* a passive scanner (§3.4, `FEASIBILITY.md:74`); snapshot store, retain-on-unmount, claim-on-mount morph/crossfade; scroll/transformed-ancestor coordinate handling. | S VT lane / L registry lane (~1–2 d + ~4–6 d) |
| **6** | **Size-FLIP with child inverse-scale correction** — the genuinely hard part, activating the `spring-layout-size` utility stubbed in Phase 2 (compositor-friendly `scaleX/scaleY` + `scale(1/sx,1/sy)` on children; bake non-uniform scale into WAAPI handoff). **Scoped by the Phase −1 spike to scale-as-a-unit content only** (media/icons/graphics/whole-card zoom) — inverse-scale clips rather than reflows, so it is *not* a substitute for `spring-layout-height` on text/reflowing cards, which stays the default. Ship as labeled beta. | L–XL (~1–2 wk) |
| **7** | **0 KB static enter** (`@starting-style` + baked `linear()`) + verify harness (FLIP correctness, interrupt velocity-carry, layout-thrash budget, reduced-motion jump, unmount-promise timing) + unify plugin entry to `@import` the generated Tier-1 CSS (the standing README gap). | M (~2–3 d) |

**Recommended sequence: Phase −1 first** — the three spikes gate the two decisions that are expensive to
reverse (size-morph → does Phase 6 exist; tree representation → §7 Q8). **Then Phase 0 + Phase 1**, the
highest-value, most novel slice and immediately demoable. Lead that demo with the **gesture** case — a
drag-fling that carries momentum into its settle, beside a CSS-transition version that dead-stops — not
the layout-redirect case; the gesture win is the one users feel (§0).

---

## 6. Risks

- **Size-FLIP child inverse-scale is genuinely hard** (nested transforms, border-radius, text
  baselines, nested FLIP parents) **— and the Phase −1 spike showed it doesn't even solve the general
  case**: inverse-scale keeps content crisp but lays it out at the *final* size and clips instead of
  reflowing, so for text/reflowing content it's a different (often worse) visual contract than
  main-thread `height`, not an upgrade. Scope v1 to position-only; keep `spring-layout-height` the
  default; ship inverse-scale size-FLIP as a labeled beta *for scale-as-a-unit content only*.
  *(This is the part Motion spent years hardening — and still applies inverse-scale only where content
  is meant to scale as a unit.)*
- **Untransformed-box recovery assumes tw-spring is the sole author of the element's transform** —
  breaks under CSS zoom, percentage transforms, or a transformed ancestor also being FLIPped. Needs a
  documented contract + sub-pixel-rounding tests. **Fallback when the assumption breaks** (this is
  Motion's `removeBoxTransforms` approach, worth keeping in reserve): momentarily reset our transform to
  identity, re-measure the true box with `getBoundingClientRect`, then restore — one forced reflow, but
  exact, and it degrades gracefully where the analytic subtraction would drift.
- **Framework-less auto-EXIT can't animate an already-removed node** (a `MutationObserver` childList
  removal fires *after* the node is gone). Auto mode covers enter + move; exit needs the framework
  adapter's deferred unmount or an explicit `await springExit(el)`. State this plainly.
- **The passive auto-driver has no First on an element's first frame** unless it pre-caches geometry:
  a `ResizeObserver`/`MutationObserver` fires *after* the change, when the element is already at Last.
  The driver must continuously cache each tracked element's last-known rect and refresh it after every
  settle (§3.4.1); skip this and every element pops on its first animation. Cold-start (first observe)
  legitimately has no prior rect — seed it from the current box and animate from the *next* change.
- **Awaitables must never hang on a snap-to-rest.** `set()` short-circuits to rest without firing
  `onRest` for sub-`restDist` moves (`spring-core.ts:170`), and reduced-motion `jump()`s bypass the
  eval loop entirely. Any Promise (`animate`, `springExit`, group completion) must be built on the
  `settle()` helper that resolves synchronously when already at rest — never on a bare `onRest`.
- **`bindTransform` origin/scale change risks the existing centered demos** — origin + non-uniform
  scale must be strictly opt-in with `setScale(s)` preserved.
- **Batched measure/invert must be disciplined** — interleaving reads/writes across a large group
  causes forced synchronous layout (thrash). The scheduler must guarantee read-all-then-write-all.
- **Compositor handoff × reduced-motion × hidden-tab** must compose seamlessly — reuse but re-test the
  existing `COMPOSITOR_OK` / `prefersReducedMotion` guards under interrupt.
- **Shared-element across scroll/sticky/fixed/transformed ancestors** changes what
  `getBoundingClientRect` means — needs viewport-relative math + scroll compensation.

---

## 7. Decisions to make (open questions)

1. **React adapter**: ship first-party in-repo (separate entry, core stays dep-free) or only document
   the ~30-line deferred-unmount pattern?
2. **Scale channel space**: rebase in linear space (simple, slight velocity-units mismatch) or log
   space (cleaner velocity semantics)? Decide by A/B on a bouncy expand.
3. **`spring-layout` default axes**: position-only, with `spring-layout-height` (no distortion) and
   later `spring-layout-size` (scale) as explicit opt-ins — or auto-detect changed axes (ergonomic,
   can surprise)?
4. **Shared-element default**: continuous MORPH (needs size-FLIP) or CROSSFADE-in-place (cheaper)?
   Possibly per-id modifier.
5. **Per-channel physics**: allow a stiffer scale than translate, or one param set per element for
   "one source of truth" simplicity?
6. **Expose `settleTime` as a public duration** for frameworks that truly need a number up front,
   without reintroducing the `setTimeout`-guess anti-pattern?
7. **A duration knob for layout springs** (§3.3): do we add a `visualDuration + bounce` → physical
   reader (routing through the existing `resolveSpringParams`) so `spring-duration-*` *could* tune a
   FLIP, or keep FLIP feel strictly physical (`stiffness`/`damping`/`mass`) and leave duration to the
   entrance layer only? Adding it means a new reader, not a wiring change to `readSpringParams`.
8. **~~Tree representation — the expensive one~~ — RESOLVED (2026-07-01): it is the hybrid.** The
   nested-tree spike (scratchpad `nested-fork.html`, physics ported verbatim from `solver.ts` so the
   spike *is* the runtime) ran both poles + the hybrid on one 3-level tree (G→P→C, per-axis physics
   x=snappy/y=gentle) and measured two orthogonal numbers — composition fidelity (painted deepest-child
   anchor vs its intended per-axis path) and momentum carried through a mid-flight layout redirect:

   | model | composition drift | momentum through redirect | verdict |
   |---|---|---|---|
   | **A** — four springs, CSS-composed, *no* reconcile | **24.1 px** (ancestor scale drags the child) | preserved (per-axis springs) | ✗ nesting visibly wrong |
   | **B** — one scalar `progress` + `applyTreeDeltas` (Motion) | exact nesting, but **37 px** off an anisotropic target (no per-axis physics) | **−1120 px/s lost** (velocity→0) | ✗ kills the headline |
   | **C** — four per-axis springs **+** per-frame `applyTreeDeltas` | **2.8e-14 px** | preserved to ~1 % | ✅ passes both |

   The provisional "four springs" was *half* right: the **springs** are right (per-axis physics +
   per-element velocity are exactly what B forecloses and what gesture continuity needs), but "let CSS
   compose the tree" is wrong (24 px drift). Resolution: **four velocity-carrying springs per element
   behind a shared per-frame `applyTreeDeltas` reconciliation** — the same top-down projection walk
   Motion runs, driven by four springs per node instead of one scalar. The spike also *sharpened* the
   guess the old text made ("a per-element `progress` scalar carrying its own velocity channel"): a
   single per-element scalar still collapses anisotropy and still stalls on redirect — it must be
   **four per-axis channels**, not one. This is now baked into §3.1; `flip.ts` owns a projection tree,
   not a bag of independent transforms.
9. **~~Preset semantics vs Apple's chart~~ — RESOLVED (2026-07-01).** Adopted Apple's convention:
   `smooth` is now **`bounce: 0`** (no overshoot — "smooth" names the *absence* of bounce). `gentle`
   stays zero-bounce but slower (`visualDuration 0.6` vs smooth's `0.5`), so the two remain distinct by
   duration; `snappy` (0.1) and `bouncy` (0.5) unchanged. `src/spring/presets.ts` edited and
   `springs.generated.css` / `curves.generated.ts` regenerated via `scripts/gen-springs.ts` (smooth
   curve now peaks at exactly 1.0).

---

*Reverse-engineering + design produced from the real source of both codebases. The mechanism claims
in §1 are verified against `openai/apps-sdk-ui@main`; the API feasibility in §3.1 is verified against
`tw-spring/src/spring/spring-core.ts`.*
