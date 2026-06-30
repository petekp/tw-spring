# Spring Dynamics for UI: Mathematics, Engines, and a First-Principles Runtime

> **Scope.** A from-first-principles treatment of spring physics for UI motion — the governing ODE and its exact closed-form solutions, the numerical-vs-analytical tradeoff, parameterization ergonomics, how Apple/iOS achieves its feel, and the web platform's hard limits — followed by **Continuum**, a proposed analytic-core runtime for `tw-spring` designed to rival iOS-class engines and go beyond a typical spring library.
>
> **How this was produced.** Researched by a six-dimension parallel agent sweep (each web-backed, citing primary sources), with every formula and constant adversarially re-derived by independent verifier agents, then synthesized and audited by a skeptical physicist/principal-engineer critic that re-derived the key results and flagged overclaims. The audit's corrections are applied inline; its verdict, the full corrections log, and the open implementation questions appear in the appendices. The 74 primary sources are listed in the references.

---

## Contents

**Part I — Mathematics, Engines, and the Platform**
1. Why springs, not duration-and-easing
2. The physics — the ODE, the three regimes, exact closed-form position *and* velocity, settling & overshoot
3. Computing it — integrators, stability, and why closed-form wins
4. Parameterization & ergonomics — physical vs. `(response, dampingFraction)` vs. `(duration, bounce)`
5. Interruption, velocity handoff & additive blending
6. Momentum — decay, velocity projection, and rubber-banding
7. The platform gap — and how to close it on the web
8. Engine comparison + multi-channel springs

**Part II — Continuum: a first-principles runtime for tw-spring**
- Thesis · Layered architecture (L1 analytic core → L6 perceptual API) · API sketch · How it beats a typical library · Where the web honestly can't match iOS · Phased plan (mapped to our files) · Above-and-beyond features · Risks

**Part III — Off-main-thread live physics: what's actually possible in 2026 (verified probe)**
- The one hard constraint · capability verdict table · the three real escape hatches · debunked dead-ends · recommended changes to Continuum

**Appendices** — A: Verification & corrections · B: Open implementation questions · C: References

---

# Part I — Mathematics, Engines, and the Platform


## 1. Why springs, not duration-and-easing

A traditional UI animation is a function of *normalized progress*: you pick a duration `T` and an easing curve `f(p)` for `p ∈ [0,1]`, and the engine paints `start + (end − start)·f(elapsed/T)`. This model has a structural defect that has nothing to do with how the curve looks and everything to do with how motion *feels*: **it has no concept of velocity that survives an interruption.**

Consider a sheet the user is flinging upward. Halfway through a 300 ms ease-out, they grab it and throw it back down. A duration-based engine knows the sheet's *position* at the interrupt, but the new animation starts from rest — `f(0)` has zero slope by construction for most easings — so the sheet visibly *stops dead* for a frame before reversing. The hand and the pixels disagree. That disagreement is the single most common reason web motion feels "cheap" next to native.

A spring is parameterized by *state* `(position, velocity)`, not by progress. Its trajectory is the solution to a differential equation seeded with wherever the element currently is and *how fast it is currently moving*. Interrupt it, read off `(x, v)` at that instant, and seed the next spring with them: the motion is **C¹-continuous** (continuous in both value and first derivative). No stop, no kink — one fluid arc. This property, **velocity continuity**, is what springs buy you, and it is why every serious interaction framework (SwiftUI, Core Animation, Framer Motion) is spring-first.

Two secondary perceptual wins follow. First, springs are **self-timing**: motion ends when the physics says it is at rest, so a small change settles quickly and a large one takes proportionally longer, automatically — you never hand-tune a duration per distance. Second, the two knobs a designer actually cares about (how fast, how bouncy) are *perceptually orthogonal* in the right parameterization (Section 4), whereas duration+easing forces you to hand-author a different bezier for every feel.

The honest caveat: for purely decorative, non-interruptible motion (a one-shot fade, a loading shimmer) a duration+easing curve is simpler, cheaper, and perfectly adequate. Springs earn their complexity exactly when the user can touch the thing mid-flight.

---

## 2. The physics

### 2.1 The equation of motion

A UI spring is a **damped harmonic oscillator pulled toward a target** `x_t`. Newton's second law with a Hooke restoring force and a viscous (velocity-proportional) damping force gives:

```
m·x''(t) = −k·(x − x_t) − c·x'(t)
```

with `m` = mass [kg], `k` = stiffness [N/m = kg/s²] (restoring force per unit displacement), `c` = damping [N·s/m = kg/s] (resisting force per unit velocity). **Both terms are negative on the right-hand side** — the spring pulls *back* toward target, the damper opposes motion. A sign slip to `+c·x'` is anti-damping and makes the system explode; this is a real and common bug ([Maxime Heckel, *The physics behind spring animations*](https://blog.maximeheckel.com/posts/the-physics-behind-spring-animations/)).

### 2.2 Reduction to canonical form

The key simplification: substitute the **displacement-from-target** `y = x − x_t`. Because `x_t` is constant, `y' = x'` and `y'' = x''`, so the target drops out entirely:

```
m·y'' + c·y' + k·y = 0     ⇔     y'' + 2ζω₀·y' + ω₀²·y = 0
```

This is the canonical second-order homogeneous linear ODE, with two derived quantities that are all the behavior depends on:

```
ω₀ = √(k/m)              natural angular frequency [rad/s]  — "how fast it wants to move"
ζ  = c / (2·√(k·m))      damping ratio [dimensionless]      — "how bouncy"
```

Mass is redundant once you work in `(ω₀, ζ)`: it only rescales `k` and `c` together. This is precisely why perceptual APIs pin `m = 1` (Section 4). With `m = 1`, `k = ω₀²` and `c = 2ζω₀` — but state the general relation `k = m·ω₀²`, `c = 2ζ·√(km)` once, so cross-engine ports that expose mass don't silently misconvert.

### 2.3 The characteristic roots and three regimes

Trying `y = e^{rt}` gives the characteristic equation `r² + 2ζω₀r + ω₀² = 0`, whose roots are

```
r = −ζω₀ ± ω₀·√(ζ² − 1)
```

The sign of `ζ² − 1` splits behavior into three regimes:

- **ζ < 1 (underdamped):** complex roots `−ζω₀ ± iω_d` → decaying oscillation.
- **ζ = 1 (critical):** a repeated real root `−ω₀` → fastest non-oscillating return.
- **ζ > 1 (overdamped):** two distinct real roots → slow non-oscillating return.

The **damped angular frequency** is `ω_d = ω₀·√(1 − ζ²)` (real only when `ζ < 1`); for the overdamped case the analogous real rate is `β = ω₀·√(ζ² − 1)`.

### 2.4 Closed-form solutions (position AND velocity)

I use one consistent convention throughout: `d₀ = x₀ − x_t` (initial displacement-from-target) and `v₀ = x'(0)`. Each solution below is verified to satisfy `x(0) = x₀`, `x'(0) = v₀`, and the ODE. (A warning to anyone copying from production source: Motion's runtime uses the *opposite* delta `initialDelta = x_t − x₀` and *negates* incoming velocity internally — `velocity: -millisecondsToSeconds(...)` — so its coefficients differ by a sign from these. Never mix the two conventions; that exact mismatch is a sign error that silently produces the mirror-image trajectory. See the verification notes on [Motion's spring.ts](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/spring.ts).)

**Underdamped (ζ < 1).** The two integration constants come from matching `y(0) = d₀` and `y'(0) = v₀`. The cosine coefficient is `A = d₀`; differentiating and setting `y'(0) = v₀` gives the sine coefficient `B = (v₀ + ζω₀d₀)/ω_d`:

```
x(t) = x_t + e^{−ζω₀t}·[ d₀·cos(ω_d t) + ((v₀ + ζω₀d₀)/ω_d)·sin(ω_d t) ]
x'(t) =      e^{−ζω₀t}·[ v₀·cos(ω_d t) − ((ω₀²d₀ + ζω₀v₀)/ω_d)·sin(ω_d t) ]
```

Check: at `t = 0`, `x = x_t + d₀ = x₀` ✓, and `x' = v₀` ✓ (the sine vanishes, cosine coefficient is `v₀`). The velocity's sine coefficient simplifies using `ω_d² = ω₀²(1 − ζ²)`. An equivalent **phase-amplitude** form is handy for reasoning about the envelope and for sampling into CSS `linear()`:

```
x(t) = x_t + C·e^{−ζω₀t}·cos(ω_d t − φ),   C = √(d₀² + ((v₀+ζω₀d₀)/ω_d)²),  φ = atan2(v₀+ζω₀d₀, ω_d·d₀)
```

**Critically damped (ζ = 1).** The repeated root forces a `(C₁ + C₂t)` form (reduction of order). Matching initial conditions gives `C₁ = d₀`, `C₂ = v₀ + ω₀d₀`:

```
x(t) = x_t + [ d₀ + (v₀ + ω₀d₀)·t ]·e^{−ω₀t}
x'(t) =       [ v₀ − ω₀·(v₀ + ω₀d₀)·t ]·e^{−ω₀t}
```

This is the **fastest return to target with no overshoot** — but, as Section 2.6 notes, *not* the fastest into a tolerance band.

**Overdamped (ζ > 1).** Structurally identical to the underdamped form with `cos → cosh`, `sin → sinh`, `ω_d → β`:

```
x(t) = x_t + e^{−ζω₀t}·[ d₀·cosh(βt) + ((v₀ + ζω₀d₀)/β)·sinh(βt) ],   β = ω₀·√(ζ²−1)
x'(t) =      e^{−ζω₀t}·[ v₀·cosh(βt) − ((ω₀²d₀ + ζω₀v₀)/β)·sinh(βt) ]
```

Algebraically this equals [Ryan Juckett's](https://www.ryanjuckett.com/damped-springs/) two-exponential form `x(t) = x_t + c₁e^{z₁t} + c₂e^{z₂t}` with `z₁,₂ = −ω₀ζ ∓ β`, `c₁ = (v₀ − d₀z₂)/(z₁ − z₂)`, `c₂ = d₀ − c₁`. Production engines (Motion) implement the **hyperbolic** form, not the two-exponential one, and clamp `min(βt, 300)` to stop `sinh/cosh` overflowing to `Infinity → NaN` on long-running stiff springs.

### 2.5 The near-critical degeneracy (the one real numerical trap)

As `ζ → 1`, `ω_d → 0`, so the sine coefficient `(v₀ + ζω₀d₀)/ω_d → ∞` (and the overdamped `/β` likewise). The *analytic* limit is finite — `sin(ω_d t)/ω_d → t`, recovering the critical solution — but naive float evaluation divides by ~0 and loses precision. Two robust fixes:

- **Epsilon-band switching** (Juckett uses `ε = 0.0001`): treat `|ζ − 1| < ε` as critical and use the `(C₁ + C₂t)·e^{−ω₀t}` form; also short-circuit when `ω₀ < ε`.
- **Stay finite and accept precision loss**: Motion tests `dampingRatio === 1` by *exact equality*. Be honest about what this does: the `===` *does* fire for clean integer inputs (e.g. `k=100, c=20, m=1 ⇒ ζ = 20/(2·10) = 1.0` exactly), so it is not dead code; and near (but not at) `ζ = 1`, `ω_d` is small-but-nonzero, so the large coefficient times the small `sin` stays finite — no `Inf`. But the band where precision degrades *widens with `ω₀` and inherited `v₀`* (catastrophic cancellation in the large-coefficient × small-`sin` product degrades well before `1e-8` for stiff springs or large carried velocity), which is why a fixed `|ζ−1| < 1e−3` switch — rather than reliance on the exact `===` — is the robust choice. It is *correct* but provides no epsilon band; a Juckett-style band is strictly more robust.

### 2.6 Settling time and overshoot — the two design quantities

**Settling time.** The motion lives under the envelope `e^{−ζω₀t}`. Asking when the envelope drops to a tolerance fraction `ε` gives

```
t_s ≈ −ln(ε)/(ζω₀)   ⇒   t_s ≈ 4/(ζω₀)  at 2%   (−ln 0.02 = 3.912)
                         t_s ≈ 3/(ζω₀)  at 5%   (−ln 0.05 = 2.996)
                         t_s ≈ 4.6/(ζω₀) at 1%   (−ln 0.01 = 4.605)
```

**Validity: `ζ ≲ 1` only.** The envelope `e^{−ζω₀t}` is the controlling decay only in the underdamped/near-critical case. For an *overdamped* spring (`ζ > 1`) the response decays as `e^{z_slow·t}` with the slow eigenvalue `z_slow = −ζω₀ + ω₀√(ζ²−1)`, whose magnitude `|z_slow| = ζω₀ − ω₀√(ζ²−1)` is strictly *smaller* than `ζω₀`. The slow exponential dominates, so `4/(ζω₀)` badly *underestimates* the true settle time — at `ζ=2, ω₀=1` the envelope form gives ≈1.96 s versus a true 2% settle ≈14.6 s (~7× short); at `ζ=1.5, ω₀=10`, 0.26 s vs 1.02 s. For `ζ > 1` size the bake from `t_s ≈ −ln(ε)/(ζω₀ − ω₀√(ζ²−1))` instead, or a fire-and-forget arc is cut off mid-motion.

These are the standard control-theory 2%/5% criteria (Ogata, *Modern Control Engineering*; Nise). Be honest that this is an **envelope estimate** — it measures when the exponential *bound* enters the band, not the actual response, which for very low `ζ` may re-exit on the next overshoot. Use it for sizing, not for exact stop timing. A subtle, design-relevant fact: the 2% settling time is *minimized near ζ ≈ 0.7*, **not** at critical damping — a slightly underdamped system reaches the band *sooner* because its first overshoot crosses into it. Critical damping is only fastest among *zero-overshoot* responses. This is why `ζ ≈ 0.6–0.8` is the common "feels snappy" sweet spot.

**Overshoot.** For a **step response (v₀ = 0)**, the first overshoot past the target, as a fraction of the step size, depends *only* on `ζ`:

```
M_p = exp( −ζπ / √(1 − ζ²) )
```

e.g. `ζ=0.2 → 52.7%`, `ζ=0.5 → 16.3%`, `ζ=0.7 → 4.6%`, `ζ≥1 → 0%` ([Toronto Metropolitan Univ. control systems §7.2](https://pressbooks.library.torontomu.ca/controlsystems/chapter/7-2response-specifications-for-the-second-order-underdamped-system/); [Haber derivation](https://aleksandarhaber.com/control-systems-lecture-overshoot-and-peak-time-as-functions-of-damping-ratio-and-natural-undamped-frequency-complete-derivation/)). The first peak occurs at `t_p = π/ω_d`.

**Be precise about the limits here**, because in real UI the dominant case is an *interrupted* spring carrying inherited velocity (`v₀ ≠ 0`), and there the clean `M_p` formula does **not** hold — the first extremum is found from `x'(t) = 0`, i.e. `tan(ω_d t) = v₀ω_d/(ω₀²d₀ + ζω₀v₀)`, and can be larger or smaller depending on the sign of `v₀`. The extrema are spaced `π/ω_d` apart and each is `M_p×` the previous, so the *k*-th extremum magnitude is `(step)·M_p^k` — but that counts *alternating* over- and under-shoots. A visible *same-side* bounce (overshoot → next overshoot) is a full period `2π/ω_d` apart and shrinks by `M_p²` per visible bounce. `ζ` alone sets the visible bounce count.

The **visible oscillation period** is `2π/ω_d = (2π/ω₀)/√(1−ζ²)`, which is *longer* than the undamped period `2π/ω₀`; they converge only as `ζ → 0`. This matters when matching overshoot timing across engines — compare `ω_d`, not `ω₀`.

**Rest detection — use a dual test.** A spring never analytically reaches zero, so engines stop at a threshold. The correct termination is **both** conditions simultaneously:

```
done  ⇔  |x − x_t| < eps_x   AND   |x'| < eps_v
```

A single test is *wrong*: stopping on position alone halts at every overshoot peak (where `v=0` but `x` is far from target); stopping on velocity alone halts at every zero-crossing (where `x≈target` but `v` is largest). Motion's defaults (mass-normalized px): `restSpeed = 2`, `restDelta = 0.5`; tighter `0.01 / 0.005` when the travel range `|x_t − x₀| < 5`.

---

## 3. Computing it — integrators, stability, and why closed-form wins

For a **linear** spring the closed form of Section 2.4 is exact, so the integrator question only matters when you must integrate (Section 3.4). But understanding the integrators is what makes the case for the closed form concrete.

### 3.1 Explicit (forward) Euler — the textbook trap

Forward Euler samples the force at the **old** position and advances both state variables with that stale derivative:

```
a_n = (−k·x_n − c·v_n)/m
x_{n+1} = x_n + v_n·dt        // both use old-step values
v_{n+1} = v_n + a_n·dt
```

On an undamped oscillator its amplification matrix has determinant `1 + (dt·ω₀)² > 1` for *any* `dt > 0` ([Forward Euler, Math LibreTexts](https://math.libretexts.org/Bookshelves/Differential_Equations/Numerically_Solving_Ordinary_Differential_Equations_(Brorson)/02:_Forward_Euler_method)). It **injects energy every step** — amplitude grows without bound. [Glenn Fiedler shows it gaining energy and going unstable](https://gafferongames.com/post/integration_basics/) even at `dt = 1/100` (on a stiff test spring). Avoid it for springs.

Be honest about the stability bound, though: forward Euler's true limit is governed by the *largest-magnitude eigenvalue*, `dt < 2/|λ_max|`. For an underdamped/undamped spring `|λ| ≈ ω₀` (and the undamped case is unstable for *all* `dt`), but for a *stiff/overdamped* spring the fast eigenvalue is `≈ 2ζω₀`, giving `dt < 1/(ζω₀)` — far tighter than the often-quoted `2/ω₀`. And in practical terms: for Motion's *default* spring (`k=100, m=1 ⇒ ω₀=10`), the bound `dt < 0.2 s` is comfortably met at both 60 Hz (16.7 ms) and 120 Hz (8.3 ms) — forward Euler wouldn't explode there. The real danger is genuinely stiff springs combined with long/dropped frames (tab refocus, GC pause).

### 3.2 Semi-implicit (symplectic) Euler — the cheap stable default

The fix is a **one-line reordering**: update velocity *first*, then advance position with the *new* velocity:

```
a_n = (−k·x_n − c·v_n)/m
v_{n+1} = v_n + a_n·dt        // velocity first
x_{n+1} = x_n + v_{n+1}·dt    // position with NEW velocity
```

For the conservative (undamped) part this is a **symplectic** integrator: it does not conserve energy exactly but keeps the energy error *bounded and oscillating* around the true value rather than drifting ([Semi-implicit Euler, Wikipedia](https://en.wikipedia.org/wiki/Semi-implicit_Euler_method)). (Strictly, "symplectic" applies to the Hamiltonian flow; a viscously-damped spring is dissipative, so the honest claim for the damped case is "no spurious energy injection / stable across wide `dt`," not "conserves energy.") It is first-order accurate, costs one force eval per step, and is Fiedler's recommended default — and tw-spring's current numerical method.

### 3.3 Verlet, RK4, and "higher order ≠ more stable"

- **Velocity Verlet** is the second-order symplectic upgrade — bounded energy error scaling as `O(h²)` (it does *not* grow over time), one force eval per step. But velocity-dependent damping (`−c·v`) makes its final velocity update *implicit*, needing a predictor or algebraic rearrangement; for UI-scale springs the benefit over symplectic Euler is marginal.
- **RK4** is fourth-order accurate per step but **not symplectic**, so it slowly bleeds energy over long oscillations and can be *less* stable than symplectic Euler on stiff springs and constraints despite costing four force evaluations ([GameDev.net practitioner thread](https://www.gamedev.net/forums/topic/691116-velocity-verlet-worse-than-sympletic-euler-for-simple-spring-what-gives/)). It *does* have a finite imaginary-axis stability region (`|ω·dt| ≲ 2.83`), so on a pure oscillator it is conditionally stable — its issue is energy drift, not blow-up. The lesson: **for oscillators, symplecticity matters more than order.**
- **Implicit (backward) Euler**, worth naming for completeness, is unconditionally stable at any `dt` but *artificially adds damping* — the exact dual of forward Euler's energy injection. It is the standard choice for genuinely stiff systems where you accept numerical damping for guaranteed stability.

### 3.4 Fixed-timestep accumulator + substepping

If you integrate, **never feed the raw frame delta to the integrator** — behavior becomes frame-rate dependent and can explode on a long frame. [Fiedler's "Fix Your Timestep!"](https://gafferongames.com/post/fix_your_timestep/) banks real time and consumes it in fixed `dt` chunks, then renders an interpolation of the last two states:

```
accumulator += min(frameTime, 0.25)              // clamp prevents the "spiral of death"
while (accumulator >= dt) { integrate(state, dt); accumulator -= dt; }
alpha = accumulator / dt
render = current·alpha + previous·(1 − alpha)
```

Fiedler's reference `dt = 0.01 s` (100 Hz); `dt = 1/60` is a defensible UI choice but is the author's, not Fiedler's. The `0.25 s` clamp stops the *spiral of death* (a sim step costing more wall-clock than `dt`, so the accumulator outgrows your ability to drain it). Interpolating the remainder removes stutter at the cost of ~1 fixed-step of latency. (Notably, react-spring's production integrator is exactly this pattern: semi-implicit Euler at a fixed 1 ms substep — see [SpringValue.ts](https://github.com/pmndrs/react-spring) — not the RK4 it is often credited with; RK4 was Facebook's older Rebound library.)

### 3.5 Why closed-form is the right core for linear springs

For the linear, constant-coefficient, fixed-target spring — which is the overwhelming majority of UI motion — evaluate `x(t)` and `x'(t)` *analytically* at whatever timestamp the display hands you. This is what [SwiftUI's `Spring.value(target:initialVelocity:time:)`](https://developer.apple.com/documentation/swiftui/spring/value(target:initialvelocity:time:)) and [Motion's `resolveSpring(t)`](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/spring.ts) do. The advantages are decisive:

1. **Exact** — no integration error, ever.
2. **Unconditionally stable** — there is no `dt` stability bound because there is no `dt`. A closed-form spring *cannot* explode the way an explicit integrator can.
3. **Frame-rate independent** — 120 Hz ProMotion, 60 Hz, and a dropped-frame stall all paint *identical* motion; a higher refresh rate merely samples the same continuous curve more finely.
4. **Stall-immune** — if the main thread hitches, you evaluate at the next real timestamp and the curve is still correct; no accumulated drift.
5. **Trivial interruption** — `v(t)` is an analytic derivative available at any instant, so velocity handoff (Section 5) is free.
6. **Seekable / reversible / bakeable** — you can sample it at arbitrary `t`, which is exactly what makes CSS `linear()` baking possible (Section 7).

**Be honest about when this breaks.** The closed form is *only* valid for the linear, constant-coefficient system. You must fall back to numerical integration for: nonlinear stiffness/damping, clamping or friction, coupled/constrained multi-body systems, live external forcing (an in-progress drag), and per-frame retargeting with arbitrary changing forces. The instant any of those apply — or the instant you retarget — you re-derive the coefficients from the *current* `(x, v)` and continue. The general principle: **closed form for the common fire-and-forget case; numerical only where the math forces it.** (And don't over-generalize: closed-form engines like Motion/SwiftUI are unconditionally stable, but numerically-integrated engines are only *conditionally* stable and frame-rate sensitive — which is the whole argument for preferring the analytic core.)

---

## 4. Parameterization & ergonomics

Every spring is the same `(ω₀, ζ)` system; the parameterizations are just different coordinate charts on it. The design problem is making the two knobs *perceptually orthogonal and monotonic*.

### 4.1 Why raw (k, c, m) is bad ergonomics

`ζ = c/(2√(km))` couples everything. Raising stiffness `k` to "make it snappier" *also lowers* `ζ` (since `ζ ∝ 1/√k`), so it gets *bouncier* — the opposite of intent unless you co-adjust damping. **Mass is the worst offender**: it sits in *both* `ω₀ = √(k/m)` *and* `ζ = c/(2√(km))`, so nudging mass silently shifts *both* pace and bounce. Fixing `m = 1` and exposing two derived knobs removes the coupling entirely. Nothing real is lost: "heaviness" is perceptually equivalent to a longer duration.

### 4.2 SwiftUI: (response, dampingFraction) and (duration, bounce)

The iOS 15 chart maps directly onto the physics:

```
ω₀ = 2π / response          response = perceptual "stiffness as a duration in seconds"
ζ  = dampingFraction
k  = m·ω₀² = m·(2π/response)²
c  = 2·dampingFraction·m·ω₀ = 4π·dampingFraction·m / response
```

([Apple: Spring.response / dampingRatio](https://developer.apple.com/documentation/swiftui/spring/dampingratio).) The inverse is `response = 2π·√(m/k)`, `dampingFraction = c/(2√(km))`.

The iOS 17 chart renames `response → duration` and replaces `dampingFraction` with `bounce`. The **verified closed form** (Apple's WWDC23 slide was later corrected on the Developer Forums; cross-checked at [kvin.me](https://www.kvin.me/posts/effortless-ui-spring-animations)) is, with `mass = 1`:

```
stiffness = (2π / duration)²
damping   = (1 − bounce)·4π / duration        for bounce ≥ 0
damping   = 4π / (duration·(1 + bounce))       for bounce < 0
```

Substituting back into `ζ = c/(2√(km))` reproduces exactly:

```
bounce ≥ 0:   ζ = 1 − bounce        (so bounce = 1 − ζ)
bounce < 0:   ζ = 1 / (1 + bounce)  (overdamped; bounce = (1−ζ)/ζ)
```

The branches meet at `bounce = 0, ζ = 1` (critical, the `.smooth` preset). `bounce = 1 → ζ = 0` (undamped), `bounce = −1 → ζ = ∞`.

Be careful: Apple's `duration` is **perceptual**, *approximately* the settling duration only for low bounce — for very bouncy springs it becomes the *period of oscillation*, not the analytic settling time (which Apple exposes separately as `settlingDuration`, solved to `epsilon = 0.001`). And the visible period is `2π/ω_d = duration/√(1−ζ²)`, longer than `duration` at moderate bounce.

**Defaults & presets** (all `duration 0.5 s`, `extraBounce` adds to a base): `.smooth` base bounce `0.0` (`ζ=1`, no overshoot), `.snappy` `0.15` (`ζ=0.85`, ~0.6% overshoot), `.bouncy` `0.3` (`ζ=0.7`, ~4.6% overshoot) ([WWDC23 *Animate with springs*](https://developer.apple.com/videos/play/wwdc2023/10158/)). The legacy bare `spring(response:dampingFraction:)` declares **response 0.5 / dampingFraction 0.825** in current docs ([Apple](https://developer.apple.com/documentation/swiftui/animation/spring(response:dampingfraction:blendduration:))); older articles cite `0.55` — treat `0.55` as legacy, `0.5` as the current documented value. `.interactiveSpring` is `response 0.15 / dampingFraction 0.86 / blendDuration 0.25` — very stiff for gesture tracking. SwiftUI *also* exposes a raw `Spring(mass:stiffness:damping:)` front door; the perceptual route is the *convenience* layer, not the only one.

### 4.3 Framer Motion / Motion

Raw defaults are **stiffness 100, damping 10, mass 1** ([spring.ts springDefaults](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/spring.ts)) — which is `ζ = 10/(2√100) = 0.5`, i.e. **bounce 0.5, noticeably springy**, contradicting the common assumption that the default is calm. The duration/bounce API default (`bounce 0.3, ζ 0.7`) is the calmer one.

Motion has **two** time-based paths, and they disagree:

- **visualDuration** (closed form): `root = 2π/(visualDuration·1.2); stiffness = root²; damping = 2·clamp(0.05, 1, 1−bounce)·√stiffness`. The **1.2 fudge factor** makes `visualDuration` mean *visual arrival* (the bulk of motion lands before the marker, the bouncy tail after) rather than full settle.
- **duration + bounce** (numerical): `findSpring()` root-finds `ω₀` via **11 Newton-Raphson iterations** (`rootIterations = 12`, loop `i = 1..11`) so an approximate decay envelope reaches `0.001` of the *normalized* range at `duration` — an *approximate* settle time, close to but not identical to the analytic one.

**Three non-interoperable "durations" are therefore in play**: Apple's `duration` (settle/period closed form), Motion's `duration` (Newton solve to ~settle), and Motion's `visualDuration` (closed form ×1.2). Authoring `duration 0.5` in SwiftUI and `visualDuration 0.5` in Framer yields curves ~1.2× apart in frequency, and Framer's own two paths disagree for the same nominal seconds. Other guardrails: `ζ` clamped to `[0.05, 1]`, `duration` to `[0.01, 10] s`, and **inherited velocity is zeroed for time-defined springs** (feeding interrupt velocity into `findSpring` re-solves wildly different stiffness, causing massive oscillation on small ranges). If raw `stiffness/damping/mass` are set, the time-based params are ignored entirely — a silent foot-gun if you set both.

### 4.4 The bounce → overshoot bridge

The reason `bounce` is legible to designers is that it maps monotonically to *visible* overshoot via `M_p = exp(−πζ/√(1−ζ²))`: `bounce 0.15 (ζ 0.85) → 0.6%`, `bounce 0.3 (ζ 0.7) → 4.6%`, `bounce 0.5 (ζ 0.5) → 16.3%`. That is the precise statement of "bounce controls how much it overshoots."

---

## 5. Interruption, velocity handoff & additive blending

### 5.1 Retargeting that preserves velocity

When the target changes mid-flight (a list reorders, a sheet snaps to a new detent), you do **not** restart from rest. You read the current `(x, v)` — for a closed-form spring, evaluate `x(t)` and the analytic `x'(t)` at the interrupt timestamp — and seed a *fresh* spring with `x₀ = x_current`, `v₀ = v_current`, target `= x_new`. The motion stays C¹-continuous. This is cheap precisely because the velocity is an analytic derivative; a hard reset (re-deriving a fresh keyframe with `v₀ = 0`) produces a visible velocity discontinuity, the "snap" that makes interruption feel broken.

The standard pattern for a *baked compositor* spring (Section 7) is the same idea: read the current computed transform (`getComputedStyle` / WAAPI `getComputedTiming` / `commitStyles`), cancel, and re-bake from current position+velocity. Motion/Framer do exactly this, so "can't retarget a baked spring" is *not* a dead-end — cheap re-bake is the general solution.

### 5.2 Core Animation's additive model

iOS implements interruption at a deeper architectural level. Core Animation composites concurrent animations on the same property **by addition** (`isAdditive`, [CAPropertyAnimation.additive](https://developer.apple.com/documentation/quartzcore/capropertyanimation/1412493-additive)). UIKit/SwiftUI express each animation as a *relative displacement toward zero* (`fromValue = old − new`, `toValue = 0`) and **sum the in-flight animations**, carrying the outgoing animation's velocity into the new one ([motion-animator deep dive](https://chromium.googlesource.com/external/github.com/material-motion/motion-animator-objc/+/refs/tags/v4.0.0/README.md)). Grabbing a moving sheet and flinging it elsewhere produces *one continuous arc* because the new spring **blends onto the residual** of the old one rather than replacing it. A separate `blendDuration` parameter controls how long a new spring's *parameters* are blended in on interruption — distinct from the velocity hand-off; the legacy spring defaults `blendDuration 0`, so by default interruption relies purely on velocity transfer.

### 5.3 Gesture → spring handoff

The web pattern that emulates this:

1. While the pointer is down, drive position on a **main-thread rAF loop** (you need live event data, so the compositor can't help).
2. On release, **measure velocity over a short trailing time window** (~30–50 ms), *not* a single frame delta (too noisy) and *not* the whole gesture (too laggy): `v = (p_last − p_window)/(t_last − t_window)`. Use [`getCoalescedEvents()`](https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent/getCoalescedEvents) to recover the sub-frame pointer samples the browser merged into one `pointermove` for an accurate estimate.
3. Seed a settling spring with the current position *and* that velocity, and (ideally) bake it to the compositor.

The handoff is only seamless if the baked spring's initial `(position, velocity)` matches the rAF frame *exactly*; a mismatch shows as a one-frame jump. Motion samples a **5 ms finite-difference of the analytic position** to recover handoff velocity ([velocity.ts](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/utils/velocity.ts)).

### 5.4 Interruption precompiles: the two-basis (impulse-response) decomposition

There is a stronger result hiding in §5.1, and it is the most useful structural fact in this whole document: **a linear spring is an LTI system, so by superposition its response to *any* interrupt collapses onto a basis of exactly two curves that depend only on `(ζ, ω₀)` — not on the target, not on the interrupt state, not on the interrupt time.** Writing the homogeneous solution (target-relative, `y = x − target`) and grouping the integration constants by initial displacement `y₀` and initial velocity `v₀`:

$$y(t) = y_0\,\underbrace{e^{-\zeta\omega_0 t}\!\left[\cos\omega_d t + \tfrac{\zeta\omega_0}{\omega_d}\sin\omega_d t\right]}_{h_p(t)} \;+\; v_0\,\underbrace{e^{-\zeta\omega_0 t}\,\tfrac{1}{\omega_d}\sin\omega_d t}_{h_v(t)}$$

- **`h_p(t)`** — the *unit-displacement* response (release from rest). This is **exactly the spring-easing curve we already bake** for the static CSS tier.
- **`h_v(t)`** — the *unit-velocity* / **impulse response** (the system's Green's function): start at zero, get kicked, excurse and return. One *new* curve, equally bakeable into a `linear()` (bounded, finite-settle, overshoots through zero).

Then **every** interruption — any position, any inherited velocity, any new target, even the interruption *of* an already-interrupted spring — is a scalar-weighted blend:

$$x(t) = \text{target}_{\text{new}} + (x^\* - \text{target}_{\text{new}})\,h_p(t) + v^\*\,h_v(t)$$

The unbounded space of "what could happen on interrupt" collapses to a **2-D precompiled basis**. Implications:

- **Precompile two curves per spring preset.** Re-baking a compositor handoff on interrupt stops being "re-integrate the ODE" and becomes "add two precomputed stop-arrays, scaled by `(x*−target)` and `v*`."
- **Interruptions compose exactly, with zero drift**, because each segment is again a linear spring with new initial conditions — the decomposition applies recursively. A repeatedly re-seeded *numerical* integrator can accumulate energy/error; the analytic one provably cannot.
- **One coefficient is irreducibly runtime.** The velocity weight `v*` only exists at the interrupt instant. So you precompile the *building blocks* but not the *final blend* — and because **CSS has no arithmetic over easing outputs**, pure CSS cannot express the `v*·h_v(t)` term. A velocity-carrying interruption therefore needs the JS runtime (which does the trivial blend) or the native-scroll path (where the browser supplies inertia). See Part III.
- **The trick is a property of *linearity*.** A nonlinear force (rubber-band, velocity-gated detent) breaks superposition and falls back to integration. So: precompiled, exact interruptibility for the linear spring (the common case); integrated fallback for true nonlinearity.

This is verified numerically in `scripts/verify-interruption-superposition.mjs`: the two-basis blend reconstructs the direct closed form to ~1e-14; a spring retargeted *twice* mid-flight and rebuilt purely from the basis matches a brute-force integration to 0.01 px; and dropping the inherited velocity opens a 21 px seam within 50 ms — quantifying why velocity-carry is the difference between "grabbed a moving object" and "teleported and restarted."

---

## 6. Momentum — decay, projection, and rubber-banding

### 6.1 Inertia / decay with a projected endpoint

A fling is not a spring; it is **exponential friction** toward an endpoint computed *up front* from release velocity. Framer's [inertia.ts](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/inertia.ts):

```
amplitude = power · velocity
target    = origin + amplitude          // the projected resting point
value(t)  = target − amplitude · e^{−t/timeConstant}
```

At `t=0` → `origin`; as `t→∞` → `target`. Defaults: `power 0.8`, `timeConstant 325 ms` in current source (Framer/popmotion *docs* historically cite **700 ms** — a ~2× discrepancy that noticeably changes feel; verify against your version), `bounceStiffness 500`, `bounceDamping 10`, `restDelta 0.5`. Framer deliberately **decouples reach from duration**: a physically pure single-friction decay would force `target = origin + v₀·τ`, but `power` and `timeConstant` are independent knobs. (Dimensionally, `power` then carries units of *time* — `amplitude = power·velocity` must be a distance — so it is an effective time-scale, not a unitless multiplier, even though it differs numerically from `timeConstant`.)

### 6.2 Velocity projection for snapping

Reduce decay to its single endpoint and snap to the nearest detent *to the projected point*, not the release point — so a fast flick reaches a farther target (picker wheels, paginated carousels, CSS scroll-snap):

```
project(position, velocity, decay) = position + velocity · decay
```

Apple formalized this in [WWDC18 *Designing Fluid Interfaces*](https://developer.apple.com/videos/play/wwdc2018/803/) as the closed-form total distance of UIScrollView's per-millisecond geometric decay `v·rate^t`:

```
distance = (v₀ / 1000) · rate / (1 − rate)          // v₀ in pt/s; /1000 → pt/ms
```

with `decelerationRate.normal = 0.998`, `.fast = 0.99` ([Apple docs](https://developer.apple.com/documentation/uikit/uiscrollview/decelerationrate)). The continuous-integral form of the resting offset is

```
X_final = x₀ − (v₀/1000) / ln(rate)   (v₀ in pt/s; the /1000 → pt/ms keeps it consistent with the discrete form.
                                       NOT + : ln(rate) < 0 makes the offset > 0 for a forward fling)
```

— a sign that is easy to get wrong. The two agree to ~0.1% near `rate = 1` (`−1/ln 0.998 = 499.5 ms` vs the discrete `0.998/0.002 = 499`) but are different expressions; Apple ships the `rate/(1−rate)` form. **`decelerationRate` and Framer's `timeConstant` are the same parameter in different clothing**: `τ = −1/ln(rate)`, so `rate 0.998 ⇒ τ ≈ 499.5 ms`, and Framer's `τ = 325 ms ⇒ rate ≈ e^{−1/325} ≈ 0.99693` ([Lobanov, *Scrolling mechanics of UIScrollView*](https://medium.com/@esskeetit/scrolling-mechanics-of-uiscrollview-142adee1142c)). A crucial units gotcha: `rate` is a **per-millisecond** multiplier — plug `0.998` into a per-frame loop and your coast distance is wildly wrong.

### 6.3 Decay → boundary spring (rubber-banding)

When bounds exist, Framer runs the friction phase until `value` crosses a boundary, samples the analytic velocity there (the 5 ms finite difference), and **hands off to a spring** seeded with that velocity targeting the edge — a clean decay→spring composition, not a hard stop:

```
at t* (boundary crossing):  v* = (value(t*) − value(t*−5ms)) / 5ms
spring(from = value(t*), to = nearestBoundary, velocity = v*, stiffness = 500, damping = 10)
```

For *overscroll resistance* (pulling past the edge with a finger still down), iOS applies an **asymptotic** clamp ([originell's reverse-engineering](https://gist.github.com/originell/6961057), [Lobanov](https://medium.com/@esskeetit/how-uiscrollview-works-e418adc47060)):

```
b(x, d, c) = (1 − 1/(x·c/d + 1)) · d,     c ≈ 0.55
```

`x` is the raw overscroll distance, `d` the view dimension. Output approaches `d` but never reaches it, so the further you pull the exponentially harder it resists. **Honesty flag: Apple does not publish this formula** — both the form and `c = 0.55` are reverse-engineered, though multiple independent analyses converge on them. Treat them as community-verified, not canonical.

---

## 7. The platform gap — and how to close it on the web

### 7.1 Why native feels jank-free: architecture, not just math

The deepest reason iOS motion stays smooth is structural. On a `CATransaction` commit, the layer tree *and the animation descriptions attached to it* are serialized and sent over IPC to a **separate, OS-wide render-server process** (commonly identified as `backboardd` on iOS — the exact host process is version-dependent and not officially documented; on macOS it's `WindowServer`). That process interpolates every frame and GPU-composites *independently of your app* ([Jacob's Tech Tavern, *UI Pipeline Internals*](https://blog.jacobstechtavern.com/p/ui-pipeline-internals)). The consequence: **even if your app's main thread is blocked** — heavy work, a stalled run loop, paused in the debugger — an in-flight Core Animation animation keeps advancing perfectly. Animations are evaluated against wall-clock time ([`CADisplayLink`](https://developer.apple.com/documentation/quartzcore/cadisplaylink/preferredframespersecond) exposes `timestamp`/`targetTimestamp`), so the same spring produces the same trajectory across the 120/80/60/48/24 Hz ProMotion tiers.

### 7.2 Why typical web springs jank

A JavaScript `requestAnimationFrame` loop runs on the **main thread** — the same thread as layout, React reconciliation, and event handlers. When that thread is busy, rAF callbacks are delayed and the animation drops frames. There is **no general web API to run arbitrary JS physics off the main thread synced to vsync**: Web Workers can't mutate the DOM, and the only worker-side animation path is `OffscreenCanvas` (which renders *pixels*, not layout). So a competitive web runtime cannot win on raw rAF; it must lean on the **compositor thread** the way the browser itself does.

Two recurring traps for the rAF path: (1) **never integrate with a variable per-frame delta** — on 120 Hz displays frames arrive ~2× faster and a naive loop runs the animation twice as fast; derive progress from the rAF `DOMHighResTimeStamp` argument, which is the *end-time of the previous frame*, coarsened to ≥1 ms, and *identical for all callbacks in the same frame*. (2) **`will-change`/layer promotion is not free** — each promoted layer costs GPU memory (~19 MB for ten 800×600 images, [web.dev](https://web.dev/articles/stick-to-compositor-only-properties-and-manage-layer-count)); promote just before animating, release after, and promote ~1 frame early to absorb the cold-layer raster hitch.

### 7.3 Compositor-only properties + WAAPI

The browser composites a fixed set of properties off the main thread on the GPU: **`transform`, `opacity`, `filter`** (and increasingly `clip-path`/`backdrop-filter`). Animations declared via CSS or the **Web Animations API (WAAPI)** that touch *only* these become candidates to run on the compositor, isolated from main-thread JS — "An animation that is hardware accelerated will remain smooth, no matter how busy your main JS thread becomes" ([Motion](https://motion.dev/docs/performance)). Everything else (`width`, `height`, `top/left`, `padding`, `box-shadow`, `border-radius`) forces layout and/or paint on the main thread and is disqualified. Acceleration is *conditional and silently fails*: an unsupported value (historically %-based translate in Chrome, or WAAPI `playbackRate ≠ 1`) drops the animation back to the main thread with no error — treat it as progressive enhancement. Safari has no dedicated compositor engine but re-uses macOS **Core Animation**, so `transform/opacity/filter` springs *are* GPU-composited there; the main-thread fallback is *feature-specific* (Core-Animation-unsupported features), not a blanket risk ([Motion tier list](https://motion.dev/magazine/web-animation-performance-tier-list)).

### 7.4 CSS `linear()` baking — the 0 kB tier

A damped spring **cannot** be expressed as a `cubic-bezier`. The modern way to ship one as pure CSS is to **sample the closed-form `x(t)` at many points and emit a `linear()` timing function** — the bridge between all the analytic math above and a "pure-CSS spring":

```css
animation-timing-function: linear(0, 0.1, 0.34, ... , 1.08, ... , 1);
```

`linear()` is a piecewise-*linear* approximation, so a convincing spring needs many stops (commonly **40+**; doubling stops visibly smooths it), and overshoot springs emit output values **>1**, which `linear()` permits ([Chrome for Developers](https://developer.chrome.com/docs/css-ui/css-linear-easing-function); [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/easing-function/linear)). Use **non-uniform sampling** (denser where curvature is high) to economize. Syntax rules: ≥2 values, up to 2 percentages per stop, none on the first/last stop, percentages ascending. **The load-bearing prerequisite the mechanism hides**: `linear()` bakes onto a *fixed* `animation-duration`, but a spring's settle time is *emergent* from `k/c/m`. You must first compute `t_settle` from the dual rest test (or the envelope `e^{−ζω₀t}` crossing threshold, `t_settle ≈ ln(1/ε)/(ζω₀) ≈ 6.9/(ζω₀)` for `ε=0.001`) to bound the bake, then sample `s(p)` for `p ∈ [0,1]` across that duration. This runs entirely on the compositor with **zero runtime JS** — the production "closed-form" path is often a *pre-sampled `linear()`*, not live per-frame evaluation. Support: Baseline **newly** available Dec 2023 (Chrome/Edge 113+, Firefox 112+, Safari 17.2+); Baseline **widely** available ~June 2026 ([web-features explorer](https://web-platform-dx.github.io/web-features-explorer/features/linear-easing/)). (The "widely available since Dec 2023" label conflates the two Baseline tiers — Dec 2023 was *newly* available.)

### 7.5 The concrete recipe to close the gap

1. **Common case (fire-and-forget):** compute the analytic spring's `t_settle` and coefficients once, bake `x(t)` into a `linear()` (or WAAPI keyframes) on `transform/opacity/filter`, hand it to the compositor → near-iOS jank-immunity, 0 runtime JS.
2. **Live gestures:** a main-thread rAF loop (inherently main-thread; the user's own movement masks minor hitches), reading progress from the rAF timestamp.
3. **On release:** measure velocity over a 30–50 ms window via `getCoalescedEvents()` (now supported in all three engines including Safari 18.2; still secure-context only, keep a single-event fallback for old WebViews), re-bake a settling spring from the current `(position, velocity)`, and start it from the exact current transform.
4. **Honor `prefers-reduced-motion`** — a hard accessibility requirement that gates whether you bake/run at all.
5. For scroll-coupled motion, prefer compositor-native **scroll-driven animations** (`animation-timeline: scroll()/view()`) over reading `scrollTop` in JS, which re-introduces the main-thread dependency you were trying to escape.

---

## 8. Engine comparison

| Engine | Spring math | API style | Off-main-thread story |
|---|---|---|---|
| **SwiftUI / Core Animation** (`CASpringAnimation`, `UISpringTimingParameters`) | Closed-form (analytic `value(target:initialVelocity:time:)`) | Perceptual presets (`duration`/`bounce`, `response`/`dampingFraction`) *and* raw `mass`/`stiffness`/`damping` | **Yes** — declarative animation handed to the OS render server (≈`backboardd`); runs in a separate process, survives main-thread stalls; ProMotion-adaptive |
| **Framer Motion / Motion** ([spring.ts](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/spring.ts)) | Closed-form `resolveSpring(t)` (under/critical/overdamped) | `stiffness`/`damping`/`mass`, `duration`+`bounce` (Newton solve), `visualDuration` (×1.2) | **Partial** — bakes spring to a CSS `linear()`/WAAPI on `transform/opacity` to reach the compositor; live JS path is main-thread |
| **React Native Reanimated** ([springUtils.ts](https://github.com/software-mansion/react-native-reanimated/blob/main/packages/react-native-reanimated/src/animation/spring/springUtils.ts)) | Closed-form (underdamped + critical; **ζ≥1 collapses to the critical formula** — an approximation for true overdamped) | `stiffness`/`damping`/`mass` or `duration`/`dampingRatio` | **Yes** — runs on the UI thread via worklets, off the JS thread |
| **Wobble**, **Popmotion** | Closed-form (all three regimes explicitly) | Physical params; Popmotion derives physics from duration/bounce via `findSpring` | Library-level; depends on host (JS-driven) |
| **react-spring** ([SpringValue.ts](https://github.com/pmndrs/react-spring)) | **Numerical** — semi-implicit Euler, fixed **1 ms** substep (plus separate closed-form decay & easing paths) | `tension`/`friction` (≈ stiffness/damping), or `mass`/`tension`/`friction` | JS-driven main thread (conditionally stable, but the 1 ms substep is essentially Fiedler's fixed-step pattern) |
| **Facebook Rebound** (legacy) | **Numerical** — RK4 | Physical (`tension`/`friction`) | JS/native-driven |
| **Game/physics engines** (Box2D-style) | **Numerical** — semi-implicit (symplectic) Euler under a fixed-`dt` accumulator | Raw forces/constraints | N/A (needed when no closed form exists: nonlinear forces, collisions, coupling) |

**Two honesty notes on the table.** First, "closed-form vs numerical" is **not** "JS vs CSS" or "good vs bad" — it is a property of the math being *linear*. The common belief that Reanimated is numerical is *wrong* (current source is analytic), and the common belief that react-spring's default is RK4 is also *wrong* (it's semi-implicit Euler; RK4 was Rebound). Second, the split can be **per-animation-type within one library**: react-spring's *spring* is numerical but its *decay* is closed-form (`position = from + (v₀/(1−decay))·(1 − e^{…})`). The right mental model is: use the exact closed form wherever the system is linear and the target is fixed, and reserve numerical integration — with a fixed-timestep accumulator and a symplectic step — for the genuinely nonlinear, coupled, or live-forced cases where no closed form exists.

---

## Multi-channel springs (a cross-cutting note)

Springing a value is per-scalar; springing a *thing* needs channel-aware care:

- **Rotation** must travel the **shortest signed arc**, or `350° → 10°` spins `−340°` instead of `+20°`: `Δ = ((target − current + 180) mod 360) − 180`, then spring toward `current + Δ`. Use the *mathematical* (always-nonnegative) modulo — JS `%` returns the sign of the dividend, so use `((x % 360) + 360) % 360` or it mis-wraps negatives. For 3D, use quaternion **slerp** (constant-angular-velocity geodesic).
- **Color** should not lerp raw sRGB channels (muddy/dark midpoints). CSS `color-mix()`/gradients now default to **OKLab** (OKLCH for vivid hue arcs) ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/color-interpolation-method)). But **don't assume your library does the same** — Framer Motion blends in gamma-2 "linear RGB" (`√(v·(b²−a²) + a²)` per channel), *not* OKLab ([color.ts](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/utils/mix/color.ts)); springing in OKLab must be implemented explicitly (convert → spring channels → convert back).
- **Transforms** must be **decomposed** into translate/scale/rotate/skew and each channel sprung independently — lerping a raw 4×4 `matrix()` shears and collapses. Reanimated decomposes its 16-value matrices into rotation/scale/translation, mirroring the W3C CSS Transforms `unmatrix` algorithm.

A final cross-cutting practice worth its own line: many engines also expose **overshoot clamping** (snap to target the instant the spring would first cross it) as a way to get a snappy, no-bounce feel without going fully critical or overdamped — cheaper and more controllable than retuning `ζ` for that one effect.

---

# Part II — Continuum: A First-Principles Runtime for tw-spring

## Thesis

A web spring runtime should behave like iOS's render server, not like a per-frame physics loop. The decisive insight shared by all three proposals — and the one our current code violates — is that a *linear, fixed-target spring has a closed-form solution*: given `(k, c, m)` and a seed `(x₀, v₀, target)`, we can evaluate exact position `x(t)` and exact velocity `v(t)` at any time, with no `dt`, no substep loop, no clamp, and no chance of numerical blow-up. That single change is load-bearing for everything above it: it makes motion frame-rate independent, makes interruption *seam-free* (we read the velocity we authored instead of finite-differencing computed style), and — because a closed form is *seekable* — lets the runtime bake its own remaining trajectory into a compositor-owned `linear()`/WAAPI animation and then go to sleep. The recommended architecture, **Continuum**, is therefore an analytic core wrapped in six thin, tree-shakeable layers whose steady state is *zero main-thread frames for fire-and-forget arcs* (a spring with a live per-frame `onChange` observer necessarily stays on rAF — you cannot fire per-frame callbacks while asleep): rAF runs only in the windows the platform actually forces it to (a live gesture, a per-frame retarget, an observed value, a non-composited property), and the resting state of an unobserved, composited animation is GPU-owned. This unifies the two things tw-spring already ships — the 0 KB static `linear()` tier and the ~1 KB interruptible runtime — behind *one sampler*, so "upgrade this element to interruptible" tracks the same analytic curve to within the `linear()` sampling tolerance, eliminating the silent divergence of today's two-codepath design (rather than producing bit-identical motion).

---

## Layered architecture

### Layer 1 — Analytical spring core

**Responsibility.** Pure math, no DOM, no rAF, no mutable state. From canonical coefficients `(ω₀, ζ, mass)` and a seed `(x₀, v₀, target, t₀)`, return exact `x(t)` and `v(t)`, plus a closed-form `settleTime`. Same object shape regardless of damping regime so nothing above ever branches on regime.

**Key techniques.**
- Three-regime closed form: underdamped (`cos/sin · e^{−ζω₀t}`), critical (`(C₁ + C₂t)·e^{−ω₀t}`), overdamped (`cosh/sinh`).
- **ε-band around ζ = 1** (`|ζ−1| < 1e−3`): switch to the repeated-root form *before* the underdamped coefficient `(v₀ + ζω₀d₀)/ω_d` divides by an `ω_d → 0`. This is the single subtlest correctness trap in the whole design.
- **Overflow clamp** `min(βt, 300)` in the hyperbolic branch so `cosh/sinh` can't return `Infinity → NaN`.
- **One displacement convention** everywhere: `d₀ = x₀ − target` (Hooke displacement-from-target). Never mix it with Motion's opposite-signed `initialDelta` — sign mixing is the second classic trap.
- **Analytic self-timing.** Underdamped settle time comes from solving the envelope crossings in closed form (`t = ln(C/restDist)/(ζω₀)`, and the velocity-envelope analogue), max of the two. Critical/over drive off the slow eigenvalue. This replaces per-frame threshold polling with a single number, backstopped by the existing dual rest test as a safety net.

**Maps onto / replaces.** Replaces the body of `makeSpring._step` and `runtime.js#integrate` — the two semi-implicit Euler loops with their `Math.ceil(dt/0.008)` substepping and `dt`-clamping. Those hacks exist *only* because Euler can explode on a stiff spring + long frame; the closed form deletes them outright. The public `makeSpring` surface (`x`, `v`, `target`, `set`, `jump`, `stop`, `setParams`, `value`/`velocity` getters, `onChange`/`onRest`) stays byte-compatible; `sp.x`/`sp.v` become a cache of the last sample.

### Layer 2 — Channels (the value model)

**Responsibility.** Turn N independent scalar springs into a correct `transform` / `opacity` / `color`, recomposed without artifacts.

**Key techniques.**
- **Decomposed transform** via the W3C `unmatrix` algorithm into `translate / scale / rotate / skew`, each its own scalar spring, recomposed per sample — never lerp a raw `matrix()` (that shears).
- **Rotation shortest signed arc:** `Δ = ((target − cur + 180) mod 360) − 180` using *mathematical* modulo (JS `%` mis-signs negatives), so `350° → 10°` travels `+20°`, not `−340°`.
- **Color in OKLab:** convert → spring three channels → convert back. Perceptually uniform; Framer Motion notably blends gamma-RGB and muddies. A genuine differentiator — but note `color`/`background-color` are **paint** properties, not composite, so color springs run on the main-thread rAF path and are **excluded** from the bake-and-sleep / jank-immunity story; they are a *correctness* feature, not a performance one.
- **Compositor-only outputs reach the GPU:** only `transform`/`opacity`/`filter` (and color *inside* a `filter`) are eligible for the Layer 3 bake path. Paint/layout channels (color, `box-shadow`, `border-radius`, `width`/`height`) are sprung correctly but always main-thread — the channel list must carry that taxonomy so nobody assumes a color spring inherits jank-immunity.

**Maps onto / replaces.** Replaces `bindTransform`, which springs only `x`/`y` and sets `scale`/`rotate` as un-sprung constants via string concatenation. Rotation, scale, and color become first-class sprung channels instead of correctness bugs waiting for the first person who springs `rotate` or `background-color`.

### Layer 3 — Scheduler with compositor handoff

**Responsibility.** Own the single shared rAF; sleep when idle; and decide, per animation, between *live rAF* (interruptible, main-thread) and *bake-and-sleep* (fire-and-forget, GPU-composited).

**Key techniques.**
- **Wall-clock evaluation, not accumulated dt.** The rAF callback hands each live spring the absolute `DOMHighResTimeStamp`; each spring evaluates `L1.evalAt(now − t₀)`. A dropped or long frame is now a non-event — you just sample the same continuous curve later. This removes the `dt < 0` guard, the `dt > 1/30` clamp, and the substep loop from `frame()`.
- **Self-baking handoff.** When an arc is in a clean, uninterrupted state *and has no live `onChange` observer*, the scheduler samples `L1.x(t)` over `[0, settleTime]` into a WAAPI `element.animate()` with a `linear()` easing (or a keyframe array for multi-channel), hands it to the compositor, and drops the spring out of the live set. For that bounded subset — composited properties, between interruptions — the animation survives a blocked main thread, GC pause, or React reconcile: an iOS-render-server-*like* property on the web, not the unconditional one iOS has.
- **`onChange` keeps a spring on rAF.** You cannot fire per-frame callbacks while the spring is asleep on the compositor, so `chooseMode()` treats a registered `onChange` as a hard reason to stay in `raf` mode. The "byte-compatible `makeSpring`" promise and the "zero-frame steady state" promise apply to *different* springs, never the same one.
- **Curvature-adaptive sampling.** Place `linear()` stops densest where `|x″|` peaks (overshoot crests) so bouncy springs get fidelity where the eye lands and calm springs stay ~20 stops — a self-sizing bake budget.
- **Mode hysteresis.** A retarget-rate counter falls back to live rAF when targets change every frame (chasing a cursor), so we don't thrash `cancel()/animate()` and allocate keyframe arrays 60×/s.
- **Feature probe + reduced-motion gate** as first-class scheduler state: detect composited `linear()`/WAAPI support (it silently de-opts on unsupported values), and collapse to an instant/opacity set under `prefers-reduced-motion`.

**Maps onto / replaces.** Extends the existing `live` Set / `wake` / `sleep` scheduler in `spring-core.js` (which is already good) and the `tick` loop in `runtime.js`. Adds the bake-and-sleep path, which the current `bindTransform`/`render` explicitly *inverts*: today we set `transition-property: none` and write `transform` on every rAF tick, so any main-thread hitch drops a frame.

### Layer 4 — Gesture layer

**Responsibility.** Drive position live while a pointer is down, measure true release velocity, and seed the settling spring with zero one-frame jump.

**Key techniques.**
- **Coalesced velocity.** Unroll `getCoalescedEvents()` into a 30–50 ms trailing window. The browser merges sub-frame pointer samples the user actually produced into one event; sampling one point per `pointermove` (what we do today) under-reads fast flicks. Keep the single-event path as a secure-context fallback.
- **Momentum as one pipeline:** closed-form geometric-decay projection (`distance = v · rate/(1 − rate)`, `rate` **per-millisecond**, `decelerationRate.normal ≈ 0.998`) → snap to the detent nearest the *projected* point (a fast flick reaches farther) → exponential-friction decay → on boundary crossing, sample analytic velocity there and hand off to a **rubber-band boundary spring**. `decelerationRate` and `timeConstant` are the same knob (`τ = −1/ln(rate)`); expose one.
- **Asymptotic overscroll clamp** `b(x,d,c) = (1 − 1/(x·c/d + 1))·d`, `c ≈ 0.55`, while dragging past a bound.

**Maps onto / replaces.** Generalizes `makeVelocityTracker` (upgrade to coalesced events) and replaces the one-line `project(pos, v, 0.06)` with a real projection-with-units pipeline. Subsumes `runtime.js`'s 1-D drag-to-fling demo as the canonical gesture binding.

### Layer 5 — Additive / blended interruption

**Responsibility.** Core-Animation-style interruption: blend a new spring onto the residual of in-flight ones instead of hard-replacing `(x₀, v₀, target)`.

**Key techniques.**
- Each `set()` pushes a *relative-displacement-to-zero* spring; output = `target + Σ(decaying residual springs)`, every term analytic and self-retiring at rest. Grabbing a moving sheet and flinging it produces one blended arc, not a snap-and-restart. (Each residual term is itself a `y₀·h_p + v₀·h_v` blend per §5.4, so the whole additive sum stays a linear combination of two precompiled basis curves.)
- `blendDuration` cross-fades *parameters* over the handoff — distinct from velocity transfer, which is intrinsic and exact because Layer 1 gives us `v(t*)` in closed form.
- **Hard cap + per-frame pruning** of sub-threshold residuals so the sum never grows under rapid interruption.

**Maps onto / replaces.** New capability. Today `set()` resets one spring and carries forward only a frame-sampled velocity. This is the single biggest "feels native" lever and is the standout feature versus every JS spring library.

### Layer 6 — Perceptual API

**Responsibility.** Let designers tune *how fast / how bouncy*, not `k`/`c`/`m`, and keep static and runtime physically identical.

**Key techniques.**
- Promote SwiftUI's orthogonal charts to the primary surface: `{response, dampingFraction}` (iOS 15) and `{duration, bounce}` (iOS 17), mapping through canonical `(ω₀, ζ)`: `response = 2π/ω₀`, `ζ = dampingFraction`, `bounce ≥ 0 → ζ = 1 − bounce`. Raw `{stiffness, damping, mass}` stays as an escape hatch. (Raising `k` to feel snappier *secretly lowers ζ* — the coupling the perceptual chart removes.)
- Pick **one** duration definition and document the conversion. The ecosystem has three (Apple settle time, Motion's Newton-solve, Motion's `visualDuration × 1.2`); presets won't match users' mental models otherwise.
- Presets: `smooth / snappy / bouncy / gentle / interactive`.

**Maps onto / replaces.** `readSpringParams` stays as the CSS↔runtime bridge (reads `--tw-spring-stiffness/damping/mass` off the `.spring-*` class). `resolveSpringParams`/`springToLinear` in `spring-easing.js` get reimplemented on *our* solver so the build step drops the `motion` dependency — see the parity note below.

---

## API sketch

```ts
// ── L1 · Analytic solver (replaces Euler in makeSpring._step / runtime.integrate)
type Regime = "under" | "crit" | "over";
interface Coeffs {
  regime: Regime; omega0: number; zeta: number; mass: number;
  t0: number; x0: number; v0: number; target: number;        // d0 = x0 - target
}
function seed(p: Canonical, x0: number, v0: number, target: number, t0: number): Coeffs;
function evalAt(c: Coeffs, t: number): { x: number; v: number };   // EXACT, any t
function settleTime(c: Coeffs, eps?: { dist: number; vel: number }): number; // closed form

// ── L6 · Perceptual params → canonical (ω₀, ζ, mass) ───────────────────────
type SpringParams =
  | { stiffness: number; damping: number; mass?: number }   // raw escape hatch
  | { response: number; dampingFraction: number }           // SwiftUI iOS 15
  | { duration: number; bounce: number }                    // SwiftUI iOS 17
  | { visualDuration: number; bounce: number };             // motion-compat
interface Canonical { omega0: number; zeta: number; mass: number }
function toCanonical(p: SpringParams): Canonical;
const Presets = { smooth, snappy, bouncy, gentle, interactive } as const;

// ── L1/L5 · Scalar spring (byte-compatible successor to makeSpring) ─────────
interface Spring {
  readonly value: number;
  readonly velocity: number;          // ANALYTIC dx/dt, exact at any instant
  set(target: number, o?: { velocity?: number; from?: number; blendDuration?: number }): void;
  jump(x: number): void;
  stop(): void;
  setParams(p: SpringParams): void;
  clampOvershoot?: boolean;            // snap on first target crossing → snappy/no-bounce
  onChange?: (x: number, s: Spring) => void;
  onRest?: (s: Spring) => void;
}
function makeSpring(o: SpringParams & { from?: number; restDelta?: number; restSpeed?: number }): Spring;
function makeAdditiveSpring(o: typeof makeSpring.arguments[0]): Spring; // set() blends onto residual

// ── L2 · Channels ───────────────────────────────────────────────────────────
type Channel = "x"|"y"|"scale"|"scaleX"|"scaleY"|"rotate"|"skewX"|"opacity";
function makeTransformSpring(el: Element, o: SpringParams): {  // bindTransform successor
  set(to: Partial<Record<Channel, number>>,
      o?: { velocity?: Partial<Record<Channel, number>>; blendDuration?: number }): void;
  jump(to: Partial<Record<Channel, number>>): void;          // unmatrix decompose/recompose
};                                                            // rotate = shortest signed arc
function makeColorSpring(el: Element, prop: string, o: SpringParams): { set(css: string): void }; // OKLab

// ── L4 · Gesture & momentum ───────────────────────────────────────────────
function makeVelocityTracker(windowMs?: number): {
  addEvent(e: PointerEvent): void;     // unrolls getCoalescedEvents()
  velocity(): { vx: number; vy: number };
};
type Decel = "normal" | "fast" | number;                     // 0.998 / 0.99 / custom (per-ms)
function project(position: number, velocity: number, decel?: Decel): number; // v·rate/(1−rate)
function snapTo(projected: number, detents: number[]): number;               // nearest to PROJECTED
function draggable(el: Element, spring: Spring,
  o?: { bounds?: { min: number; max: number }; rubberBand?: number }): () => void; // cleanup

// ── L3 · Scheduler / compositor handoff ─────────────────────────────────────
interface Bake { keyframes: Keyframe[]; durationMs: number; easing?: string }
function bake(c: Coeffs, opts?: { maxStops?: number; clampOvershoot?: boolean }): Bake;
//   ↑ THE SAME function gen-springs.mjs calls to emit the 0 KB static linear() tier
function commitToCompositor(el: Element, spring: Spring, channels: Channel[]): Animation;
type Mode = "composite" | "raf" | "reduced";
function chooseMode(ctx: { composited: boolean; reducedMotion: boolean; retargetHz: number }): Mode;

// ── still-supported bridge ───────────────────────────────────────────────────
function readSpringParams(el: Element): SpringParams;        // reads --tw-spring-* (CSS↔runtime parity)
```

---

## How it beats a typical spring library

- **Zero steady-state main-thread frames (for fire-and-forget arcs on composited properties).** react-spring, Motion's spring, and tw-spring's current core run rAF for the entire life of an animation on the main thread. A composited Continuum arc with no per-frame observer keeps advancing while the main thread is blocked by React, GC, or layout — an iOS-render-server-*like* property for that bounded subset, between interruptions (a live `onChange`, a gesture, or a paint property stays on rAF).
- **Seam-free interrupt (analytically exact velocity, near-seamless handoff).** Motion seeds handoff velocity with a 5 ms finite difference of computed style and *accepts the error*. Because we hold the closed form, the re-baked spring inherits the analytically exact position and velocity at the interrupt instant, eliminating that finite-difference error. The residual sub-pixel / one-frame seam from the compositor cancel-and-restart is minimized by pinning to `document.timeline.currentTime` but cannot be driven fully to zero on the web (see Risks: handoff timeline drift).
- **Additive/blended interruption.** Core Animation's compositing-by-addition is essentially absent from JS spring libs. Redirecting a moving element produces one arc, not a hard restart.
- **Frame-rate independence & stability for free.** Identical motion at 120 Hz ProMotion, 60 Hz, or through a dropped-frame stall, and it *cannot* explode — versus an Euler core that must substep and clamp `dt` to stay stable.
- **Static↔runtime parity (to sampling tolerance).** Both tiers are generated from one sampler, so static and runtime track the same analytic curve to within the `linear()` sampling tolerance (bounded by the adaptive stop budget) — eliminating the silent divergence of today's two-codepath design (build path = Motion's solver; runtime = hand-written Euler), not producing bit-identical motion (the live path evaluates `x(t)` exactly; the baked path is a finite-stop approximation of it).
- **Flick fidelity.** `getCoalescedEvents()` over a window captures the sub-frame samples a fast flick actually produced; one-point-per-move trackers under-read them.
- **Multi-channel correctness by construction.** `unmatrix` recompose (no shear), shortest-arc rotation, OKLab color — places naive libs and our current `bindTransform` silently misbehave.

---

## Where the web honestly can't match iOS, and how we get closest

The gap is architectural, not mathematical. iOS hands a *declarative* animation to a separate OS process (≈`backboardd`/WindowServer) that interpolates **any** animatable property and GPU-composites every frame against wall-clock time — so an in-flight Core Animation spring advances perfectly even while the app's main thread is fully blocked. The web has **no general way to run arbitrary JS physics off the main thread synced to vsync**: Workers can't touch the DOM, OffscreenCanvas renders pixels not layout, and the compositor only interpolates a *fixed property set* (`transform`/`opacity`/`filter`) along a *precomputed* curve.

So Continuum's jank-immunity is real but bounded, and we should say so:

1. **It covers only the composited subset, only *between* interruptions.** Anything that must be continuously re-solved off-main-thread — chasing a live cursor every frame, true per-frame retargeting — cannot be baked and falls to rAF, where it *will* drop frames on a contended main thread. iOS would still be in its render server there. This residual case is exactly what we cannot erase.
2. **A live gesture is unavoidably main-thread** (you need the input events). We narrow it: the user's own finger motion masks minor hitches, and the moment the pointer lifts we re-bake to the compositor.
3. **Compositing silently de-opts.** An unsupported value or `playbackRate ≠ 1` drops the animation back to the main thread *with no error*. "Off-main-thread" must be feature-probed and ideally telemetered, never assumed.
4. **Cold-layer raster hitch.** The first frame of a handoff can cost a main-thread tick on `will-change` promotion — exactly when we want to be smooth. Mitigation: promote `will-change` ~1 frame early, release on rest.
5. **`linear()` Baseline floor (~mid-2026).** Older engines need the live-rAF fallback shipped alongside — which inflates the bundle for the users who benefit least.
6. **Our additive model approximates** Core Animation's true compositing-by-addition — close in feel, not identical in mechanism.

Net: an iOS-shaped story for the common fire-and-forget and gesture-release cases on modern engines, degrading *honestly* to a main-thread spring everywhere else.

---

## Phased implementation plan (mapped to existing files)

**Phase 1 — Swap Euler → analytic core.** *Goal: identical public API, exact math.*
- `src/spring/spring-core.js`: **replace** `_step`'s Euler loop with `evalAt(seed, now − t₀)`; add `seed()`/`evalAt()`/`settleTime()` (the L1 solver) — keep them in a new `src/spring/solver.js` (pure, ~250 bytes, testable headless). **Change** `frame()` to pass absolute `now` and **delete** the `dt<0`/`dt>1/30`/substep code. `set()` re-seeds from current `(x, v)` — but velocity is now exact. **Keep** `value`/`velocity` getters, `jump`, `stop`, `setParams`, `live`/`wake`/`sleep`, `readSpringParams`, `makeVelocityTracker`, `project` (untouched this phase).
- Express `evalAt` as the **two-basis blend** of §5.4 (`x = target + y₀·h_p + v₀·h_v`) rather than re-deriving integration constants per seed — interruption then reduces to re-weighting, and `scripts/verify-interruption-superposition.mjs` already pins the identity (basis blend ≡ closed form to ~1e-14, composes recursively with zero drift). This is the Phase-1 reference test.
- `src/spring/runtime.js`: **replace** `integrate`/`tick`'s Euler with the same solver; keep the `jump`/`set`/`state` surface.
- Tests: assert painted-transform trajectory matches an analytic reference (per MEMORY: *test the view, not the model*). This phase is shippable on its own.

**Phase 2 — Self-baking + WAAPI handoff, and parity. ✅ IMPLEMENTED (2026-06-30).** *Goal: zero-frame steady state + drop `motion` from the shipped path.*
- ✅ New `src/spring/baker.js`: `bake(seed)` → `{ linear, durationMs, from, to, stops }` and `bakePreset(params)` → `{ easing, durationMs, phys, stops }`. Samples `evalAt` analytically (exact), then **curvature-adaptive** stops via Ramer–Douglas–Peucker on the *value* axis (ε = 0.0025) — gentle bakes to 23 stops, bouncy to 28, all well under the old uniform 71, each carrying its input `%`. A velocity-carrying handoff arc bakes directly from its own seed (which already encodes `y₀`, `v₀`, target), so the runtime path does not need the separate `h_v` precompute — `bake(seed)` covers it and round-trips to sub-pixel (`scripts/verify-baker.mjs`, 14 checks).
- ✅ **Duration definition decided & documented:** a 0→1 preset's `durationMs` is the dual-rest settle time at `restDist = 0.5%` of travel + `restVel = 0.05·ω₀` (position binds for these springs). This is *our* single definition — it lands snappy at 455 ms (motion: 450) and the rest within ~16% (gentle 850→710, smooth 850→694, bouncy 1200→1248), all shifted only in the already-arrived tail. We did **not** chase motion's number (its effective rest-delta varies 0.0013–0.006 across presets — not a single band).
- ✅ `scripts/gen-springs.mjs` now imports `bakePreset` (no `motion`); `src/spring/spring-easing.js` is a thin compat shim re-exporting `bakePreset`/`resolveSpringParams` (keeps `spring-lab.js`/`trace-compile.mjs` working). The **shipped curve path is motion-free**; `motion` remains only in the bench/comparison pages (`spring-lab.js`, `tw-spring/runtime.js`) and a diagnostic (`trace-compile.mjs`) as a *reference*, so the dep is not removed from `package.json` yet (separate cleanup, would break the bench).
- ✅ `bindTransform({ compositor: true })` (opt-in, default stays on the verified rAF path): on `set()` it bakes both axes into **one** WAAPI keyframe animation (transform-only ⇒ compositor-eligible) and sleeps the rAF springs; on interrupt it reads the exact analytic `(x, v)` at `anim.currentTime`, cancels, and re-bakes — **no seam** (verified 0.18 px). `setScale`/`setRotate` re-bake; `prefers-reduced-motion` jumps; non-browser imports fall through to rAF. `scripts/verify-handoff.mjs` (12 checks, real Chrome): keyframes track the analytic arc to 0.16 px, the arc overshoots (real spring), the browser timeline advances it 293 px while our rAF loop never enrolls it, and the redirect settles exactly at the new target.
  - *Honest limit:* the stronger "pixels keep painting even while the main thread is **synchronously** blocked" holds by the compositor-thread property of transform animations, but `getComputedStyle`/`anim.currentTime` only re-sample at frame boundaries, so a busy-wait can't *observe* it — the test asserts the observable form (browser-timeline-driven, not our-rAF-driven) instead of a measurement it can't make.

**Phase 3 — Gesture / decay / rubber-band.** *Goal: native momentum.*
- `spring-core.js`: **upgrade** `makeVelocityTracker` to unroll `getCoalescedEvents()`; **replace** `project()` with the per-ms unit-correct projection.
- New `src/spring/gesture.js`: `draggable()`, `snapTo()`, decay→boundary-spring pipeline, asymptotic overscroll clamp. Subsumes `runtime.js`'s drag-to-fling demo.

**Phase 4 — Multi-channel + additive.** *Goal: correctness + Core-Animation interruption.*
- New `src/spring/channels.js`: `unmatrix` decompose/recompose, shortest-arc rotation, OKLab color; **replace** `bindTransform` with `makeTransformSpring` (keep `bindTransform` as a thin shim during migration).
- New `src/spring/additive.js`: `makeAdditiveSpring` with residual sum + pruning cap.

**Phase 5 — Perceptual API.** *Goal: designer-facing surface.*
- New `src/spring/params.js`: `toCanonical`, `Presets`. Wire `presets.js` and `gen-springs.mjs` through it. `readSpringParams` keeps the CSS bridge. Document the single chosen duration definition.

---

## Above and beyond (novel features worth shipping)

- **Seamless tier-flipping.** Because the runtime holds full analytic state, a spring flows live-rAF → compositor-baked → live-rAF on each interrupt with *no visual seam* (same `x(t)` the build baker samples). The runtime is a momentary upgrade; the compositor is the resting state.
- **Curvature-adaptive bake budget.** Stops placed where `|x″|` peaks — bouncy springs stay faceting-free, calm springs stay tiny. Self-sizing.
- **`clampOvershoot` per channel.** A snappy no-bounce feel without retuning ζ — applied to e.g. `scale` while `rotate` stays bouncy. A bake-time keyframe trim, cheaper than going critical.
- **OKLab-native color springs** on the same `(ω₀, ζ)` chart — perceptually uniform color motion Framer Motion doesn't do.
- **Unified momentum object** where projection, detent-snapping, friction decay, and rubber-band handoff are one composable `Spring`, not four ad-hoc paths.
- **Momentum off-main-thread.** A fling's `decay → boundary-spring` rubber-band baked as a concatenated two-segment compositor animation — even overscroll edges run on the GPU.
- **`prefers-reduced-motion` as a first-class bake mode** that collapses any spring to a short instant/opacity set at the same API surface, instead of being the caller's responsibility.

---

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| **Silent compositing de-opt** makes "off-main-thread" a lie on some surfaces. | Feature-probe `linear()`/composited WAAPI; telemeter `getAnimations()` runState; fall to live rAF on de-opt. |
| **Handoff timeline drift** — sub-pixel jump if the new `startTime` isn't pinned to the same `document.timeline` origin as the readback. | Pin all bake math to `document.timeline.currentTime`; assert seam continuity in tests. |
| **Re-bake allocation under rapid retargets.** | Mode hysteresis with a hold-down threshold; auto-fall to live rAF above a retarget-Hz ceiling. |
| **Closed form is exact only for linear fixed-target.** Live drag, rubber-band clamp, and decay still need numerical integration. | Keep a small Euler fallback for the genuinely nonlinear/coupled phases; design clean phase seams (decay→boundary-spring velocity match) and test the joints — that's where one-frame jumps hide. |
| **Additive residual growth / drift.** | Hard cap on residual count + per-frame pruning of sub-threshold springs. |
| **`unmatrix` edge cases** — negative scale, near-singular matrices → NaN/pop. | Validate against the W3C algorithm with a fixture suite; guard singular paths. |
| **Per-ms `decelerationRate` units trap** (0.998 in a per-frame loop is wildly wrong). | Single unit-guarded projection function; unit tests on coast distance. |
| **ε-band / overflow numerics** near ζ = 1 and large `βt`. | The `|ζ−1| < 1e−3` band and `min(βt, 300)` clamp are mandatory; property-test across ζ ∈ [0, 3]. |
| **Bundle size from more layers.** | Every layer tree-shakeable; a user who imports only a scalar spring pays for neither OKLab nor `unmatrix` nor the additive set. |
| **`linear()` Baseline floor (~mid-2026).** | Ship the live-rAF fallback alongside; the analytic core works identically on it, just main-thread. |
| **Cold-layer raster hitch on first handoff frame.** | Predictive `will-change` promotion ~1 frame early; release on rest to reclaim GPU memory. |

# Part III — Off-Main-Thread Live Physics: What's Actually Possible in 2026 (Verified Probe)

> **Provenance.** This part answers a direct challenge — *"are we sure live gestures and nonlinear behaviour can't leave the main thread? what about service workers, WebGPU, WASM?"* — with a six-capability probe (`scripts/probe-offmainthread.workflow.mjs`), each capability independently adversarially fact-checked against current 2026 browser-status sources. Verdicts prefer the fact-checkers' corrected rulings.

> Scope: this section interrogates the claim that **live, gesture-driven, nonlinear spring physics on real DOM elements is necessarily stuck on the main thread**. Six capability classes were probed and each independently adversarially fact-checked against current (2026) primary sources. Verdicts below prefer the fact-checkers' corrected rulings over the initial probes.

### Headline

**No** — for the thing tw-spring animates (styled DOM nodes), you cannot run live-pointer-driven *arbitrary nonlinear* physics off the main thread cross-browser in 2026. The prior architectural claim holds. The two real off-main-thread escapes both require giving something up: either you **stop animating DOM and render into a worker-owned canvas**, or you **model the gesture as a native scroll** and reshape the browser's *own fixed* inertia with a baked `linear()` curve. Neither runs *your* nonlinear forces on *live input* off-thread for *real DOM*.

### The one hard constraint

Live pointer/touch input is captured and dispatched **only on the main thread** — Web Workers and Houdini worklets have no DOM and no event targets — and **only the main thread can mutate DOM/CSSOM**. The compositor can merely *replay an animation curve already declared to it*; it cannot ingest a new input sample or evaluate an arbitrary per-frame force mid-flight ([web.dev: Animations overview](https://web.dev/articles/animations-overview), [Motion: Web Animation Performance Tier List](https://motion.dev/magazine/web-animation-performance-tier-list)). The one spec that would route raw pointer input directly into a worker — [WICG *Input for Workers and Worklets*](https://wicg.github.io/input-for-workers/) — was **archived read-only on 2023-02-16** ([repo](https://github.com/WICG/input-for-workers)), ships in zero browsers, and has no WebKit/Mozilla position. So a single long synchronous main-thread task freezes the input→physics→paint loop for any live nonlinear DOM spring, with no shippable 2026 loophole.

### Capability verdicts

| Capability | Off-thread paint? | Survives jam? | Cross-browser 2026 | Verdict |
|---|---|---|---|---|
| Native scroller + scroll-driven animations | yes, directly | yes (pixels); app-logic partial | Blink + WebKit ship; Firefox flagged → JS fallback | **viable-niche** |
| Worker + OffscreenCanvas (+WebGPU/Wasm) | yes, via canvas | partial (input still main-thread) | OffscreenCanvas Baseline since Mar 2023 | **viable-niche (canvas-only)** |
| Composited WAAPI/CSS replay (Continuum bake) | yes, directly | yes | `linear()` Baseline since Dec 2023 | **the existing path** |
| Houdini AnimationWorklet | (would be) | (would be) | Blink-only-behind-flag; dead | **dead-api** |
| WebAssembly (threads/SIMD) for DOM springs | no | n/a | Baseline, but irrelevant | **viable-niche (canvas-only)** |
| Scheduler/input mitigations, Service Workers | no | partial / no | mixed; not Baseline | **mitigation-only** |

### The real escape hatches (and their price)

**1. Native compositor scroller + scroll-driven animations — the under-weighted winner.** Model a 1-D/paged gesture (bottom sheet w/ detents, swipe-to-dismiss, snap carousel, pull panel) as a real scroll container with invisible 1px scroll-snap targets. The **compositor** owns drag + inertia + snap; you bind a `ScrollTimeline`/`ViewTimeline` to a keyframe animation whose easing is the baked spring `linear()` curve tw-spring already emits ([MDN: Scroll-driven animations](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations), [MDN blog: Scroll progress animations](https://developer.mozilla.org/en-US/blog/scroll-progress-animations-in-css/), canonical pattern: [viliket: Native-like bottom sheets](https://viliket.github.io/posts/native-like-bottom-sheets-on-the-web/)). The live finger-drag genuinely runs off-thread and survives a jammed main thread.
- *Price:* only motion expressible as scroll **offset** works; you get the **browser's fixed** inertia/snap, not authored nonlinear forces, velocity-gated detents, or mid-gesture retargeting (`overscroll-behavior` only toggles `auto|contain|none`). The `scrollsnapchange` state-commit is a main-thread event (smooth pixels, delayed *logic* when jammed). Firefox still gates scroll-driven animations behind a flag in release and lacks scroll-snap events ([caniuse: animation-timeline scroll()](https://caniuse.com/mdn-css_properties_animation-timeline_scroll), [MDN: SnapEvent](https://developer.mozilla.org/en-US/docs/Web/API/SnapEvent)) — so ship a JS scroll-listener + `IntersectionObserver` fallback. *Caveat from the fact-check:* support is trending toward Baseline (Safari 26 full, Firefox advancing, Interop 2026 target), so the fallback window is closing.

**2. Worker + OffscreenCanvas render loop (optionally WebGPU/WebGL/Wasm-SIMD inner loop).** A worker's own `requestAnimationFrame` runs **arbitrary** nonlinear physics and paints an `OffscreenCanvas` at full framerate even while the main thread is jammed — Baseline since March 2023 ([MDN: OffscreenCanvas](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas), [web.dev: OffscreenCanvas](https://web.dev/articles/offscreen-canvas)). This genuinely satisfies the *nonlinear-forces-off-thread* half of the test.
- *Price:* it's **canvas pixels, not DOM** — forfeits the accessibility tree, native text/IME, CSS layout, form controls, focus, find-in-page, zoom (the Flutter-CanvasKit problem). Live input **still enters on the main thread** and must be forwarded (`postMessage`, or `SharedArrayBuffer`+`Atomics` which adds COOP/COEP cross-origin isolation — note [COEP `require-corp` is cross-engine](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy); `credentialless` is *not* Chromium-only, Safari is the gap), so a jammed main thread starves the worker of fresh input even as it keeps painting. WebGPU-only also excludes Firefox-Linux/Android and Intel Macs in 2026 ([gpuweb status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status), [web.dev: WebGPU support](https://web.dev/blog/webgpu-supported-major-browsers)) — keep a WebGL2/CPU fallback. Right for self-contained canvas surfaces (particle/fluid sims, thousands of coupled springs); wrong for a handful of styled DOM nodes.

**3. Composited WAAPI/CSS replay — the off-main-thread painter you already have.** Once declared, a composited `transform`/`opacity`/`filter` animation keeps replaying its baked curve smoothly through a main-thread long task ([Motion tier list](https://motion.dev/magazine/web-animation-performance-tier-list)).
- *Price:* replay-only — it cannot read a live pointer or apply a force after it starts. Perfect for the **release/fling-to-rest** arc; useless during the live drag.

### Debunked (sounds good, doesn't help)

- **Houdini AnimationWorklet** — the headline "custom per-frame physics on a worklet thread" API. **Dead:** Blink-only behind a flag, origin trial expired 2018–2019, never default-on, never Baseline; [Mozilla position #168](https://github.com/mozilla/standards-positions/issues/168) "unscreened" since 2019; WebKit never implemented ([Chrome Platform Status](https://chromestatus.com/feature/5762982487261184)). It only ever accepted scroll/document timelines — the live-pointer leg was never built — so it *never solved live gestures at all*. A [June 2026 css-houdini thread](https://lists.w3.org/Archives/Public/public-houdini-archive/2026Jun/0000.html) shows broken examples and contributors unsure it has a future. Not deprecated, but unusable for cross-browser shipping.
- **WebAssembly (threads/SIMD)** — category error: Wasm changes *how fast* math runs, not *which thread*, and has [zero DOM/CSSOM access](https://developer.mozilla.org/en-US/docs/WebAssembly/Guides/Concepts) (must call JS glue; [no DOM support coming](https://queue.acm.org/detail.cfm?id=3746174)). A damped-oscillator step is ~5–10 FLOPs the JIT already nails; the bottleneck is the CSSOM write + rAF scheduling. In a worker it's "worker + faster math" that *still* postMessages back for a main-thread style write — net latency *increases*. Earns its keep only behind a canvas with thousands of bodies.
- **WebGPU/WebGL → DOM** — the GPU can't touch CSSOM; returning a per-element value needs [`GPUBuffer.mapAsync()`](https://developer.mozilla.org/en-US/docs/Web/API/GPUBuffer/mapAsync), a forced GPU→CPU sync landing 1–3 frames later, *plus* a main-thread write. Pure overhead for a few springs.
- **Scheduler API / input mitigations** — `scheduler.yield`/`postTask`/`isInputPending`, `getCoalescedEvents`/`getPredictedEvents`, passive listeners, `will-change`, `content-visibility`: none offload anything; they lower the *odds* of a jam and raise input fidelity once you run. `scheduler.yield` can't preempt a monolithic/third-party long task and [has no Safari support](https://developer.mozilla.org/en-US/docs/Web/API/Scheduler/yield) (not Baseline). *Correction to our notes:* `getCoalescedEvents`/`getPredictedEvents` **did ship in Safari 18.2** ([WebKit](https://webkit.org/blog/16301/webkit-features-in-safari-18-2/)) — but they're still main-thread input fidelity, not offload.
- **Service Workers** — no DOM/CSSOM, [no `requestAnimationFrame`](https://developer.mozilla.org/en-US/docs/Web/API/DedicatedWorkerGlobalScope/requestAnimationFrame) (rAF needs an owner window), terminated when idle. Cannot read input or paint. Dismissed.
- **`requestPostAnimationFrame`** — [WICG explainer only](https://github.com/WICG/request-post-animation-frame), unshipped in 2026. Vaporware.

### Recommended changes to Continuum (prioritized)

1. **(small) Restate, don't retract, the claim.** "Live gestures + arbitrary nonlinear forces on real DOM are main-thread-bound cross-browser in 2026" is verified and *permanent* (Input-for-Workers is archived; AnimationWorklet never solved it). Frame the main-thread live runtime as the correct design, not a stopgap. Retire two stale factual errors from our notes (COEP `credentialless` is not Chromium-only; predicted/coalesced events did ship in Safari).
2. **(medium) Add a third bake target: native-scroll offloading.** For 1-D/paged gesture UIs with discrete rest states, emit a scroll-container recipe that drives a `ScrollTimeline` with our existing `linear()` spring curve, plus a documented Firefox JS fallback. This is the only genuinely off-main-thread *live-gesture* route, at near-zero incremental cost.
3. **(medium) Make velocity-handoff explicit.** Track the drag on the main thread (`getCoalescedEvents` for velocity, `getPredictedEvents` where available), then at release hand off to a composited WAAPI animation whose `linear()` curve is baked from release position + carried velocity — turning the fling-to-rest phase jam-proof.
4. **(large) Optional OffscreenCanvas renderer as a scoped high-density tier** (particle fields, thousands of coupled springs), with Wasm-SIMD/WebGPU accelerators behind a WebGL2/CPU fallback — explicitly NOT the default DOM path, gated behind opt-in to preserve the 0-KB/DOM/a11y story.
5. **(small) Harden the main-thread live runtime** for graceful degradation: `scheduler.yield()` (+ polyfill for Safari) to chunk app work, passive listeners, per-element compositor layers via `transform`/`will-change` (removed after settle).
6. **(small) Record the rejected paths** (AnimationWorklet, WebGPU→DOM readback, Wasm-for-DOM, `requestPostAnimationFrame`, Service Workers) with one-line reasons so future agents don't re-litigate them.

---

# Appendix A — Verification & Corrections

This document was audited by an adversarial critic agent (and per-dimension verifier agents) that independently re-derived the mathematics. All corrections below are **already applied inline**.

**Audit verdict.** Mathematically excellent and unusually honest — the core spring physics, closed-form solutions, parameter conversions, and momentum/projection formulas are all correct as written, and the document pre-empts most overclaim with its own caveats. Two real math issues to fix: (1) the §2.6 settling-time formula t_s≈4/(ζω₀) is underdamped-only and underestimates overdamped settle time by 4–7× (the slow eigenvalue dominates) — the report block needs the same caveat the architecture already states; (2) the .snappy ζ=0.85 overshoot is ~0.6%, not ~0.8%. The biggest credibility risks are feasibility overclaims at the architecture's headline level, not math: 'matches the running frame to floating point,' 'provable static↔runtime parity / never changes the feel,' and 'zero steady-state main-thread frames' all need softening because (a) the compositor cancel-and-restart handoff is not bit-exact, (b) the baked linear() is a finite-stop approximation of the curve the live path evaluates exactly, (c) per-frame onChange forces rAF and cannot coexist with sleep, and (d) color springs are paint, not composite, so they're excluded from the entire jank-immunity thesis. None of these sink the design — the analytic core is the right call and the layering is sound — but the marketing-grade claims should be reworded to the (already-honest) language of the doc's own 'where the web can't match iOS' section, and the paint-vs-composite property taxonomy should be made explicit before anyone implements Layer 2."

**Independently re-derived and confirmed correct:**
- Closed-form derivations are correct. I re-derived the underdamped position/velocity coefficients (A=d₀, B=(v₀+ζω₀d₀)/ω_d; velocity sin-coeff −(ω₀²d₀+ζω₀v₀)/ω_d), the critical-damping (C₁=d₀, C₂=v₀+ω₀d₀), the overdamped cosh/sinh continuation, and all initial-condition checks — every one satisfies x(0)=x₀, x'(0)=v₀ and the ODE.
- All the parameter conversions verified exact: ω₀=√(k/m), ζ=c/(2√(km)), ω_d=ω₀√(1−ζ²); SwiftUI iOS15 (k=m(2π/response)², c=4π·df·m/response) and iOS17 (ζ=1−bounce for bounce≥0, ζ=1/(1+bounce) for bounce<0) both reduce correctly through ζ=c/(2√(km)).
- Projection/momentum math is right: continuous −v₀/ln(rate)=499.5ms vs Apple's discrete rate/(1−rate)=499 vs naive 1/(1−rate)=500 — the doc correctly ships rate/(1−rate) and flags the sign and the per-ms units trap, which is exactly where implementers err.
- Genuinely sophisticated and correct on the numerics that trip people up: the near-critical ω_d→0 degeneracy and ε-band switch, the min(βt,300) hyperbolic overflow clamp, the forward-Euler determinant 1+(ω₀dt)² energy-injection proof, the tighter stiff-system bound dt<1/(ζω₀), and the symplectic-Euler ordering.
- Unusually honest framing throughout: closed-form-vs-numerical is correctly identified as a property of LINEARITY (not JS-vs-CSS), the dual rest test, the C¹-continuity argument for velocity continuity, the three non-interoperable 'duration' definitions across engines, and the dedicated 'where the web honestly can't match iOS' section that pre-empts most overclaim.
- The dual rest test (position AND velocity) with the correct explanation of why each single test fails (position-only stops at overshoot peaks, velocity-only stops at zero-crossings) is exactly right and often gotten wrong.
- Multi-channel section is correct and practical: mathematical-modulo shortest-arc rotation Δ=((target−cur+180)mod360)−180, unmatrix decomposition to avoid matrix shear, and the accurate note that Framer blends gamma-RGB √(v(b²−a²)+a²) not OKLab.
- The phased implementation plan maps cleanly onto existing files, keeps the public makeSpring surface stable, and isolates the pure solver (solver.js) for headless testing — consistent with the project's 'test the view, not the model' memory.

**Math corrections applied:**
- **Report §2.6, Settling time (and Architecture L1 'Analytic self-timing')** — Qualify the t_s≈4/(ζω₀) formula as valid for ζ≲1 only. For overdamped springs derive settle time from the slow eigenvalue: t_s ≈ −ln(ε)/|z_slow| = −ln(ε)/(ζω₀ − ω₀√(ζ²−1)). The architecture text already says 'critical/over drive off the slow eigenvalue' — good — but the report's §2.6 formula block should carry the same caveat so an implementer copying it doesn't size overdamped bake durations 4–7× too short and cut motion off mid-flight.
- **Report §4.2 (.snappy preset) and §4.4 (bounce→overshoot table)** — Change ~0.8% to ~0.6% in both places. The other table entries (ζ=0.7→4.6%, ζ=0.5→16.3%, ζ=0.2→52.7%) are correct.
- **Report §6.2, continuous resting-offset form X_final = x₀ − v₀/ln(rate)** — State that v₀ in the continuous form must be in pt/ms (or write X_final = x₀ − (v₀/1000)/ln(rate) for v₀ in pt/s) so the 499.5 ms time-constant and the discrete 499 coast distance line up.

**Feasibility / overclaim corrections applied:**
- **Claim:** Architecture, 'Seam-free interrupt': 'we read v(t*) analytically at the exact currentTime — the re-baked spring matches the running frame to floating point. No one-frame snap, no getComputedStyle round-trip.'
  - **Reworded to:** 'Because we hold the closed form, the re-baked spring inherits the analytically exact position and velocity, eliminating the finite-difference velocity error that Motion accepts. Residual sub-pixel/one-frame seams from the compositor cancel-and-restart are minimized by pinning to document.timeline.currentTime but cannot be driven fully to zero on the web.'
- **Claim:** Architecture, 'Provable static↔runtime parity ... one sampler powers both the 0 KB CSS linear() tier and the live runtime, so "make this interruptible" never changes the feel.'
  - **Reworded to:** 'Both tiers are generated from one sampler, so static and runtime track the same analytic curve to within the linear() sampling tolerance (bounded by the adaptive stop budget) — eliminating the silent divergence of today's two-codepath design, not producing bit-identical motion.'
- **Claim:** Architecture thesis + L3: 'steady state is zero main-thread frames' combined with byte-compatible makeSpring exposing onChange(x,s).
  - **Reworded to:** 'Springs with no per-frame observer (onChange) bake and sleep to zero main-thread frames; springs with a live onChange stay on the shared rAF. chooseMode() must treat a registered onChange as a reason to remain in raf mode.'
- **Claim:** Layer 2: makeColorSpring(...) on OKLab as part of an architecture whose Layer-2 outputs are 'restricted to transform/opacity/filter so the bake path can hand work to the GPU' and whose thesis is compositor jank-immunity.
  - **Reworded to:** 'Color springs (OKLab) are a correctness feature but run on the main-thread rAF path; they are not eligible for compositor bake-and-sleep because color is a paint property. Only transform/opacity/filter channels reach the GPU.'
- **Claim:** Report 'How it beats a typical spring library' / Architecture thesis: 'behave like iOS's render server' and 'the render-server property, on the web.'
  - **Reworded to:** 'For fire-and-forget motion on composited properties, a baked arc advances on the compositor and survives a blocked main thread — an iOS-render-server-LIKE property for that bounded subset. Live gestures, per-frame retargeting, and non-composited properties remain main-thread and will drop frames under contention.'
- **Claim:** Report §2.5: Motion's exact-equality dampingRatio===1 test 'is correct but provides no epsilon band ... practical fragility is small.'
  - **Reworded to:** Keep the architecture's 1e−3 band as mandatory (it does); soften the report's '~1e-8' to 'the band where precision degrades widens with ω₀ and inherited velocity, which is why a fixed |ζ−1|<1e−3 switch is the robust choice.'

---

# Appendix B — Open implementation questions

The audit flagged these as not yet fully resolved — a punch-list to settle while implementing Continuum:

- Per-frame callback semantics under compositor sleep: how onChange/onRest fire when a spring has been baked and the main thread is asleep — this is both an API-contract gap and the direct conflict with 'zero steady-state frames'.
- Worst-case linear() stop-count bound: a very stiff AND very bouncy spring (high ω₀, low ζ) packs many visible oscillations into the bake window; curvature-adaptive sampling needs a stated upper bound / fallback, or the 0 KB tier silently bloats or under-samples crests.
- Explicit overdamped settle-time derivation from the slow eigenvalue (the report only gives the underdamped envelope; see math error #1) — a definitive treatment should give the |z_slow| formula.
- Paint-vs-composite property taxonomy made explicit: which sprung channels (color, box-shadow, border-radius, width/height) are categorically ineligible for the compositor path, so the architecture's channel list doesn't imply they all get jank-immunity.
- Background-tab / page-visibility rAF throttling and how baked compositor animations behave when the tab is hidden vs the live-rAF path stalling — relevant to 'survives a stalled main thread'.
- Rest detection for the ADDITIVE sum (Layer 5): when does the sum of residual springs count as 'at rest'? The dual rest test is defined for a single spring; the summed-residual model needs its own termination + the interaction with the hard cap/pruning.
- Device-pixel rounding / sub-pixel snapping at rest and across the live↔composite handoff (devicePixelRatio), which is the concrete source of the 'one-frame jump' the doc wants to avoid.
- prefers-reduced-motion applied to the GESTURE/momentum path, not just the bake path — a fling/rubber-band still needs a reduced-motion collapse.
- Scroll-driven animations (animation-timeline) cannot carry an inherited velocity handoff cleanly; the recipe recommends them but doesn't address the seam when a scroll-coupled spring must hand off to a settling spring.
- Verification/telemetry of bake fidelity: a stated max-error metric of the linear() approximation vs the analytic curve (e.g. max |bake(p) − x(t)|), since the whole parity argument rests on it.
- Multi-property atomicity: when transform decomposes into N channels each baked as keyframes, ensuring all channels share one timeline/duration so they don't desync at different settle times.


---

# Appendix C — References (74 primary sources)

- [Additive Animation with the Web Animations API — CSS-Tricks](https://css-tricks.com/additive-animation-web-animations-api/) — composite:'add' appends transform functions, 'accumulate' sums inner values; order-sensitive; scalar props (opacity) clamp at max; useful for layering gesture + state animations.
- [Aleksandar Haber — Overshoot and Peak Time derivation](https://aleksandarhaber.com/control-systems-lecture-overshoot-and-peak-time-as-functions-of-damping-ratio-and-natural-undamped-frequency-complete-derivation/) — Full derivation of Mp=e^{-ζπ/√(1-ζ²)} and t_p=π/ωd from the underdamped step response.
- [Analysis of Apple's rubber band scrolling — originell gist](https://gist.github.com/originell/6961057) — b = (1.0 − (1.0/((x·c/d)+1.0)))·d with c = 0.55 (reverse-engineered).
- [Animation performance guide — Motion](https://motion.dev/docs/performance) — transform/opacity safest on all devices; filter/SVG composited in Chrome/FF; hardware-accelerated animation stays smooth no matter how busy main JS thread; pure rAF always runs on main thread; treat acceleration as progressive enhancement.
- [Apple Developer — Spring.init(mass:stiffness:damping:allowOverDamping:)](https://developer.apple.com/documentation/swiftui/spring/init(mass:stiffness:damping:allowoverdamping:)) — Initializer exposing raw mass/stiffness/damping and an allowOverDamping flag (page body is JS-rendered; could not quote verbatim).
- [Apple Developer: Animation .smooth / .snappy / .bouncy (duration:extraBounce:)](https://developer.apple.com/documentation/swiftui/animation/snappy(duration:extrabounce:)) — smooth base bounce 0.0, snappy base bounce 0.15, bouncy base bounce 0.3; all duration default 0.5, extraBounce default 0.0 added to the base.
- [Apple Developer: Animation.bouncy/snappy(duration:extraBounce:) — base bounce 0.3 / 0.15, duration 0.5, extraBounce 0.0 (verified)](https://developer.apple.com/documentation/swiftui/animation/bouncy(duration:extrabounce:))
- [Apple Developer: Animation.spring(duration:bounce:blendDuration:)](https://developer.apple.com/documentation/swiftui/animation/spring(duration:bounce:blendduration:)) — static func spring(duration: TimeInterval = 0.5, bounce: Double = 0.0, blendDuration: Double = 0); persistent spring preserving velocity across successors.
- [Apple Developer: Spring.dampingRatio / stiffness / damping / response / duration / settlingDuration](https://developer.apple.com/documentation/swiftui/spring/dampingratio) — dampingRatio=1 smoothly decelerates without oscillating; settlingDuration uses target 1.0, initialVelocity 0, epsilon 0.001; response var = 'stiffness defined as approximate duration in seconds'.
- [Apple Developer: Spring.init(response:dampingRatio:)](https://developer.apple.com/documentation/swiftui/spring/init(response:dampingratio:)) — response 'Defines the stiffness of the spring as an approximate duration in seconds'; dampingRatio 'amount of drag applied as a fraction the amount needed to produce critical damping' (= zeta).
- [Apple Developer: Spring.settlingDuration — target 1.0, initialVelocity 0, epsilon 0.001 (verified)](https://developer.apple.com/documentation/swiftui/spring/settlingduration)
- [Apple WWDC18 803 Designing Fluid Interfaces — origin of the project() function and snap-to-projected-endpoint](https://developer.apple.com/videos/play/wwdc2018/803/)
- [Backward Euler method (unconditional stability + numerical damping) — Wikipedia](https://en.wikipedia.org/wiki/Backward_Euler_method)
- [CADisplayLink.preferredFramesPerSecond — Apple Developer Documentation](https://developer.apple.com/documentation/quartzcore/cadisplaylink/preferredframespersecond) — preferredFramesPerSecond is a hint; actual rate is a factor of the display max refresh.
- [CAPropertyAnimation.additive — Apple Developer Documentation](https://developer.apple.com/documentation/quartzcore/capropertyanimation/1412493-additive) — additive: the animation value is ADDED to the current render-tree value to produce the new value.
- [CASpringAnimation — Apple Developer Documentation](https://developer.apple.com/documentation/quartzcore/caspringanimation) — Properties mass, stiffness, damping, initialVelocity, settlingDuration; damped harmonic oscillator parameterization.
- [Core Animation: a deep dive (motion-animator) — Chromium mirror](https://chromium.googlesource.com/external/github.com/material-motion/motion-animator-objc/+/refs/tags/v4.0.0/README.md) — Render server runs animations independent of the app process; isAdditive expresses animations as relative displacement (from−to → 0) for seamless interruption.
- [Create complex animation curves in CSS with the linear() easing function — Chrome for Developers](https://developer.chrome.com/docs/css-ui/css-linear-easing-function) — linear() bakes arbitrary curves as piecewise-linear stops; springs need many stops; doubling stops smooths; browser support Chrome/Edge 113+, FF 112+, Safari 17.2+; linear-easing-generator tool with stop/precision sliders.
- [Deceleration mechanics of UIScrollView (Lobanov)](https://medium.com/@esskeetit/scrolling-mechanics-of-uiscrollview-142adee1142c) — velocity(t)=v0*rate^t per ms; closed-form distance and final-position derivation for iOS scroll.
- [Eliminating Choppy Animations by Leveraging the Browser Compositor Thread — webperf.tips](https://webperf.tips/tip/animate-on-compositor-thread/) — Compositor thread runs no JS; CSS/WAAPI on non-layout props accelerated; rAF/setTimeout/SVG NOT; transform/opacity need no main-thread data; compositor animations uninterrupted by heavy JS.
- [Engineering LibreTexts — Transient Response Improvement (4.2)](https://eng.libretexts.org/Bookshelves/Industrial_and_Systems_Engineering/Introduction_to_Control_Systems_(Iqbal)/04:_Control_System_Design_Objectives/4.02:_Transient_Response_Improvement) — Second-order pole location s=-ζω0±jωd, ωd=ω0√(1-ζ²), and 2%/5% settling-time criteria.
- [Forward Euler method — Mathematics LibreTexts](https://math.libretexts.org/Bookshelves/Differential_Equations/Numerically_Solving_Ordinary_Differential_Equations_(Brorson)/02:_Forward_Euler_method) — Forward Euler amplification on the oscillator has spectral radius >1 (det = 1 + h²ω²), explaining energy injection.
- [Glenn Fiedler — Fix Your Timestep!](https://gafferongames.com/post/fix_your_timestep/) — Fixed-dt accumulator pattern + semi-implicit (symplectic) Euler for stable, framerate-independent numerical integration.
- [Harmonic oscillator — Wikipedia](https://en.wikipedia.org/wiki/Harmonic_oscillator) — ODE m x''+c x'+k x=0; ω₀=√(k/m); ζ=c/(2√(mk)); ω₁=ω₀√(1−ζ²); closed-form underdamped/critical/overdamped solutions.
- [How UIScrollView works — Ilya Lobanov](https://medium.com/@esskeetit/how-uiscrollview-works-e418adc47060) — Rubber-band constant c=0.55; b→d asymptotically; smaller d = stiffer band.
- [Integration Basics — Gaffer On Games (Glenn Fiedler)](https://gafferongames.com/post/integration_basics/) — Explicit Euler 'gains energy over time' and is unstable at dt=1/100; symplectic Euler is the cheap stable default; RK4 code and that it loses energy over long oscillations while keeping correct frequency.
- [interactiveSpring(response:dampingFraction:blendDuration:) - Apple (defaults 0.15 / 0.86 / 0.25)](https://developer.apple.com/documentation/swiftui/animation/interactivespring(response:dampingfraction:blendduration:))
- [interpolatingSpring(mass:stiffness:damping:initialVelocity:) — Apple Developer Documentation](https://developer.apple.com/documentation/swiftui/animation/interpolatingspring(mass:stiffness:damping:initialvelocity:)) — Defaults mass 1.0, initialVelocity 0.0; raw physics spring.
- [kvin.me — Effortless UI Spring Animations: confirms damping = (1-bounce)*4pi/duration (bounce>=0) and 4pi/(duration*(1+bounce)) (bounce<0), stiffness = (2pi/duration)^2, mass = 1](https://www.kvin.me/posts/effortless-ui-spring-animations)
- [Leapfrog method and other symplectic algorithms — UCSD Physics 141 notes](https://courses.physics.ucsd.edu/2016/Winter/physics141/Assignments/leapfrog.pdf) — Symplectic integrators have global stability / bounded energy; RK4 is not symplectic.
- [linear() CSS function — MDN (>=2 values; max 2 percentages per stop; NOT allowed on first/last stop; ascending order; output may exceed 0..1) — all syntax claims in the finding verified correct](https://developer.mozilla.org/en-US/docs/Web/CSS/easing-function/linear)
- [MDN <color-interpolation-method> / CSS Color](https://developer.mozilla.org/en-US/docs/Web/CSS/color-interpolation-method) — CSS color-mix()/gradients default to OKLab; OKLCH/LCH for perceptual hue arcs; sRGB lerp is muddy/dark at midpoints.
- [Motion (Framer Motion) React transitions docs](https://motion.dev/docs/react-transitions) — Documents inertia power/timeConstant/min/max/bounceStiffness/bounceDamping and spring stiffness/damping/mass/bounce/duration/visualDuration/velocity (docs cite timeConstant 700 — differs from current source 325).
- [Motion (motiondivision/motion) inertia.ts](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/inertia.ts) — power 0.8, timeConstant 325, bounceDamping 10, bounceStiffness 500, restDelta 0.5; amplitude=power*velocity; calcDelta=-amplitude*exp(-t/timeConstant); decay→boundary spring handoff via getGeneratorVelocity.
- [Motion inertia.ts — confirms power 0.8, timeConstant 325, bounceStiffness 500, bounceDamping 10, restDelta 0.5, min/max undefined; amplitude=power*velocity; ideal=origin+amplitude; calcDelta=−amplitude*exp(−t/timeConstant); boundary handoff with preserved velocity](https://raw.githubusercontent.com/motiondivision/motion/main/packages/motion-dom/src/animation/generators/inertia.ts)
- [Motion mix/color.ts (color interpolation space)](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/utils/mix/color.ts) — Framer Motion mixes color per-channel in gamma-2 'linear RGB' (sqrt(v*(to²-from²)+from²)), NOT OKLab.
- [Motion spring.ts — confirms initialDelta = target − origin and 'target − envelope*(…)' structure; springDefaults stiffness 100 / damping 10 / mass 1 / bounce 0.3 / visualDuration 0.3s / duration 800ms / restSpeed 2 (0.01 granular) / restDelta 0.5 (0.005 granular)](https://raw.githubusercontent.com/motiondivision/motion/main/packages/motion-dom/src/animation/generators/spring.ts)
- [Motion spring.ts (closed-form + duration/bounce findSpring)](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/spring.ts) — Analytic underdamped/critical/overdamped resolveSpring; defaults stiffness 100 damping 10 mass 1 bounce 0.3 visualDuration 0.3s; visualDuration root=2π/(visualDuration*1.2).
- [Motion velocity.ts (handoff velocity sampling)](https://github.com/motiondivision/motion/blob/main/packages/motion-dom/src/animation/generators/utils/velocity.ts) — getGeneratorVelocity samples a 5 ms finite difference of the analytic position to seed the boundary spring.
- [Nathan Gitter, Building Fluid Interfaces — confirms project(initialVelocity, decelerationRate) = (initialVelocity/1000)*decelerationRate/(1−decelerationRate)](https://medium.com/@nathangitter/building-fluid-interfaces-ios-swift-9732bb934bf5)
- [Optimize for variable refresh rate displays — WWDC21 (Apple)](https://developer.apple.com/videos/play/wwdc2021/10147/) — ProMotion tiers (120/80/60/48/40/30/24…Hz); CADisplayLink timestamp & targetTimestamp; adapts cadence automatically.
- [PointerEvent: getCoalescedEvents() — MDN](https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent/getCoalescedEvents) — Returns the sequence of PointerEvents merged into one pointermove/pointerrawupdate for precise movement; not Baseline; secure-context only; enables sub-frame velocity reconstruction.
- [Popmotion spring.ts + 'Adding dedicated spring' PR #189](https://github.com/Popmotion/popmotion/blob/master/packages/popmotion/docs/api/animation/physics.md) — Popmotion spring is a closed-form damped oscillator ported from skevy's react Animated impl, same equations as Apple CASpringAnimation; defaults stiffness 100, damping 10, mass 1.
- [React Native closed-form spring commit (Animated.spring)](https://github.com/facebook/react-native/commit/26133beda9034d374afb95b3a653353e25c40c84) — RN added a closed-form damped-harmonic-oscillator algorithm to Animated.spring; default RK4 vs closed-form discussion; Rebound/Pop use RK4.
- [React Native Reanimated springUtils.ts (closed-form)](https://github.com/software-mansion/react-native-reanimated/blob/main/packages/react-native-reanimated/src/animation/spring/springUtils.ts) — Current Reanimated spring is analytical: underDampedSpringCalculations + criticallyDampedSpringCalculations using Math.exp/sin/cos; runs on UI thread via worklets.
- [React Native Reanimated withSpring docs](https://docs.swmansion.com/react-native-reanimated/docs/animations/withSpring/) — Config stiffness/damping/mass vs duration/dampingRatio (duration overrides physics); withDecay for momentum; defaults are version-dependent.
- [react-spring 'SpringAnimation vs OscillatorAnimation' #108](https://github.com/pmndrs/react-spring/issues/108) — react-spring default spring uses RK4 numerical integration (Rebound/Pop lineage); closed-form oscillator is an alternative.
- [react-spring SpringValue.ts — confirms semi-implicit Euler, fixed 1 ms substep (NOT RK4), springForce=−tension*1e-6*(position−to), dampingForce=−friction*1e-3*velocity; plus closed-form decay and easing/duration paths](https://raw.githubusercontent.com/pmndrs/react-spring/main/packages/core/src/SpringValue.ts)
- [Reanimated springUtils.ts — confirms closed-form underDampedSpringCalculations + criticallyDampedSpringCalculations (Math.exp/sin/cos); no overdamped branch, ζ≥1 sets ω₁=0 and uses critical formula](https://raw.githubusercontent.com/software-mansion/react-native-reanimated/main/packages/react-native-reanimated/src/animation/spring/springUtils.ts)
- [requestAnimationFrame Explained — DEV (frame budgets)](https://dev.to/tawe/requestanimationframe-explained-why-your-ui-feels-laggy-and-how-to-fix-it-3ep2) — 120Hz frame budget ~8ms; rAF syncs to display rate; without delta, animations run 2x fast on 120Hz.
- [requestAnimationFrame() — MDN (timestamp = end of previous frame's rendering; same value to all same-frame callbacks; min precision 1ms; equals document.timeline.currentTime)](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame)
- [Ryan Juckett — Damped Springs (verified verbatim: epsilon=0.0001; short-circuit angularFrequency < epsilon; c1=(v0−x0·z2)/(z1−z2), c2=x0−c1; critical x(t)=((v0+x0ω)t+x0)e^{−ωt}, v(t)=(v0−(v0+x0ω)ωt)e^{−ωt}; underdamped with α=ω√(1−ζ²))](https://www.ryanjuckett.com/damped-springs/)
- [Semi-implicit Euler method — Wikipedia](https://en.wikipedia.org/wiki/Semi-implicit_Euler_method) — Update equations (v_{n+1} then x_{n+1} using v_{n+1}); symplectic, almost conserves energy; first-order O(dt); stability s > −2/Δt.
- [settlingDuration — Apple Developer Documentation](https://developer.apple.com/documentation/quartzcore/caspringanimation/settlingduration) — settlingDuration = estimated duration for the spring system to be considered at rest (read-only, derived).
- [Slerp / shortest-arc angle interpolation (splines docs)](https://splines.readthedocs.io/en/latest/rotation/slerp.html) — Slerp = constant-angular-velocity geodesic (shortest path) on the unit sphere; angle interpolation must wrap to the short arc.
- [Spring.init(duration:bounce:) — Apple Developer Documentation](https://developer.apple.com/documentation/swiftui/spring/init(duration:bounce:)) — Spring(duration:0.5, bounce:0.0) defaults; bounce range -1.0...1.0.
- [spring(response:dampingFraction:blendDuration:) - Apple (defaults response 0.55, dampingFraction 0.825)](https://developer.apple.com/documentation/swiftui/animation/spring(response:dampingfraction:blendduration:))
- [Stick to Compositor-Only Properties and Manage Layer Count — web.dev](https://web.dev/articles/stick-to-compositor-only-properties-and-manage-layer-count) — will-change/layer promotion costs GPU memory (~19MB for ten 800x600 images); too many layers reduce performance; don't promote everything; remove will-change after animating.
- [SwiftUI Spring.value(target:initialVelocity:time:) — time-parameterized analytical evaluator (signature confirmed)](https://developer.apple.com/documentation/swiftui/spring/value(target:initialvelocity:time:))
- [SwiftUI Spring.velocity(target:initialVelocity:time:) — companion analytical velocity evaluator](https://developer.apple.com/documentation/swiftui/spring/velocity(target:initialvelocity:time:))
- [The physics behind spring animations — Maxime Heckel](https://blog.maximeheckel.com/posts/the-physics-behind-spring-animations/) — Spring force F=−k·x, damping Fd=−d·v, a=(Fspring+Fdamping)/mass; web springs commonly stepped at 1/60≈0.01666 s.
- [The Web Animation Performance Tier List — Motion (Safari re-uses Core Animation, no dedicated compositor engine; downgrades on playbackRate != 1; Chrome added %-translate compositing late) — verifies the Safari/Chrome claims with the correct nuance](https://motion.dev/magazine/web-animation-performance-tier-list)
- [Toronto Metropolitan Univ. — Introduction to Control Systems §7.2 (second-order underdamped response)](https://pressbooks.library.torontomu.ca/controlsystems/chapter/7-2response-specifications-for-the-second-order-underdamped-system/) — Peak time t_p=π/ωd, overshoot Mp=exp(-ζπ/sqrt(1-ζ²)), settling time relations for second-order systems.
- [Touch to Pixels: UI Pipeline Internals on iOS — Jacob's Tech Tavern](https://blog.jacobstechtavern.com/p/ui-pipeline-internals) — CATransaction layer tree is sent over IPC to the render server inside backboardd; animations run in a separate process off the app main thread.
- [UIScrollView.DecelerationRate — Apple Developer Documentation](https://developer.apple.com/documentation/uikit/uiscrollview/decelerationrate) — normal = 0.998, fast = 0.99 deceleration rate constants.
- [UIScrollView.DecelerationRate (Apple docs)](https://developer.apple.com/documentation/uikit/uiscrollview/decelerationrate-swift.struct) — normal = 0.998, fast = 0.99; per-ms geometric velocity decay.
- [UIScrollView.DecelerationRate.fast — Apple Developer Documentation](https://developer.apple.com/documentation/uikit/uiscrollview/decelerationrate/1619416-fast) — fast deceleration rate constant = 0.99.
- [UISpringTimingParameters — Apple Developer Documentation](https://developer.apple.com/documentation/uikit/uispringtimingparameters) — Spring timing via (mass, stiffness, damping, initialVelocity) or (dampingRatio, initialVelocity).
- [UISpringTimingParameters + WWDC23 'Animate with springs'](https://developer.apple.com/videos/play/wwdc2023/10158/) — mass=1, stiffness=(2π/duration)², damping=1-4π*bounce/duration; vector initial velocity creates per-axis springs; CASpringAnimation closed-form.
- [Univ. of Illinois ECE486 — Estimating overshoot, rise and settling time](https://courses.grainger.illinois.edu/ece486/fa2025/laboratory/docs/lab2/estimates.html) — Settling-time approximations t_s≈-ln(ε)/(ζω0); 4/(ζω0) for 2%, 3/(ζω0) for 5%.
- [Velocity Verlet WORSE than Symplectic Euler for simple spring — GameDev.net](https://www.gamedev.net/forums/topic/691116-velocity-verlet-worse-than-sympletic-euler-for-simple-spring-what-gives/) — Practitioner confirmation that RK4 can be less stable than semi-implicit Euler on springs/constraints, and Verlet often not worth the extra cost.
- [Web platform features explorer — linear() easing (Baseline newly available Dec 2023; widely available expected ~June 11, 2026)](https://web-platform-dx.github.io/web-features-explorer/features/linear-easing/)
- [WebKit Features in Safari 18.2 (getCoalescedEvents/getPredictedEvents now supported) — refutes 'weak/absent Safari support'](https://webkit.org/blog/16301/webkit-features-in-safari-18-2/)
- [Wobble source (skevy/wobble) index.ts — closed-form damped oscillator](https://github.com/skevy/wobble/blob/develop/src/index.ts) — Wobble uses closed-form analytical underdamped/critically-damped/overdamped solutions; config stiffness/damping/mass/initialVelocity/overshootClamping/allowsOverdamping.
