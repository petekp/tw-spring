export const meta = {
  name: 'probe-offmainthread',
  description: 'Probe whether live-gesture/nonlinear UI physics can run off the main thread on the web (workers, OffscreenCanvas, Houdini/AnimationWorklet, WebGPU, WASM, native scroll), adversarially verified',
  phases: [
    { title: 'Probe', detail: 'one web-backed agent per capability' },
    { title: 'Verify', detail: 'adversarially fact-check each feasibility claim' },
    { title: 'Synthesize', detail: 'verdict + concrete architecture changes' },
  ],
}

const CAPABILITY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['capability', 'canAffectPaintedOutputOffMainThread', 'survivesBusyMainThread', 'browserSupport2026', 'latencyForUiSprings', 'whatItActuallyBuys', 'bestUseCase', 'dealbreakers', 'verdict', 'sources'],
  properties: {
    capability: { type: 'string' },
    canAffectPaintedOutputOffMainThread: { type: 'string', enum: ['yes-directly', 'yes-via-canvas', 'indirect-only', 'no'], description: 'Can it change what the user SEES without the main thread doing the per-frame work?' },
    survivesBusyMainThread: { type: 'string', enum: ['yes', 'partial', 'no'], description: 'If the main thread is jammed (long task), does the animation keep advancing smoothly?' },
    browserSupport2026: { type: 'string', description: 'Cross-browser status as of 2026: Baseline? Chrome-only? flagged? deprecated/removed? Name engines + cite.' },
    latencyForUiSprings: { type: 'string', description: 'Input-to-paint latency for a handful of DOM/UI springs; note GPU readback or postMessage costs.' },
    whatItActuallyBuys: { type: 'string', description: 'Plainly: what does this give us that we do not already have, for a SPRING runtime animating UI?' },
    bestUseCase: { type: 'string', description: 'The scenario where this is genuinely the right tool.' },
    dealbreakers: { type: 'array', items: { type: 'string' }, description: 'Hard limits, costs (e.g. cross-origin isolation headers), or reasons it does NOT solve the live-gesture/DOM case.' },
    verdict: { type: 'string', enum: ['viable-now', 'viable-niche', 'mitigation-only', 'not-viable', 'dead-api'] },
    sources: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'url'], properties: { title: { type: 'string' }, url: { type: 'string' }, note: { type: 'string' } } } },
  },
}

const VERIFY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['capability', 'claimsChecked', 'netVerdict', 'correctedVerdict', 'confidence'],
  properties: {
    capability: { type: 'string' },
    claimsChecked: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['claim', 'ruling', 'evidence'], properties: {
      claim: { type: 'string' },
      ruling: { type: 'string', enum: ['confirmed', 'refuted', 'nuanced', 'outdated'] },
      evidence: { type: 'string' },
    } } },
    netVerdict: { type: 'string', description: 'Was the probe overall accurate, overstated, or understated? One sentence.' },
    correctedVerdict: { type: 'string', enum: ['viable-now', 'viable-niche', 'mitigation-only', 'not-viable', 'dead-api'], description: 'The verdict AFTER fact-checking (may differ from the probe).' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
}

const SYNTH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headlineAnswer', 'theHardConstraint', 'realEscapeHatches', 'debunked', 'recommendedChanges', 'reportMd'],
  properties: {
    headlineAnswer: { type: 'string', description: 'In plain language: CAN we move live-gesture/nonlinear physics off the main thread, yes or no, and the one-sentence nuance.' },
    theHardConstraint: { type: 'string', description: 'The precise, verified boundary that actually constrains us.' },
    realEscapeHatches: { type: 'array', items: { type: 'string' }, description: 'Genuine off-main-thread routes that DO work, with their tradeoff.' },
    debunked: { type: 'array', items: { type: 'string' }, description: 'Approaches that sound promising but do not help (and why).' },
    recommendedChanges: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['change', 'rationale', 'effort'], properties: {
      change: { type: 'string' }, rationale: { type: 'string' }, effort: { type: 'string', enum: ['small', 'medium', 'large'] },
    } } },
    reportMd: { type: 'string', description: 'A complete markdown section (h2/h3) suitable to append to docs/spring-dynamics-research.md, covering each capability with its verified verdict, the hard constraint, the real escape hatches, and the recommended changes. Include inline source links.' },
  },
}

const CONTEXT = `
We are building tw-spring: a Tailwind plugin that emits pure-CSS spring easings (baked linear() curves, 0 KB JS) plus an OPTIONAL JS runtime (src/spring/spring-core.js) that today integrates a damped harmonic oscillator with semi-implicit Euler on a main-thread requestAnimationFrame loop and writes element.style.transform each frame.

We have a proposed "Continuum" architecture: an exact closed-form analytic spring solver that, for fire-and-forget arcs on composited properties (transform/opacity/filter), BAKES the curve into a WAAPI/CSS linear() animation and hands it to the compositor so it runs off the main thread. The OPEN QUESTION the user is challenging: we claimed that LIVE gestures (finger-dragging, real-time velocity tracking) and NONLINEAR behavior (rubber-banding, custom forces) are necessarily stuck on the main thread because (a) only the main thread can mutate DOM/CSSOM, and (b) the compositor only interpolates pre-declared animations it cannot do arbitrary per-frame physics in response to live input.

The user wants us to RIGOROUSLY verify this is actually a constraint and not an assumption, probing every available web API. Do NOT take our prior claim as given. It is now 2026; your knowledge may be stale, so prioritize current/2026 documentation, browser-status trackers (caniuse, MDN Baseline, Chrome Platform Status, WebKit/Mozilla positions), and spec/explainer repos. Cite primary sources.

The decisive test for any capability: "Can it make ARBITRARY per-frame physics (responding to LIVE pointer input, with NONLINEAR forces) affect what the user SEES, WITHOUT the main thread doing that per-frame work and while the main thread is JAMMED and is it actually shippable cross-browser in 2026?"
`

phase('Probe')

const CAPS = [
  { key: 'workers-offscreencanvas', prompt: `Probe: Web Workers (classic + module) + OffscreenCanvas (transferControlToOffscreen) + SharedArrayBuffer/Atomics + cross-origin isolation (COOP/COEP). Can a worker run a full physics+render loop (incl. live gestures, nonlinear forces) off the main thread? How does pointer/touch INPUT reach the worker, and what happens to input dispatch when the main thread is jammed? What is the DOM/accessibility/text/CSS tradeoff of rendering UI in a worker-owned canvas vs DOM elements? Does it survive a busy main thread? Browser support 2026. Be concrete about the canvas-vs-DOM commitment.` },
  { key: 'houdini-animationworklet', prompt: `Probe: CSS Houdini  specifically AnimationWorklet (the animate(currentTime, effect) API that ran on the compositor/worklet thread), plus Paint Worklet, CSS Properties & Values API (@property), and any successor proposal. This is THE most relevant API: it was designed for off-main-thread custom physics-based animation driven by time AND by input/scroll timelines. CRITICAL: what is its EXACT status in 2026 across Chrome/WebKit/Firefox  shipped, flagged, origin-trial, deprecated, removed? Did Chrome abandon it for native scroll-driven animations? Is there any living standard or successor that lets you run custom per-frame animation logic off the main thread? Could it ever drive a LIVE-gesture spring (not just scroll)? Cite Chrome Platform Status, TPAC/CSSWG notes, WICG/explainer repos, MDN Baseline.` },
  { key: 'webgpu-webgl-compute', prompt: `Probe: WebGPU (compute shaders + render) and WebGL, including running them inside a worker with OffscreenCanvas. Can GPU compute run spring/nonlinear physics off the main thread? What is the GPU->CPU readback latency if you need the result back as a number to set a DOM style, and does that kill it for low-latency single-element UI springs? When does GPU genuinely win (particle counts, thousands of springs)? Does it help at all for animating a handful of DOM elements transform/opacity? Browser support 2026 (WebGPU Baseline status, Safari/Firefox).` },
  { key: 'wasm', prompt: `Probe: WebAssembly (incl. threads via SharedArrayBuffer, SIMD). DOES WASM CHANGE WHICH THREAD runs the work, or only how fast the computation is on whatever thread calls it? For a spring runtime, is the bottleneck compute (a few multiplies per frame) or DOM mutation + main-thread scheduling? Be brutally honest about whether WASM helps move animation off the main thread at all. When would WASM matter (heavy compute in a worker)? Browser support 2026.` },
  { key: 'native-scroll-paths', prompt: `Probe: native off-main-thread paths that the browser ALREADY runs on the compositor: scroll-driven animations (animation-timeline: scroll()/view()), CSS scroll-snap + scrollsnapchanging/scrollsnapchange events, overscroll-behavior, momentum/inertial scrolling, touch-action, position: sticky. Can a draggable/gesture UI (bottom sheet, carousel, pull-to-refresh, swipe) be modeled as a native SCROLLER so its gesture+momentum+snap run off the main thread WITHOUT JS physics? Can you map scroll progress onto a pre-baked spring curve? What gesture patterns does this cover vs not? This may be the single most practical real off-main-thread gesture route  assess it seriously. Browser support 2026.` },
  { key: 'scheduling-input-mitigations', prompt: `Probe: main-thread JANK MITIGATIONS (not true off-main-thread): the Scheduler API (scheduler.postTask, scheduler.yield, isInputPending), requestAnimationFrame vs requestPostAnimationFrame, pointer event coalescing getCoalescedEvents()/getPredictedEvents(), passive listeners, content-visibility, will-change layer promotion, and OS compositor handling of already-running WAAPI animations during a main-thread long task. For each: does it keep a LIVE main-thread spring smooth under load, or only reduce the odds of jank? Also EXPLICITLY assess Service Workers for animation and debunk if irrelevant (no DOM, network-proxy lifecycle, not always running). Browser support 2026.` },
]

const probes = await pipeline(
  CAPS,
  (c) => agent(`${CONTEXT}\n\n${c.prompt}\n\nReturn the structured schema. Be specific, cite 2026 primary sources, and answer the decisive test explicitly in canAffectPaintedOutputOffMainThread + survivesBusyMainThread.`,
    { label: `probe:${c.key}`, phase: 'Probe', schema: CAPABILITY_SCHEMA, agentType: 'general-purpose', effort: 'high' }),
  // Verify each probe as soon as it lands  no barrier.
  (probe, c) => probe ? agent(
    `${CONTEXT}\n\nAn agent probed "${c.key}" and returned this:\n\n${JSON.stringify(probe, null, 2)}\n\nYou are a skeptical web-platform engineer. Independently fact-check ONLY the load-bearing feasibility claims against CURRENT 2026 sources (browser status can change  re-verify, do not trust the probe). For each claim rule confirmed/refuted/nuanced/outdated with evidence + a source. Pay special attention to: browser-support overstatement, "survives busy main thread" claims, deprecated/removed APIs presented as usable, and whether it ACTUALLY addresses live-gesture/nonlinear DOM physics or just sounds like it does. Then give the corrected verdict.`,
    { label: `verify:${c.key}`, phase: 'Verify', schema: VERIFY_SCHEMA, agentType: 'general-purpose', effort: 'high' }
  ).then((v) => ({ probe, verify: v, key: c.key })) : null
)

const clean = probes.filter(Boolean)

phase('Synthesize')

const synth = await agent(
  `${CONTEXT}\n\nHere are six capability probes, each with an independent adversarial fact-check:\n\n${JSON.stringify(clean, null, 2)}\n\nSynthesize the definitive answer to the user's challenge. Lead with a plain-language yes/no on whether live-gesture + nonlinear physics can run off the main thread on the web in 2026. State the ONE verified hard constraint. List the REAL escape hatches that work (with their tradeoff) and DEBUNK the ones that sound good but don't (say why). Then give concrete, prioritized recommendedChanges for the Continuum architecture given what is actually possible  including any genuinely new option we under-weighted (e.g. native-scroll offloading, an optional OffscreenCanvas renderer for high-density/canvas UIs). Prefer the corrected verdicts from the verifiers over the probes. Write reportMd as a polished section ready to append to our research doc, with inline source links and honest caveats.`,
  { label: 'synthesize', phase: 'Synthesize', schema: SYNTH_SCHEMA, agentType: 'general-purpose', effort: 'high' }
)

return { synth, probes: clean }
