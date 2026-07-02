# Phase −1 spikes — the executable evidence behind `docs/layout-animation-design.md`

Three self-contained HTML files, no build step: **open each in a browser** and press its Run
button(s). Every load-bearing number in the design doc's fork resolutions (§7 Q8, velocity-carry
default, `spring-layout-height` default) was measured by these pages. They are preserved here so
the numbers stay reproducible instead of becoming prose.

| File | Spike | Run | What it decided |
|---|---|---|---|
| `size-morph-ab.html` | #1 — size-morph A/B/C | 2026-06-30 | **`spring-layout-height` is the correct v1 default.** Compositor scale-based size morphing (Phase 6 inverse-scale) *clips* text/reflowing content rather than reflowing it — it only suits scale-as-a-unit content (media, icons, whole-card zoom). Height animation must stay a main-thread px spring for reflowing content. |
| `nested-fork.html` | #2 — nested-tree fork (§7 Q8) | 2026-07-01 | **The hybrid wins.** On a 3-level tree (G→P→C) with per-axis physics: naive "four springs, let CSS compose" drifts the child anchor **24 px** mid-flight; Motion-style single scalar progress + `applyTreeDeltas` is exact but sits **37 px** off an anisotropic target and destroys **~1120 px/s** of momentum on a mid-flight redirect; four per-axis velocity-carrying springs **plus** a per-frame divide-out reconciliation walk gives **2.8e-14 px** anchor error (machine zero) *and* preserves redirect momentum to ~1%. |
| `velocity-discrim.html` | #3 — layout-velocity discrimination | 2026-07-01 | **Velocity carry is perceptible and free.** Carried vs from-rest trajectories diverge **~28 px** (target-independent); momentum visibly "banks" a 90° turn; from-rest shows a velocity-discontinuity hitch. The closed-form solver carries velocity *by default* — Motion's `velocity: 0` is the extra code, so carry is our default with a `velocity: 0` opt-out. |

## Round-2 spikes (2026-07-01, Chrome 149) — driven by Playwright, not hand-run

Each `rd2-*.html` page has a matching `rd2-*-driver.ts`; run with `node docs/spikes/rd2-<name>-driver.ts`
(playwright-core + system Chrome, headless). These executed the design doc's previously *asserted*
platform claims:

| Files | Spike | What it measured |
|---|---|---|
| `rd2-vt.html` + driver | View Transitions capability day | Baked `linear()` spring curves drive `::view-transition-group` **exactly** (0.00 px painted deviation, real overshoot; `--vt-dur` works). Re-fire mid-flight = **134.5 px hard cut to the prior transition's END state**; `skipTransition()` identical. Liveness correction: only **old** snapshots freeze — new snapshots render live, rAF never stalls, capture pause ≈ 1 vsync. The real lock is **input**: click/hover-dead for the full duration; escape requires `::view-transition{pointer-events:none}` **plus** `:root{view-transition-name:none}` (single rule fails). |
| `rd2-invert.html` + driver | Same-task invert, no flash | Zero un-inverted painted frames for same-task / microtask / single-rAF invert on a 400 px jump, even with a 100 ms block between mutate and invert (event-loop semantics). Detector validated: double-rAF control caught as exactly 1 flash frame; `setTimeout(0)` flashes 64–80% of repeats. Ground truth = CDP-screencast pixels (rAF sampling over-reports at rAF boundaries). |
| `rd2-heightperf.html` + driver | Main-thread height spring under CPU throttle | 12 concurrent height springs / 30–300-card reflow scope: zero dropped frames even at 6× CDP throttle (p95 ≤ 9.3 ms, ~50× headroom). Breaking point ~600 cards × 6× (p95 17.5 ms) — fully rescued by `content-visibility: auto` (24→0 over-budget frames); `contain: layout` does nothing. `scaleY` comparison: no measurable win at realistic scale. |

Notes:

- The measured numbers above are from Chrome (macOS, 2026-06-30/07-01 runs); re-running should
  reproduce the *ordering* and magnitudes exactly for the deterministic checks (drift/anchor error
  are computed from the math, not eyeballed).
- These pages inline their own minimal spring solver copies where needed so they stay runnable even
  as `src/` evolves — they are evidence artifacts, not integration tests. The standing regression
  versions of these behaviors live (or will live) in the test suite as the "standing metrics" listed
  in the design doc's test-as-contract section.
