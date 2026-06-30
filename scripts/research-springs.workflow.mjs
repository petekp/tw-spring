export const meta = {
  name: "research-springs",
  description: "Deep research on spring dynamics math + iOS-class runtime architecture",
  phases: [
    { title: "Research", detail: "6 web-backed research agents, one per dimension" },
    { title: "Verify", detail: "adversarial math/constant verification per dimension" },
    { title: "Report", detail: "synthesize the detailed research report" },
    { title: "Architect", detail: "3-architect panel grounded in our spring-core.js" },
    { title: "Synthesize", detail: "merge into one recommended architecture" },
    { title: "Critique", detail: "honesty/feasibility/math critic over report + design" },
  ],
};

// ---- schemas ---------------------------------------------------------------
const RESEARCH_SCHEMA = {
  type: "object",
  properties: {
    dimension: { type: "string" },
    summary: { type: "string", description: "2-4 paragraph synthesis of the dimension" },
    formulas: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          expression: { type: "string", description: "the formula, plain text / LaTeX-ish" },
          variables: { type: "string", description: "what each symbol means + units" },
          regime: { type: "string", description: "e.g. underdamped / critical / overdamped / n/a" },
          notes: { type: "string" },
        },
        required: ["name", "expression"],
      },
    },
    constants: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          value: { type: "string" },
          source: { type: "string" },
          note: { type: "string" },
        },
        required: ["name", "value"],
      },
    },
    techniques: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          description: { type: "string" },
          tradeoffs: { type: "string" },
        },
        required: ["name", "description"],
      },
    },
    gotchas: { type: "array", items: { type: "string" } },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          url: { type: "string" },
          claim: { type: "string" },
        },
        required: ["title"],
      },
    },
  },
  required: ["dimension", "summary", "formulas", "techniques"],
};

const VERIFY_SCHEMA = {
  type: "object",
  properties: {
    verified: { type: "boolean" },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    formulaIssues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          issue: { type: "string" },
          correction: { type: "string" },
        },
        required: ["name", "issue"],
      },
    },
    claimIssues: {
      type: "array",
      items: {
        type: "object",
        properties: { claim: { type: "string" }, issue: { type: "string" }, correction: { type: "string" } },
        required: ["claim", "issue"],
      },
    },
    additions: { type: "string", description: "important facts the research missed" },
    corroboratingSources: {
      type: "array",
      items: { type: "object", properties: { title: { type: "string" }, url: { type: "string" } }, required: ["title"] },
    },
  },
  required: ["verified", "confidence"],
};

const ARCH_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    thesis: { type: "string" },
    coreDecisions: {
      type: "array",
      items: {
        type: "object",
        properties: { decision: { type: "string" }, rationale: { type: "string" } },
        required: ["decision", "rationale"],
      },
    },
    layers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          layer: { type: "string" },
          responsibility: { type: "string" },
          keyTechniques: { type: "string" },
        },
        required: ["layer", "responsibility"],
      },
    },
    apiSketch: { type: "string", description: "TypeScript-ish API sketch" },
    beatsTypicalHow: { type: "array", items: { type: "string" } },
    iosGapHonest: { type: "string", description: "where web fundamentally can't match iOS, stated honestly" },
    novel: { type: "array", items: { type: "string" }, description: "above-and-beyond features" },
    risks: { type: "array", items: { type: "string" } },
  },
  required: ["name", "thesis", "layers", "apiSketch"],
};

const CRITIC_SCHEMA = {
  type: "object",
  properties: {
    mathErrors: {
      type: "array",
      items: {
        type: "object",
        properties: { location: { type: "string" }, error: { type: "string" }, fix: { type: "string" } },
        required: ["location", "error"],
      },
    },
    feasibilityFlags: {
      type: "array",
      items: {
        type: "object",
        properties: { claim: { type: "string" }, concern: { type: "string" }, rewording: { type: "string" } },
        required: ["claim", "concern"],
      },
    },
    missingTopics: { type: "array", items: { type: "string" } },
    strengths: { type: "array", items: { type: "string" } },
    verdict: { type: "string" },
  },
  required: ["verdict"],
};

// ---- phase 1+2: research dimensions ---------------------------------------
const WEB = "Use WebSearch and WebFetch to verify against authoritative primary sources (Apple developer docs, SwiftUI/Core Animation references, Framer Motion / Motion One / pop-motion / Wobble source, MDN / web.dev / Chromium docs, Glenn Fiedler 'Fix Your Timestep', control-theory texts). Quote exact numbers and cite URLs. Flag anything you cannot verify.";

const DIMENSIONS = [
  {
    key: "core-math",
    prompt: `Research the CORE MATHEMATICS of spring dynamics for UI animation, rigorously and from first principles.
Cover and state precisely, deriving where useful:
- The damped harmonic oscillator with a target: m·x'' = -k·(x - x_t) - c·x'. Define stiffness k, damping c, mass m and their units.
- Natural angular frequency w0 = sqrt(k/m); damping ratio zeta = c / (2·sqrt(k·m)); damped angular frequency wd = w0·sqrt(1 - zeta^2).
- The THREE regimes (underdamped zeta<1, critically damped zeta=1, overdamped zeta>1) and the EXACT closed-form solution for BOTH position x(t) AND velocity x'(t) in each, in terms of initial displacement-from-target d0 = x0 - x_t and initial velocity v0. Give the integration constants explicitly. Verify each solution satisfies the ODE and the initial conditions x(0)=x0, x'(0)=v0.
- Settling time: analytical estimate from the envelope e^(-zeta·w0·t) reaching a small threshold, plus dual rest tests |x - x_t| < eps_x AND |v| < eps_v.
- Overshoot: peak time, peak overshoot magnitude vs zeta, and how zeta controls the number of visible bounces.
- The near-critical numerical degeneracy (wd -> 0 as zeta -> 1) and how robust implementations handle the zeta≈1 case.
${WEB}
Return structured output: formulas (expression + variables + regime), constants, techniques, gotchas (sign conventions especially), sources.`,
  },
  {
    key: "integration",
    prompt: `Research NUMERICAL INTEGRATION methods for springs and their stability, vs the closed-form analytical approach.
Cover:
- Explicit (forward) Euler and WHY it injects energy / goes unstable for stiff springs; the stability bound roughly dt < 2/w0.
- Semi-implicit / symplectic Euler (update v first, then x using new v) — why it is far more stable and energy-bounded; this is our current method.
- RK4 and velocity Verlet — accuracy/stability/cost tradeoffs.
- Fixed vs variable timestep; the "spiral of death"; the accumulator pattern and fixed-dt substepping (Glenn Fiedler 'Fix Your Timestep'); interpolating the remainder.
- The decisive argument: for a LINEAR spring the closed-form analytical solution is exact at ANY dt, unconditionally stable, and frame-rate independent — so 120Hz ProMotion, 60Hz, and a dropped-frame stall all produce identical motion. State when numerical integration is still required (nonlinear forces, coupling/constraints, live external forcing, per-frame retargeting with arbitrary forces).
${WEB}
Return structured output with formulas (integrator update equations), techniques, gotchas, sources.`,
  },
  {
    key: "params",
    prompt: `Research PARAMETERIZATION and DESIGNER ERGONOMICS of springs, with exact conversion formulas.
Cover:
- Physical params: stiffness k, damping c, mass m. Typical default values used by Framer Motion (e.g. stiffness 100, damping 10, mass 1) — verify.
- SwiftUI's perceptual params: response and dampingFraction, where response = 2*pi / w0 (so w0 = 2*pi/response) and dampingFraction = zeta. Give the exact (response, dampingFraction, mass) -> (k, c) conversion and the inverse.
- Apple's spring(duration:bounce:) (and the older response/dampingFraction): the mapping bounce = 1 - dampingFraction for bounce>=0, and how 'duration' (a perceptual/settling duration, sometimes called visualDuration) maps to w0. Verify Apple's exact definitions.
- The SwiftUI presets .smooth, .snappy, .bouncy, .interactiveSpring — their EXACT response/duration and bounce/dampingFraction values and defaults.
- Framer Motion's duration+bounce parameterization and visualDuration, and how it solves for k/c/m.
- Why perceptual params (duration + bounce) beat raw physical params for designers, and pitfalls (mass coupling, non-monotonic feel).
${WEB}
Return structured output: formulas (the conversions), constants (preset values + defaults), techniques, sources.`,
  },
  {
    key: "apple",
    prompt: `Research APPLE / iOS animation INTERNALS that make native motion feel better than typical web springs.
Cover:
- Core Animation's architecture: animations are submitted to a separate render server process (backboardd / render server) and run OFF the app's main thread, so they keep going smoothly even when the app's main thread is busy. Explain the implication for "why iOS feels jank-free."
- CASpringAnimation and UISpringTimingParameters: parameters (mass, stiffness, damping, initialVelocity; or dampingRatio + initialVelocity), and settlingDuration.
- ADDITIVE animations: Core Animation composites multiple in-flight animations additively (additive = YES), which is how a new animation blends with one already running for seamless interruption. Explain the model.
- SwiftUI spring presets exact values and CADisplayLink / ProMotion 120Hz; frame-rate independence.
- UIScrollView deceleration: the exact decelerationRate constants UIScrollViewDecelerationRateNormal = 0.998 and Fast = 0.99 (per-millisecond velocity multiplier), and the continuous decay model they imply.
- The rubber-band / rubberBandClamp formula used at scroll boundaries: b(x, d, c) = (1 - 1/(x*c/d + 1)) * d, with c ≈ 0.55. Verify the constant and form.
${WEB}
Return structured output: constants (with sources), techniques, formulas, gotchas, sources.`,
  },
  {
    key: "web-perf",
    prompt: `Research the WEB PLATFORM and PERFORMANCE realities for implementing a spring runtime competitively.
Cover:
- requestAnimationFrame timing (DOMHighResTimeStamp), vsync alignment, and high-refresh (120Hz) displays.
- Main thread vs compositor thread. Which CSS properties animate on the compositor WITHOUT main-thread work: transform, opacity, and filter (with caveats); which trigger layout/paint and are expensive.
- will-change / GPU layer promotion and its memory/compositing costs; the "don't promote everything" rule.
- Web Animations API (WAAPI): when animations run off the main thread, composite: 'add' for additive animations, and limitations.
- CSS linear() easing: baking an arbitrary curve (like a sampled spring) into a piecewise-linear timing function — browser support, practical max number of points, and precision/quantization tradeoffs. This is exactly what our project does for the 0kb tier.
- The fundamental gap: a JS rAF runtime runs on the MAIN thread, so heavy app work janks it — unlike iOS's render server. Strategies to approximate jank-immunity on the web: bake fire-and-forget springs to compositor-driven CSS linear()/WAAPI keyframes and only use rAF for live, interruptible gesture tracking; seamless handoff between the two.
- Accurate input velocity: pointer event coalescing and getCoalescedEvents(); estimating release velocity from a short time window.
${WEB}
Return structured output: techniques, gotchas, constants/limits (e.g. linear() point counts), sources.`,
  },
  {
    key: "libs-decay",
    prompt: `Survey real ANIMATION LIBRARIES and the DYNAMIC BEHAVIORS beyond a single settle.
Cover:
- For each engine, state whether it uses CLOSED-FORM (analytical) or NUMERICAL springs, its API, and tradeoffs: Framer Motion / Motion (motion.dev), react-spring (Rebound lineage), pop-motion (popmotion), Wobble, React Native Reanimated (springs on the UI thread), Apple UIKit Dynamics. Verify pop-motion and Wobble use closed-form.
- Inertia / decay animation: exponential friction decay x(t) = x_end - (x_end - x0)·e^(-k·t) with projected endpoint x_end = x0 + v0/k (state the exact relationship and how 'power'/'timeConstant' map to k). How Framer Motion's 'inertia' combines decay with min/max boundaries and a spring at the edges.
- Velocity projection for SNAPPING: project(position, velocity, decay) = position + velocity·decay, the technique behind picker-wheel / scroll snap targeting from THROW velocity (not just final position). Relate to the iOS deceleration model.
- Interruption & velocity handoff: handing a live gesture's velocity to a spring or decay; retargeting that preserves velocity; additive blending vs hard reset.
- Multi-channel springs: rotation shortest-path (wrap at 360°, spring across the short arc), color spring interpolation (which color space — OKLab/LCH vs sRGB), and springing transforms via matrix decomposition (translate/scale/rotate/skew) rather than raw matrix lerp.
${WEB}
Return structured output: techniques, formulas, library notes (in 'techniques' or 'summary'), sources.`,
  },
];

phase("Research");
const findings = (
  await pipeline(
    DIMENSIONS,
    (d) =>
      agent(d.prompt, {
        label: `research:${d.key}`,
        phase: "Research",
        agentType: "general-purpose",
        effort: "high",
        schema: RESEARCH_SCHEMA,
      }),
    (research, d) => {
      if (!research) return null;
      const verifyPrompt = `You are an adversarial reviewer with a strong background in classical mechanics, numerical methods, control theory, and the web platform. Rigorously audit this research finding for the "${d.key}" dimension.

FINDING (JSON):
${JSON.stringify(research)}

Do ALL of the following:
1. Check EVERY formula: dimensional consistency, sign conventions, regime validity. For the closed-form spring solutions, verify they satisfy the ODE m·x''=-k(x-x_t)-c·x' AND the initial conditions x(0)=x0, x'(0)=v0. Derive independently where needed.
2. Check EVERY numeric constant against authoritative sources (${WEB}).
3. Flag any overclaim or hand-wave.
4. Note important facts the research MISSED.
Return structured output: verified, confidence, formulaIssues[{name,issue,correction}], claimIssues, additions, corroboratingSources. Be specific — give the corrected formula, not just "looks off".`;
      return agent(verifyPrompt, {
        label: `verify:${d.key}`,
        phase: "Verify",
        agentType: "general-purpose",
        effort: "high",
        schema: VERIFY_SCHEMA,
      }).then((v) => ({ ...research, verification: v }));
    }
  )
).filter(Boolean);

log(`research complete: ${findings.length}/${DIMENSIONS.length} dimensions verified`);

// ---- phase 3: synthesize the report ---------------------------------------
phase("Report");
const reportPrompt = `You are writing the definitive engineering report: "Spring Dynamics for UI — Core Mathematics and a First-Principles Runtime".

Audience: a product-minded, self-taught engineer who is strong on front-end/UI and wants medium-advanced to ADVANCED depth, taught well (motivate the math, then make it rigorous). Prefer clear derivations over hand-waving.

Use ONLY the verified findings below. Where a finding's "verification" object lists formulaIssues or claimIssues with corrections, PREFER THE CORRECTION over the original. Do not invent constants — cite them.

VERIFIED FINDINGS (JSON array):
${JSON.stringify(findings)}

Write a rigorous, cohesive, long-form Markdown report with these sections:
1. Why springs (vs duration/easing) for UI — the perceptual argument and what "velocity continuity" buys.
2. The physics — the ODE; w0, zeta, wd; the three damping regimes with the closed-form x(t) AND v(t) (show the constants and a brief derivation); settling time and overshoot.
3. Computing it — explicit vs semi-implicit Euler vs RK4 vs Verlet; stability; the fixed-timestep accumulator + substepping; and a clear argument for WHY a closed-form analytical spring is the right core for linear springs (frame-rate independence, exactness, 120Hz, stall-immunity), plus when numerical is still needed.
4. Parameterization & ergonomics — physical (k,c,m) vs (response, dampingFraction) vs (duration, bounce); the EXACT conversion formulas; SwiftUI/Framer defaults and presets.
5. Interruption, velocity handoff & additive blending — retargeting that preserves velocity; Core Animation's additive model; gesture→spring handoff.
6. Momentum — decay/inertia with the projected endpoint; velocity projection for snapping; rubber-banding with the formula and the ~0.55 constant.
7. The platform gap — iOS render server (off-main-thread) vs web main thread; compositor-only properties; WAAPI; CSS linear() baking; and concretely how to close the gap on the web.
8. Engine comparison table — library, closed-form vs numerical, API style, off-main-thread story.

Use real formulas inline (as code spans or LaTeX-style). Cite sources inline as [Title](url) when a URL exists. Be precise and HONEST about limits. Return ONLY the Markdown body (start at "# ..."), no preamble or sign-off.`;

const reportMd = await agent(reportPrompt, { label: "report", phase: "Report", effort: "high" });

// ---- phase 4: architecture panel ------------------------------------------
phase("Architect");
const GROUND = `Ground your proposal in our ACTUAL runtime. Read these files first:
- src/spring/spring-core.js  (current runtime: shared rAF ticker, semi-implicit Euler makeSpring, bindTransform, makeVelocityTracker, project)
- scripts/gen-springs.mjs    (bakes spring physics to CSS linear() timing functions — the 0kb tier)
- src/spring/curves.generated.js  and  src/spring/springs.generated.css
Our project (tw-spring) ships pure-CSS spring linear() curves (0kb) PLUS an optional ~1kb interruptible JS runtime. The goal: redesign the runtime from first principles to rival iOS-class engines and go above-and-beyond a typical spring library.

Here is the research report for grounding:
<<<REPORT
${reportMd}
REPORT;`;

const ANGLES = [
  {
    key: "analytical-core",
    angle:
      "ANALYTICAL-CORE PURIST. Replace numerical semi-implicit Euler with a closed-form analytical spring that yields exact position AND velocity at any t, making motion frame-rate independent and stall-immune. Cover the near-critical (zeta≈1) handling, exact settle-time computation, and how retargeting re-seeds the closed form from current (x, v). Show how this slots into makeSpring without changing its public surface.",
  },
  {
    key: "compositor-handoff",
    angle:
      "COMPOSITOR-HANDOFF / PERFORMANCE-FIRST. The runtime should behave like iOS's render server as much as the web allows: for fire-and-forget animations, self-bake the analytical spring to a CSS linear()/WAAPI keyframe set and hand off to the compositor (off main thread); use rAF ONLY while a gesture is live or a retarget is mid-flight, then re-bake and hand back. Detail the seamless handoff (position+velocity continuity across the JS↔compositor boundary) and the jank-immunity argument and its honest limits.",
  },
  {
    key: "gesture-feel",
    angle:
      "GESTURE & INTERRUPTION / FEEL-FIRST. Make it feel native: additive/blended springs for interruption, accurate release-velocity from coalesced pointer events, decay+spring inertia with velocity projection for snapping, rubber-banding at bounds, and multi-channel springs (rotation shortest-path, color in OKLab, transforms via matrix decomposition). Define the perceptual API (duration/bounce, response/dampingFraction) and gesture→spring handoff.",
  },
];

const proposals = (
  await parallel(
    ANGLES.map((a) => () =>
      agent(`${GROUND}\n\nPropose a first-principles runtime architecture from THIS angle:\n${a.angle}\n\nReturn ARCH_SCHEMA: name, thesis, coreDecisions, layers, apiSketch (TypeScript-ish), beatsTypicalHow, iosGapHonest, novel, risks.`, {
        label: `arch:${a.key}`,
        phase: "Architect",
        agentType: "general-purpose",
        effort: "high",
        schema: ARCH_SCHEMA,
      })
    )
  )
).filter(Boolean);

// ---- phase 5: synthesize one architecture ---------------------------------
phase("Synthesize");
const archSynthPrompt = `You are the lead architect. Given THREE independent architecture proposals, the research report, and our current code reality (src/spring/spring-core.js uses a shared rAF ticker + semi-implicit Euler makeSpring + bindTransform; scripts/gen-springs.mjs bakes springs to CSS linear()), synthesize ONE recommended architecture for tw-spring's runtime that is genuinely competitive with iOS-class engines and goes above-and-beyond a typical spring library.

THREE PROPOSALS (JSON):
${JSON.stringify(proposals)}

Output a thorough Markdown section titled "# A First-Principles Runtime for tw-spring" with:
- Thesis (one paragraph).
- Layered architecture: (1) analytical spring core, (2) channels (translate/scale/rotate-shortest-path/opacity/color-OKLab/decomposed-transform), (3) scheduler with compositor handoff (rAF for live, CSS linear()/WAAPI bake for fire-and-forget), (4) gesture layer (coalesced velocity, decay+projection, rubber-band), (5) additive/blended interruption, (6) the perceptual API. For each layer: responsibility + key techniques + how it maps onto / replaces what we have today.
- A concrete TypeScript-ish API sketch.
- "How it beats a typical spring library" (bullet list).
- "Where the web honestly can't match iOS, and how we get closest" (be candid about the main-thread render-server gap).
- A PHASED implementation plan mapped to our existing files (Phase 1: swap Euler→analytical in makeSpring; Phase 2: self-baking + WAAPI handoff; Phase 3: gesture/decay/rubber-band; Phase 4: multi-channel + additive; Phase 5: perceptual API). Note what to keep, replace, add per file.
- "Above and beyond" novel features worth shipping.
- Risks and mitigations.
Return ONLY the Markdown (start at "# A First-Principles Runtime for tw-spring").`;

const archMd = await agent(archSynthPrompt, { label: "arch-synth", phase: "Synthesize", effort: "high" });

// ---- phase 6: critic -------------------------------------------------------
phase("Critique");
const criticPrompt = `Adversarially review the following report + architecture for a spring-dynamics library. You are a skeptical principal engineer + physicist.

REPORT:
${reportMd}

ARCHITECTURE:
${archMd}

Find: (a) MATH ERRORS — re-derive the key formulas (w0, zeta, wd, the closed-form solutions, the conversions, the projection/rubber-band) and flag anything wrong with a fix; (b) FEASIBILITY/OVERCLAIM flags — especially any "beats iOS" or "jank-free" claim that ignores the web main-thread reality, with a more honest rewording; (c) MISSING TOPICS that a definitive treatment should include. Also list genuine STRENGTHS. Return CRITIC_SCHEMA.`;

const critic = await agent(criticPrompt, { label: "critic", phase: "Critique", effort: "high", schema: CRITIC_SCHEMA });

return { findings, reportMd, archMd, proposals, critic };
