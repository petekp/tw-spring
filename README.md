# tw-spring

**Real spring physics, baked into static CSS — for Tailwind.**

A spring is a differential equation, not a cubic-bézier. `tw-spring` solves that
equation in closed form and bakes the result into a CSS `linear()` timing
function, so you get a *physically real* spring — overshoot, settle, the works —
as a drop-in `.spring-*` utility that runs with **zero JavaScript**. When you
need the one thing static curves genuinely can't do — momentum that survives an
interruption (drag-to-fling, redirect mid-flight) — you opt into a tiny runtime
sampled from the *exact same* physics, so the two tiers can never drift.

> **Status: early proof-of-concept.** The analytic core, the CSS baker, the
> `.spring-*` static tier, and the momentum/compositor runtime are all built and
> verified in a real browser (`npm run verify`). APIs are still moving. See
> [`docs/spring-dynamics-research.md`](./docs/spring-dynamics-research.md) for the
> theory and [`FEASIBILITY.md`](./FEASIBILITY.md) for the broader roadmap.

## The idea in one line

```
spring preset  →  analytic solver (closed form x(t), v(t))  →  baker (curvature-adaptive)
                                                  │
                          ┌───────────────────────┴───────────────────────┐
                          ▼                                                 ▼
              CSS linear() timing function                    optional runtime (same physics,
              — the 0 KB static tier                          live: momentum + interruption)
```

Both tiers are sampled from **one** source of truth — the closed-form damped
harmonic oscillator in [`src/spring/solver.ts`](./src/spring/solver.ts). The
static curve and the live runtime cannot diverge, because they are the same math.

## Two tiers

### 1. The static tier — `.spring-*` utilities (no JavaScript)

Each `.spring-<preset>` class owns the whole transition: the spring `linear()`
curve, its natural settle duration, and the transition-property group. Drop one
on an element and any transform/opacity change springs.

```html
<!-- A pure-CSS spring. Toggling `translate-x-40` springs the element across. -->
<div class="spring-bouncy translate-x-0 hover:translate-x-40">…</div>
```

The presets — `spring-gentle`, `spring-snappy`, `spring-smooth`, `spring-bouncy`
— are designer-friendly (`bounce` + `visualDuration`, motion.dev's convention),
baked to physically-real curves at build time. Each is also exposed as a
`--ease-spring-<name>` custom property, the escape hatch for per-property
composition:

```css
transition: transform 500ms var(--ease-spring-bouncy), opacity 200ms ease;
```

The classes carry their physical params (`--tw-spring-stiffness/damping/mass`)
too, so the optional runtime can read the *same* spring back off the element.

### 2. The entrance vocabulary — `spring-enter-*` (optional runtime)

A higher-level authoring layer for entrances, gestures, scroll and stagger,
authored purely as classes on plain server-rendered HTML — no per-element JS, no
framework. A Tailwind v4 plugin plants typed `--tw-spring-*` custom properties; a
tiny runtime reads them back via `getComputedStyle` and drives the animation.

```html
<h1 class="spring-enter-fade-up spring-duration-700 spring-ease-snappy">…</h1>
<section class="spring-enter-slide-up spring-inview spring-duration-600">…</section>
<ul class="spring-stagger-80 spring-inview">
  <li class="spring-enter-fade-up">…</li>
</ul>
<button class="spring-press">Spring on press</button>
```

```js
// One call wires the whole page.
import { initTwSpring } from "tw-spring/runtime";
initTwSpring(document);
```

This layer drives [motion.dev](https://motion.dev) for orchestration; the spring
core and momentum runtime below have **no dependencies**.

## The momentum runtime (the part CSS can't express)

A static `linear()` curve is a fixed shape played start-to-finish. It has no
notion of *velocity*, so if you interrupt it — redirect a spring mid-flight, or
fling an element from a drag — it restarts from a standstill and the motion
visibly hitches. The optional runtime fixes exactly this, and nothing more:

- **Seamless interruption.** On redirect it reads the *exact* analytic position
  **and velocity** at the instant of interruption, then re-seeds the closed form
  from that state — so the new arc starts moving at the speed the old one was
  going. No positional jump, no dead stop.
- **Drag-to-fling.** Release velocity carries straight into the spring.
- **Compositor handoff.** `bindTransform({ compositor: true })` bakes the live
  spring into a single transform-only WAAPI animation that runs **off the main
  thread**. Interrupt it and the runtime reads the analytic state at the current
  time, cancels, and re-bakes — still seamlessly.

## What's verified (all in a real browser — `npm run verify`)

- ✅ **The core is exact.** `evalAt(t)` matches an RK4 reference integration to
  ~1e-13, returns position *and* velocity, and is frame-rate independent (12fps
  and 240fps paint the identical trajectory).
- ✅ **The baked curve is faithful.** Each preset's CSS `linear()` stays within
  ~0.3% of the true spring, using **curvature-adaptive** stops (23–28 per curve
  vs. 71 for naïve uniform sampling) — more stops spent where the curve actually
  bends. Static `.spring-*` and the live runtime agree to ~0.5% (sub-pixel).
- ✅ **Interruption is seamless.** A redirect mid-flight produces a **0 px**
  positional jump, and the post-interrupt arc equals the closed form re-seeded
  from the live `(x, v)` — carrying real velocity (~1400 px/s) into the new
  target.
- ✅ **Compositor handoff is real.** One transform-only WAAPI animation, baked
  keyframes tracking the analytic arc to <1 px, advancing off the main thread;
  interrupt re-bakes with a ~0.18 px seam.
- ✅ **Entrances degrade gracefully.** A FOUC guard hides enter elements (opacity
  *and* initial transform) before first paint; with JS disabled or
  `prefers-reduced-motion`, content is fully visible — no permanent invisibility.

## Architecture

| File | Role |
|---|---|
| [`src/spring/solver.ts`](./src/spring/solver.ts) | **The core** — closed-form damped harmonic oscillator (three regimes), exact `x(t)` and `v(t)`, plus the two-basis interruption decomposition. No dependencies. |
| [`src/spring/baker.ts`](./src/spring/baker.ts) | **The baker** — samples the analytic spring into a CSS `linear()` curve via Ramer–Douglas–Peucker on the value axis (the error a `linear()` reader actually incurs). |
| [`src/spring/presets.ts`](./src/spring/presets.ts) | The `gentle / snappy / smooth / bouncy` presets in designer params. |
| [`src/spring/spring-core.ts`](./src/spring/spring-core.ts) | **The momentum runtime** — `makeSpring` / `bindTransform`: live rAF integrator, analytic interruption, WAAPI compositor handoff. |
| [`scripts/gen-springs.ts`](./scripts/gen-springs.ts) | Build step: bakes the presets into `curves.generated.ts` + the `.spring-*` stylesheet, so static and runtime share one source. |
| [`src/styles.css`](./src/styles.css) | The Tailwind v4 plugin — `@utility spring-*` rules, `@property` registrations, and the codegen-style FOUC-guard initial states. |
| [`src/tw-spring/`](./src/tw-spring) | The entrance/gesture vocabulary: the `fromComputedStyle` reader (`core.ts`) and the motion.dev-driven runtime (`runtime.ts`). |

## Run it

```bash
npm install
npm run dev        # http://localhost:5173  (demos: /, /springs.html, /showcase.html)
npm run build      # production build
npm run typecheck  # tsc --noEmit (the codebase is all TypeScript, run natively by Node 24)
npm run verify     # headless-browser assertions (launches your installed Chrome)
```

## What's next

- Ship the static tier as a distributable **Tailwind v4 plugin** (the `.spring-*`
  utilities + `@theme` tokens), not just a generated stylesheet.
- Precompiled **interruption** curves (the two-basis impulse-response
  decomposition from the research doc) for richer no-runtime redirects.
- **Layout / FLIP** and **shared-element** transitions; a **React adapter**.

---

Authored entirely in TypeScript (run natively by Node 24, bundled by Vite).
MIT-licensed once the first release lands.
