# tw-spring

A Tailwind class-based interface to [motion.dev](https://motion.dev). Author
real spring/gesture/scroll/stagger animations as `motion-*` utility classes —
on plain server-rendered HTML, no framework required.

> **Status: v0 proof-of-concept.** This repo currently proves the hardest part —
> the *bridge* — works end-to-end. See [`FEASIBILITY.md`](./FEASIBILITY.md) for
> the full architecture exploration, capability matrix, and roadmap.

## The idea in one line

```
static class  →  --tw-spring-* custom property  →  getComputedStyle  →  motion.dev
```

Tailwind compiles to **static CSS** and can't run JavaScript; motion.dev is a
**runtime engine** that measures the DOM. tw-spring bridges them: a Tailwind v4
plugin defines a *vocabulary* of utilities that plant typed `--tw-spring-*`
custom properties, and a tiny runtime reads them back and drives motion.dev.

```html
<!-- This is the entire authoring surface. No per-element JS. -->
<h1 class="spring-enter-fade-up spring-duration-700 spring-ease-snappy">…</h1>
<section class="spring-enter-slide-up spring-inview spring-duration-600">…</section>
<ul class="spring-stagger-80 spring-inview">
  <li class="spring-enter-fade-up">…</li>
</ul>
<button class="spring-press">Spring on press</button>
```

```js
// One call wires the whole page.
import { initTwSpring } from "./src/tw-spring/runtime.ts";
initTwSpring(document);
```

## What v0 proves (all verified in a real browser — `npm run verify`)

- ✅ A static class plants a typed custom property the runtime reads at runtime.
- ✅ Mount enters, **in-view** enters (`inView()`), **stagger** groups, and a
  **press spring** gesture — all authored purely with classes.
- ✅ **FOUC guard**: enter elements are hidden (opacity *and* the preset's
  initial transform) before first paint, so a `slide-up` never flashes in its
  final position then collapses to a fade.
- ✅ **Graceful degradation**: with JS disabled the content is fully visible; a
  watchdog reveals everything if the runtime never loads (no permanent
  invisibility). `prefers-reduced-motion` shows content instantly.
- ✅ `@property` registration with `inherits: false` (and `<time>` typing so
  `calc(700 * 1ms)` is *computed* to a real time the runtime can parse).

## Architecture (mirrors the recommended design)

| File | Role |
|---|---|
| `src/styles.css` | **The plugin** — `@theme` tokens, `@utility motion-*` rules, `@property` registrations, and the codegen-style FOUC-guard initial states. Pure CSS after build. |
| `src/tw-spring/core.ts` | **The shared brain** — the `PRESETS` registry (single source of truth the CSS mirrors) + `fromComputedStyle()` reader. |
| `src/tw-spring/runtime.ts` | **The runtime** — the only place motion.dev is called: one-time scan, read intent, pin initial state, drive enter/in-view/stagger/gesture. |
| `index.html` | Plain SSR markup + the inline FOUC-guard arm script. |

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # production build
npm run verify   # headless-browser assertions (launches your installed Chrome)
```

## What v0 does NOT do yet

By design (see `FEASIBILITY.md` §7 roadmap & §9 limits):

- **True-unmount exit** (the AutoAnimate "re-insert the corpse" approximation) — v1.
- **Layout / FLIP** and **shared-element** transitions — later.
- **React adapter** (genuine `AnimatePresence` / `layout` / `layoutId`) — later.
- A **CSS-first zero-JS tier** (`linear()` springs, `@starting-style`) — v1.

The v0 vocabulary is also hand-kept in lockstep between `core.js` PRESETS and
the FOUC-guard CSS; v1 codegens the CSS from the registry so they can't drift.
