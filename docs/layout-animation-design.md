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
     `velocity: 0`** — now source-confirmed (round 2): `motion-dom@12.42.2`'s
     `create-projection-node` `startAnimation()` passes `velocity: 0` into **every** layout projection
     animation, redirects included, and since `motion-dom` is the shared framework-agnostic engine the
     same zeroing covers Motion's *paid vanilla* `animateLayout` (Motion+ early access). Vaul/Sonner
     drop velocity even at gesture release. But note the **inverted cost** — our analytical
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
**Measurement** (it diffs the rects) and **Ownership** (it defers the unmount). **The spring-styling
bet EXECUTES ✅ (`docs/spikes/rd2-vt.html`, Chrome 149):** a 49-stop baked `bounce-70` `linear()` rule
lands on the UA's group animation and drives the *painted* trajectory to **0.00 px deviation** from the
analytic spring (screencast-measured overshoot peak 568 px vs 568.9 px analytic), with per-call
duration via an inherited `--vt-dur` custom property — real overshoot, which no default `ease` can
produce.

But it buys those on strict terms — and the terms are exactly where a spring library's hardest cases
live. **(These terms are now EXECUTED, not asserted: `docs/spikes/rd2-vt.html`, Chrome 149,
2026-07-01 — ✅ marks a measured fact.)** A View Transition **(a)** is a **fixed-duration snapshot
tween** ✅ (the UA emits static rect→rect keyframes on a pseudo-tree overlay), so retargeting
mid-flight restarts from rest (no **Continuity**) — measured *harsher* than this doc predicted: a
re-fire at the overshoot peak hard-cuts **134.5 px** to the *first transition's END state* (not even
its painted mid-flight position) and animates from there; `skipTransition()` behaves identically, and
VT1's `finished` promise resolves rather than rejects, so the cut is silent. **(b) The freeze is
NARROWER than this section first claimed** ✅: only **old** snapshots are static images — **new**
snapshots (root *and* named elements) render **live**, page rAF keeps firing at full display rate
throughout, and the capture render-pause is **~1 vsync**, not the duration. The honest Liveness cost
for a live `<video>`/`<input>`/`<canvas>`/`<iframe>` hero is the *frozen old-snapshot crossfading on
top of it* — plus (c) below — not a frozen page. **(c)** It holds a **single, document-global lock —
and the binding resource is INPUT** ✅: one transition at a time, no per-item stagger (no
**Coordination**), and the page is **click/hover-dead for the full duration**. Since spring curves
want 1–2 s settles, a VT-lane spring makes the whole document unresponsive for that long; the
widely-cited `::view-transition{pointer-events:none}` hatch **alone does not work** on Chrome 149
(the rule verifiably applies, hits still land on `<html>`) — it takes that rule **plus
`:root{view-transition-name:none}` together** to restore interactivity mid-flight. **(d)** It lifts
snapshots into a document-level top-layer pseudo-tree, so it **flattens z-index/stacking, ignores
`overflow:clip` / `clip-path` / `border-radius` on ancestors, and breaks under `mix-blend-mode`, 3D
transforms, and fixed/sticky ancestors** — none of which you can patch, because you don't own the
overlay.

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
  *worst* case (a measured 134.5 px hard-cut on every re-fire + input-dead while active — rd2-vt; the
  capture render-pause itself is only ~1 vsync), so continuous resize stays on the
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
VT's *cost* — almost-free, just above raw CSS — not its power. **Support correction (source-checked
2026-07-01):** `linear()` (Chrome 113 / FF 112 / Safari 17.2 — 88.22% global) is **no longer broader**
than same-doc VT (Chrome 111 / Safari 18 / **FF 144, Oct 2025** — 88.64%); the two are near-equal with
*disjoint gaps* (Safari 17.2–17.x and FF 112–143 have `linear()` but no VT; **Chrome 111–112 has VT but
no `linear()`**). Two consequences: **T1 stays the floor** (the union argument survives — the baked
curve animates rest-to-rest wherever `linear()` exists, VT or not), and the **T1.5 lane must
feature-gate on `linear()` support, not on `startViewTransition` presence** — a VT-capable browser is
not guaranteed to honor the spring curve. (Cross-document VT remains Chromium+Safari only; Firefox's
tracking bug is open, unshipped through FF 152.)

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
**No new physics.** Each element owns four scalar springs from `makeSpring`, all running in **px** —
`dx`, `dy`, `dw`, `dh` (position and size *deltas*; **scale is never a spring** — the assigned writer
derives `sx = w_painted / w_layout` at write time, §3.6 px basis) — plus an optional `opacity` spring
for crossfade. But for a **nested** tree those per-element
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
the spring VALUE is `painted − layout` **in px on every channel** (x, y, w, h), the spring TARGET is
always identity `(0,0,0,0)`, and a layout change only ever moves the *layout frame*. So to keep the painted position
continuous we **rebase the spring POSITION by the frame jump and never touch spring VELOCITY.**

```ts
// First: snapshot the untransformed layout box. Because WE wrote every px of the
// transform, recover it analytically from the painted rect — no reflow, no transform-strip hack.
function first() {
  const r = el.getBoundingClientRect();
  L0x = r.left - dx.value;  L0y = r.top - dy.value;
  L0w = r.width - dw.value;  L0h = r.height - dh.value;   // px basis: painted = layout + delta, so
                                                           // recovery is SUBTRACTION (the old ratio
                                                           // basis divided by scaleX.value here)
}

// (caller mutates the DOM: reorder, mount/unmount a sibling, toggle a size class, swap routes)

// Last: recover the new box, rebase position by the reflow delta, release toward identity.
function last() {
  const r = el.getBoundingClientRect();
  const L1x = r.left - dx.value, L1y = r.top - dy.value;
  // set(target, { from }) moves position AND target in one call; velocity is PRESERVED (not passed).
  dx.set(0, { from: dx.value + (L0x - L1x) });   // classic invert delta when at rest; momentum-carrying when mid-flight
  dy.set(0, { from: dy.value + (L0y - L1y) });
  // (size axes now UNIFORM with position under the px basis (§3.6): dw.set(0, { from: dw.value +
  //  (L0w - L1w) }) — the same px rebase, no ratio math; position-only by default; see §3.4)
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

> ✅ **The no-flash invariant is EXECUTED, not asserted** (2026-07-01, Chrome 149 —
> `docs/spikes/rd2-invert.html`, CDP-screencast pixel detector validated by a deliberate-flash
> control: double-rAF = exactly 1 caught flash frame). Zero un-inverted painted frames on a 400 px
> jump for **same task, microtask, and single-rAF** boundaries — even with a 100 ms main-thread block
> *between* mutation and invert. The guarantee is **event-loop semantics** (rendering steps cannot
> interleave a running task), not a race won by writing fast. The safe envelope is exactly that
> contract: any **timer or double-rAF** deferral paints a real flash (`setTimeout(0)` flashed in
> 64–80% of repeats; double-rAF = one *guaranteed* un-inverted frame — which is what OpenAI's 2-rAF
> gate ships, sharpening §2's critique). Framework-integration warning: awaiting *anything* between
> mutation and invert is a majority-odds visible flash; if a boundary is unavoidable, use rAF (measured
> paint-safe), never a timer.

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
  // The optional `release` makes "fling into the new layout" ATOMIC (foundations audit, O10): the
  // caller hands the gesture's release velocity WITH the mutation, so the seed carries it in one step
  // instead of two imperative calls racing a frame boundary. (Capability existed via §3.2 mode 2;
  // this is the API shape that makes it a single move.)
  animate(mutate: () => void, opts?: { release?: { el: HTMLElement; vx: number; vy: number } }): Promise<void>;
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
shared.register("hero", elA);          // explicit lifecycle hook: on unmount, elA's LIVE CHANNEL STATE is retained
shared.claim("hero", elB);             // explicit lifecycle hook: elB adopts that state and continues the motion
//   ── or ── a framework adapter calls register/claim from unmount/mount effects
// ⚠️ IDENTITY-KEYED STATE, not rect-keyed (foundations audit, 2026-07-01 — two of three blind
// re-derivations independently committed to this and the diff confirmed our rect-only draft
// CONTRADICTED our own charter): §0.1 assigns this lane the INTERRUPTIBLE shared morphs ("grab the
// card back mid-flight"), but retaining only elA's last RECT restarts elB from rest — the exact
// velocity-discontinuity hitch spike #3 measured and this product exists to remove. So the registry
// retains the outgoing element's live per-channel (x, v) keyed by layout-id; claim() REBINDS the
// render target: rebase each channel's POSITION into elB's layout frame (the §3.1 rebase invariant,
// applied across elements) and NEVER touch velocity. A shared morph interrupt is then the same code
// path as a same-element interrupt.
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
  every handled observation — `L0 := the just-recovered L1` at each passive `last()`, NOT only at
  settle** (mirroring `FEASIBILITY.md:248`; the settle-gated version of this rule was overturned by
  re-adjudication: a second resize arriving *before* rest would rebase from a doubly-stale First and
  pop by the prior delta — worst in exactly the continuous-resize case the passive driver owns). Miss
  the cache entirely and the very first animation of every element has no origin to invert from and
  simply pops. This cached-lastRect contract is a hard requirement of the passive path, not an
  optimization — it is called out again in Phase 2 (§5).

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

### 3.6 Phase 0 — building it without foreclosing (the seam architecture)

The spikes resolved *which* physics to build (four per-axis springs + `applyTreeDeltas`, §7 Q8).
They did **not** license us to hard-code that choice through the whole engine. The design goal for the
first implementation is **reversibility where we're still uncertain, and commitment where we're not** —
so that as we learn from real usage we can swap a contested part without a rewrite, and so that we don't
pay the tax of abstracting the parts that are already settled. Over-abstraction is itself a local
maximum: a mesh of interfaces around a core we never end up changing is as much a trap as a monolith.

#### Seam only where a decision is contested

A *seam* is a named boundary you can replace the far side of. Every seam costs indirection, so we place
them **exactly and only** where a spike proved the decision is real and contested — nowhere else.

| Stage / concern | Status | Seam? | Why |
|---|---|---|---|
| **Settled physics core** (`spring-core.ts` + `solver.ts`) | **Settled** — closed-form solver, carries `(x,v)`, verified across three spikes | **None** | Changing this means changing the product. Abstracting it buys nothing but a layer to read through. |
| **Measure** (`first()` / `last()` — where the box comes from) | Soft — two known paths (imperative synchronous vs passive cached-First, §3.4.1). **Co-churns with the channel basis** — see the note below. | **Soft** (strategy, not a swap point) | Both paths exist and are stable; parameterize, don't abstract into a policy object. |
| **Represent** (how many springs, per element; px basis) | **Contested — RESOLVED by spike #2 to four per-axis, px-valued** | **Contract-tested COMMIT** (not a swap point) | The spike settled it *against the moat itself* (scalar progress loses −1120 px/s) — no survivable observation reopens it, so a swap-interface here is reversibility theater. The `FlipUnit` interface is the commitment's *contract*; the standing metrics are its *guard*. See the ⚠️ below. |
| **Plan** (classify/route/carry: kind, size mode, tier, carried velocity) | **Contested in practice** — routing heuristics, VT gating, and mode choice are exactly where product learning will land | **Hard — a pure `NodePlan[]` function** | Two of three blind re-derivations independently invented this stage; without it the routing logic smears across bindFlip/group/presence/registry. Pure over plain rects → table-testable with no DOM. |
| **Reconcile** (how nested elements compose) | **Contested — RESOLVED to `applyTreeDeltas` divide-out-parent** | **Hard — behind the per-node *reduce*, inside a generic tree walk** | The naive "let CSS compose" pole drifts 24px; the reconciliation walk is a real algorithm with a real alternative. The contested decision (divide-out vs let-CSS-compose, spike #2's 24px→machine-zero) lives entirely in the **per-node reduce**; the top-down ordering/accumulation around it is generic orchestration (the `ProjectionTree` walk). |
| **Drive** (rAF main-thread vs WAAPI compositor handoff) | Soft — handoff already built + verified (0.18px seam, `verify-handoff.ts`) | **Soft** | Route by case (continuous → rAF, settle arc → WAAPI); a boolean, not an abstraction layer. **Two rules re-adjudication added:** (1) **absorb-before-read** — while an element's arc is committed to WAAPI, its springs are parked (`x` at target, `v=0`); any `first()/last()/desired()/velocity()` read MUST reclaim via `absorb()` first, or it recovers a layout box wrong by the live arc offset and reads `v=0`. The walk and the measure path own this obligation, not the caller. (2) **Handoff is scoped to cluster roots / flat elements** — per-element WAAPI keyframes inside a `reconciledReduce` subtree are composed by CSS, reproducing exactly the let-CSS-compose drift (~24px transient, spike #2) the walk exists to kill; nested composited settles stay OFF until a composed-curve bake passes the same 0.18px seam standard. |
| **Settle** (rest detection + cleanup) | Settled — `settle()` helper contract (§3.4) | **None** | One correct implementation; snap/reduced-motion edge cases already specified. |

**Seam honesty (revised by the foundations audit).** The earlier draft claimed two "hard seams"
(represent behind the `FlipUnit` interface, reconcile behind the `reduce`). Three blind re-derivations
unanimously chose a different posture — **commit the spike-settled physics outright and guard it with
pinned conformance tests, not swappable interfaces** — and the diff adjudicated in their favor, for a
reason our own doc half-stated ("over-abstraction is itself a local maximum"): the `FlipUnit`-swap
story insures a reversal that is *product suicide*. The only named alternative (one-scalar-progress)
failed the spike **on the moat** (−1120 px/s); no survivable observation reopens it, so an interface
held open for that swap is reversibility theater. The honest inventory:

1. **Represent** is a **contract-tested commitment**: four px-basis springs per element, the
   `FlipUnit` interface as its *contract*, and the standing metrics (below) as its *guard*. We keep the
   interface for testability and discipline — not because we expect to swap it.
2. **Reconcile** keeps its real seam: the **per-node `reduce`** inside the generic **`ProjectionTree`
   walk**. This one is genuine — `flatReduce` does real staging work for the build order, and the
   walk/reduce split localizes the one algorithm with a live alternative.
3. **Plan** is the *new* hard seam (above) — the stage the blind designs showed is the most
   contested-in-practice, and the purest to test. The indirection budget the represent "seam" was
   spending belongs here.

> ⚠️ **What is committed, not reversible (say it out loud).** Two things: (1) the **written-transform
> shape** — axis-aligned `{tx, ty, sx, sy}` about origin `0 0`; (2) the **px channel set** `{x, y, w,
> h}`. No seam isolates them. Adding a **rotate/skew** channel (the decision log's own reopen trigger)
> is a deliberate **sweep**: it touches `Transform`/`IDENTITY`, `FlipUnit.desired()/velocity()`, the
> `first()/last()` measure math, *and* the divide-out algebra itself — per-axis scalar division is only
> valid for the axis-aligned translate+scale subgroup; a rotated ancestor rotates the child's
> translation basis, forcing a full 2×3 affine inverse. This is the honest boundary of the optionality:
> the *nesting strategy* and the *routing logic* are reversible cheaply; the *shape of the transform*
> is not. We commit on spike #2's evidence and price the reopen explicitly.

#### The five-stage pipeline

Every FLIP, in any tier, is the same pipeline. Naming the stages is what lets us seam precisely instead
of vaguely:

```
measure → plan ─────────→ represent → reconcile ───────→ drive → settle
 first()   NodePlan[]:     4 px-basis  ProjectionTree walk   rAF /   rest +
 last()    kind/mode/      channels    calls reduce/node     WAAPI   cleanup
 §3.4.1    tier/carry      per el      (walk generic;        §3.4    §3.4
           (pure fn)       §7 Q8       reduce = seam)
 [soft]    [HARD: pure     [contract-  [HARD: reduce is      [soft]  [none]
            + table-        tested      swappable, walk is
            testable]       commit]     not]
```

**The `plan` stage (added by the foundations audit — two of three blind re-derivations independently
invented the same module).** A **pure function** `(firstRects, lastRects, liveState, config) →
NodePlan[]`, where each `NodePlan` records what was decided for one element: *kind* (move / enter /
exit / shared), *mode* (reflow vs scale for size), *tier* (CSS / VT / runtime), and the *carried
velocity* threading into the seed. Before this stage existed, that logic had nowhere to live and would
have smeared across `bindFlip`, the group scheduler, presence, and the registry — exactly the
distribution our seam discipline forbids. Because it's pure over plain rects, it is **table-testable
with fabricated data, no DOM** — the cheapest-to-test, most-contested-in-practice logic in the engine
gets the strongest test story. The tier router (below) lives *inside* plan.

The **reconcile stage is a generic top-down `ProjectionTree` walk** — it owns tree membership,
parent-first ordering, and per-frame accumulation, and calls a **per-node `reduce`** for each unit. The
*reduce* is the swappable seam; the *walk* is fixed orchestration. Crucially, the walk **exists from day
one** even in the flat product: with a flat tree every node's `parentAccumulated` is `null` and the
`flatReduce` returns `desired()` unchanged, so the walk is an **identity pass, not absent code**. That
is what lets tests pin the walk before nesting is ever activated (§7 Q8's expensive decision stays
un-baked while its carrier is already load-bearing and green). Activating nesting swaps *only the
reduce* — the walk it runs inside was there and tested all along.

#### Skeleton — types and stubs, no behavior (this is design, not implementation)

> **Status (2026-06-30): SUPERSEDED by the real implementation.** `src/spring/flip.ts` now ships the
> Phase 1 position-only pipeline against these exact shapes (`FlipUnit`, `NodeReduce`, `ProjectionTree`,
> `bindFlip`), plus decisions the sketch left open: microtask-coalesced drive with a same-task flush in
> `animate()`, the batched measure/seed split (all Lasts before any rebase — the nested-measurement
> hazard), and event-scoped `rawReflow`. Phase 0 (`setScaleXY` + `origin` in `bindTransform`) landed in
> `spring-core.ts`. Both passed a standardized adversarial review (6 critics → 23 findings → 21
> survived refutation, all applied): notable hardening — composited `stop()` must `render()` after
> `absorb()` (paint reverts to the stale pre-arc inline style), `absorb()` callers must re-drive scale
> (`resumeScale()` on the `{raf:true}`/`jump()` paths), reentrancy fence on `animate()`, `mutate()`
> errors surface via the promise while the partial mutation still animates, one-binding-per-element,
> and `dispose()` restores claimed inline styles. Pinned by `verify-flip-clock.ts` (17 closed-form
> clock tests), `verify-flip.ts` (browser integration), `verify-transform.ts` (Phase 0 + review pins).

```ts
// src/spring/flip.ts — SKETCH. Types + stubs only. Phase 0.
import { makeSpring, type Spring } from "./spring-core.ts";

export interface Box { x: number; y: number; w: number; h: number; }   // screen-space, transform-FREE
// Transform is an axis-aligned translate+scale, applied about the element's own layout top-left
// (transform-origin: 0 0). NOTE: this WRITTEN-transform shape is a COMMITMENT, not a seam (see note).
export interface Transform { tx: number; ty: number; sx: number; sy: number; }
export const IDENTITY: Transform = { tx: 0, ty: 0, sx: 1, sy: 1 };

// SPRING BASIS: PX, NOT RATIOS (foundations audit, D2 — one blind architect derived this and the
// diff showed it strictly dominates; adopting it dissolved old §7 Q2). The four springs per element
// run in PX on {x, y, w, h} — position AND size. Scale is NOT a spring; it is DERIVED at write time
// by whichever WRITER the plan assigned: the scale writer paints sx = w_painted/w_layout on the
// compositor; the reflow writer paints width/height px on the main thread. Consequences: (1) height
// mode and size mode are ONE representation — the Phase 2 / Phase 6 split is two writers, not two
// spring systems; (2) velocity survives a mode switch (breakpoint flips reflow→scale mid-flight: same
// spring, same (x,v), the writer changes — a ratio-basis spring cannot do this); (3) no log-vs-linear
// question (springs never run in ratio space); (4) stiffness acts on px displacement, so feel is
// size-consistent across small and large elements.

// A FlipUnit is ONE element's px-basis springs (four channels, §7 Q8) plus the measure/rebase
// lifecycle. The interface is a CONTRACT guarded by conformance tests — not a swap point we expect
// to exercise (see the seam-honesty note below). It does NOT know how it composes with a parent —
// that's the reduce's job.
//
// COORDINATE-FRAME CONTRACT (load-bearing — an adversarial review found the earlier interface could
// not actually implement Reconciled without this): desired() and velocity() are in SCREEN space,
// as if the element had no transformed ancestor. layoutBox() is the element's UNTRANSFORMED layout
// box in screen space (its top-left is the transform-origin the written transform is applied about).
//
// ⚠️ NESTED MEASUREMENT HAZARD (geometry review): §3.1's analytic recovery `L0w = r.width -
// dw.value` subtracts out only THIS unit's own delta (basis-independent hazard — the old ratio form
// `r.width / scaleX.value` had it identically). If first()/last() runs while an ANCESTOR is
// mid-scale, getBoundingClientRect returns the ancestor-scaled box, so the recovered "untransformed"
// box is wrong by the ancestor factor (e.g. ancestor at 2× → recovered width is 2× the true layout
// width → a spurious 50% shrink is sprung). Since interruptible nested motion is the whole point, this
// WILL happen. Recover in the parent's local frame (divide out the current ancestor chain), or measure
// the child's layout box from the parent's cached layout box — never straight off gBCR for a nested node.
export interface FlipUnit {
  readonly el: HTMLElement;
  first(): void;                 // snapshot untransformed layout box BEFORE caller mutates the DOM
  last(): void;                  // recover new box; rebase spring POSITION by reflow delta, keep VELOCITY
  desired(): Transform;          // screen-space transform THIS element wants this frame (writer-derived from px channels)
  velocity(): { vx: number; vy: number; vw: number; vh: number };   // px/s — all four channels in px
  layoutBox(): Box;              // untransformed layout box (origin for divide-out); already held after first()/last()
  settled(): boolean;
  redirect(): void;              // re-aim mid-flight; carries velocity by DEFAULT (spike #3 — free)
  dispose(): void;               // see DISPOSE ORDERING below — cascades in a reconciled tree
}

// THE RECONCILE SEAM is this per-node reduce — NOT the whole stage. It answers ONE question:
// given a node's screen-space intent, its layout origin, and its parent's already-composed screen
// transform, what LOCAL DOM transform makes it land on-target? The tree walk that orders nodes
// parent-first and threads parentAccumulated through is the generic ProjectionTree below, not this.
export interface NodeReduce {
  // childBox.{x,y} is the child's transform-origin in screen space — REQUIRED to re-express the
  // divided-out screen affine as a CSS transform about origin 0 0 (the C_L·(1−sc) term).
  (unit: FlipUnit, parentAccumulated: Transform | null, childBox: Box): Transform;
}

// v1 reduce: flat. Ignores parentAccumulated; desired() IS the written transform. On a flat tree
// this is an identity pass through the SAME walk the nested case uses (parentAccumulated always null).
export const flatReduce: NodeReduce = (unit) => unit.desired();

// Nesting reduce: the resolved hybrid (§7 Q8) — divide the parent's accumulated screen transform out
// of the child's desired screen transform, then re-express the result as a local transform about the
// child's origin: t = a − childBox.origin·(1 − s). Unbuilt in Phase 0: the seam exists so the walk
// can be tested; the body waits for the nesting phase.
//
// ⚠️ SCALE-0 SINGULARITY (geometry review): the per-axis divide `Csx = desired.sx / parent.sx` → Inf/NaN
// when a parent scale spring is at/near 0 — which a bouncy `scale 0→1` enter or a collapse-to-point hits
// on its FIRST frame, and a bouncy overshoot can even drive sx < 0 (handedness flip). Geometrically the
// child would need infinite scale to hold screen-size inside a point-sized parent, so the paint is
// genuinely undefined there. Guard it: clamp |parent.sx| ≥ ε and hold/suspend divide-out for descendants
// while an ancestor scale is within ε of 0; document nesting divide-out as undefined through a collapsing ancestor.
export const reconciledReduce: NodeReduce = () => {
  throw new Error("reconciledReduce: not implemented until the nesting phase");
};

// THE RECONCILE STAGE OWNER (generic; exists from day one). Holds the projection tree — units +
// parent edges — and runs the per-frame top-down walk, accumulating each node's transform and
// handing children their parent's result. It is NOT swappable; only the reduce it calls is.
export interface ProjectionTree {
  add(unit: FlipUnit, parent?: FlipUnit): void;
  remove(unit: FlipUnit): void;                 // cascades: see DISPOSE ORDERING
  walk(reduce: NodeReduce): Map<FlipUnit, Transform>;   // top-down; returns each node's LOCAL transform to write
  // CONTRACT: the parentAccumulated handed to each reduce must reflect the child's REAL effective
  // ancestor transform (including any static/untracked transformed element between two tracked units),
  // not merely the composition of tracked units — else the divide-out under-corrects mid-flight
  // (self-correcting at rest, but a visible path artifact). Mirrors Motion's removeBoxTransforms (§6).
}

// The PRIMITIVE constructor (renamed from bindFlip to avoid colliding with §3.4's
// bindFlip → FlipController; the primitive returns a FlipUnit, the orchestration returns a controller).
export function makeFlipUnit(el: HTMLElement, opts?: {
  axes?: "position" | "size";          // default "position"; size activates scale channels (Phase 6)
}): FlipUnit {
  throw new Error("Phase 0 stub — design only");
}

// DISPOSE ORDERING (reconciled tree): disposing a unit MUST cascade to descendants — either reparent
// them onto the grandparent's accumulation or refuse while descendants are live — else a child divides
// out a parent transform that no longer exists and jumps. dispose()/remove() must be idempotent and
// detach the unit from the tree BEFORE stopping its springs.
```

`makeFlipUnit` is the **primitive** (returns a `FlipUnit`); the `bindFlip` in §3.4 is the
**orchestration** wrapper (returns a `FlipController`, imperative `animate(mutate)` / passive
`observe()`) built *on top of* one or more units and a `ProjectionTree`. The skeleton above is
intentionally the smaller surface — the two seams (unit interface, node reduce) plus the stage owner —
not the full API.

#### Build order *is* the optionality

Ship the stages in an order where each step keeps the reversible parts reversible and defers every
contested activation until a real case demands it:

1. **Position-only + `flatReduce`, through the real `ProjectionTree` walk.** One element, translate
   springs. Build the *actual* top-down walk now — on a flat tree it's an identity pass, but building it
   here (rather than deferring it to the nesting step) is what makes step 3 a reduce-swap instead of a
   new subsystem. This proves measure → plan → represent → reconcile-walk → drive → settle end-to-end
   **without baking §7 Q8's divide-out math**. Exercise **momentum and interrupt from day one** (that's
   the moat, §0) — `redirect()` on every slice.
   **v1 nested-position rule (re-adjudication caught the gap):** if a tracked *ancestor* and a tracked
   *descendant* both move in one mutation, screen-space seeding + flat writes **double-counts the
   ancestor's delta** (the child mis-paints by the full ancestor travel at frame one). v1 rule: seed
   each tracked element's position springs **relative to its nearest tracked ancestor's delta**
   (subtract the ancestor's reflow delta from the child's). CSS composition of pure *translations* is
   exact — spike #2's drift came from *scale*, which is out of v1's position-only scope — so
   parent-relative seeding under `flatReduce` is correct, not an approximation, until scale channels
   activate in step 2 (where `reconciledReduce` and the divide-out take over for nested cases).
2. **Add size** (`axes:"size"`, scale channels). Still `flatReduce`. Now four channels are live but the
   tree is still flat — anisotropy is exercised, nesting is not.
3. **Add nesting** (`reconciledReduce`). This activates the divide-out math. Because step 1 already
   built and tested the walk, this step swaps **only the reduce** (plus the standing nested-momentum
   test, below) — not the tree ownership, ordering, or accumulation. Honest accounting: the reduce body
   is net-new (the divide-out algebra), but the orchestration it runs inside is unchanged and green.

Each step activates a dormant seam rather than rewriting a committed one — *provided* step 1 pays the
small up-front cost of building the generic walk before it's strictly needed. (Skip that, and step 3
degrades into "write the reduce **and** stand up the whole tree walk," which is the rewrite this order
exists to avoid — an adversarial review flagged exactly this trap.) If usage later teaches us the
reduce choice was wrong, we replace *one `NodeReduce`*, and the pinned tests tell us instantly whether
behavior held.

#### Test-as-contract — the seam's safety net

The reason we can swap internals at all is the house rule **test the view, not the model**: assert on the
*painted transform*, never on animator internals. A test that reads `getBoundingClientRect` / computed
`transform` doesn't care whether the springs are four-per-axis or one-scalar — so it survives a policy
swap and tells us whether the swap preserved behavior. That's what makes the seam real rather than
decorative.

Port these **standing metrics** into the automated suite as the ruler. The first two came from the
spikes; the adversarial review added the last three after showing the first two leave the most
expensive seam and the moat partly unguarded:

- **Composition drift** (spike #2): after a nested morph settles, child's painted box vs its target box.
  `flatReduce` on a nested tree must *fail loudly* (~24px); `reconciledReduce` must pass (~machine-zero).
  This test is what makes the two reduces observably different — and what guards the swap.
- **Momentum-carry, flat** (spike #3): redirect a single element mid-flight; assert carried-vs-from-rest
  divergence (~28px, target-independent) and **no velocity discontinuity** at the redirect frame.
- **⭐ Momentum-carry, nested** (added by review — the missing guard): run the spike-#3 redirect on the
  **deepest child of a nested tree under `reconciledReduce`**. This is the ONLY test that forces painted
  velocity *through* the divide-out walk. Composition-drift is a settled (velocity-independent)
  measurement and flat momentum-carry never touches the walk — so **both can stay green while a nested
  redirect silently loses ~1120 px/s** (model-B behavior, the exact failure the hybrid exists to
  prevent). Spike #2 already measured this number; port its momentum column, not just its drift column.
- **Trajectory shape** (added by review): sample the full painted arc for one bouncy preset; assert the
  overshoot peak and a settle-time bound. The endpoint metrics above say nothing about the *path*, so a
  physics-core knob change could gut the feel (kill the bounce, drag out the tail) with every other test
  green.
- **Opacity/crossfade channel** (added by review): sample the painted opacity of a crossfade pair each
  frame; assert `0 ≤ opacity ≤ 1` and monotonic cross. The transform metrics are blind to a flashed or
  inverted crossfade.
- **Injected `Clock` seam** (foundations audit): the driver takes an injectable clock so headless tests
  replay exact frame sequences (8ms / 33ms / jittered cadences) with the closed-form solver as a free
  oracle — deterministic frame-level tests with no browser. (The solver's exactness is what makes the
  oracle free; an integrator couldn't offer this.)
- **Sleep test** (foundations audit): after a 100-element reorder settles — zero live springs, zero rAF
  scheduled. Guards the shared ticker against the degenerate-spring spin-forever failure mode and
  proves the engine actually idles.
- **CI budget gates** (foundations audit): bundle size as a *failing test*, not a hope — per-tier gz
  budgets asserted in CI; plus the `layout-reads-during-write == 0` fence assertion (§6). Budgets now
  have measured anchors (2026-07-01, esbuild min + gzip): the dependency-free momentum runtime is
  **0.85 kB**; the current v0 `src/tw-spring/runtime.ts` imports motion-hybrid and lands at
  **24.6 kB** — *heavier than motion itself*; competitors: auto-animate 3.2, motion-mini 3.1,
  motion-hybrid 22.6, GSAP core+Flip 36.3, motion/react with layout 42.8 kB. The "lightweight" claim
  is therefore a **budgeted projection contingent on the layout runtime staying motion-free** — which
  is precisely what this gate exists to enforce.
- **No-JS integration test** (foundations audit): a `javaScriptEnabled: false` (or runtime-stripped)
  page asserting Tier-1 enters still animate. §3.5 states the guarantee; this pins it.
- **Painted-pixel flash detector** (round 2): the standing regression for §3.1's no-flash invariant is
  the `rd2-invert` CDP-screencast pattern — decode composited frames and scan actual pixels, with the
  deliberate double-rAF flash as the detector's own control (must catch exactly 1 frame). Measured
  gotcha: rAF-sampling of `getBoundingClientRect` **over-reports** flashes at rAF boundaries (it
  observes pre-paint state), so painted pixels, not rAF samples, are the ground truth here — the one
  place "test the view" means the *compositor's* view, not the DOM's.

#### Decision log with falsifiers

Every hard seam carries, in-doc, the alternative it beat **and the observation that would reopen it** —
so "settled" never quietly ossifies into "unquestioned":

| Decision | Chosen | Beat | Reopen if… | Reopen cost |
|---|---|---|---|---|
| Represent (spring count) | 4 per-axis springs | 1 scalar progress | profiling shows 4 springs/el is a hot path | **Cheap** — swap the `FlipUnit` impl behind its interface |
| **Channel basis** (committed, not seamed) | `{tx,ty,sx,sy}` translate+scale | — | a real case needs rotate/skew (>4 channels) | **Sweep** — `Transform`, `desired()/velocity()`, measure math, *and* the divide-out algebra (per-axis → 2×3 affine). Priced deliberately. |
| Reconcile | `reconciledReduce` divide-out | let CSS compose | a flat-only product ships and nesting never materializes (then delete the reduce + the walk, don't keep paying) | **Cheap** — swap the `NodeReduce` |
| Measure geometry | axis-aligned rect algebra over `getBoundingClientRect` | — | the channel basis gains rotation (co-churns) or a case needs `getBoxQuads`/matrix recovery | **Sweep** — co-changes with the channel-basis row above; the "soft" label is honest only within the axis-aligned-rect regime |
| Velocity | carry by default | `velocity:0` | user testing finds layout-redirect carry feels *wrong* (not just subtle) — demote to opt-in | **Cheap** — add an opt-out flag |

#### Tier router, not a tier ladder

Tiers (§0.1) are **routed by case, not climbed by default**: a static/leaf/one-shot swap takes the
cheap VT lane; a live/interruptible/concurrent morph takes the runtime. The router lives **inside the
`plan` stage** (it emits each `NodePlan`'s *tier* field), **not** as a capability the `FlipUnit`
carries — keeping the physics core blind to tiering.

**Velocity beats VT (added by the foundations audit — all three blind re-derivations independently
added this rule).** Authored caseness *picks* the lane; a **dynamic quiescence predicate vetoes it at
dispatch**: if any participant has a live spring or an active gesture in scope at trigger time, the
router silently takes the runtime tier even for an authored-"VT" case. Without the veto, a
statically-VT-routed swap triggered while a prior morph is mid-flight hands the pose to VT's snapshot
lock — which eats the velocity and forfeits the one promise this product makes. One predicate, cheap,
and it converts §0.1's routing philosophy into an enforceable rule.

---

## 4. Component-by-component mapping

| OpenAI | tw-spring approach | Tier | New work |
|---|---|---|---|
| **Animate** (enter/exit + crossfade) | Enter: 0 KB `@starting-style` + baked `linear()`, upgrading to Tier-3 spring only when velocity matters. Exit: scalar opacity/scale spring whose `settle()`/`animation.finished` resolves a real Promise driving unmount (via the snap-safe helper, §3.4 — never a bare `onRest`). Crossfade: a **one-shot** crossfade can ship as Tier-1.5 VT; for spring feel or an *interruptible* crossfade, absolute-stack the exiting node and cross-spring two opacity channels. | T1 enter · T1.5 one-shot crossfade · T3 exit/interruptible | `spring-exit-*` vocab; `springExit(el)→Promise`; opacity-spring wiring; `@starting-style` emitter |
| **AnimateLayout** (self size) | `spring-layout` on the container; the **passive** `ResizeObserver` driver **continuously caches the previous box as the First** (refreshed after every *handled observation*, not only at settle — §3.4.1), reads the new box as Last, and `bindFlip` springs it. **v1 default = position + main-thread `spring-layout-height` (no child distortion).** Compositor-friendly scale-based size-FLIP (`spring-layout-size`) is **deferred to Phase 6** and warns/no-ops before then. Captain/50 ms/two-interrupted choreography **gone**. A **discrete, user-initiated one-shot** resize may instead ship as Tier-1.5 VT; the `ResizeObserver` passive driver owns **continuous** resize — VT's worst case (measured 134.5 px hard-cut on every re-fire + input-dead while active, rd2-vt). | T1.5 one-shot · T3 continuous/spring | `ResizeObserver` driver + cached-lastRect; height-spring (Phase 2); non-uniform `scaleX/scaleY` + `origin` + child inverse-scale (Phase 6) |
| **AnimateLayoutGroup** (per-item height) | `createLayoutGroup(root)` batched scheduler drives one `bindFlip` per child → **true sibling-MOVE FLIP** (the piece OpenAI never shipped) + velocity-aware drag-to-reorder via `makeVelocityTracker`+`project`. | T3 | batched measure/invert scheduler (thrash-safe); `MutationObserver` reorder detection; per-key tracking; detent wiring |
| **TransitionGroup / SlotTransitionGroup** (keyed keep-alive, deferred unmount) | Split honestly: keyed diff + deferred unmount is a **framework** concern → ~30-line `<SpringPresence>` adapter; physics + `data-*` state is the **vanilla** engine. Shared-element identity is **co-primary, routed by case** (§0.1): **Tier-1.5 View Transitions** for *static, leaf, top-level, one-shot, non-interruptible* swaps; the `spring-layout-id-*` **`register`/`claim` registry** for **live** heroes (video/input/canvas/iframe/scroll), **interruptible/continuous** morphs, and **concurrent** morphs — driven by explicit hooks, an adapter, or an intercepted nav (never a passive scanner, `FEASIBILITY.md:74`). | T1.5 + T3 co-primary + adapter | VT wiring (name assignment + curve CSS); `layout-id` registry + snapshot store (co-primary — live/interruptible/concurrent); presence lifecycle (React adapter + vanilla equivalent) |

---

## 5. Phased implementation plan

| Phase | Deliverable | Effort |
|---|---|---|
| **−1** | **De-risk prototype gate — throwaway spikes, run before any `flip.ts` code.** (1) ✅ **size-morph A/B/C — RUN** (real content: main-thread `height` vs naive compositor `scale()` vs `scale` + child inverse-scale). Result: naive scale visibly distorts (avatar → ellipse, text vertically crushed); inverse-scale keeps content crisp but lays it out at *final* size and **clips instead of reflowing**; only main-thread `height` is correct at every size for reflowing content. ⇒ **`spring-layout-height` is the right default; Phase 6 inverse-scale is worth it ONLY for scale-as-a-unit content (media/icons/graphics), never text cards.** (2) ✅ **nested-tree fork — RUN.** four-springs vs one-scalar-`progress` + `applyTreeDeltas` on a 3-level tree. Result: **neither pole; the hybrid.** Naive four-springs drift 24 px (CSS composition drags the child by the ancestor's live scale); Motion's single scalar is exact but loses per-axis physics (37 px off an anisotropic target) and **destroys ~1120 px/s of momentum on a mid-flight redirect**; four per-axis springs **+ per-frame `applyTreeDeltas`** = machine-zero drift *and* momentum preserved. ⇒ **`flip.ts` owns a projection tree (per-element springs reconciled top-down each frame), not independent per-element transforms.** Settles §7 Q8. (3) ✅ **layout-velocity discrimination — RUN.** carried (re-seed live *x,v*) vs from-rest (Motion's `velocity:0`) on an interrupted move, only the redirect seed differing. Result: **perceptible, and carrying it is FREE.** Spatial divergence is **target-independent ~28 px** (linearity: carried−rest = `v₀·impulseResponse`, independent of new target); momentum overshoots a reversal by ~19 px and **banks a 90° turn** (visible arc); from-rest has a **full velocity-discontinuity "hitch"** (1075→0 px/s) even when the paths nearly overlap. All effects ∝ |v| at redirect ⇒ big for gestures (guaranteed high-v release), small near settle. **Cost is inverted:** the analytical solver carries velocity by *default* (`set()` preserves it — the no-seam property); Motion's `velocity:0` is the *extra* code. ⇒ **keep velocity-carry as the default; gesture velocity stays the headline (§0); a `velocity:0` opt-out is the only thing worth adding, for Motion-parity.** Settles the connoisseur flag: it's not opt-in cost, it's the free default. | S (~2–3 d; gates everything below) — ALL THREE RUN |
| **0** | Non-uniform scale (`scaleX`/`scaleY`) + `origin` option in `bindTransform`; keep `setScale(s)=setScaleXY(s,s)` so existing centered demos (`showcase.ts`, `landing.ts`) are untouched. Regenerate `verify-handoff` assertions. | S–M (~1–2 d) |
| **1** | **`bindFlip` position-only FLIP driver** (the centerpiece): `first()`/`last()`/`animate(mutate)`, untransformed-box recovery, rebase-position/keep-velocity via `set(0,{from})`, `readSpringParams` wiring, reduced-motion jump. Verify per "test the view, not the model": assert invert delta = `firstLeft−lastLeft`, and assert **velocity continuity** across an interrupt seam (no first-derivative discontinuity in painted position). | M (~2–3 d) |
| **2** | Plugin vocabulary (`spring-layout` / `spring-layout-height` / `spring-presence` `@utility`+`@property`) + `ResizeObserver` **passive auto-driver** (AnimateLayout) shipping **position + main-thread height only (no distortion)** + crossfade stacking CSS. **Hard requirement:** the passive driver continuously caches each tracked element's last-known rect (the First) and refreshes it after every handled observation, not only at settle (§3.4.1) — without the cache, first-animation-per-element pops; with settle-gated refresh, a mid-flight second resize pops. `spring-layout-size` is registered but **warns/no-ops until Phase 6**. **Height-spring perf is now MEASURED, not assumed (rd2-heightperf, Chrome 149, real CDP 6× CPU throttle):** 12 concurrent height springs over a 30–300-card reflowing list hold full frame rate (p95 ≤ 9.3 ms against an 8.3 ms/120 Hz budget, 0 frames > 16.7 ms, per-frame style+layout 0.1–0.2 ms ≈ 50× headroom); frames only drop at ~600 flow-affected cards *and* 6× throttle together, and `content-visibility: auto` on off-screen items fully rescues even that cell (24→0 over-budget frames) — recommend it in docs for very long lists. `contain: layout` measurably does nothing (the cost is the sibling shift *below* the animated card, outside the containment boundary). The real large-DOM jank is the one-time mount layout (~148 ms longtask for a fresh 600-card list at 6×) — an enter-choreography concern, not a `bindFlip` one. | M (~2–3 d) |
| **3** | `createLayoutGroup` **batched scheduler** + `MutationObserver` reorder → true sibling-move FLIP (AnimateLayoutGroup) + velocity-aware drag-to-reorder. | M–L (~3–4 d) |
| **4** | **Presence**: `spring-exit-*` + `springExit()→Promise` built on the **snap/reduced-motion-safe `settle()` helper** (§3.4 — resolves synchronously when already at rest, so it never hangs on `set()`'s snap-to-rest or a reduced-motion jump) + deferred-unmount `<SpringPresence>` React adapter + vanilla imperative equivalent. | M–L (~3–4 d) |
| **5** | **Shared-element morph — two co-primary paths** (§0.1). *VT lane* (cheap, for static/leaf/top-level/one-shot swaps): assign `view-transition-name`s, wrap the swap in `startViewTransition()`, style `::view-transition-group(*)` with baked `linear()` — **executed (rd2-vt): the curve applies exactly** (0.00 px painted deviation; per-call duration via an inherited `--vt-dur` custom property). Ship the lane with two measured guardrails: **feature-gate on `linear()` support**, not VT presence (Chrome 111–112 has VT without `linear()`), and because the document is **input-dead for the full transition**, keep VT-lane durations short *or* emit the two-rule interactivity hatch (`::view-transition{pointer-events:none}` **plus** `:root{view-transition-name:none}`) when no root crossfade is needed — the popular single-rule tip silently fails on Chrome 149. *Registry lane* (for the live/interruptible/concurrent morphs VT can't serve): `layoutId` registry (`src/tw-spring/shared-layout.ts`), **driven** by `register`/`claim` hooks (adapter or intercepted nav), *not* a passive scanner (§3.4, `FEASIBILITY.md:74`); snapshot store, retain-on-unmount, claim-on-mount morph/crossfade; scroll/transformed-ancestor coordinate handling. | S VT lane / L registry lane (~1–2 d + ~4–6 d) |
| **6** | **Size-FLIP with child inverse-scale correction** — the genuinely hard part, activating the `spring-layout-size` utility stubbed in Phase 2 (compositor-friendly `scaleX/scaleY` + `scale(1/sx,1/sy)` on children; bake non-uniform scale into WAAPI handoff). **Scoped by the Phase −1 spike to scale-as-a-unit content only** (media/icons/graphics/whole-card zoom) — inverse-scale clips rather than reflows, so it is *not* a substitute for `spring-layout-height` on text/reflowing cards, which stays the default. **Perf is no longer a justification for this phase (rd2-heightperf):** at realistic scale the compositor path saves nothing measurable (height and scaleY both flawless at 12/30 cards under 6× throttle); inverse-scale is justified by *visual correctness for scale-as-a-unit content* and by pathological ~600+-element reflow scopes only — do not market it as the fast path. Ship as labeled beta. | L–XL (~1–2 wk) |
| **7** | **0 KB static enter** (`@starting-style` + baked `linear()`) + verify harness (FLIP correctness, interrupt velocity-carry, layout-thrash budget, reduced-motion jump, unmount-promise timing) + unify plugin entry to `@import` the generated Tier-1 CSS (the standing README gap). | M (~2–3 d) |

> **Status (2026-07-01): Phase −1, Phase 0, Phase 1, and Phase 2 are DONE.** The spikes ran (rd2-vt,
> rd2-heightperf, tree-representation), `bindTransform` has non-uniform scale + `origin`, and
> `bindFlip` position-only is implemented, adversarially reviewed, and pinned (see the §3.6 status
> note). **Phase 2 shipped** the plugin vocabulary (`spring-layout` / `spring-layout-height` /
> `spring-layout-size` [warns] / `spring-presence` `@utility`+`@property`, `data-spring-entering`/
> `-exiting` stacking CSS), the `layoutIntent()` reader (`core.ts`) + the runtime auto-bind scan
> (`runtime.ts` → `bindFlip().observe()`, escape hatch `el.__twSpringLayout`), the **main-thread
> height channel** (dormant `dh` spring activated with a reflow writer: paints `(box.h + dh)px`
> border-box, unmasks external content changes in `_captureLast`, clears at rest — no child
> distortion), and the **passive `ResizeObserver` driver** honouring the §3.4.1 cached-First contract
> (the held `box` IS the continuously-refreshed First; the echo rule skips our own height writes;
> masked content changes arrive via a child `ResizeObserver` + a `MutationObserver` on
> `{childList, characterData, class, subtree}`). Phase 2 then went through an **adversarial review**;
> six survivors were fixed before first commit — the load-bearing ones: the `MutationObserver` now
> watches the **`class` attribute** (a utility toggle that moves a child's margin or the element's
> own padding is otherwise invisible to every observer and pops at rest — filtered to `class` only,
> never `style`, since the writer mutates `el.style` every frame and a `style` watch would echo-loop);
> the box-sizing/overflow **clip is gated on the override being live** (tracked separately from the
> unmask, so a same-task re-mask keeps it); and `syncChildObservation` **diffs** the child set instead
> of `disconnect()`+re-observe-all (which wiped the RO size cache and refired every child). Pinned by
> `verify-flip-clock.ts` pins 18–28 (fake clock + fake observers) and `verify-layout.ts` (real Chrome +
> real `ResizeObserver`, proving pre-paint delivery ⇒ no pop, and — via the echo-storm pin — no
> writer↔observer feedback loop). Next up: Phase 3 (group scheduler / reorders) or Phase 4
> (presence/exit), per §5.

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
  handled observation — not only at settle (§3.4.1); skip the cache and every element pops on its first
  animation; refresh only at settle and a mid-flight second event pops by the prior delta. Cold-start
  (first observe) legitimately has no prior rect — seed it from the current box and animate from the
  *next* change.
- **Awaitables must never hang on a snap-to-rest.** `set()` short-circuits to rest without firing
  `onRest` for sub-`restDist` moves (`spring-core.ts:170`), and reduced-motion `jump()`s bypass the
  eval loop entirely. Any Promise (`animate`, `springExit`, group completion) must be built on the
  `settle()` helper that resolves synchronously when already at rest — never on a bare `onRest`.
- **`bindTransform` origin/scale change risks the existing centered demos** — origin + non-uniform
  scale must be strictly opt-in with `setScale(s)` preserved.
- **Batched measure/invert must be disciplined** — interleaving reads/writes across a large group
  causes forced synchronous layout (thrash). The scheduler must guarantee read-all-then-write-all —
  and *enforce* it, not state it (foundations audit): the scheduler runs phase-tagged callbacks only;
  **dev/test builds patch `getBoundingClientRect` to THROW during the write phase**, and CI carries a
  `layout-reads-during-write == 0` assertion. Without the fence, one convenience gBCR inside a write
  callback silently reintroduces thrash and no test catches it. (Same test-as-contract philosophy as
  §3.6, applied to performance.)
- **Compositor handoff × reduced-motion × hidden-tab** must compose seamlessly — reuse but re-test the
  existing `COMPOSITOR_OK` / `prefersReducedMotion` guards under interrupt.
- **Shared-element across scroll/sticky/fixed/transformed ancestors** changes what
  `getBoundingClientRect` means — needs viewport-relative math + scroll compensation.

---

## 7. Decisions to make (open questions)

1. **React adapter**: ship first-party in-repo (separate entry, core stays dep-free) or only document
   the ~30-line deferred-unmount pattern?
2. **~~Scale channel space~~ — DISSOLVED (2026-07-01, foundations audit D2).** The question assumed
   scale-ratio springs. The adopted **px channel basis** (§3.6) never runs a spring in ratio space:
   size springs are px-valued `{w, h}`, and scale is *derived at write time* by the scale writer
   (`sx = w_painted / w_layout`). No ratio spring → no log-vs-linear question; velocity is px/s
   everywhere, and it survives a reflow↔scale mode switch.
3. **`spring-layout` default axes**: position-only, with `spring-layout-height` (no distortion) and
   later `spring-layout-size` (scale) as explicit opt-ins — or auto-detect changed axes (ergonomic,
   can surprise)?
4. **Shared-element default**: continuous MORPH (needs size-FLIP) or CROSSFADE-in-place (cheaper)?
   Possibly per-id modifier.
5. **Per-channel physics**: allow a stiffer size than translate, or one param set per element for
   "one source of truth" simplicity? *(Foundations-audit note: all three blind re-derivations shipped
   per-axis params as a supported feature — e.g. `spring-stiffness-x-*` / `--tw-spring-stiffness-x`
   falling back to the scalar prop — and our own spike #2 ran x=snappy/y=gentle to prove the hybrid.
   The evidence leans "yes, with scalar fallback"; the vocabulary needs designing either way.)*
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
