# tw-spring

**Real spring physics, baked into static CSS — for Tailwind.**

A spring is a differential equation, not a cubic-bézier. `tw-spring` solves that
equation in closed form and bakes the result into a CSS `linear()` timing
function, so you get a *physically real* spring — overshoot, settle, the works —
as a `.spring-*` class that runs with **zero JavaScript**. When you need the one
thing static curves genuinely can't do — carrying the velocity a user put into a
*gesture* (a drag let go into a fling, a swipe-to-dismiss) straight into the
spring, with no dead stop — you opt into a tiny runtime (**~2.5 KB gzipped, zero
dependencies**) sampled from the *exact same* physics, so the two can never drift.
(Redirecting a *layout* animation mid-flight carries momentum too — the subtler
bonus; the gesture is the part users unmistakably feel.)

> ### Status: proof-of-concept, not a shipped library
>
> The interesting parts — the analytic solver, the CSS baker, and the momentum
> runtime — are built and tested. But this repo is **not yet a published,
> installable package**: `package.json` is `private`, version `0.0.0`, with no
> `exports`/`main`/`types` and no dist build. There is no `npm install tw-spring`
> story today. **You clone it and run it locally.** Treat the bare-specifier
> import examples below as the *intended* public API once packaged — the working
> code uses relative imports (shown alongside).
>
> The npm name `tw-spring` is reserved via a separate placeholder publish; this
> repository is not that artifact. See
> [`docs/spring-dynamics-research.md`](./docs/spring-dynamics-research.md) for the
> theory and [`FEASIBILITY.md`](./FEASIBILITY.md) for the roadmap.

## The idea in one line

```
spring preset  →  analytic solver (closed form x(t), v(t))  →  baker (curvature-adaptive)
                                                  │
                          ┌───────────────────────┴───────────────────────┐
                          ▼                                                 ▼
              CSS linear() timing function                    momentum runtime (same physics,
              — Tier 1, the 0 KB static curve                 live: velocity + interruption) — Tier 3
```

The static `.spring-*` curve (Tier 1) and the live runtime (Tier 3) are sampled
from **one** source of truth — the closed-form damped harmonic oscillator in
[`src/spring/solver.ts`](./src/spring/solver.ts). They cannot diverge, because
they are the same math. (Tier 2, the entrance vocabulary, is a separate
motion.dev-driven layer — see below — and is *not* sampled from this solver.)

## Three tiers

### Tier 1 — Static spring curves (pure CSS, 0 KB)

The `.spring-gentle / -snappy / -smooth / -bouncy` classes and the matching
`--ease-spring-*` tokens. Each is a real damped-oscillator trajectory baked into
a CSS `linear()` curve — genuine overshoot and settle, **no JavaScript**. The
`bouncy` preset really does overshoot (its curve peaks at ~1.16 before settling).

```html
<!-- A pure-CSS spring. Toggling translate-x springs the element across. -->
<div class="spring-bouncy translate-x-0 hover:translate-x-40">…</div>
```

```css
/* Or compose the curve per-property via the token. */
transition: transform 500ms var(--ease-spring-bouncy), opacity 200ms ease;
```

The presets are authored in designer params (`bounce` + `visualDuration`,
motion.dev's convention) and baked at build time. Their natural settle durations
are roughly **gentle 710 ms · snappy 455 ms · smooth 694 ms · bouncy 1248 ms**.
Each class also carries its physical params (`--tw-spring-stiffness/damping/mass`)
so the Tier-3 runtime can read the *same* spring back off the element.

**Limitation:** Tier 1 is stateless — rest-to-rest only. A `linear()` curve is a
fixed shape with no notion of velocity, so interrupting one restarts it from a
standstill. For momentum, you need Tier 3.

**Today this ships as a generated stylesheet, not from the plugin.** The classes
live in [`src/spring/springs.generated.css`](./src/spring/springs.generated.css),
which a consumer imports directly — the Tailwind plugin entry
([`src/styles.css`](./src/styles.css)) does **not** currently `@import` it:

```ts
import "./spring/springs.generated.css"; // now .spring-bouncy etc. exist
```

### Tier 2 — Entrance & gesture vocabulary (motion.dev tweens, *not* springs)

A higher-level authoring layer for entrances, stagger, in-view reveals and a
press gesture — authored purely as classes on plain server-rendered HTML. The
Tailwind v4 plugin plants typed `--tw-spring-*` custom properties; a tiny runtime
reads them back via `getComputedStyle` and drives the animation through
[motion.dev](https://motion.dev).

```html
<h1 class="spring-enter-fade-up spring-duration-700 spring-ease-snappy">…</h1>
<section class="spring-enter-slide-up spring-inview spring-duration-600">…</section>
<ul class="spring-stagger-80 spring-inview">
  <li class="spring-enter-fade-up">…</li>
</ul>
<button class="spring-press">Spring on press</button>
```

```ts
// One call wires the whole page. (Working relative import; bare-specifier
// "tw-spring/runtime" is the intended public API once packaged — not wired yet.)
import "./styles.css";
import { initTwSpring } from "./tw-spring/runtime.ts";
initTwSpring(document);
```

> **Be clear-eyed about what these are.** `spring-enter-*`, `spring-stagger-*`
> and `spring-inview` are orchestrated by motion.dev as **cubic-bézier tweens**.
> They are *not* sampled from the spring solver and carry *no* spring overshoot.
> The only real spring in this tier is **`spring-press`**. If you want true
> spring motion, that's Tier 1 (static) or Tier 3 (live).

This tier depends on **motion.dev**. The spring core and momentum runtime (Tier 1
and Tier 3) have **no dependencies**.

### Tier 3 — Momentum runtime (the genuine differentiator, no deps)

The part CSS fundamentally can't express: **carrying a user's gesture velocity
into the spring** — a released drag becomes a fling, a swipe becomes a dismiss —
and, more generally, any motion that carries **velocity through an interruption**.
`makeSpring`, `bindTransform`, `makeVelocityTracker` and
`project` from [`src/spring/spring-core.ts`](./src/spring/spring-core.ts) drive
transforms per-frame off a shared rAF loop that sleeps the instant everything
settles — evaluating the *same* closed form Tier 1 bakes, so a runtime-upgraded
element is physically identical to its static self.

```ts
import {
  makeSpring,
  bindTransform,
  makeVelocityTracker,
  project,
} from "./spring/spring-core.ts"; // Node 24 native TS: relative imports need .ts

// Drag-to-fling: release velocity carries straight into the spring.
const t = bindTransform(puck); // reads --tw-spring-* off the element's class
const track = makeVelocityTracker();
// …on pointermove: t.jump(x, y); track.add(x, y);
const { vx, vy } = track.velocity();
t.set(0, 0, { vx, vy }); // fling home WITH momentum

// Redirect mid-flight: the new arc inherits the live (x, v) — no dead stop.
spring.set(newTarget); // velocity is preserved unless you pass one
```

Opt into compositor handoff with `bindTransform({ compositor: true })`: the live
arc is baked into a single transform-only WAAPI animation that advances off the
main thread; interrupt it and the runtime reads the analytic state at the current
time and re-bakes seamlessly. This is the only tier that does drag-to-fling,
redirect-mid-flight, swipe-to-dismiss, and velocity-aware sheet detents — see
[`src/showcase.ts`](./src/showcase.ts) for the full set, all real API usage.

**Size.** The runtime is closed-form — no integrator loop, no easing tables, no
dependencies — so it stays small. Bundled with esbuild (`--minify`, ESM) and
gzipped:

| You import | minified | gzipped |
|---|---|---|
| Everything — `makeSpring`, `bindTransform`, `makeVelocityTracker`, `project`, WAAPI handoff | 5.7 KB | **2.5 KB** |
| `makeSpring` only — a single 1-D spring, tree-shaken | 2.3 KB | **1.1 KB** |

Reproduce the headline number yourself:

```bash
npx esbuild src/spring/spring-core.ts --bundle --minify --format=esm | gzip -9 | wc -c
# → ~2544
```

And it's **entirely optional**. Tier 1 is pure CSS, so the whole static-spring
surface — the presets, the `--ease-spring-*` tokens, the generated `.spring-*`
classes — costs **0 KB of JavaScript**. The ~2.5 KB runtime, dependency-free, buys
only the one thing CSS genuinely can't: carrying velocity through an interruption.
Full JavaScript animation libraries — Motion (motion.dev), GSAP — do a great deal
more and are correspondingly heavier, though any head-to-head number swings widely
with how much of them you actually import.

## What's verified

Each claim below is backed by a script in [`scripts/`](./scripts). They are run
**individually** (see [Run it](#run-it)) — they are *not* all bundled into one
command.

- **The solver is exact.** Closed-form damped harmonic oscillator across all
  three regimes (under-, critically-, over-damped), returning exact position
  *and* velocity. Against an independent RK4 reference integration, max absolute
  position error stays **well under 0.02 px** (velocity under 0.5 px/s). It is
  frame-rate independent: a 12 fps and a 240 fps sampling paint the identical
  trajectory. — `verify-solver.ts`, `verify-spring-core.ts`

- **The baked curve is faithful.** Each preset's CSS `linear()` tracks the true
  spring to within a fraction of a percent of travel. It uses **curvature-adaptive**
  stops — concentrated where the curve actually bends — so it needs *fewer* stops
  than naive uniform sampling (22–28 per preset in the generated stylesheet,
  versus 71 for a uniform grid). The test asserts the qualitative fact: every
  preset uses fewer than 71 stops, and the oscillatory `bouncy` keeps more than
  the smooth `gentle`. — `verify-baker.ts`

- **Interruption is seamless.** On redirect the runtime reads the exact analytic
  (x, v) at the interruption instant and re-seeds the closed form, so the new arc
  starts at the speed the old one was traveling — **no dead stop**. The
  post-interrupt trajectory equals the closed form re-seeded from the live (x, v)
  to machine precision; the visible seam is at most one animation frame of travel.
  A two-basis superposition proof shows any interruption (even interruptions of
  interruptions) reconstructs from two precompiled curves plus the live velocity.
  — `verify-spring-core.ts`, `verify-interruption-superposition.ts`

- **Compositor handoff is real.** A single transform-only WAAPI animation whose
  baked keyframes track the analytic arc to within ~1 px, advancing on the
  browser's timeline while the rAF spring stays asleep; interrupting re-bakes from
  the exact analytic state and settles on the new target. Verified in real Chrome.
  — `verify-handoff.ts`

- **Entrances degrade gracefully.** A synchronous FOUC guard hides enter-elements
  (opacity *and* their initial transform) before first paint, armed via
  `html[data-tw-spring]`, with a watchdog that disarms if the runtime never loads.
  With JavaScript disabled or `prefers-reduced-motion: reduce`, content is fully
  visible — never permanently invisible. This is the check wired into
  `npm run verify`. — `verify.ts`

## What it can't do (yet)

- **Tier 1 is stateless.** The static `.spring-*` classes are rest-to-rest only —
  no velocity, no interruption. Interrupt a CSS `linear()` curve and it restarts
  from a standstill. Momentum requires Tier 3.
- **The entrance classes are tweens, not springs.** `spring-enter-*`,
  `spring-stagger-*`, `spring-inview` are motion.dev cubic-bézier tweens with no
  spring overshoot. Only `spring-press` is a real spring in that tier.
- **Not yet `npm install`-able.** The package is `private`, `0.0.0`, with no
  `exports`/dist. Clone and run locally; the bare-specifier imports are
  aspirational.
- **The static curves don't ship from the plugin.** `.spring-*` and the
  `--ease-spring-*` tokens live in a generated stylesheet you import separately,
  not in the Tailwind plugin entry.

## Architecture

| File | Role |
|---|---|
| [`src/spring/solver.ts`](./src/spring/solver.ts) | **The core** — closed-form damped harmonic oscillator (three regimes), exact `x(t)` and `v(t)`, plus the two-basis interruption decomposition. No dependencies. |
| [`src/spring/baker.ts`](./src/spring/baker.ts) | **The baker** — samples the analytic spring into a CSS `linear()` curve via Ramer–Douglas–Peucker on the value axis (the error a `linear()` reader actually incurs). |
| [`src/spring/presets.ts`](./src/spring/presets.ts) | The `gentle / snappy / smooth / bouncy` presets in designer params. |
| [`src/spring/spring-core.ts`](./src/spring/spring-core.ts) | **Tier 3 — the momentum runtime** — `makeSpring` / `bindTransform` / `makeVelocityTracker` / `project`: live rAF integrator, analytic interruption, WAAPI compositor handoff. No dependencies. |
| [`scripts/gen-springs.ts`](./scripts/gen-springs.ts) | Build step: bakes the presets into `curves.generated.ts` + the `.spring-*` stylesheet, so Tier 1 and Tier 3 share one source. |
| [`src/spring/springs.generated.css`](./src/spring/springs.generated.css) | **Tier 1 (generated)** — the `.spring-*` classes, `--ease-spring-*` tokens, and `--tw-spring-*` params. Imported directly by consumers (not by the plugin yet). |
| [`src/styles.css`](./src/styles.css) | **The Tailwind v4 plugin** — the Tier-2 `@utility spring-*` vocabulary, `@property` registrations, and the FOUC-guard initial states. (Does not ship Tier 1.) |
| [`src/tw-spring/`](./src/tw-spring) | **Tier 2** — the `fromComputedStyle` reader (`core.ts`) and the motion.dev-driven entrance/gesture runtime (`runtime.ts`). |

## Run it

This is a clone-and-run repo (no published package yet).

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build
npm run typecheck  # tsc --noEmit (all TypeScript, run natively by Node 24)
```

Demo pages once `npm run dev` is up:

- `/` — the **entrance vocabulary** (Tier 2: fade/slide/scale/stagger/in-view/press)
- `/showcase.html` — the **momentum demos** (Tier 3: redirect, fling, swipe, sheet detents, follow)
- `/springs.html` — the **spring lab**: overlays the baked CSS curve against a live JS spring, and shows where CSS hits its ceiling (interruption / fling)
- `/landing.html` — the comprehensive landing page

### Verification

```bash
npm run verify     # vite build + the entrance/FOUC/degradation browser check (scripts/verify.ts)
```

The deeper guarantees are each their own script, run directly with Node — some
pure-node, some launching your installed Chrome against the dev server:

```bash
node scripts/verify-solver.ts                     # solver exactness vs RK4 (pure node)
node scripts/verify-baker.ts                      # linear() fidelity + adaptive stops (pure node)
node scripts/verify-spring-core.ts                # runtime faithfulness + interruption (pure node)
node scripts/verify-interruption-superposition.ts # two-basis interruption proof (pure node)
node scripts/verify-handoff.ts                    # compositor handoff (real Chrome, dev server)
node scripts/verify-showcase.ts                   # the Tier-3 demos (real Chrome, dev server)
node scripts/verify-springs.ts                    # CSS curve vs JS spring (real Chrome, self-served)
```

## What's next

- **Ship Tier 1 from the plugin itself** — the `.spring-*` utilities + `@theme`
  tokens emitted by the Tailwind v4 plugin entry, not a separate generated
  stylesheet you import.
- **Real package `exports` / `main` / `types` + a dist build**, so `tw-spring`
  becomes an actual `npm install` dependency instead of a clone.
- **Precompiled interruption curves** (the two-basis impulse-response
  decomposition) for richer no-runtime redirects.
- **Layout / FLIP** and **shared-element** transitions; a **React adapter**.

---

Authored entirely in TypeScript (run natively by Node 24, bundled by Vite). MIT-licensed.
