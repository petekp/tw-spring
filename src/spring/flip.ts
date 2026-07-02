// ============================================================================
// @tw-spring/flip — Phase 1: position-only spring-FLIP (the centerpiece).
//
// Design source of truth: docs/layout-animation-design.md §3.4 (bindFlip /
// FlipController), §3.6 (seam architecture, build order step 1). This file
// implements the pipeline  measure → plan → represent → reconcile → drive →
// settle  for the v1 scope: translate channels, flat reduce, imperative
// animate(mutate). The reconcile WALK is built and load-bearing from day one
// (on a flat tree it is an identity pass) so activating nesting later swaps
// only the reduce, not the orchestration — §3.6's whole point.
//
// The physics is untouched spring-core: each element gets four PX-BASIS springs
// on {x, y, w, h} whose value is (painted − layout) in px and whose target is
// ALWAYS 0 — "animate the delta to extinction". Position-only drives {x, y};
// {w, h} exist dormant so Phase 2/6 activate channels, not a new representation.
//
// PHASE 2 additions (docs §5 row 2, §3.4.1):
//
// 4. HEIGHT CHANNEL (axes: "height") — activates dh with a REFLOW writer: the
//    drive stage paints `height: box.h + dh` px and clears it at rest, so
//    descendants and siblings move by real layout flow, no distortion. The
//    override claims box-sizing:border-box (so the px we paint IS the border-box
//    we recover by subtraction) and overflow:hidden (clip the squash, don't
//    spill) ONLY WHILE IT IS LIVE — both are restored at rest so an idle element
//    never clips its own dropdowns/tooltips/focus rings. Recovery stays
//    subtraction (h_layout = gBCR.height − dh.value) with ONE caveat: an inline
//    override MASKS external natural-height changes from gBCR, so _captureLast
//    unmasks (clears the override, reads, leaves it off — the same-task flush
//    re-writes the freshly composed height before anything paints). Height does
//    NOT compose down the ancestor chain the way translations do — flow already
//    moves descendants when a height paints — so no ancestorReflow term on dh.
//
// 5. PASSIVE DRIVER (observe()/disconnect()) — the §3.4.1 cached-First contract
//    is STRUCTURAL here: the unit's held `box` is refreshed inside every
//    _captureLast, and redirect() means "treat the current DOM as Last against
//    the held box" — so handling an observation IS unit.redirect(), and the
//    cache refresh after every handled observation (never settle-gated) comes
//    for free. ECHO RULE: while the height override is live, external height
//    changes are masked, so an el-target ResizeObserver fire can only be our
//    own writer's echo — skipped without a single measurement — unless the
//    WIDTH moved (never ours ⇒ real). Masked content changes reach us through
//    the OTHER observers: a child ResizeObserver (a tracked child's border-box
//    moved) and a MutationObserver watching {childList, characterData, the CLASS
//    attribute, subtree}. The class channel is load-bearing — a utility toggle
//    that changes a child's MARGIN (or the element's own padding/font/line-
//    height) moves the natural height WITHOUT resizing any child's border-box and
//    without a node/text mutation, so without it that change would be invisible
//    to every observer and pop when the override clears at rest. We watch `class`
//    ONLY, never `style`: the writer mutates el.style every override frame, so a
//    `style` watch would echo-loop (write → MO → redirect → write). A direct
//    inline-style layout change on a masked element is the residual — not caught
//    mid-flight, it lands via the at-rest el-RO rescue as a deferred animation.
//    Misclassified edge fires degrade to a no-op redirect (0-delta snap + cache
//    refresh), never a pop.
// FLIP inversion is just seeding: on layout change, REBASE the spring position
// by the reflow delta and never touch velocity (`dx.set(0, { from: dx.value +
// (L0 − L1) })`) — which makes fresh and interrupted FLIP the same code path
// and carries gesture momentum through a redirect (§0's moat).
//
// Three implementation decisions the doc leaves open, resolved here:
//
// 1. DRIVE = microtask-coalesced flush. Spring onChange marks the tree dirty;
//    ONE queueMicrotask per ticker frame runs tree.walk(reduce) and writes all
//    transforms after every spring has stepped, before paint. This sits inside
//    the EXECUTED no-flash safe envelope (same-task/microtask — rd2-invert) and
//    has no rAF-registration-order fragility. animate() additionally flushes
//    SYNCHRONOUSLY after seeding so the inverted pose paints in the same task
//    as the mutation (the no-flash invariant's API form).
//
// 2. BATCHED measure/seed split. The controller runs _captureLast on ALL units
//    before ANY _rebase: a child measured after its parent re-seeded would
//    subtract the parent's NEW spring value from a gBCR still reflecting the
//    OLD painted transform — corrupting the recovery (§3.6 nested-measurement
//    hazard). The public last() keeps the doc's combined contract for
//    standalone/flat use, where there is no tracked ancestor to race.
//
// 3. v1 NESTED-POSITION SEEDING (§3.6 build order step 1): when a tracked
//    ancestor and descendant both move in one mutation, the child seeds its own
//    reflow delta MINUS the nearest tracked ancestor's raw reflow delta —
//    otherwise CSS composition double-counts the ancestor travel. Derivation
//    (mid-flight-safe, velocities untouched):
//      painted_c  = L0c + Σancestor_vals + c        (before)
//      painted_c' = L1c + Σancestor_vals + ΔL_p + c + seed_add   (after rebases)
//      continuity ⇒ seed_add = (L0c − L1c) − ΔL_p
//    Exact for pure translations (spike #2's drift came from scale, out of v1
//    scope). Under flatReduce the springs therefore hold PARENT-RELATIVE deltas;
//    the screen-space desired() contract fully activates with reconciledReduce.
// ============================================================================

import { makeSpring, readSpringParams, type Spring } from "./spring-core.ts";
import type { Phys } from "./solver.ts";

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// gBCR is VIEWPORT-relative, so its top-left moves with page scroll even when an
// element is stationary in the document. The passive driver caches First across
// time — and thus across scroll events — so its position reflow (L0 − Last) would
// otherwise pick up the scroll delta and spring the element by that amount (a
// first-trigger jump ∝ scrollY). Measuring in DOCUMENT space (gBCR + page scroll)
// is scroll-invariant: the offset cancels when scroll is unchanged (the imperative
// path captures First+Last in one tick) and nets out correctly when it changed
// (the passive path). RESIDUAL: only PAGE scroll is added — an element inside a
// nested scroll container that scrolls between First and Last still leaks that
// container's delta; the common case (page scroll) is covered.
const pageScroll = (): { x: number; y: number } =>
  typeof window !== "undefined" ? { x: window.scrollX, y: window.scrollY } : { x: 0, y: 0 };

// ---- structural observer shapes (injected via globalThis; DOM-lib-free) ------
// The passive driver reads ResizeObserver/MutationObserver off globalThis at
// observe() time, so a Node clock test installs stubs and never touches the DOM
// lib. These interfaces are the minimal surface we use — real browser objects
// and the test stubs both conform structurally.
interface ResizeObserverEntryLike {
  target: Element;
  contentRect?: { width: number; height: number };
  borderBoxSize?: ReadonlyArray<{ inlineSize: number; blockSize: number }>;
}
interface ResizeObserverLike {
  observe(target: Element, options?: { box?: string }): void;
  unobserve?(target: Element): void;
  disconnect(): void;
}
type ResizeObserverCtor = new (cb: (entries: ResizeObserverEntryLike[]) => void) => ResizeObserverLike;
interface MutationObserverLike {
  observe(
    target: Node,
    options?: { childList?: boolean; subtree?: boolean; characterData?: boolean; attributes?: boolean; attributeFilter?: string[] }
  ): void;
  disconnect(): void;
}
type MutationObserverCtor = new (cb: () => void) => MutationObserverLike;

// ---- §3.6 committed shapes ---------------------------------------------------

/** Screen-space, transform-FREE layout box. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Axis-aligned translate+scale about the element's own layout top-left
 * (transform-origin: 0 0). This WRITTEN-transform shape is a COMMITMENT, not a
 * seam (§3.6 ⚠️): adding rotate/skew is a priced sweep, not a swap.
 */
export interface Transform {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}
export const IDENTITY: Transform = { tx: 0, ty: 0, sx: 1, sy: 1 };

// ---- phase fence (§6: layout-reads-during-write == 0) -------------------------
// Module-level so every unit sees the flush regardless of which controller runs
// it. first()/last() throw while a write flush is on the stack — measuring
// mid-write would read half-written geometry AND force a sync layout in the
// middle of the write pass.
let writePhase = false;
function fence(op: string): void {
  if (writePhase) {
    throw new Error(`flip phase fence: ${op} during the write flush — measure before mutating, never inside a frame write (§6)`);
  }
}

// ---- FlipUnit — the represent stage (contract-tested COMMIT, §3.6) ------------

export interface FlipUnit {
  readonly el: HTMLElement;
  /** snapshot the untransformed layout box BEFORE the caller mutates the DOM */
  first(): void;
  /** recover the new box; rebase spring POSITION by the reflow delta, keep VELOCITY */
  last(): void;
  /** transform THIS element wants this frame (v1: parent-relative under flatReduce) */
  desired(): Transform;
  /** px/s — all four channels in px */
  velocity(): { vx: number; vy: number; vw: number; vh: number };
  /** untransformed layout box (origin for divide-out); held after first()/last() */
  layoutBox(): Box;
  settled(): boolean;
  /** re-aim mid-flight from the CURRENT DOM geometry; carries velocity by default */
  redirect(): void;
  dispose(): void;
}

export interface FlipUnitOptions {
  /** physical params; defaults to readSpringParams(el) (--tw-spring-* off the class) */
  params?: Phys;
  /** "position" (default). "height" drives dh with a main-thread reflow writer
   *  (Phase 2). "size" activates scale channels in Phase 6 — warns/no-ops now. */
  axes?: "position" | "height" | "size";
  /** current painted delta of the tracked-ancestor chain (controller-injected; default 0) */
  ancestorDelta?: () => { dx: number; dy: number };
  /** nearest tracked ancestor's RAW reflow delta for the current rebase event (default 0) */
  ancestorReflow?: () => { dx: number; dy: number };
  /** a channel stepped this frame — the drive stage coalesces these into one flush */
  onFrame?: () => void;
  /** a channel came to rest — the settle stage re-checks completion */
  onRest?: () => void;
  /** fired at the START of dispose() — the owner detaches the unit from its tree
   *  BEFORE the springs stop (§3.6 DISPOSE ORDERING) */
  onDispose?: () => void;
}

// Internal surface the controller uses for the batched measure/seed split and
// event-scoped reflow sharing. Same module only — not part of the public contract.
interface FlipUnitInternal extends FlipUnit {
  _captureFirst(): void;
  _captureLast(): void;
  _rebase(release?: { vx: number; vy: number }): void;
  _jumpToTarget(): void;
  /** zero the reflow once the event's seed sweep is done — the delta is
   *  EVENT-scoped; a later out-of-band rebase must not re-subtract it */
  _clearReflow(): void;
  readonly _rawReflow: { dx: number; dy: number };
  /** height mode only: paint (box.h + dh) as an inline override, or clear it at
   *  rest. Called inside the write flush, after the transform write. */
  _syncHeight(): void;
  /** true while an inline height override is painted (masks external gBCR height) */
  _overrideLive(): boolean;
  readonly _heightMode: boolean;
  /** toggle the observability attribute (data-spring-flip) to match run state */
  _syncAttr(): void;
}

const ZERO2 = { dx: 0, dy: 0 };

// One live binding per element. Two units writing the same el.style.transform
// silently corrupt each other's recovery-by-subtraction (each subtracts only
// its OWN deltas from the shared painted box), so double-binding is a loud
// error, not a merge. dispose() releases the claim.
const boundEls = new WeakSet<HTMLElement>();

export function makeFlipUnit(el: HTMLElement, opts: FlipUnitOptions = {}): FlipUnit {
  // The axes:"size" Phase-6 warning lives in bindFlip (the single author-facing
  // entry, warned once per bind); makeFlipUnit is only reached through it, so
  // warning here too would double-count (2N warnings for an N-element bind).
  const heightMode = opts.axes === "height";
  if (boundEls.has(el)) {
    throw new Error("flip: element is already bound to a live flip unit — dispose() the previous binding first");
  }
  boundEls.add(el);
  const p = opts.params ?? readSpringParams(el);
  const ancestorDelta = opts.ancestorDelta ?? (() => ZERO2);
  const ancestorReflow = opts.ancestorReflow ?? (() => ZERO2);

  // Kill any CSS transition on the element (the .spring-* classes declare one;
  // it would fight the per-frame writes), promote it (the §3.1 bindTransform
  // guarantee this module reuses), and pin the committed origin. The prior
  // inline values are snapshotted so dispose() hands back pristine styling.
  // Height mode ALSO snapshots box-sizing/overflow, but does NOT claim them at
  // bind: they are claimed only while an override is LIVE (_syncHeight) and
  // restored at rest, so an idle element never clips its own overflowing content
  // (dropdowns/tooltips/focus rings) nor has its natural size altered.
  const prevStyle = {
    transitionProperty: el.style.transitionProperty,
    willChange: el.style.willChange,
    transformOrigin: el.style.transformOrigin,
    height: el.style.height,
    boxSizing: el.style.boxSizing,
    overflow: el.style.overflow,
  };
  el.style.transitionProperty = "none";
  el.style.willChange = "transform";
  el.style.transformOrigin = "0 0";

  // Height-channel state: whether an inline height override is currently painted
  // (it MASKS external natural-height changes from gBCR — the unmask in
  // _captureLast turns on this knowledge), and the last string written (dedupe).
  // clipClaimed tracks box-sizing/overflow SEPARATELY from overrideLive: the
  // _captureLast unmask flips overrideLive off mid-flight while the clip must
  // stay (the same-task re-mask needs it), so restore-at-rest keys on this flag.
  let overrideLive = false;
  let lastWrittenH: string | null = null;
  let clipClaimed = false;
  let flipAttrOn = false; // reflects the data-spring-flip attribute's presence

  const onChange = opts.onFrame ? () => opts.onFrame!() : undefined;
  const onRest = opts.onRest ? () => opts.onRest!() : undefined;
  const ch = (): Spring => makeSpring({ ...p, onChange, onRest });
  // px channels: value = painted − layout, target = 0, always. {w, h} are
  // DORMANT in position mode — created so later phases activate channels
  // instead of introducing a second representation (§3.6 px-basis commitment).
  const dx = ch();
  const dy = ch();
  const dw = ch();
  const dh = ch();

  // Recover the untransformed layout box: gBCR is the PAINTED box, and painted
  // = layout + own delta + tracked-ancestor deltas (pure translations compose
  // additively — exact in v1). Recovery is SUBTRACTION, never a transform reset.
  function measure(): Box {
    const r = el.getBoundingClientRect();
    const a = ancestorDelta();
    const s = pageScroll(); // document-space top-left — keeps the cached First scroll-invariant (see pageScroll)
    // Height recovery mirrors position. While our override is LIVE the border-box
    // is forced to (layout + dh), so subtract dh to recover the layout height.
    // When the override is cleared — at rest, or freshly unmasked at the top of
    // _captureLast — gBCR IS the natural layout height, read it straight. Position
    // mode keeps dh dormant (value 0), so this collapses to r.height there.
    const h = heightMode && overrideLive ? r.height - dh.value : r.height;
    return { x: r.left + s.x - dx.value - a.dx, y: r.top + s.y - dy.value - a.dy, w: r.width, h };
  }

  let box: Box = measure(); // cold-start box: held from construction so layoutBox() never reads mid-walk
  let L0: { x: number; y: number } | null = null;
  let rawReflow = { dx: 0, dy: 0 };
  let rawReflowH = 0; // First.h − Last.h for the current rebase event (height mode)
  let disposed = false;

  const u: FlipUnitInternal = {
    el,
    _captureFirst() {
      if (disposed) return; // a disposed unit in a controller sweep contributes nothing
      fence("first()");
      box = measure();
      L0 = { x: box.x, y: box.y };
    },
    _captureLast() {
      if (disposed) return;
      fence("last()");
      if (heightMode && overrideLive) {
        // UNMASK: the live override forces the border-box to (layout + dh),
        // hiding any external natural-height change from gBCR. Clear it, so the
        // measure() below reads the TRUE current natural height; leave it cleared
        // — the same-task write flush re-composes and re-paints before anything
        // renders (rd2-invert: same-task style churn never flashes).
        el.style.height = "";
        overrideLive = false;
        lastWrittenH = null;
      }
      const m = measure();
      // Cold start (no First): nothing to invert from — adopt the box, animate
      // from the NEXT change (§4 risk note). rawReflow 0 also makes unmoved
      // units contribute nothing to descendants' parent-relative seeds.
      rawReflow = L0 ? { dx: L0.x - m.x, dy: L0.y - m.y } : { dx: 0, dy: 0 };
      // Height reflow: First.h − Last.h (box still holds the First here). The
      // §3.1 invariant applied to dh — dh_new = dh_old + (H0 − H1) keeps the
      // painted height continuous across the content change; velocity carries.
      rawReflowH = L0 && heightMode ? box.h - m.h : 0;
      box = m;
    },
    _rebase(release) {
      if (!L0) return; // cold start — no seed
      L0 = null;
      const ar = ancestorReflow();
      // The §3.1 rebase invariant: position absorbs the reflow delta, velocity
      // is NEVER touched (unless a gesture release hands one in — O10).
      dx.set(0, { from: dx.value + rawReflow.dx - ar.dx, velocity: release?.vx });
      dy.set(0, { from: dy.value + rawReflow.dy - ar.dy, velocity: release?.vy });
      // Height has NO ancestor coupling (flow already moves descendants when a
      // height paints) and no gesture release — just absorb the reflow.
      if (heightMode) dh.set(0, { from: dh.value + rawReflowH });
    },
    _jumpToTarget() {
      if (disposed) return;
      L0 = null;
      dx.jump(0);
      dy.jump(0);
      dw.jump(0);
      dh.jump(0);
    },
    _clearReflow() {
      rawReflow = { dx: 0, dy: 0 };
      rawReflowH = 0;
    },
    _syncHeight() {
      if (!heightMode || disposed) return;
      // At rest, clear the override AND release the clip so the element sits at
      // its natural (layout) height with normal flow AND its own overflow/box-
      // sizing restored — an idle element must not clip dropdowns/tooltips or
      // have its natural size altered. dh._alive is false the instant the spring
      // snaps to rest — the same signal settled() reads.
      if (!dh._alive) {
        if (overrideLive) {
          el.style.height = "";
          overrideLive = false;
          lastWrittenH = null;
        }
        if (clipClaimed) {
          el.style.boxSizing = prevStyle.boxSizing;
          el.style.overflow = prevStyle.overflow;
          clipClaimed = false;
        }
        return;
      }
      // Claim the clip BEFORE writing the px height so box-sizing:border-box is
      // in effect the moment the height is interpreted (same-task write — no
      // intermediate paint). overflow:hidden clips the content while it squashes.
      if (!clipClaimed) {
        el.style.boxSizing = "border-box";
        el.style.overflow = "hidden";
        clipClaimed = true;
      }
      const px = (box.h + dh.value).toFixed(2) + "px";
      if (px !== lastWrittenH) {
        el.style.height = px;
        lastWrittenH = px;
        overrideLive = true;
      }
    },
    _overrideLive() {
      return overrideLive;
    },
    get _heightMode() {
      return heightMode;
    },
    _syncAttr() {
      if (disposed) return;
      // "A layout animation is running on this element" — the §3.3 observability
      // hook OpenAI-style. The engine owns this attribute (ground-truth lifecycle
      // across both the imperative and passive paths); the runtime layer owns the
      // presence attributes (data-spring-entering/-exiting) in Phase 4. Toggled
      // only on transition to avoid a setAttribute every frame.
      const running = dx._alive || dy._alive || dw._alive || dh._alive;
      if (running === flipAttrOn) return;
      flipAttrOn = running;
      if (running) el.setAttribute?.("data-spring-flip", "");
      else el.removeAttribute?.("data-spring-flip");
    },
    get _rawReflow() {
      return rawReflow;
    },
    first() {
      if (disposed) return;
      u._captureFirst();
    },
    // Standalone/flat contract: measure + rebase in one call. A controller with
    // tracked ancestors must use the batched split instead (see header note 2).
    // The reflow is consumed by THIS rebase and cleared — it is event-scoped,
    // and holding it would corrupt a descendant's next out-of-band rebase.
    last() {
      if (disposed) return;
      u._captureLast();
      u._rebase();
      u._clearReflow();
    },
    redirect() {
      if (disposed) return;
      // "The layout changed again mid-flight": treat the current DOM as Last
      // against the live painted pose. Requires a First — capture one from the
      // pre-redirect state implicitly: painted continuity only needs L1 and the
      // live delta, so re-derive L0 from the box we already hold.
      L0 = { x: box.x, y: box.y };
      u.last();
    },
    desired(): Transform {
      return { tx: dx.value, ty: dy.value, sx: 1, sy: 1 };
    },
    velocity() {
      return { vx: dx.velocity, vy: dy.velocity, vw: dw.velocity, vh: dh.velocity };
    },
    layoutBox(): Box {
      return box;
    },
    settled(): boolean {
      return !dx._alive && !dy._alive && !dw._alive && !dh._alive;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      opts.onDispose?.(); // tree detach happens FIRST (§3.6 DISPOSE ORDERING)
      dx.stop();
      dy.stop();
      dw.stop();
      dh.stop();
      el.style.transform = "";
      el.style.transitionProperty = prevStyle.transitionProperty;
      el.style.willChange = prevStyle.willChange;
      el.style.transformOrigin = prevStyle.transformOrigin;
      if (heightMode) {
        el.style.height = prevStyle.height;
        el.style.boxSizing = prevStyle.boxSizing;
        el.style.overflow = prevStyle.overflow;
      }
      if (flipAttrOn) {
        el.removeAttribute?.("data-spring-flip");
        flipAttrOn = false;
      }
      boundEls.delete(el);
    },
  };
  return u;
}

// ---- the reconcile seam: per-node reduce inside a generic walk (§3.6) ---------

export interface NodeReduce {
  (unit: FlipUnit, parentAccumulated: Transform | null, childBox: Box): Transform;
}

/**
 * v1 reduce: flat. Ignores parentAccumulated; desired() IS the written
 * transform. On a flat tree this is an identity pass through the SAME walk the
 * nested case uses.
 */
export const flatReduce: NodeReduce = (unit) => unit.desired();

/**
 * Nesting reduce: the resolved hybrid (§7 Q8) — divide the parent's accumulated
 * screen transform out of the child's desired screen transform. Unbuilt until
 * the nesting phase; the seam exists so the walk is testable now.
 */
export const reconciledReduce: NodeReduce = () => {
  throw new Error("reconciledReduce: not implemented until the nesting phase");
};

// ---- ProjectionTree — the reconcile stage owner (generic, NOT swappable) -------

export interface ProjectionTree {
  add(unit: FlipUnit, parent?: FlipUnit): void;
  /** idempotent; cascades by REPARENTING children onto the grandparent (§3.6 DISPOSE ORDERING) */
  remove(unit: FlipUnit): void;
  /** top-down walk; returns each node's LOCAL transform to write */
  walk(reduce: NodeReduce): Map<FlipUnit, Transform>;
}

// Compose a parent's accumulated screen transform over a child's local one.
// EXACT for the v1 translate subgroup (sx=sy=1 everywhere ⇒ tx_p + tx_c); the
// scale rows multiply through, but the layout-origin term (C_L·(1−s), §3.6's
// adversarial-review finding) is deliberately NOT modeled yet — it lands with
// reconciledReduce in the nesting phase, where a test can force it.
function accumulate(p: Transform, c: Transform): Transform {
  return { tx: p.tx + p.sx * c.tx, ty: p.ty + p.sy * c.ty, sx: p.sx * c.sx, sy: p.sy * c.sy };
}

export function createProjectionTree(): ProjectionTree {
  const parentOf = new Map<FlipUnit, FlipUnit | null>();
  return {
    add(unit, parent) {
      if (parent && !parentOf.has(parent)) throw new Error("ProjectionTree.add: parent not in tree");
      parentOf.set(unit, parent ?? null);
    },
    remove(unit) {
      if (!parentOf.has(unit)) return;
      const grand = parentOf.get(unit) ?? null;
      for (const [u, par] of parentOf) if (par === unit) parentOf.set(u, grand);
      parentOf.delete(unit);
    },
    walk(reduce) {
      const local = new Map<FlipUnit, Transform>();
      const screen = new Map<FlipUnit, Transform>();
      const resolve = (u: FlipUnit): Transform => {
        const hit = screen.get(u);
        if (hit) return hit;
        const parent = parentOf.get(u) ?? null;
        const pAcc = parent ? resolve(parent) : null; // recursion ⇒ parent-first, always
        const t = reduce(u, pAcc, u.layoutBox());
        local.set(u, t);
        const acc = pAcc ? accumulate(pAcc, t) : t;
        screen.set(u, acc);
        return acc;
      };
      for (const u of parentOf.keys()) resolve(u);
      return local;
    },
  };
}

// ---- FlipController — the orchestration (§3.4 bindFlip) ------------------------

export interface FlipAnimateOptions {
  /**
   * O10 atomic gesture-release: hand the gesture's release velocity WITH the
   * mutation so the seed carries it in one step (no two calls racing a frame).
   */
  release?: { el: HTMLElement; vx: number; vy: number };
}

export interface FlipController {
  /** imperative FLIP: First is captured synchronously right before `mutate` runs */
  animate(mutate: () => void, opts?: FlipAnimateOptions): Promise<void>;
  /** passive ResizeObserver/MutationObserver driver — lands in Phase 2 (throws) */
  observe(): void;
  disconnect(): void;
  /** snap every unit to its final layout instantly */
  cancel(): void;
  /** resolves on rest — snap-safe and reduced-motion-safe (§3.4 settle contract) */
  settle(): Promise<void>;
  dispose(): void;
  readonly running: boolean;
  readonly units: readonly FlipUnit[];
}

export interface FlipBindOptions {
  /** physical params only (no duration); defaults to readSpringParams per element */
  params?: Phys;
  /** "position" (default). "height" = Phase 2, "size" = Phase 6 — warn + run position-only. */
  axes?: "position" | "height" | "size";
  /** reserved: WAAPI settle-arc handoff (drive stage, later phase) */
  compositor?: boolean;
  /** reserved: opacity crossfade channel (Phase 4) */
  crossfade?: boolean;
}

/**
 * Bind one element — or several forming a tracked tree (a v1 extension the
 * Phase 3 group scheduler will supersede) — into a FLIP controller. Elements
 * are wired parent-first into a real ProjectionTree; on a flat set the walk is
 * an identity pass (dormant seam, load-bearing from day one).
 */
export function bindFlip(el: HTMLElement | HTMLElement[], opts: FlipBindOptions = {}): FlipController {
  const els = Array.isArray(el) ? [...new Set(el)] : [el]; // dedupe — a repeat would orphan a ghost unit in the tree
  if (els.length === 0) throw new Error("bindFlip: no elements");
  if (opts.axes === "size") {
    console.warn("bindFlip: axes:'size' lands in Phase 6 — running position-only");
  }
  if (opts.compositor || opts.crossfade) {
    console.warn("bindFlip: compositor/crossfade are reserved options — ignored in Phase 1");
  }

  // Nearest TRACKED ancestor for each element: the candidate contained by every
  // other candidate. Drives both the tree edges and the v1 seeding rule.
  const parentElOf = new Map<HTMLElement, HTMLElement | null>();
  for (const e of els) {
    const anc = els.filter((c) => c !== e && c.contains(e));
    parentElOf.set(e, anc.find((c) => anc.every((o) => o === c || o.contains(c))) ?? null);
  }
  const depth = (e: HTMLElement): number => {
    let d = 0;
    for (let cur = parentElOf.get(e) ?? null; cur; cur = parentElOf.get(cur) ?? null) d++;
    return d;
  };
  const orderedEls = [...els].sort((a, b) => depth(a) - depth(b)); // parent-first

  const tree = createProjectionTree();
  const unitOf = new Map<HTMLElement, FlipUnitInternal>();
  let flushQueued = false;
  let quiet: { p: Promise<void>; resolve: () => void } | null = null;
  let disposed = false;
  let inAnimate = false;

  // Sum of the tracked-ancestor chain's live deltas (v1: pure translations,
  // additive and exact). Used by each unit's measurement recovery.
  function chainDelta(e: HTMLElement | null): { dx: number; dy: number } {
    let dxv = 0;
    let dyv = 0;
    for (let cur = e; cur; cur = parentElOf.get(cur) ?? null) {
      const d = unitOf.get(cur)?.desired(); // a disposed link contributes nothing
      if (d) {
        dxv += d.tx;
        dyv += d.ty;
      }
    }
    return { dx: dxv, dy: dyv };
  }

  function flushNow(): void {
    flushQueued = false; // reset even when disposed — a stuck flag would eat future requests
    if (disposed) return;
    writePhase = true;
    try {
      const writes = tree.walk(flatReduce);
      for (const [unit, t] of writes) writeTransform(unit.el, t);
      // Height is a per-unit reflow channel, NOT part of the composed transform
      // tree (it does not accumulate down the chain — flow already moves
      // descendants). Written after the transforms, still inside the fence.
      for (const u of units) {
        u._syncHeight();
        u._syncAttr();
      }
    } finally {
      writePhase = false;
    }
    // A rest reached through set()'s snap early-return fires onChange but never
    // onRest (spring-core's documented snap contract) — onChange lands here via
    // requestFlush, so re-checking after every flush is what keeps settle()
    // snap-safe on the unit-level rebase paths too (redirect()/last()), not
    // just the controller call sites.
    checkSettled();
  }
  // Coalesce all spring onChange callbacks of one ticker frame into a single
  // walk+write, run in a microtask AFTER the ticker finished stepping and
  // BEFORE paint (the executed no-flash safe envelope — rd2-invert).
  function requestFlush(): void {
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => {
      if (flushQueued) flushNow();
    });
  }

  function allSettled(): boolean {
    return units.every((u) => u.settled());
  }
  function checkSettled(): void {
    if (quiet && allSettled()) {
      const q = quiet;
      quiet = null;
      q.resolve();
    }
  }

  for (const e of orderedEls) {
    const parentEl = parentElOf.get(e) ?? null;
    const unit = makeFlipUnit(e, {
      params: opts.params,
      axes: opts.axes,
      ancestorDelta: parentEl ? () => chainDelta(parentEl) : undefined,
      ancestorReflow: parentEl ? () => unitOf.get(parentEl)?._rawReflow ?? ZERO2 : undefined,
      onFrame: requestFlush,
      onRest: checkSettled,
      // Unit-level dispose keeps the controller coherent: detach from the tree
      // (before the springs stop — the hook fires first) and drop the element
      // wiring so chainDelta/flush no longer consult a dead unit.
      onDispose: () => {
        const self = unitOf.get(e);
        if (self) {
          tree.remove(self);
          unitOf.delete(e);
        }
      },
    }) as FlipUnitInternal;
    unitOf.set(e, unit);
    tree.add(unit, parentEl ? unitOf.get(parentEl) : undefined);
  }
  const units: FlipUnitInternal[] = orderedEls.map((e) => unitOf.get(e)!);

  function settle(): Promise<void> {
    if (allSettled()) return Promise.resolve();
    if (!quiet) {
      let resolve!: () => void;
      const p = new Promise<void>((r) => (resolve = r));
      quiet = { p, resolve };
    }
    return quiet.p;
  }

  // ---- the passive driver (§3.4.1 cached-First contract) ---------------------
  // The unit's held `box` IS the continuously-cached First: every _captureLast
  // refreshes it, and redirect() = "treat the current DOM as Last against the
  // held box". So the entire per-observation handler is unit.redirect(), and the
  // "refresh the cache after EVERY handled observation, never settle-gated" rule
  // is satisfied structurally — no separate cache to pop from.
  interface Bundle {
    elRO: ResizeObserverLike;
    childRO: ResizeObserverLike | null;
    mo: MutationObserverLike | null;
  }
  let observing = false;
  const bundles = new Map<FlipUnitInternal, Bundle>();
  const pendingRedirect = new Set<FlipUnitInternal>();
  let redirectQueued = false;

  const childElements = (e: HTMLElement): Element[] => Array.from(e.children ?? []);

  // Border-box inline/block size from a ResizeObserver entry WITHOUT forcing a
  // layout (the browser already measured — reading it back is free). Falls back
  // to contentRect for stubs/older engines that omit borderBoxSize.
  function entrySize(entry: ResizeObserverEntryLike): { w: number; h: number } {
    const bb = entry.borderBoxSize?.[0];
    if (bb) return { w: bb.inlineSize, h: bb.blockSize };
    const cr = entry.contentRect;
    return { w: cr?.width ?? 0, h: cr?.height ?? 0 };
  }

  // Coalesce every observation of one frame (el-resize, child-resize, mutation,
  // across all units) into ONE microtask that redirects the dirty units and
  // flushes SYNCHRONOUSLY — the inverted pose must paint before the browser
  // paints the raw new geometry, exactly like animate()'s same-task flush. A
  // rouse alone would defer the first paint to the next rAF → a one-frame pop.
  function scheduleRedirect(u: FlipUnitInternal): void {
    if (disposed || !observing) return;
    pendingRedirect.add(u);
    if (redirectQueued) return;
    redirectQueued = true;
    queueMicrotask(() => {
      redirectQueued = false;
      if (disposed || !observing) return;
      const batch = [...pendingRedirect];
      pendingRedirect.clear();
      const reduced = prefersReducedMotion();
      for (const u of batch) {
        if (reduced) {
          // Motion removed: refresh the cache (so a later change still has a
          // First) and land instantly — no arc. §3.5 degradation.
          u._captureLast();
          u._jumpToTarget();
          u._clearReflow();
        } else {
          u.redirect();
        }
      }
      flushNow();
    });
  }

  // el-target resize: classify before touching the DOM. A width change is NEVER
  // our doing (we only write height) ⇒ a real layout change. While the override
  // is live, a height-only change IS our writer's echo ⇒ skip without measuring
  // (the echo rule — a masked external change can't reach the border-box, so it
  // arrives through the child ResizeObserver or the childList/characterData/
  // attribute MutationObserver instead, never here). The initial RO delivery and
  // true no-ops match the cached box on both axes ⇒ skip.
  function handleElResize(u: FlipUnitInternal, entry: ResizeObserverEntryLike): void {
    const b = u.layoutBox();
    const s = entrySize(entry);
    const widthChanged = Math.abs(s.w - b.w) > 0.5;
    const heightChanged = Math.abs(s.h - b.h) > 0.5;
    if (!widthChanged && !heightChanged) return;
    if (u._overrideLive() && !widthChanged) return; // echo of our own height write
    scheduleRedirect(u);
  }

  // Keep the child ResizeObserver watching exactly the CURRENT child set, by
  // DIFFING against what it already observes — never disconnect + re-observe-all.
  // A blanket disconnect wipes the observer's per-target last-delivered-size
  // cache, so on the next flush EVERY re-observed child is reported as "changed"
  // (a fresh observation delivers an initial size), forcing a spurious redirect
  // for any subtree churn that left natural height untouched. Diffing preserves
  // the cache for unchanged children, so a no-resize mutation produces no fire.
  function syncChildObservation(childRO: ResizeObserverLike, el: HTMLElement, observed: Set<Element>): void {
    const current = new Set<Element>(childElements(el));
    for (const c of observed) {
      if (!current.has(c)) {
        childRO.unobserve?.(c);
        observed.delete(c);
      }
    }
    for (const c of current) {
      if (!observed.has(c)) {
        childRO.observe(c, { box: "border-box" });
        observed.add(c);
      }
    }
  }

  function startObserving(): void {
    if (disposed) throw new Error("bindFlip: disposed");
    if (observing) return; // idempotent — re-observe is a no-op, not a leak
    const RO = (globalThis as unknown as { ResizeObserver?: ResizeObserverCtor }).ResizeObserver;
    if (!RO) {
      throw new Error("bindFlip.observe(): ResizeObserver is unavailable — the passive driver needs it (use animate(mutate) instead)");
    }
    const MO = (globalThis as unknown as { MutationObserver?: MutationObserverCtor }).MutationObserver;
    observing = true;
    for (const u of units) {
      const el = u.el;
      const elRO = new RO((entries) => {
        if (!observing || disposed) return;
        for (const entry of entries) if (entry.target === el) handleElResize(u, entry);
      });
      elRO.observe(el, { box: "border-box" });
      // Child observers only earn their keep in height mode: they catch content
      // changes that happen UNDER a live override, where the masked border-box
      // never moves so el-RO stays silent. Position-only binds skip them.
      let childRO: ResizeObserverLike | null = null;
      let mo: MutationObserverLike | null = null;
      if (u._heightMode) {
        const observed = new Set<Element>(); // the child set childRO currently watches
        childRO = new RO((entries) => {
          if (!observing || disposed || entries.length === 0) return;
          scheduleRedirect(u); // a tracked child resized → natural height moved
        });
        syncChildObservation(childRO, el, observed);
        if (MO) {
          const roForMo = childRO;
          mo = new MO(() => {
            if (!observing || disposed) return;
            syncChildObservation(roForMo, el, observed); // adopt added children, drop removed
            scheduleRedirect(u);
          });
          // childList/characterData catch node + text changes; the CLASS attribute
          // catches a utility toggle that moves a child's MARGIN or the element's
          // own padding/font/line-height — a masked natural-height change that
          // resizes no border-box and mutates no node, so it reaches no other
          // observer. subtree:true extends all of this to descendants.
          //
          // Filter on `class` ONLY, never `style`: our own height writer mutates
          // el.style (height / box-sizing / overflow) on every frame the override
          // is live, so watching `style` would feed those writes straight back as
          // a mutation → scheduleRedirect → flushNow writes style again → MO fires
          // → infinite loop (a real regression this filter caused before). `class`
          // is never touched by the writer, so it is echo-free — and in a Tailwind
          // app the natural-height vectors above ARE class toggles. Residual: a
          // DIRECT inline-style layout change on a masked element (rare, non-idio-
          // matic) isn't caught mid-flight; it lands via the at-rest el-RO rescue
          // (override clears → border-box moves → a deferred redirect), degrading
          // to a delayed animation, never a hard pop.
          mo.observe(el, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["class"],
          });
        }
      }
      bundles.set(u, { elRO, childRO, mo });
    }
  }

  function stopObserving(): void {
    observing = false;
    for (const { elRO, childRO, mo } of bundles.values()) {
      elRO.disconnect();
      childRO?.disconnect();
      mo?.disconnect();
    }
    bundles.clear();
    pendingRedirect.clear();
    redirectQueued = false;
  }

  return {
    animate(mutate, o = {}) {
      if (disposed) return Promise.reject(new Error("bindFlip: disposed"));
      if (inAnimate) {
        // Re-entry from inside mutate() would clobber every unit's L0 and
        // silently drop the outer event's inversion — fence it loudly, same
        // philosophy as the write-phase fence. The throw propagates out of the
        // inner call, through the outer mutate(), and rejects the OUTER promise
        // (the partial mutation still animates — see the catch below).
        throw new Error("bindFlip: animate() re-entered from inside mutate() — batch DOM changes into one mutate callback");
      }
      // If a spring onChange already queued a microtask flush this frame, drain
      // it: gBCR must reflect the CURRENT spring values or measure()'s
      // subtraction mixes this frame's deltas with last frame's paint.
      if (flushQueued) flushNow();
      inAnimate = true;
      let threw = false;
      let mutErr: unknown;
      try {
        // MEASURE sweep — reads only, batched: all Firsts, the mutation, all
        // Lasts. No unit is seeded until every unit has measured (header note 2).
        for (const u of units) u._captureFirst();
        try {
          mutate();
        } catch (err) {
          // The DOM may be partially mutated — still measure/seed/animate what
          // landed (a smooth partial animation beats an un-inverted pop), but
          // surface the error through the promise, never synchronously.
          threw = true;
          mutErr = err;
        }
        for (const u of units) u._captureLast();
        if (prefersReducedMotion()) {
          // Motion removed, correctness preserved: land instantly. jump() never
          // fires onRest, which is exactly why settle() is a helper, not a listener.
          for (const u of units) u._jumpToTarget();
          // Clear the event-scoped reflow, exactly as the non-reduced seed sweep
          // and the passive branch do. _captureLast left each moved unit's
          // rawReflow nonzero; leaving it stale lets a later out-of-band child
          // redirect() read a moved parent's stale reflow via ancestorReflow and
          // seed a phantom delta (a cross-unit pop).
          for (const u of units) u._clearReflow();
          flushNow();
          return threw ? Promise.reject(mutErr) : settle();
        }
        // SEED sweep — parent-first so ancestorReflow reads this event's deltas.
        for (const u of units) {
          const rel = o.release && unitOf.get(o.release.el) === u ? { vx: o.release.vx, vy: o.release.vy } : undefined;
          u._rebase(rel);
        }
        // The reflow deltas were consumed by THIS event's seeds; a stale value
        // would corrupt the next out-of-band rebase (unit redirect()/last()).
        for (const u of units) u._clearReflow();
        // Same-task flush: the inverted pose is painted with the mutation — a
        // frame-delayed write here would flash one un-inverted frame (§3.1).
        // flushNow also re-checks settle, covering the all-snap case (sub-
        // restDist deltas fire no onRest — the promise must not hang).
        flushNow();
        return threw ? Promise.reject(mutErr) : settle();
      } finally {
        inAnimate = false;
      }
    },
    observe() {
      startObserving();
    },
    disconnect() {
      stopObserving();
    },
    cancel() {
      if (disposed) return;
      for (const u of units) u._jumpToTarget();
      flushNow(); // also re-checks settle
    },
    settle,
    dispose() {
      if (disposed) return;
      stopObserving(); // tear down any passive observers before the units go
      // §3.6 DISPOSE ORDERING lives in the unit's onDispose hook: each unit
      // detaches from the tree BEFORE its springs stop.
      for (const u of units) u.dispose();
      disposed = true;
      checkSettled(); // stopped springs are settled — release any waiter
    },
    get running() {
      return !allSettled();
    },
    get units() {
      return units;
    },
  };
}

// ---- the drive stage's writer ---------------------------------------------------
// One writer for the v1 scope: local transform → inline style. At identity the
// transform is CLEARED so a settled element returns to its pristine styling.
function writeTransform(el: HTMLElement, t: Transform): void {
  if (t.tx === 0 && t.ty === 0 && t.sx === 1 && t.sy === 1) {
    el.style.transform = "";
    return;
  }
  el.style.transform =
    `translate(${t.tx.toFixed(2)}px, ${t.ty.toFixed(2)}px)` +
    (t.sx !== 1 || t.sy !== 1 ? ` scale(${t.sx.toFixed(4)}, ${t.sy.toFixed(4)})` : "");
}
