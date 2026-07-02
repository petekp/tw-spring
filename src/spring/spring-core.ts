// ============================================================================
// @tw-spring/core  —  the general interruptible spring primitive
//
// runtime.js is the minimal 1D drag-to-fling demo. This is the generalized
// version the showcase needs: an arbitrary number of independent scalar springs
// (translateX, translateY, scale, rotate, a sheet's y, …) all stepped by ONE
// shared rAF loop that sleeps the moment everything has settled.
//
// The physics is the EXACT closed-form solution of the damped harmonic
// oscillator (see solver.js), not a step-by-step integration. Each spring stores
// a `seed` — the canonical params plus the (position, velocity) it started from —
// and every frame just EVALUATES x(t) and v(t) at the elapsed time. Consequences:
//   • frame-rate independent — 60Hz, 120Hz, or a GC stall paint the same motion
//   • unconditionally stable — nothing to "explode", so no substep/clamp guards
//   • velocity is exact — interruption (re-seed from the live x,v) has no seam
//
// What makes it MORE than a CSS curve, in one word: `v`. The seed carries
// velocity, so you can retarget mid-flight (momentum survives the redirect), seed
// it with a thrown release velocity, or chase a moving target — none of which a
// baked timing function can express. Re-targeting is just re-seeding (§5.1/§5.4).
//
// Physics source of truth stays in CSS: readSpringParams(el) pulls the same
// --tw-spring-stiffness/damping/mass the plugin bakes onto each .spring-* class,
// so a runtime-upgraded element is physically identical to its static self.
// ============================================================================

import { seed as makeSeed, evalAt, settleTime, type Seed, type Phys } from "./solver.ts";

// Can this environment hand an arc to the compositor? We only need WAAPI here
// (keyframes + a "linear" easing between uniform samples — NOT the linear()
// timing-function), so the bar is low and headless/node imports fall through to
// the rAF path untouched.
const COMPOSITOR_OK = typeof Element !== "undefined" && "animate" in Element.prototype;
const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Called with the new value on each step. */
export type SpringChangeFn = (x: number, sp: Spring) => void;
/** Called once when the spring settles. */
export type SpringRestFn = (sp: Spring) => void;

export interface SpringOptions {
  /** k — pull toward target (higher = faster/tighter) */
  stiffness?: number;
  /** c — resistance (lower = bouncier) */
  damping?: number;
  /** m — inertia */
  mass?: number;
  /** initial position (and target) */
  from?: number;
  /** settle threshold for |x-target| (units of x) */
  restDist?: number;
  /** settle threshold for |v| (units of x per second) */
  restVel?: number;
  onChange?: SpringChangeFn;
  onRest?: SpringRestFn;
}

/** Options for a retarget. Velocity is preserved unless `velocity` is passed. */
export interface SpringSetOptions {
  from?: number;
  velocity?: number;
}

/** A single spring-driven number. */
export interface Spring {
  x: number;
  v: number;
  target: number;
  stiffness: number;
  damping: number;
  mass: number;
  restDist: number;
  restVel: number;
  onChange?: SpringChangeFn;
  onRest?: SpringRestFn;
  _alive: boolean;
  _seed: Seed | null;
  _t0: number;
  _dirty: boolean;
  _reseed(now: number): void;
  _step(now: number): void;
  set(target: number, opts?: SpringSetOptions): void;
  jump(x: number): void;
  setParams(p: { stiffness?: number; damping?: number; mass?: number }): void;
  stop(): void;
  readonly value: number;
  readonly velocity: number;
}

// ---- shared ticker ---------------------------------------------------------
// One rAF for every live spring on the page. Springs add themselves when they
// have work (non-zero displacement or velocity) and remove themselves at rest,
// so an idle page costs zero per-frame work. The loop hands each spring the
// ABSOLUTE timestamp — no dt, no accumulation: a closed-form spring evaluates its
// own (now − t₀), so a dropped frame or stalled tab never distorts the motion and
// there is nothing to clamp.
const live = new Set<Spring>();
let rafId = 0;

function frame(now: number): void {
  rafId = 0;
  for (const sp of live) sp._step(now);
  if (live.size) rafId = requestAnimationFrame(frame);
}

function wake(): void {
  if (rafId) return;
  rafId = requestAnimationFrame(frame);
}

// ---- the scalar spring -----------------------------------------------------
export function makeSpring(o: SpringOptions = {}): Spring {
  const sp: Spring = {
    x: o.from ?? 0,
    v: 0,
    target: o.from ?? 0,
    stiffness: o.stiffness ?? 170,
    damping: o.damping ?? 26,
    mass: o.mass ?? 1,
    restDist: o.restDist ?? 0.1, // 0.1px — tuned for position springs
    restVel: o.restVel ?? 2, // 2px/s
    onChange: o.onChange,
    onRest: o.onRest,
    _alive: false,
    _seed: null, // closed-form coefficients (solver.seed)
    _t0: 0, // wall-clock (ms) the current seed started from
    _dirty: true, // re-seed from the live (x,v,target,params) on the next frame

    // Capture a fresh closed form from the current state. Done lazily on the next
    // frame so set()/setParams don't need the clock and several changes in one
    // tick collapse into a single re-seed (evaluated at t=0 ⇒ no discontinuity).
    _reseed(now: number) {
      sp._seed = makeSeed({
        stiffness: sp.stiffness,
        damping: sp.damping,
        mass: sp.mass,
        from: sp.x,
        target: sp.target,
        velocity: sp.v,
      });
      sp._t0 = now;
      sp._dirty = false;
    },

    _step(now: number) {
      if (sp._dirty || !sp._seed) sp._reseed(now);
      const { x, v } = evalAt(sp._seed!, (now - sp._t0) / 1000);
      sp.x = x;
      sp.v = v;
      if (Math.abs(x - sp.target) < sp.restDist && Math.abs(v) < sp.restVel) {
        sp.x = sp.target;
        sp.v = 0;
        sp.onChange?.(sp.x, sp);
        sleep(sp);
        sp.onRest?.(sp);
        return;
      }
      sp.onChange?.(x, sp);
    },

    // Retarget. Velocity is PRESERVED unless you pass one — that preservation is
    // the whole point (redirect mid-flight, or chase a moving target, and the
    // momentum carries through). Pass {velocity} to seed a throw. The new arc
    // inherits the live (x,v) exactly, so the redirect is C¹-continuous (no seam).
    set(target: number, opts: SpringSetOptions = {}) {
      sp.target = target;
      if (opts.from != null) sp.x = opts.from;
      if (opts.velocity != null) sp.v = opts.velocity;
      if (Math.abs(sp.x - sp.target) < sp.restDist && Math.abs(sp.v) < sp.restVel) {
        sp.x = sp.target;
        sp.v = 0;
        // A mid-flight halt lands here too — pin like jump() does: if the spring
        // stays in the ticker its stale seed keeps evaluating (flies to the OLD
        // target) while the rest check compares against the NEW one — never met,
        // so the ticker spins forever.
        sp._dirty = true;
        sleep(sp);
        sp.onChange?.(sp.x, sp);
        return;
      }
      sp._dirty = true;
      rouse(sp);
    },

    // Hard-pin to x (direct manipulation / drag-follow): no force, no velocity,
    // evaluation paused. Release velocity is tracked by the gesture layer.
    jump(x: number) {
      sp.x = x;
      sp.target = x;
      sp.v = 0;
      sp._dirty = true; // a later set() re-seeds from this pinned position
      sleep(sp);
      sp.onChange?.(sp.x, sp);
    },

    setParams({ stiffness, damping, mass }: { stiffness?: number; damping?: number; mass?: number }) {
      if (stiffness != null) sp.stiffness = stiffness;
      if (damping != null) sp.damping = damping;
      if (mass != null) sp.mass = mass;
      sp._dirty = true; // new physics from the current (x,v) onward
    },

    stop() {
      sp.v = 0;
      sp._dirty = true;
      sleep(sp);
    },

    get value() {
      return sp.x;
    },
    get velocity() {
      return sp.v;
    },
  };
  return sp;
}

function rouse(sp: Spring): void {
  if (!sp._alive) {
    sp._alive = true;
    live.add(sp);
    wake();
  }
}
function sleep(sp: Spring): void {
  if (sp._alive) {
    sp._alive = false;
    live.delete(sp);
  }
}

// ---- physics off the class -------------------------------------------------
const FALLBACK: Phys = { stiffness: 170, damping: 26, mass: 1 };
/** Read the --tw-spring-* params the plugin baked onto a .spring-* class. */
export function readSpringParams(el: Element): Phys {
  const cs = getComputedStyle(el);
  const stiffness = parseFloat(cs.getPropertyValue("--tw-spring-stiffness"));
  const damping = parseFloat(cs.getPropertyValue("--tw-spring-damping"));
  const mass = parseFloat(cs.getPropertyValue("--tw-spring-mass")) || 1;
  if (Number.isFinite(stiffness) && Number.isFinite(damping)) return { stiffness, damping, mass };
  return { ...FALLBACK };
}

// ---- 2D transform binding --------------------------------------------------
// Most demos move an element in x/y (plus optional scale/rotate). bindTransform
// wires four springs to the element's `transform` — translate x/y plus scale
// sx/sy (non-uniform, Phase 0; rotate stays an instant modifier) — reading
// physics off its class and — critically — setting transition-property:none so
// the CSS transition the .spring-* class declares can't fight the per-frame
// writes (the jank bug).
type StyledElement = HTMLElement | SVGElement;

export interface TransformBindOptions {
  params?: Phys;
  restDist?: number;
  restVel?: number;
  /** opt in to the compositor handoff (default stays on the per-frame rAF path) */
  compositor?: boolean;
  /** transform-origin (e.g. "0 0" for FLIP inversion math); default leaves CSS untouched (center) */
  origin?: string;
  onChange?: (x: number, y: number) => void;
}

// Rest thresholds are in the CHANNEL'S units. The translate defaults (0.1px,
// 2px/s) would be absurd for scale — 0.1 of a scale factor is a 10% size snap.
// 0.001 scale ≈ 0.1px on a 100px element, so these are the same perceptual bar.
const SCALE_REST_DIST = 0.001;
const SCALE_REST_VEL = 0.02;

export interface TransformSetOptions {
  /** x-axis throw velocity */
  vx?: number;
  /** y-axis throw velocity */
  vy?: number;
  /** velocity applied to both axes */
  velocity?: number;
  from?: number;
  /** force the per-frame rAF path (e.g. while an onChange observer needs every frame) */
  raf?: boolean;
}

export interface TransformBinding {
  x: Spring;
  y: Spring;
  /** scale channels — real springs in scale units (rest at 1) */
  sx: Spring;
  sy: Spring;
  el: StyledElement;
  readonly composited: boolean;
  set(tx: number, ty: number, o?: TransformSetOptions): void;
  jump(tx: number, ty: number): void;
  /** uniform scale — setScaleXY(s, s) */
  setScale(s: number): void;
  /** non-uniform scale (Phase 0) — springs both axes toward the targets */
  setScaleXY(sx: number, sy: number): void;
  setRotate(deg: number): void;
  /** park all channels at the live pose (absorbs a composited arc; paint stays put) */
  stop(): void;
  /** stop + restore the inline styles claimed at bind time (transform is left in place) */
  dispose(): void;
  render(): void;
}

export function bindTransform(el: StyledElement, opts: TransformBindOptions = {}): TransformBinding {
  // Snapshot the inline styles the binding overwrites so dispose() can hand
  // the element back with its pristine styling.
  const prevStyle = {
    transitionProperty: el.style.transitionProperty,
    willChange: el.style.willChange,
    transformOrigin: el.style.transformOrigin,
  };
  el.style.transitionProperty = "none";
  el.style.willChange = "transform";
  if (opts.origin != null) el.style.transformOrigin = opts.origin;
  const p = opts.params ?? readSpringParams(el);
  const restDist = opts.restDist ?? 0.1;
  const restVel = opts.restVel ?? 2;
  const common: SpringOptions = { ...p, restDist, restVel };
  const useCompositor = !!opts.compositor && COMPOSITOR_OK;

  let rotate = 0;
  let mode: "raf" | "composited" = "raf"; // "raf" (live, per-frame) | "composited" (WAAPI owns it)
  let anim: Animation | null = null;
  let seedX: Seed | null = null;
  let seedY: Seed | null = null;
  let seedSX: Seed | null = null;
  let seedSY: Seed | null = null;

  const x = makeSpring({ ...common, onChange: render });
  const y = makeSpring({ ...common, onChange: render });
  // Scale channels: same physics, scale-unit rest thresholds, resting at 1.
  const sx = makeSpring({ ...p, from: 1, restDist: SCALE_REST_DIST, restVel: SCALE_REST_VEL, onChange: render });
  const sy = makeSpring({ ...p, from: 1, restDist: SCALE_REST_DIST, restVel: SCALE_REST_VEL, onChange: render });

  function compose(px: number, py: number, sxv: number, syv: number): string {
    return (
      `translate(${px.toFixed(2)}px, ${py.toFixed(2)}px)` +
      (sxv !== 1 || syv !== 1 ? ` scale(${sxv.toFixed(4)}, ${syv.toFixed(4)})` : "") +
      (rotate !== 0 ? ` rotate(${rotate.toFixed(2)}deg)` : "")
    );
  }
  function render(): void {
    el.style.transform = compose(x.x, y.x, sx.x, sy.x);
    opts.onChange?.(x.x, y.x);
  }

  // Pull a running composited arc back onto the rAF springs. Because we read the
  // EXACT analytic (x,v) at the animation's own currentTime — not a getComputedStyle
  // round-trip — the live springs resume from precisely where the compositor was,
  // velocity included, so an interrupt mid-flight has no seam (§5.1). No-op on rAF.
  function absorb(): void {
    if (mode !== "composited" || !anim || !seedX || !seedY) return;
    const t = Number(anim.currentTime ?? 0) / 1000;
    const ax = evalAt(seedX, t);
    const ay = evalAt(seedY, t);
    x.x = ax.x;
    x.v = ax.v;
    y.x = ay.x;
    y.v = ay.v;
    if (seedSX && seedSY) {
      const asx = evalAt(seedSX, t);
      const asy = evalAt(seedSY, t);
      sx.x = asx.x;
      sx.v = asx.v;
      sy.x = asy.x;
      sy.v = asy.v;
    }
    anim.cancel();
    anim = null;
    mode = "raf";
  }

  // Bake the remaining arc (from the live x,v to the targets) into ONE WAAPI
  // keyframe animation and let the rAF springs sleep. The arc now runs on the
  // compositor's timeline, so it keeps painting smoothly even while the main
  // thread is busy — the fire-and-forget settle/fling case the runtime exists for.
  function commit(tx: number, ty: number, tsx = sx.target, tsy = sy.target): void {
    // Seed ALL channels from their live (x,v) BEFORE parking anything — a scale
    // spring mid-flight on the rAF path must hand its momentum into the bake.
    seedX = makeSeed({ ...p, from: x.x, target: tx, velocity: x.v });
    seedY = makeSeed({ ...p, from: y.x, target: ty, velocity: y.v });
    seedSX = makeSeed({ ...p, from: sx.x, target: tsx, velocity: sx.v });
    seedSY = makeSeed({ ...p, from: sy.x, target: tsy, velocity: sy.v });
    // Duration must cover the SLOWEST channel; scale settles against its own
    // (scale-unit) thresholds, not the px ones.
    const durS = Math.max(
      settleTime(seedX, restDist, restVel),
      settleTime(seedY, restDist, restVel),
      settleTime(seedSX, SCALE_REST_DIST, SCALE_REST_VEL),
      settleTime(seedSY, SCALE_REST_DIST, SCALE_REST_VEL)
    );
    if (!Number.isFinite(durS) || durS <= 0) {
      x.jump(tx);
      y.jump(ty);
      sx.jump(tsx);
      sy.jump(tsy);
      return;
    }
    // Sample the composite transform along the analytic arcs; ~one keyframe per
    // frame (capped) with linear interpolation between, which is exact at the knots.
    const n = Math.min(60, Math.max(8, Math.ceil(durS * 60)));
    const frames: Keyframe[] = [];
    for (let i = 0; i <= n; i++) {
      const t = (durS * i) / n;
      frames.push({
        transform: compose(evalAt(seedX, t).x, evalAt(seedY, t).x, evalAt(seedSX, t).x, evalAt(seedSY, t).x),
        offset: i / n,
      });
    }
    // Park the rAF springs at their targets (dormant); the animation is the source
    // of truth until it finishes or an interrupt absorbs it back.
    x.stop();
    y.stop();
    sx.stop();
    sy.stop();
    x.x = tx;
    x.target = tx;
    x.v = 0;
    y.x = ty;
    y.target = ty;
    y.v = 0;
    sx.x = tsx;
    sx.target = tsx;
    sx.v = 0;
    sy.x = tsy;
    sy.target = tsy;
    sy.v = 0;
    const a = el.animate(frames, { duration: durS * 1000, easing: "linear", fill: "forwards" });
    anim = a;
    mode = "composited";
    a.onfinish = () => {
      el.style.transform = compose(tx, ty, tsx, tsy); // bake the resting transform to inline style
      try {
        a.cancel(); // release the compositor animation; inline style holds the pose
      } catch {
        /* already released */
      }
      anim = null;
      mode = "raf";
    };
  }

  // Non-uniform scale (Phase 0). On the rAF path this is just two spring
  // retargets; in compositor mode any in-flight arc is absorbed first so the
  // re-bake inherits live momentum on ALL channels, then the whole composite
  // (translate + scale) is committed as one animation.
  function setScaleXY(nsx: number, nsy: number): void {
    if (!useCompositor) {
      sx.set(nsx);
      sy.set(nsy);
      return;
    }
    const tx = x.target;
    const ty = y.target;
    absorb();
    if (prefersReducedMotion()) {
      x.jump(tx);
      y.jump(ty);
      sx.jump(nsx);
      sy.jump(nsy);
      return;
    }
    commit(tx, ty, nsx, nsy);
  }

  // absorb() recovers live (x,v) into SLEEPING springs — it wakes nothing, the
  // caller must re-drive every channel or an absorbed arc freezes mid-flight.
  // Translate is always re-driven explicitly (set/jump/commit); paths that don't
  // retarget scale call this to resume the scale springs toward their existing
  // targets with the carried velocity (no-op snap when already at rest).
  function resumeScale(): void {
    sx.set(sx.target);
    sy.set(sy.target);
  }

  return {
    x,
    y,
    sx,
    sy,
    el,
    get composited() {
      return mode === "composited";
    },
    // move both axes at once; {vx,vy} seed a 2D throw, {velocity} applies to both.
    // {raf:true} forces the per-frame path (e.g. while an onChange observer needs
    // every frame). In compositor mode a fresh set() absorbs any in-flight arc
    // first, so the new arc inherits the live velocity and re-bakes seamlessly.
    set(tx: number, ty: number, o: TransformSetOptions = {}) {
      if (!useCompositor || o.raf) {
        absorb();
        x.set(tx, { from: o.from, velocity: o.vx ?? o.velocity });
        y.set(ty, { from: o.from, velocity: o.vy ?? o.velocity });
        resumeScale(); // an absorbed composite arc's scale must keep flying
        return;
      }
      absorb(); // adopt the live (x,v) if an arc was already composited
      if (prefersReducedMotion()) {
        x.jump(tx);
        y.jump(ty);
        sx.jump(sx.target); // scale isn't retargeted by set(), but an absorbed
        sy.jump(sy.target); // mid-flight arc must not keep animating either
        return;
      }
      if (o.vx != null) x.v = o.vx;
      if (o.vy != null) y.v = o.vy;
      if (o.velocity != null) {
        x.v = o.velocity;
        y.v = o.velocity;
      }
      commit(tx, ty);
    },
    jump(tx: number, ty: number) {
      absorb();
      x.jump(tx);
      y.jump(ty);
      resumeScale(); // jump pins POSITION only — an absorbed scale arc resumes
    },
    setScale(s: number) {
      setScaleXY(s, s);
    },
    setScaleXY,
    setRotate(deg: number) {
      rotate = deg;
      if (mode === "composited") {
        const tx = x.target;
        const ty = y.target;
        absorb();
        commit(tx, ty);
      } else render();
    },
    stop() {
      absorb();
      x.stop();
      y.stop();
      sx.stop();
      sy.stop();
      // absorb()'s anim.cancel() reverts paint to the stale pre-arc inline
      // style, and Spring.stop() fires no onChange — without an explicit
      // render the element teleports back to the previous resting pose while
      // the springs correctly hold the mid-flight values. Idempotent on raf.
      render();
    },
    // Release the element: park the springs at the live pose (painted stays
    // put — freezing, not clearing) and hand back the inline styles the
    // binding claimed at construction. The transform itself is left in place;
    // wiping it would visibly teleport the element to its layout origin.
    dispose() {
      absorb();
      x.stop();
      y.stop();
      sx.stop();
      sy.stop();
      render();
      el.style.transitionProperty = prevStyle.transitionProperty;
      el.style.willChange = prevStyle.willChange;
      if (opts.origin != null) el.style.transformOrigin = prevStyle.transformOrigin;
    },
    render,
  };
}

// ---- windowed release-velocity tracker -------------------------------------
// Instantaneous Δx/Δt spikes when two pointer events share a millisecond; a
// short moving window gives the smooth release velocity a throw actually needs.
export interface VelocityTracker {
  add(x: number, y?: number): void;
  velocity(): { vx: number; vy: number };
  reset(): void;
}

export function makeVelocityTracker(windowMs = 60): VelocityTracker {
  let hist: { t: number; x: number; y: number }[] = [];
  return {
    add(x: number, y = 0) {
      const t = performance.now();
      hist.push({ t, x, y });
      while (hist.length > 2 && t - hist[0].t > windowMs) hist.shift();
    },
    velocity() {
      if (hist.length < 2) return { vx: 0, vy: 0 };
      const a = hist[0];
      const b = hist[hist.length - 1];
      // A motionless pointer fires no events, so a fast drag followed by a dead
      // hold leaves the flick history intact — staleness is only visible on the
      // clock. Older than the window ⇒ nothing moved recently ⇒ zero.
      if (performance.now() - b.t > windowMs) return { vx: 0, vy: 0 };
      const dt = (b.t - a.t) / 1000;
      if (dt < 0.004) return { vx: 0, vy: 0 };
      return { vx: (b.x - a.x) / dt, vy: (b.y - a.y) / dt };
    },
    reset() {
      hist = [];
    },
  };
}

// Project where a throw "wants to land": current position + velocity carried
// for a characteristic time, decayed. This is how native sheets/scrollers decide
// which snap point a flick targets (velocity, not just where you let go).
export function project(position: number, velocity: number, decay = 0.06): number {
  return position + velocity * decay;
}
