// ============================================================================
// @tw-spring/runtime  —  the OPTIONAL interruptible upgrade (~the whole idea)
//
// The 90% (rest-to-rest enters/hovers/toggles) needs ZERO of this — it's pure
// CSS via the baked linear() curve. This runtime exists for the one thing a
// static curve can't do: preserve VELOCITY across an interruption (drag / fling
// / gesture-follow), i.e. momentum.
//
// Single source of truth: the spring's physics live in the element's class
// (the plugin emits --tw-spring-stiffness/damping/mass). The runtime reads them
// back, so the interruptible path is physically identical to the static one.
//
// API
//   springs.init(root?)        upgrade elements carrying [data-spring]
//   springs.jump(el, x)        direct manipulation (drag-follow); tracks velocity
//   springs.set(el, x, {velocity?})  retarget WITH momentum (carries velocity)
//   springs.state(el)          inspect { x, vx, target, params }
//
// Per-frame JS runs ONLY while a spring is actively settling. Dragging and rest
// cost nothing.
// ============================================================================

interface SpringPhysParams {
  stiffness: number;
  damping: number;
  mass: number;
}

interface HistSample {
  t: number;
  x: number;
}

interface RuntimeState {
  x: number;
  vx: number;
  target: number;
  params: SpringPhysParams;
  raf: number;
  lastT: number;
  lastMoveT: number;
  hist: HistSample[];
}

interface SpringSetOptions {
  velocity?: number;
}

const reg = new Map<Element, RuntimeState>(); // el -> state
const VELOCITY_WINDOW_MS = 60; // window for release-velocity averaging (~3-4 frames)

function readParams(el: Element): SpringPhysParams {
  const cs = getComputedStyle(el);
  const stiffness = parseFloat(cs.getPropertyValue("--tw-spring-stiffness"));
  const damping = parseFloat(cs.getPropertyValue("--tw-spring-damping"));
  const mass = parseFloat(cs.getPropertyValue("--tw-spring-mass")) || 1;
  if (Number.isFinite(stiffness) && Number.isFinite(damping)) return { stiffness, damping, mass };
  return { stiffness: 100, damping: 10, mass: 1 }; // sane fallback if no class
}

function ensure(el: Element): RuntimeState {
  let st = reg.get(el);
  if (!st) {
    // The runtime OWNS this element's transform — drive it per-frame from JS.
    // The .spring-* class also declares a CSS transition (for the pure-CSS path);
    // left in place, every transform write here would get independently
    // CSS-transitioned over the spring duration, so the integrator and a stale
    // CSS transition fight over the same property → heavy lag / jank. Disabling
    // it hands transform cleanly to JS. (--tw-spring-* params still read fine.)
    (el as HTMLElement | SVGElement).style.transitionProperty = "none";
    (el as HTMLElement | SVGElement).style.willChange = "transform";
    st = { x: 0, vx: 0, target: 0, params: readParams(el), raf: 0, lastT: 0, lastMoveT: 0, hist: [] };
    reg.set(el, st);
  }
  return st;
}

function render(el: Element, st: RuntimeState): void {
  (el as HTMLElement | SVGElement).style.transform = `translateX(${st.x.toFixed(2)}px)`;
}

// Semi-implicit (symplectic) Euler — stable at rAF dt, ~6 lines, no deps.
function integrate(st: RuntimeState, dt: number): void {
  const { stiffness, damping, mass } = st.params;
  const steps = Math.max(1, Math.ceil(dt / 0.008)); // substep for stiff springs
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const a = (-stiffness * (st.x - st.target) - damping * st.vx) / mass;
    st.vx += a * h; // velocity updated first…
    st.x += st.vx * h; // …then position uses the new velocity (symplectic)
  }
}

function tick(el: Element, now: number): void {
  const st = reg.get(el);
  if (!st || !st.raf) return;
  let dt = (now - st.lastT) / 1000;
  st.lastT = now;
  if (dt < 0) dt = 0; // rAF timestamp can precede the now() we stamped in set()
  if (dt > 0.064) dt = 0.064; // clamp tab-switch / long-frame gaps

  integrate(st, dt);
  render(el, st);

  const settled = Math.abs(st.x - st.target) < 0.1 && Math.abs(st.vx) < 0.5;
  if (settled) {
    st.x = st.target;
    st.vx = 0;
    render(el, st);
    st.raf = 0; // stop the loop — back to zero per-frame cost
  } else {
    st.raf = requestAnimationFrame((t) => tick(el, t));
  }
}

export const springs = {
  init(root: Document | Element = document): void {
    for (const el of root.querySelectorAll("[data-spring]")) ensure(el);
  },

  // Direct manipulation: pin to x now and TRACK velocity over a short time
  // window. No spring runs while dragging — the finger is in control. A windowed
  // average (vs instantaneous Δx/Δt) is immune to single-frame spikes when two
  // pointermove events land in the same millisecond.
  jump(el: Element, x: number): void {
    const st = ensure(el);
    const now = performance.now();
    const hist = st.hist;
    hist.push({ t: now, x });
    while (hist.length > 2 && now - hist[0].t > VELOCITY_WINDOW_MS) hist.shift();
    const oldest = hist[0];
    const span = (now - oldest.t) / 1000;
    if (span > 0.004) st.vx = (x - oldest.x) / span; // avg velocity over the window
    st.lastMoveT = now;
    st.x = x;
    st.target = x;
    if (st.raf) { cancelAnimationFrame(st.raf); st.raf = 0; }
    render(el, st);
  },

  // Retarget WITH momentum: spring from the current position, carrying the
  // velocity from the drag (or an explicit one). This is the upgrade CSS can't do.
  set(el: Element, x: number, opts: SpringSetOptions = {}): void {
    const st = ensure(el);
    st.target = x;
    if (opts.velocity != null) {
      st.vx = opts.velocity; // caller-supplied (scripted / programmatic)
    } else if (st.lastMoveT && performance.now() - st.lastMoveT > VELOCITY_WINDOW_MS) {
      st.vx = 0; // released after holding still — no stale momentum
    }
    st.lastMoveT = 0; // end drag-tracking
    st.hist.length = 0;
    if (!st.raf) {
      st.lastT = performance.now();
      st.raf = requestAnimationFrame((t) => tick(el, t));
    }
  },

  state(el: Element): RuntimeState | undefined {
    return reg.get(el);
  },
};
