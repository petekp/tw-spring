// Injected-clock determinism suite for src/spring/flip.ts (Phase 1) — the
// standing metric from docs/layout-animation-design.md §3.6 test-as-contract:
// "the driver takes an injectable clock so headless tests replay exact frame
// sequences with the closed-form solver as a free oracle".
//
// No browser. The shared ticker's rAF is stubbed with a manual clock (same
// idiom as verify-spring-core.ts) and elements are fake objects that act as
// honest little layout engines: getBoundingClientRect() = screen layout + the
// PARSED transform of the element and its _parent chain — so the suite pins
// what would be PAINTED, not animator internals (house rule).
//
// Timing convention: makeSpring re-seeds LAZILY, so an arc's t=0 is the FIRST
// FRAME after seeding, not the set() call — trajectories are therefore anchored
// to the first sampled frame (verify-spring-core.ts does the same).
//
// Pins:
//   1. SAME-TASK INVERT — animate(mutate) leaves the inverted transform written
//      before it returns (frame-less; the no-flash invariant's API form).
//   2. Painted trajectory == closed-form evalAt at 60fps AND 30/144fps trace the
//      same curve (frame-rate independence through the whole flip pipeline).
//   3. Redirect mid-flight: painted position continuous at the seam AND the
//      post-redirect path matches the CARRIED-velocity closed form, provably
//      distinct from Motion's velocity:0 path.
//   4. v1 parent-relative nested seeding: a tracked ancestor + descendant moved
//      in one mutation — child's painted position does NOT double-count the
//      ancestor delta at frame 0, and both settle exactly.
//      (Sleep is asserted throughout: after every settle, zero pending rAF,
//      transforms cleared to "" at identity, settle() promise resolved.)
//   5. Snap contract: sub-restDist mutations resolve settle() with NO frames
//      pumped (the spring-core snap path fires no onRest — the §3.4 helper
//      semantics must absorb that).
//   6. Release velocity (O10 atomic gesture-release): animate(mutate,{release})
//      seeds the throw into the flip arc in one step; path matches evalAt.
//   7. cancel(): jumps painted to the final layout, ticker asleep, resolved.
//
// Review-round pins (adversarial review of Phase 0+1, 2026-06):
//   8. Nested measurement recovery with a LIVE nonzero ancestor delta — both a
//      mid-flight second animate() and an out-of-band child redirect() under a
//      still-moving ancestor (where measure()'s subtraction has real teeth).
//   9. rawReflow is EVENT-scoped: a post-settle unit redirect() must not
//      re-subtract the previous event's ancestor reflow (stale-reflow pop).
//  10. settle() resolves through a unit-level snap rebase (flushNow re-check;
//      pre-fix this hung forever — snap fires onChange but never onRest).
//  11. animate() re-entered from inside mutate() throws; outer promise rejects;
//      the partial mutation still animates (no un-inverted pop).
//  12. mutate() throw: promise rejects, partial work still measured + animated.
//  13. bindFlip([el, el]) dedupes (a ghost unit would corrupt recovery).
//  14. Double-binding an element throws; dispose() releases the claim.
//  15. bind claims transition/will-change/origin; dispose restores them exactly.
//  16. Unit-level dispose() detaches from the controller (tree + wiring) while
//      the remaining units keep animating and settle() still resolves.
//  17. Standalone makeFlipUnit conformance: first/last/desired/onFrame drive a
//      caller-owned writer through the exact closed-form trajectory.
//
// Phase 2 pins (height channel + passive ResizeObserver driver):
//  18. Imperative height: axes:"height" content grow springs the painted HEIGHT
//      along the closed form, settles at the natural height, clears the override.
//      The clip (box-sizing:border-box + overflow:hidden) is claimed ONLY while
//      the override is live and released at rest (no idle clipping — survivor S3).
//  19. Passive first observation (§3.4.1 cached-First): the initial RO delivery is
//      a no-op; a content grow → NO pop (inverted in the same task) → closed-form
//      to the new height. The cold-start box IS the cached First.
//  20. Passive mid-flight SECOND resize (settle-gated-cache killer): a second grow
//      arriving before rest — via the masked-content path (child-RO AND the
//      childList MutationObserver) — is seam-continuous with velocity CARRIED. A
//      settle-gated cache would pop by the first delta here.
//  21. Echo rule: pumping the flight WHILE delivering RO every frame does not
//      perturb the trajectory (our own height writes are height-only echoes,
//      skipped) — yet a WIDTH change under a live override DOES redirect (real).
//  22. Reduced-motion passive: a content change jumps to the new height with no
//      frames, override cleared, ticker asleep (§3.5 — jump()s, no arc).
//  23. data-spring-flip lifecycle: absent at rest, present through the flight,
//      removed at settle — both the imperative and passive paths.
//  24. disconnect() halts observation (a later grow fires nothing); observe() is
//      idempotent; dispose() restores height/box-sizing/overflow and drops the attr.
//
// Phase 2 adversarial-review survivors (2026-07):
//  25. Masked ATTRIBUTE-driven height change (a class toggle that moves a child's
//      margin or the element's own padding/font) reaches the driver via the
//      MutationObserver's class attribute channel — seam-continuous, no pop (S1/S2).
//  26. A no-op subtree mutation forces NO spurious child-RO fire — syncChild-
//      Observation diffs the set instead of disconnect + re-observe-all (S4).
//  27. The reduced-motion imperative branch clears the event-scoped reflow, so no
//      stale parent reflow is read cross-unit by a later out-of-band redirect (S5).
//  28. axes:"size" warns exactly once per bind (the makeFlipUnit dup dropped, S6).
//
// Run: node scripts/verify-flip-clock.ts

import { seed, evalAt, type Phys } from "../src/spring/solver.ts";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

// --- fake rAF clock -----------------------------------------------------------
let CLOCK = 0;
let pending: FrameRequestCallback | null = null;
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback): number => {
  pending = cb;
  return 1;
};
(globalThis as any).performance = (globalThis as any).performance ?? { now: () => CLOCK };

// Step EXACTLY n frames (or until the ticker sleeps), yielding to microtasks
// after each — the flip driver flushes its transform writes in a queueMicrotask
// after the ticker steps, so painted state is only current after the yield.
async function pumpFrames(n: number, fps: number): Promise<void> {
  const dt = 1000 / fps;
  for (let i = 0; i < n && pending; i++) {
    const cb = pending;
    pending = null;
    CLOCK += dt;
    cb(CLOCK);
    await Promise.resolve();
  }
}
async function pumpUntilAsleep(limitMs: number, fps: number): Promise<void> {
  let guard = 0;
  while (pending && CLOCK < limitMs && guard++ < 200000) await pumpFrames(1, fps);
}
function resetClock(): void {
  CLOCK = 0;
  pending = null;
}
const micro = async (n = 4): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

// --- fake layout engine ---------------------------------------------------------
// _layout is the element's SCREEN-SPACE untransformed layout box (as if
// position:absolute). Painted = layout + own parsed translate + every
// _parent's parsed translate (CSS translation composition — exact, which is
// precisely the v1 position-only regime).
interface FakeEl {
  style: Record<string, string>;
  _layout: { x: number; y: number };
  _w: number;
  _h: number; // NATURAL (content) border-box height — what gBCR reports when no override
  _parent: FakeEl | null;
  _children: FakeEl[];
  _attrs: Record<string, string>;
  children: FakeEl[];
  getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number };
  contains(other: FakeEl): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
}
function makeEl(x: number, y: number, w = 100, h = 40, parent: FakeEl | null = null): FakeEl {
  const el: FakeEl = {
    // Mirror CSSStyleDeclaration: an UNSET property reads back as "" (not
    // undefined), so a style snapshot/restore round-trips exactly like the DOM.
    style: new Proxy({} as Record<string, string>, {
      get: (t, k: string) => (k in t ? t[k] : ""),
      set: (t, k: string, v: string) => {
        t[k] = v;
        return true;
      },
    }),
    _layout: { x, y },
    _w: w,
    _h: h,
    _parent: parent,
    _children: [],
    _attrs: {},
    get children() {
      return el._children;
    },
    getBoundingClientRect() {
      let tx = 0;
      let ty = 0;
      for (let e: FakeEl | null = el; e; e = e._parent) {
        const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(e.style.transform ?? "");
        if (m) {
          tx += parseFloat(m[1]);
          ty += parseFloat(m[2]);
        }
      }
      const left = el._layout.x + tx;
      const top = el._layout.y + ty;
      // An inline height override forces the BORDER-BOX height (box-sizing:
      // border-box, which bindFlip claims in height mode) regardless of content
      // — this is exactly what MASKS external natural-height changes mid-flight.
      // Cleared → gBCR reports the natural content height (_h).
      const hStyle = el.style.height;
      const height = hStyle ? parseFloat(hStyle) : el._h;
      return { left, top, width: el._w, height, right: left + el._w, bottom: top + height };
    },
    contains(other: FakeEl) {
      for (let e: FakeEl | null = other; e; e = e._parent) if (e === el) return true;
      return false;
    },
    setAttribute(name, value) {
      el._attrs[name] = value;
    },
    removeAttribute(name) {
      delete el._attrs[name];
    },
    hasAttribute(name) {
      return name in el._attrs;
    },
  };
  if (parent) parent._children.push(el);
  return el;
}
const painted = (el: FakeEl): { x: number; y: number } => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top };
};

// Sample a painted trajectory frame-by-frame against closed-form references,
// anchored to the FIRST sampled frame (see timing convention above). Returns
// the max |painted − expected| across the flight.
//
// The oracle replicates the per-spring REST RULE: springs snap-pin to target at
// the first frame where |x−target| < restDist AND |v| < restVel, then sleep. In
// a multi-axis flight each axis snaps at its OWN frame — from that frame on the
// expected painted value is the layout EXACTLY (the snap contract), not the
// analytic continuation (which may wander ~√(restDist² + (restVel/ωd)²) inside
// the rest basin while other axes keep the ticker alive).
const REST_DIST = 0.1; // flip channels use makeSpring defaults (px units)
const REST_VEL = 2;
// Returns frames sampled alongside the error so a call site can assert the
// flight actually flew — maxErr=0 over ZERO frames is a vacuous pass, not a
// perfect trajectory.
async function traceError(
  el: FakeEl,
  fps: number,
  refs: { axis: "x" | "y"; layout: number; seed: ReturnType<typeof seed> }[],
  limitMs = 6000
): Promise<{ maxErr: number; frames: number }> {
  let maxErr = 0;
  let frames = 0;
  let t0: number | null = null;
  const start = CLOCK;
  const snapped = new Set<(typeof refs)[number]>();
  while (pending && CLOCK - start < limitMs) {
    await pumpFrames(1, fps);
    if (!pending) break; // ALL springs snapped this frame — settle asserted separately
    if (t0 === null) t0 = CLOCK;
    frames++;
    const t = (CLOCK - t0) / 1000;
    const p = painted(el);
    for (const r of refs) {
      if (!snapped.has(r)) {
        const a = evalAt(r.seed, t);
        if (Math.abs(a.x) < REST_DIST && Math.abs(a.v) < REST_VEL) snapped.add(r); // target is 0 (delta-to-extinction)
        else {
          maxErr = Math.max(maxErr, Math.abs(p[r.axis] - (r.layout + a.x)));
          continue;
        }
      }
      maxErr = Math.max(maxErr, Math.abs(p[r.axis] - r.layout)); // snapped: pinned exactly at layout
    }
  }
  return { maxErr, frames };
}

const paintedH = (el: FakeEl): number => el.getBoundingClientRect().height;

// --- fake ResizeObserver / MutationObserver -------------------------------------
// The passive driver reads these off globalThis at observe() time, so installing
// stubs here (before the flip import) lets the clock suite drive the passive path
// with zero DOM. Faithful semantics that MATTER for the echo rule: a real
// ResizeObserver fires ONLY for targets whose border-box actually changed since
// the last delivery — deliverRO() reproduces that (per-observer last-size cache),
// so our writer's own height writes surface as height-only ECHO fires and an
// unchanged child never spuriously fires. Delivery is manual (deliverRO/deliverMO)
// to stay lockstep with the fake clock.
interface ROEntry {
  target: FakeEl;
  borderBoxSize: { inlineSize: number; blockSize: number }[];
  contentRect: { width: number; height: number };
}
class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  cb: (entries: ROEntry[]) => void;
  targets = new Set<FakeEl>();
  last = new Map<FakeEl, string>();
  constructor(cb: (entries: ROEntry[]) => void) {
    this.cb = cb;
    FakeResizeObserver.all.push(this);
  }
  observe(t: FakeEl): void {
    this.targets.add(t);
  }
  unobserve(t: FakeEl): void {
    this.targets.delete(t);
    this.last.delete(t);
  }
  // Real RO.disconnect() unobserves everything but leaves the observer reusable
  // (syncChildObservation disconnects then re-observes). So it just clears state
  // — an observer with no targets simply never fires again until re-observed.
  disconnect(): void {
    this.targets.clear();
    this.last.clear();
  }
}
class FakeMutationObserver {
  static all: FakeMutationObserver[] = [];
  cb: () => void;
  live = false;
  opts: { childList?: boolean; subtree?: boolean; characterData?: boolean; attributes?: boolean; attributeFilter?: string[] } = {};
  constructor(cb: () => void) {
    this.cb = cb;
    FakeMutationObserver.all.push(this);
  }
  observe(_target?: unknown, opts: FakeMutationObserver["opts"] = {}): void {
    this.live = true;
    this.opts = opts;
  }
  disconnect(): void {
    this.live = false;
  }
}
(globalThis as any).ResizeObserver = FakeResizeObserver;
(globalThis as any).MutationObserver = FakeMutationObserver;

// Deliver a ResizeObserver batch: fire each live observer with ONLY the targets
// whose border-box changed since its last delivery (real RO semantics). Returns
// the number of observers that fired (0 ⇒ nothing changed ⇒ genuine no-op).
function deliverRO(): number {
  let fired = 0;
  for (const obs of FakeResizeObserver.all) {
    if (obs.targets.size === 0) continue;
    const entries: ROEntry[] = [];
    for (const t of obs.targets) {
      const r = t.getBoundingClientRect();
      const key = `${r.width}x${r.height}`;
      if (obs.last.get(t) !== key) {
        obs.last.set(t, key);
        entries.push({
          target: t,
          borderBoxSize: [{ inlineSize: r.width, blockSize: r.height }],
          contentRect: { width: r.width, height: r.height },
        });
      }
    }
    if (entries.length) {
      fired++;
      obs.cb(entries);
    }
  }
  return fired;
}
function deliverMO(): void {
  for (const obs of FakeMutationObserver.all) if (obs.live) obs.cb();
}
// A class ATTRIBUTE mutation fires ONLY observers that asked to watch attributes
// — the DOM contract the masked-margin/self-box fix relies on. Before the fix the
// MO is registered without `attributes`, so this fires nothing (the masked change
// is invisible → pop); after, it reaches the driver. (The real MO filters on
// `class` only; this fake models the attribute-watch bit, which that filter sets.)
function deliverMOAttr(): number {
  let fired = 0;
  for (const obs of FakeMutationObserver.all) {
    if (obs.live && obs.opts.attributes) {
      fired++;
      obs.cb();
    }
  }
  return fired;
}
function resetObservers(): void {
  FakeResizeObserver.all.length = 0;
  FakeMutationObserver.all.length = 0;
}

// import AFTER the rAF shim + observer stubs are installed
const { bindFlip, makeFlipUnit } = await import("../src/spring/flip.ts");

const PARAMS: Phys = { stiffness: 170, damping: 20, mass: 1 };
const TOL = 0.011; // style writes round px to 2 decimals

// Sample painted HEIGHT frame-by-frame against finalH + evalAt (the writer paints
// box.h + dh, box.h = finalH after the rebase). Same anchor + snap convention as
// traceError. An optional hook runs AFTER each frame (before sampling) so a pin
// can interleave deliverRO() and prove the echo storm never perturbs the curve.
async function traceHeight(
  el: FakeEl,
  fps: number,
  finalH: number,
  sd: ReturnType<typeof seed>,
  hook?: () => void | Promise<void>,
  limitMs = 6000
): Promise<{ maxErr: number; frames: number }> {
  let maxErr = 0;
  let frames = 0;
  let t0: number | null = null;
  const start = CLOCK;
  let snapped = false;
  while (pending && CLOCK - start < limitMs) {
    await pumpFrames(1, fps);
    if (hook) {
      await hook();
      await Promise.resolve(); // let any (mis)scheduled redirect microtask flush
    }
    if (!pending) break;
    if (t0 === null) t0 = CLOCK;
    frames++;
    const t = (CLOCK - t0) / 1000;
    const h = paintedH(el);
    if (!snapped) {
      const a = evalAt(sd, t);
      if (Math.abs(a.x) < REST_DIST && Math.abs(a.v) < REST_VEL) snapped = true;
      else {
        maxErr = Math.max(maxErr, Math.abs(h - (finalH + a.x)));
        continue;
      }
    }
    maxErr = Math.max(maxErr, Math.abs(h - finalH));
  }
  return { maxErr, frames };
}

// === 1) same-task invert + closed-form faithfulness (60fps) =====================
{
  resetClock();
  const el = makeEl(100, 50);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  const before = painted(el);
  const done = f.animate(() => {
    el._layout = { x: 400, y: 250 };
  });
  // SAME TASK, zero frames pumped: the inverted transform is already painted.
  const p0 = painted(el);
  assert(
    Math.abs(p0.x - before.x) < TOL && Math.abs(p0.y - before.y) < TOL,
    "1. invert is written in the SAME task as the mutation (no flash frame)",
    `painted (${p0.x.toFixed(2)}, ${p0.y.toFixed(2)}) vs before (${before.x}, ${before.y})`
  );
  assert(f.running === true, "1. controller reports running mid-flight");

  const tr1 = await traceError(el, 60, [
    { axis: "x", layout: 400, seed: seed({ ...PARAMS, from: -300, target: 0, velocity: 0 }) },
    { axis: "y", layout: 250, seed: seed({ ...PARAMS, from: -200, target: 0, velocity: 0 }) },
  ]);
  assert(
    tr1.maxErr < TOL && tr1.frames >= 10,
    "1. painted trajectory == closed-form evalAt (60fps, both axes)",
    `max err ${tr1.maxErr.toFixed(4)}px over ${tr1.frames} frames`
  );

  await pumpUntilAsleep(CLOCK + 6000, 60);
  const pEnd = painted(el);
  assert(pEnd.x === 400 && pEnd.y === 250, "1. settles EXACTLY at the new layout (identity)", `(${pEnd.x}, ${pEnd.y})`);
  assert(el.style.transform === "", '1. transform cleared to "" at identity (pristine styling back)', JSON.stringify(el.style.transform));
  assert(pending === null, "1. ticker asleep after settle (sleep test, single element)");
  let resolved = false;
  done.then(() => (resolved = true));
  await micro();
  assert(resolved, "1. animate() promise resolved on rest");
  assert(f.running === false, "1. controller reports not running at rest");
}

// === 2) frame-rate independence through the flip pipeline =======================
{
  const run = async (fps: number): Promise<{ maxErr: number; frames: number; landed: number }> => {
    resetClock();
    const el = makeEl(0, 0);
    const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
    void f.animate(() => {
      el._layout = { x: 300, y: 0 };
    });
    const tr = await traceError(el, fps, [
      { axis: "x", layout: 300, seed: seed({ ...PARAMS, from: -300, target: 0, velocity: 0 }) },
    ]);
    await pumpUntilAsleep(CLOCK + 6000, fps);
    return { ...tr, landed: painted(el).x };
  };
  const r30 = await run(30);
  const r144 = await run(144);
  assert(
    r30.maxErr < TOL && r144.maxErr < TOL && r30.frames >= 5 && r144.frames >= 20,
    "2. 30fps and 144fps trace the SAME closed-form curve (rate-independent)",
    `30fps err ${r30.maxErr.toFixed(4)} (${r30.frames}f), 144fps err ${r144.maxErr.toFixed(4)} (${r144.frames}f)`
  );
  assert(r30.landed === 300 && r144.landed === 300, "2. both rates settle EXACTLY at the new layout", `${r30.landed}, ${r144.landed}`);
}

// === 3) redirect mid-flight: seam continuity + velocity CARRIED =================
{
  resetClock();
  const el = makeEl(0, 0);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  void f.animate(() => {
    el._layout = { x: 300, y: 0 };
  });
  await pumpFrames(9, 60); // fly partway — meaningful velocity
  const pBefore = painted(el);
  const vBefore = f.units[0].velocity().vx;
  assert(Math.abs(vBefore) > 100, "3. interrupt point has real velocity", `${vBefore.toFixed(0)}px/s`);

  void f.animate(() => {
    el._layout = { x: 80, y: 0 }; // second reflow, mid-flight
  });
  const pAfter = painted(el);
  assert(
    Math.abs(pAfter.x - pBefore.x) < TOL,
    "3. painted position CONTINUOUS at the redirect seam (same task)",
    `Δ${Math.abs(pAfter.x - pBefore.x).toFixed(4)}px`
  );

  // Post-redirect painted path must match the CARRIED closed form (from the
  // rebased position with the LIVE velocity), and be measurably distinct from
  // the velocity:0 path (Motion's behavior — what this product exists to beat).
  const from = pAfter.x - 80; // spring position = painted − layout
  const carried = seed({ ...PARAMS, from, target: 0, velocity: vBefore });
  const rest = seed({ ...PARAMS, from, target: 0, velocity: 0 });
  const trC = await traceError(el, 60, [{ axis: "x", layout: 80, seed: carried }]);
  let divergence = 0;
  for (let t = 0; t < 1; t += 1 / 60) divergence = Math.max(divergence, Math.abs(evalAt(carried, t).x - evalAt(rest, t).x));
  assert(
    trC.maxErr < TOL && trC.frames >= 10,
    "3. post-redirect path == CARRIED-velocity closed form",
    `max err ${trC.maxErr.toFixed(4)}px over ${trC.frames} frames`
  );
  assert(divergence > 5, "3. carried path measurably diverges from the velocity:0 path (the moat)", `${divergence.toFixed(1)}px`);
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(painted(el).x === 80, "3. redirected flip settles at the new layout", `${painted(el).x}`);
}

// === 4) v1 parent-relative nested seeding (no double-count) ======================
{
  resetClock();
  const parent = makeEl(0, 0, 300, 200);
  const child = makeEl(20, 10, 80, 30, parent);
  const f = bindFlip([parent, child] as unknown as HTMLElement[], { params: PARAMS });
  const childBefore = painted(child);
  void f.animate(() => {
    // One mutation: the parent moves +100x AND the child shifts +30y within it.
    parent._layout = { x: 100, y: 0 };
    child._layout = { x: 120, y: 40 }; // follows parent (+100x) + own shift (+30y)
  });
  const c0 = painted(child);
  const p0 = painted(parent);
  assert(
    Math.abs(c0.x - childBefore.x) < TOL && Math.abs(c0.y - childBefore.y) < TOL,
    "4. child painted position does NOT double-count the ancestor delta at frame 0",
    `child painted (${c0.x.toFixed(2)}, ${c0.y.toFixed(2)}) vs before (${childBefore.x}, ${childBefore.y})`
  );
  assert(Math.abs(p0.x - 0) < TOL, "4. parent inverted to its old spot too", `${p0.x.toFixed(2)}`);
  await pumpUntilAsleep(8000, 60);
  const cEnd = painted(child);
  const pEnd = painted(parent);
  assert(
    cEnd.x === 120 && cEnd.y === 40 && pEnd.x === 100 && pEnd.y === 0,
    "4. parent AND child settle exactly at their new layouts",
    `child (${cEnd.x}, ${cEnd.y}) parent (${pEnd.x}, ${pEnd.y})`
  );
  assert(pending === null, "4. ticker asleep after the nested settle (sleep test, multi-element)");
  assert(parent.style.transform === "" && child.style.transform === "", "4. both transforms cleared at identity");
}

// === 5) snap contract: sub-restDist move resolves with ZERO frames ==============
{
  resetClock();
  const el = makeEl(10, 10);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  let resolved = false;
  void f
    .animate(() => {
      el._layout = { x: 10.05, y: 10 }; // < restDist (0.1px)
    })
    .then(() => (resolved = true));
  await micro(); // microtasks only — NO pumped frames
  assert(resolved, "5. sub-restDist mutation resolves settle() without a single frame (snap-safe)");
  assert(pending === null, "5. no rAF was ever scheduled for a snap");
  let resolved2 = false;
  void f
    .animate(() => {
      /* no layout change at all */
    })
    .then(() => (resolved2 = true));
  await micro();
  assert(resolved2, "5. zero-move mutation also resolves immediately");
}

// === 6) release velocity (O10: atomic gesture-release into the new layout) ======
{
  resetClock();
  const el = makeEl(0, 0);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  void f.animate(
    () => {
      el._layout = { x: 200, y: 0 };
    },
    { release: { el: el as unknown as HTMLElement, vx: 1500, vy: 0 } }
  );
  const tr6 = await traceError(el, 60, [
    { axis: "x", layout: 200, seed: seed({ ...PARAMS, from: -200, target: 0, velocity: 1500 }) },
  ]);
  assert(
    tr6.maxErr < TOL && tr6.frames >= 10,
    "6. release velocity rides the flip seed (path == evalAt with v₀=1500)",
    `max err ${tr6.maxErr.toFixed(4)}px over ${tr6.frames} frames`
  );
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(painted(el).x === 200, "6. thrown flip settles EXACTLY at the new layout", `${painted(el).x}`);
}

// === 7) cancel(): jump to final layout, asleep, resolved =========================
{
  resetClock();
  const el = makeEl(0, 0);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  const done = f.animate(() => {
    el._layout = { x: 300, y: 120 };
  });
  await pumpFrames(6, 60);
  f.cancel();
  const p = painted(el);
  assert(p.x === 300 && p.y === 120, "7. cancel() lands painted at the final layout instantly", `(${p.x}, ${p.y})`);
  assert(el.style.transform === "", "7. cancel() clears the transform");
  let resolved = false;
  done.then(() => (resolved = true));
  await micro();
  assert(resolved, "7. pending settle() resolves on cancel");
  await pumpUntilAsleep(CLOCK + 100, 60);
  assert(pending === null, "7. ticker asleep after cancel");
}

// === 8) nested measurement recovery MID-FLIGHT (ancestorDelta ≠ 0) ===============
// The §3.6 nested-measurement hazard: a second animate() while the tracked
// ancestor is mid-flight forces measure() to subtract a LIVE nonzero ancestor
// delta. Dropping the subtraction settles the same but breaks the seam.
{
  resetClock();
  const parent = makeEl(0, 0, 300, 200);
  const child = makeEl(20, 10, 80, 30, parent);
  const f = bindFlip([parent, child] as unknown as HTMLElement[], { params: PARAMS });
  void f.animate(() => {
    parent._layout = { x: 100, y: 0 };
    child._layout = { x: 120, y: 10 }; // follows the parent exactly — child spring stays asleep
  });
  await pumpFrames(9, 60); // parent mid-flight with real velocity
  const parentDelta = f.units[0].desired().tx;
  assert(Math.abs(parentDelta) > 5, "8. ancestor has a LIVE nonzero delta at the second event", `${parentDelta.toFixed(1)}px`);
  const cBefore = painted(child);
  void f.animate(() => {
    parent._layout = { x: 150, y: 0 };
    child._layout = { x: 170, y: 50 }; // follows (+50x) + own shift (+40y)
  });
  const cAfter = painted(child);
  assert(
    Math.abs(cAfter.x - cBefore.x) < TOL && Math.abs(cAfter.y - cBefore.y) < TOL,
    "8. child painted position continuous through a MID-FLIGHT nested redirect",
    `Δ(${Math.abs(cAfter.x - cBefore.x).toFixed(4)}, ${Math.abs(cAfter.y - cBefore.y).toFixed(4)})`
  );
  // -- teeth for measure()'s ancestor subtraction --------------------------------
  // Within ONE animate() the ancestor delta is identical at First and Last, so
  // dropping `− a.dx` cancels in the reflow difference. It does NOT cancel for
  // an out-of-band unit redirect(): the held box was captured at a DIFFERENT
  // parent delta than the redirect-time measure. Without the subtraction the
  // child's rebased delta absorbs the parent's travel since capture (~tens of
  // px here) instead of the pure layout delta (−50).
  const pdAtCapture = f.units[0].desired().tx;
  await pumpFrames(5, 60); // parent keeps flying — its delta moves ~tens of px
  const pd2 = f.units[0].desired().tx;
  assert(Math.abs(pd2 - pdAtCapture) > 10, "8. ancestor really traveled between capture and redirect (teeth)", `${Math.abs(pd2 - pdAtCapture).toFixed(1)}px`);
  const relBefore = painted(child).x - painted(parent).x;
  child._layout = { x: 220, y: 50 }; // only the child moves this time
  f.units[1].redirect();
  const seeded = f.units[1].desired().tx;
  assert(
    Math.abs(seeded - -50) < 0.02,
    "8. redirect under a MOVING ancestor rebases by the PURE layout delta (ancestor travel divided out)",
    `${seeded.toFixed(3)} vs −50`
  );
  await pumpFrames(1, 60); // first written frame after the redirect
  const relAfter = painted(child).x - painted(parent).x;
  assert(
    Math.abs(relAfter - relBefore) < 2.5,
    "8. child painted position (parent-relative) continuous through the out-of-band redirect",
    `Δ${Math.abs(relAfter - relBefore).toFixed(2)}px (bug would pop ~${Math.abs(pd2 - pdAtCapture).toFixed(0)}px)`
  );
  await pumpUntilAsleep(CLOCK + 8000, 60);
  const cEnd = painted(child);
  const pEnd = painted(parent);
  assert(
    cEnd.x === 220 && cEnd.y === 50 && pEnd.x === 150 && pEnd.y === 0,
    "8. both settle exactly after the mid-flight nested redirects",
    `child (${cEnd.x}, ${cEnd.y}) parent (${pEnd.x}, ${pEnd.y})`
  );
}

// === 9) unit.redirect() after a settled event: reflow is EVENT-scoped ============
// The review's stale-ancestorReflow finding: a nested unit's out-of-band
// redirect() must NOT re-subtract the parent's reflow delta from the PREVIOUS
// animate() event (pre-fix this popped the child by the full parent delta).
{
  resetClock();
  const parent = makeEl(0, 0, 300, 200);
  const child = makeEl(20, 10, 80, 30, parent);
  const f = bindFlip([parent, child] as unknown as HTMLElement[], { params: PARAMS });
  void f.animate(() => {
    parent._layout = { x: 100, y: 0 };
    child._layout = { x: 120, y: 10 };
  });
  await pumpUntilAsleep(8000, 60);
  const before = painted(child);
  f.units[1].redirect(); // no layout change since the event — must be a no-op
  await micro();
  const after = painted(child);
  assert(
    after.x === before.x && after.y === before.y,
    "9. redirect() with no layout change is a no-op (stale ancestor reflow NOT re-subtracted)",
    `painted (${after.x}, ${after.y}) vs (${before.x}, ${before.y})`
  );
  assert(pending === null, "9. no-op redirect never wakes the ticker");
}

// === 10) settle() resolves through a unit-level SNAP rebase =====================
// set()'s snap early-return fires onChange but no onRest; the flush-side
// re-check must resolve a pending settle() when a unit-level redirect()
// extinguishes the last alive channel (pre-fix this hung forever).
{
  resetClock();
  const el = makeEl(0, 0);
  const OVERDAMPED = { stiffness: 170, damping: 60, mass: 1 };
  const f = bindFlip(el as unknown as HTMLElement, { params: OVERDAMPED });
  let resolved = false;
  const done = f.animate(() => {
    el._layout = { x: 300, y: 0 };
  });
  void done.then(() => (resolved = true));
  // Crawl into the overdamped tail: |x| just above restDist with |v| < restVel.
  let guard = 0;
  while (f.units[0].desired().tx <= -0.6 && guard++ < 5000) await pumpFrames(1, 60);
  const tail = f.units[0].desired().tx;
  const vTail = f.units[0].velocity().vx;
  assert(
    tail < -0.1 && tail > -0.6 && Math.abs(vTail) < 2,
    "10. reached the snap window: alive spring, sub-restVel velocity (test has teeth)",
    `tx ${tail.toFixed(3)}px, v ${vTail.toFixed(2)}px/s`
  );
  // Aim the redirect so the rebased seed lands within restDist → snap path.
  el._layout = { x: 300 + tail - 0.05, y: 0 };
  f.units[0].redirect();
  await micro(6); // microtasks only — the flush and its settle re-check
  assert(resolved, "10. pending settle() resolves through the unit-level snap rebase (no frames pumped)");
  const p = painted(el);
  assert(Math.abs(p.x - (300 + tail - 0.05)) < 1e-9, "10. snap pinned painted exactly at the redirected layout", `${p.x}`);
  // Drain the frame the ticker had ALREADY scheduled before the snap — in a real
  // page that callback always fires. Dropping it would strand the shared
  // ticker's rafId and silently kill every later wake() (cross-test poison).
  await pumpUntilAsleep(CLOCK + 200, 60);
  assert(pending === null, "10. ticker asleep after the snap rebase");
}

// === 11) reentrant animate() inside mutate() is fenced ==========================
// Re-entry would clobber every unit's L0 and silently drop the outer event's
// inversion — the fence throws, the outer promise rejects, and the partial
// mutation still animates (no un-inverted pop).
{
  resetClock();
  const el = makeEl(0, 0);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  const before = painted(el);
  let rejected: unknown = null;
  const p = f.animate(() => {
    el._layout = { x: 200, y: 0 };
    f.animate(() => {
      el._layout = { x: 999, y: 0 }; // must never run
    });
  });
  p.catch((e) => (rejected = e));
  const p0 = painted(el);
  assert(
    Math.abs(p0.x - before.x) < TOL,
    "11. outer mutation still inverted in the same task despite the inner throw",
    `painted ${p0.x.toFixed(2)} vs before ${before.x}`
  );
  await micro();
  assert(
    rejected instanceof Error && /re-entered/.test(rejected.message),
    "11. outer animate() promise rejects with the reentrancy fence error",
    String(rejected)
  );
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(painted(el).x === 200, "11. the outer (partial) mutation animates to ITS layout — inner never ran", `${painted(el).x}`);
}

// === 12) mutate() throw: rejects the promise, still animates the partial work ===
{
  resetClock();
  const el = makeEl(0, 0);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  const before = painted(el);
  let rejected: unknown = null;
  const p = f.animate(() => {
    el._layout = { x: 150, y: 0 };
    throw new Error("boom");
  });
  p.catch((e) => (rejected = e));
  const p0 = painted(el);
  assert(Math.abs(p0.x - before.x) < TOL, "12. partial mutation is inverted (no un-inverted pop on throw)", `${p0.x.toFixed(2)}`);
  await micro();
  assert(rejected instanceof Error && (rejected as Error).message === "boom", "12. animate() promise rejects with the mutate() error");
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(painted(el).x === 150, "12. the partial mutation still animates to rest", `${painted(el).x}`);
}

// === 13) duplicate elements are deduped =========================================
{
  resetClock();
  const el = makeEl(0, 0);
  const f = bindFlip([el, el] as unknown as HTMLElement[], { params: PARAMS });
  assert(f.units.length === 1, "13. bindFlip([el, el]) dedupes to ONE unit (no ghost in the tree)", `${f.units.length}`);
  void f.animate(() => {
    el._layout = { x: 90, y: 0 };
  });
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(painted(el).x === 90 && el.style.transform === "", "13. deduped binding animates and settles cleanly");
  f.dispose();
}

// === 14) double-binding one element throws; rebinding after dispose works =======
{
  resetClock();
  const el = makeEl(0, 0);
  const f1 = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  let threw: unknown = null;
  try {
    bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  } catch (e) {
    threw = e;
  }
  assert(threw instanceof Error && /already bound/.test(threw.message), "14. binding an already-bound element throws loudly", String(threw));
  f1.dispose();
  const f2 = bindFlip(el as unknown as HTMLElement, { params: PARAMS }); // must not throw
  assert(f2.units.length === 1, "14. dispose() releases the claim — rebinding works");
  f2.dispose();
}

// === 15) bind mutates styles; dispose hands back PRISTINE styling ================
{
  resetClock();
  const el = makeEl(0, 0);
  el.style.transitionProperty = "opacity 0.3s";
  el.style.willChange = "opacity";
  el.style.transformOrigin = "center";
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  assert(
    el.style.transitionProperty === "none" && el.style.willChange === "transform" && el.style.transformOrigin === "0 0",
    "15. bind claims transition/will-change/origin (the §3.1 guarantees)",
    `${el.style.transitionProperty} | ${el.style.willChange} | ${el.style.transformOrigin}`
  );
  f.dispose();
  assert(
    el.style.transitionProperty === "opacity 0.3s" && el.style.willChange === "opacity" && el.style.transformOrigin === "center",
    "15. dispose restores the prior inline styles exactly",
    `${el.style.transitionProperty} | ${el.style.willChange} | ${el.style.transformOrigin}`
  );
}

// === 16) unit-level dispose detaches from the controller =========================
{
  resetClock();
  const a = makeEl(0, 0);
  const b = makeEl(500, 0);
  const f = bindFlip([a, b] as unknown as HTMLElement[], { params: PARAMS });
  f.units[1].dispose(); // release b only
  const done = f.animate(() => {
    a._layout = { x: 100, y: 0 };
    b._layout = { x: 600, y: 0 };
  });
  const a0 = painted(a);
  const b0 = painted(b);
  assert(Math.abs(a0.x - 0) < TOL, "16. live unit still inverted after a sibling's unit-level dispose", `${a0.x.toFixed(2)}`);
  assert(b0.x === 600 && b.style.transform === "", "16. disposed unit is untouched (no capture, no seed, no write)", `${b0.x}`);
  let resolved = false;
  void done.then(() => (resolved = true));
  await pumpUntilAsleep(CLOCK + 6000, 60);
  await micro();
  assert(painted(a).x === 100 && resolved, "16. remaining unit settles and the promise resolves", `${painted(a).x}`);
}

// === 17) standalone makeFlipUnit conformance (§3.6 FlipUnit contract) ============
// No controller: the caller drives writes off onFrame + desired() — the doc's
// standalone/flat contract for the represent stage.
{
  resetClock();
  const el = makeEl(40, 0);
  let unit!: ReturnType<typeof makeFlipUnit>;
  const writer = (): void => {
    const t = unit.desired();
    el.style.transform = t.tx === 0 && t.ty === 0 ? "" : `translate(${t.tx.toFixed(2)}px, ${t.ty.toFixed(2)}px)`;
  };
  unit = makeFlipUnit(el as unknown as HTMLElement, { params: PARAMS, onFrame: writer });
  unit.first();
  el._layout = { x: 240, y: 0 };
  unit.last();
  writer(); // standalone contract: the caller flushes same-task
  const p0 = painted(el);
  assert(Math.abs(p0.x - 40) < TOL, "17. standalone first/last inverts in the same task", `${p0.x.toFixed(2)}`);
  assert(Math.abs(unit.desired().tx - -200) < 1e-9, "17. desired() holds the exact rebased delta", `${unit.desired().tx}`);
  const tr17 = await traceError(el, 60, [
    { axis: "x", layout: 240, seed: seed({ ...PARAMS, from: -200, target: 0, velocity: 0 }) },
  ]);
  assert(
    tr17.maxErr < TOL && tr17.frames >= 10,
    "17. standalone unit's painted trajectory == closed-form evalAt",
    `max err ${tr17.maxErr.toFixed(4)}px over ${tr17.frames} frames`
  );
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(painted(el).x === 240 && el.style.transform === "", "17. standalone unit settles at the new layout, transform cleared");
  unit.dispose();
}

// === 18) imperative HEIGHT channel: closed-form trajectory + clip lifecycle =====
// The clip (box-sizing:border-box + overflow:hidden) is claimed ONLY while the
// override is live and released at rest — an idle spring-layout-height element
// must not clip its own dropdowns/tooltips/focus rings (survivor S3). Prior
// non-default values prove the claim AND the restore, not just clearing to "".
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0, 100, 100); // natural height 100
  el.style.boxSizing = "content-box"; // prior inline values → prove claim + restore
  el.style.overflow = "visible";
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  assert(
    el.style.boxSizing === "content-box" && el.style.overflow === "visible",
    "18. height bind does NOT claim the clip at bind (no idle clipping)",
    `${el.style.boxSizing} | ${el.style.overflow}`
  );
  const before = paintedH(el);
  void f.animate(() => {
    el._h = 160; // content grows 100 → 160
  });
  assert(
    el.style.boxSizing === "border-box" && el.style.overflow === "hidden",
    "18. override going live claims box-sizing:border-box + overflow:hidden (clip while squashing)",
    `${el.style.boxSizing} | ${el.style.overflow}`
  );
  const h0 = paintedH(el);
  assert(Math.abs(h0 - before) < TOL, "18. height inverted in the SAME task as the mutation (no flash)", `${h0.toFixed(2)} vs ${before}`);
  const tr = await traceHeight(el, 60, 160, seed({ ...PARAMS, from: -60, target: 0, velocity: 0 }));
  assert(tr.maxErr < TOL && tr.frames >= 10, "18. painted height traces the closed form (dh −60→0)", `max err ${tr.maxErr.toFixed(4)}px over ${tr.frames} frames`);
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(paintedH(el) === 160, "18. settles at the natural height exactly", `${paintedH(el)}`);
  assert(el.style.height === "", "18. height override cleared at rest (natural flow resumes)", JSON.stringify(el.style.height));
  assert(
    el.style.boxSizing === "content-box" && el.style.overflow === "visible",
    "18. clip RELEASED at rest — box-sizing/overflow restored (idle element does not clip)",
    `${el.style.boxSizing} | ${el.style.overflow}`
  );
  assert(pending === null, "18. ticker asleep after the height settle");
  f.dispose();
  assert(el.style.boxSizing === "content-box" && el.style.overflow === "visible", "18. dispose leaves the restored prior styling intact", `${el.style.boxSizing} | ${el.style.overflow}`);
}

// === 19) passive first observation: cached First, NO pop (§3.4.1) ================
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0, 100, 100);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  f.observe();
  const firedInit = deliverRO(); // real RO fires once on observe with the initial size
  await micro();
  assert(
    firedInit === 1 && paintedH(el) === 100 && pending === null && el.style.height === "",
    "19. initial RO delivery is a no-op (border-box matches cached First — nothing to invert)",
    `fired ${firedInit}, painted ${paintedH(el)}`
  );
  const before = paintedH(el); // 100
  el._h = 150; // content grows — observer fires AFTER the change
  deliverRO();
  await micro(); // the driver's redirect + same-task flush
  const h0 = paintedH(el);
  assert(Math.abs(h0 - before) < TOL, "19. passive first observation: NO pop (inverted same-task from the cached First)", `${h0.toFixed(2)} vs ${before}`);
  const tr = await traceHeight(el, 60, 150, seed({ ...PARAMS, from: -50, target: 0, velocity: 0 }));
  assert(tr.maxErr < TOL && tr.frames >= 10, "19. passive height traces the closed form (dh −50→0)", `max err ${tr.maxErr.toFixed(4)}px over ${tr.frames} frames`);
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(paintedH(el) === 150 && el.style.height === "", "19. passive height settles at the new natural height, override cleared", `${paintedH(el)}`);
  f.dispose();
}

// === 20) passive MID-FLIGHT second resize: the settle-gated-cache killer ==========
// A second grow arriving before rest, through the MASKED-content path (child-RO
// then the childList MutationObserver). A settle-gated First would still be the
// ORIGINAL rect and pop by the first delta; the continuously-refreshed box does not.
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0, 100, 100);
  const child = makeEl(0, 0, 100, 100, el); // content child (drives child-RO)
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  f.observe();
  // Growth 1 — start the flight (override not yet live: el-RO catches it).
  el._h = 200;
  child._h = 200;
  deliverRO();
  await micro();
  await pumpFrames(6, 60); // fly partway — override now live, real velocity
  const vBefore = f.units[0].velocity().vh;
  const hBefore = paintedH(el);
  assert(Math.abs(vBefore) > 50, "20. mid-flight point has real height velocity", `${vBefore.toFixed(0)}px/s`);

  // Growth 2 — MASKED (override live ⇒ el-RO can't see _h move). child-RO catches it.
  el._h = 300;
  child._h = 300;
  const fired = deliverRO();
  await micro();
  const hAfter = paintedH(el);
  assert(fired >= 1, "20. child-RO fires on the masked content growth (el-RO stays silent)", `fired ${fired}`);
  assert(Math.abs(hAfter - hBefore) < TOL, "20. mid-flight second resize is seam-continuous (NO pop)", `Δ${Math.abs(hAfter - hBefore).toFixed(4)}px`);

  // velocity CARRIED through the resize (distinct from Motion's velocity:0 restart)
  const dhNow = paintedH(el) - f.units[0].layoutBox().h;
  const vNow = f.units[0].velocity().vh;
  const carried = seed({ ...PARAMS, from: dhNow, target: 0, velocity: vNow });
  const rest = seed({ ...PARAMS, from: dhNow, target: 0, velocity: 0 });
  let divergence = 0;
  for (let t = 0; t < 1; t += 1 / 60) divergence = Math.max(divergence, Math.abs(evalAt(carried, t).x - evalAt(rest, t).x));
  const trC = await traceHeight(el, 60, 300, carried);
  assert(trC.maxErr < TOL && trC.frames >= 10, "20. post-redirect height path == CARRIED-velocity closed form", `max err ${trC.maxErr.toFixed(4)}px over ${trC.frames} frames`);
  assert(divergence > 3, "20. carried height path diverges from the velocity:0 path (momentum through resize)", `${divergence.toFixed(1)}px`);
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(paintedH(el) === 300 && el.style.height === "", "20. resize sequence settles at the final natural height", `${paintedH(el)}`);
  f.dispose();
}

// === 20b) childList MutationObserver path: masked STRUCTURAL growth ===============
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0, 100, 100);
  makeEl(0, 0, 100, 100, el); // initial child
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  f.observe();
  el._h = 180; // start a flight
  deliverRO();
  await micro();
  await pumpFrames(4, 60); // override live, mid-flight
  const hBefore = paintedH(el);
  makeEl(0, 0, 100, 60, el); // APPEND a child (a childList mutation) — masked by the override
  el._h = 240; // natural height grows with it
  deliverMO();
  await micro();
  const hAfter = paintedH(el);
  assert(Math.abs(hAfter - hBefore) < TOL, "20b. childList MutationObserver path: masked structural growth is seam-continuous", `Δ${Math.abs(hAfter - hBefore).toFixed(4)}px`);
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(paintedH(el) === 240 && el.style.height === "", "20b. settles at the final natural height after the structural growth", `${paintedH(el)}`);
  f.dispose();
}

// === 21) echo rule: our own height writes never feed back =========================
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0, 100, 100);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  f.observe();
  el._h = 180;
  deliverRO();
  await micro();
  // Fly the WHOLE arc while delivering RO every frame. Each frame our writer moves
  // the border-box height → el-RO fires a height-only entry → must be classified as
  // our own echo and skipped. A perturbed curve (or runaway feedback) fails here.
  const tr = await traceHeight(el, 60, 180, seed({ ...PARAMS, from: -80, target: 0, velocity: 0 }), () => {
    deliverRO();
  });
  assert(tr.maxErr < TOL && tr.frames >= 10, "21. echo storm (RO delivered every frame) does NOT perturb the trajectory", `max err ${tr.maxErr.toFixed(4)}px over ${tr.frames} frames`);
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(paintedH(el) === 180, "21. echo-stormed flight still settles exactly", `${paintedH(el)}`);

  // A WIDTH change under a live override is never our doing → a REAL redirect.
  el._h = 240;
  deliverRO();
  await micro();
  await pumpFrames(4, 60); // override live, mid-flight
  const hb = paintedH(el);
  el._w = 130; // width moves — the height writer never does this
  const fired = deliverRO();
  await micro();
  assert(fired >= 1, "21. a width change under a live override fires the observer");
  assert(f.units[0].layoutBox().w === 130, "21. width change is treated as REAL (redirected — box width updated)", `${f.units[0].layoutBox().w}`);
  assert(Math.abs(paintedH(el) - hb) < 1.0, "21. the width-change redirect keeps height continuous", `Δ${Math.abs(paintedH(el) - hb).toFixed(3)}px`);
  await pumpUntilAsleep(CLOCK + 6000, 60);
  f.dispose();
}

// === 22) reduced-motion passive: jump to the new height, no arc (§3.5) ============
{
  resetClock();
  resetObservers();
  (globalThis as any).window = { matchMedia: (q: string) => ({ matches: /reduce/.test(q) }) };
  const el = makeEl(0, 0, 100, 100);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  f.observe();
  el._h = 170;
  deliverRO();
  await micro();
  assert(paintedH(el) === 170, "22. reduced-motion passive jumps straight to the new height (no arc)", `${paintedH(el)}`);
  assert(el.style.height === "", "22. reduced-motion leaves no override (natural flow)", JSON.stringify(el.style.height));
  assert(pending === null, "22. reduced-motion schedules no frames", `pending ${pending !== null}`);
  f.dispose();
  delete (globalThis as any).window;
}

// === 23) data-spring-flip lifecycle (imperative + passive) ========================
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS });
  assert(!el.hasAttribute("data-spring-flip"), "23. no data-spring-flip at rest");
  void f.animate(() => {
    el._layout = { x: 200, y: 0 };
  });
  assert(el.hasAttribute("data-spring-flip"), "23. data-spring-flip present during the flight (imperative)");
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(!el.hasAttribute("data-spring-flip"), "23. data-spring-flip removed at settle");
  f.dispose();

  resetObservers();
  const el2 = makeEl(0, 0, 100, 100);
  const g = bindFlip(el2 as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  g.observe();
  el2._h = 150;
  deliverRO();
  await micro();
  assert(el2.hasAttribute("data-spring-flip"), "23. data-spring-flip present during a passive flight");
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(!el2.hasAttribute("data-spring-flip"), "23. data-spring-flip removed after the passive settle");
  g.dispose();
}

// === 24) disconnect halts observation; observe idempotent; dispose restores =======
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0, 100, 100);
  el.style.boxSizing = "content-box"; // prior inline values to prove restore
  el.style.overflow = "visible";
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  assert(el.style.boxSizing === "content-box" && el.style.overflow === "visible", "24. height bind leaves the clip unclaimed (override-scoped, not bind-scoped)");
  f.observe();
  const roCount = FakeResizeObserver.all.length;
  f.observe(); // idempotent
  assert(FakeResizeObserver.all.length === roCount, "24. observe() is idempotent (no duplicate observers)", `${FakeResizeObserver.all.length} vs ${roCount}`);
  f.disconnect();
  el._h = 200;
  const fired = deliverRO();
  await micro();
  assert(
    fired === 0 && paintedH(el) === 200 && pending === null,
    "24. disconnect() halts observation (a later grow fires nothing, no animation)",
    `fired ${fired}, painted ${paintedH(el)}`
  );
  f.dispose();
  assert(
    el.style.boxSizing === "content-box" && el.style.overflow === "visible" && el.style.height === "",
    "24. dispose restores box-sizing/overflow/height exactly",
    `${el.style.boxSizing} | ${el.style.overflow} | ${JSON.stringify(el.style.height)}`
  );
}

// === 25) masked ATTRIBUTE-driven height change: caught via the MO attr channel ===
// Survivor S1/S2: a CLASS toggle that grows the element's OWN natural height
// (padding/font/line-height) — or a child's MARGIN — resizes no border-box and
// mutates no node/text, so it reaches neither el-RO (echo-skipped under the live
// override) nor child-RO nor the childList/characterData MO. Only the class
// attribute channel sees it; without it the masked growth is dropped and POPS
// when the override clears at rest. (We watch `class` only, not `style` — a
// `style` watch would echo our own per-frame writer; a direct inline-style layout
// change is the documented residual, caught by the at-rest el-RO rescue instead.)
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0, 100, 100);
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  f.observe();
  el._h = 180; // start a flight (override not yet live: el-RO catches it)
  deliverRO();
  await micro();
  await pumpFrames(4, 60); // override live, mid-flight
  const hBefore = paintedH(el);
  // Masked self-box growth via a class toggle: natural height jumps, but the
  // border-box is masked by the override, there is no child, and no node/text
  // mutation — a class ATTRIBUTE mutation is the only signal.
  el._h = 260;
  const firedAttr = deliverMOAttr();
  await micro();
  const hAfter = paintedH(el);
  assert(firedAttr === 1, "25. the MutationObserver watches the class attribute (attribute mutation reaches the driver)", `fired ${firedAttr}`);
  assert(Math.abs(hAfter - hBefore) < TOL, "25. masked attribute-driven height change is seam-continuous (NO pop at rest)", `Δ${Math.abs(hAfter - hBefore).toFixed(4)}px`);
  await pumpUntilAsleep(CLOCK + 6000, 60);
  assert(paintedH(el) === 260 && el.style.height === "", "25. settles at the new natural height after the masked attribute change", `${paintedH(el)}`);
  f.dispose();
}

// === 26) no-op subtree mutation does NOT force a spurious child-RO fire ===========
// Survivor S4: syncChildObservation diffs the child set instead of disconnect +
// re-observe-all, so a mutation that changes no child's border-box (and adds/
// removes nothing) preserves the RO last-size cache → the next RO delivery reports
// no change. A blanket disconnect would wipe the cache and refire every child.
{
  resetClock();
  resetObservers();
  const el = makeEl(0, 0, 100, 100);
  makeEl(0, 0, 100, 100, el); // one child
  const f = bindFlip(el as unknown as HTMLElement, { params: PARAMS, axes: "height" });
  f.observe();
  deliverRO(); // seed the RO last-size caches (el + child)
  await micro();
  assert(pending === null, "26. at rest after the initial observation");
  // A subtree mutation that leaves every child's border-box unchanged and adds/
  // removes nothing (e.g. a text/attribute edit). It redirects 0-delta (fine) —
  // the defect is a SPURIOUS child-RO fire on the NEXT delivery.
  deliverMO();
  await micro();
  const spurious = deliverRO();
  await micro();
  assert(spurious === 0, "26. no-op mutation leaves the child-RO size cache intact (no spurious fire)", `fired ${spurious}`);
  assert(pending === null, "26. no spurious redirect woke the ticker");
  f.dispose();
}

// === 27) reduced-motion imperative animate clears event-scoped reflow ============
// Survivor S5: the reduced-motion branch must _clearReflow() like the non-reduced
// seed sweep and the passive branch — else a moved unit's stale rawReflow is read
// by a later out-of-band child redirect() via ancestorReflow (a cross-unit phantom
// seed → pop). Pin 9 covers the view-level pop for the non-reduced path; this pins
// the same event-scoped invariant on the reduced branch.
{
  resetClock();
  resetObservers();
  (globalThis as any).window = { matchMedia: (q: string) => ({ matches: /reduce/.test(q) }) };
  const parent = makeEl(0, 0, 300, 200);
  const child = makeEl(20, 10, 80, 30, parent);
  const f = bindFlip([parent, child] as unknown as HTMLElement[], { params: PARAMS });
  await f.animate(() => {
    parent._layout = { x: 100, y: 0 }; // parent moves → nonzero reflow captured
    child._layout = { x: 120, y: 10 };
  });
  assert(painted(parent).x === 100 && painted(child).x === 120, "27. reduced-motion jumps to the new layout (no arc)", `parent ${painted(parent).x}, child ${painted(child).x}`);
  const pr = (f.units[0] as unknown as { _rawReflow: { dx: number; dy: number } })._rawReflow;
  const cr = (f.units[1] as unknown as { _rawReflow: { dx: number; dy: number } })._rawReflow;
  assert(
    pr.dx === 0 && pr.dy === 0 && cr.dx === 0 && cr.dy === 0,
    "27. event-scoped reflow cleared after the reduced-motion land (no stale cross-unit seed)",
    `parent (${pr.dx}, ${pr.dy}) child (${cr.dx}, ${cr.dy})`
  );
  f.dispose();
  delete (globalThis as any).window;
}

// === 28) axes:"size" warns exactly once per bind (not doubled) ===================
// Survivor S6: bindFlip is the single author-facing entry and warns once; the
// makeFlipUnit warning was removed so an N-element bind no longer emits 2N.
{
  resetClock();
  resetObservers();
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(String(args[0]));
  };
  const el = makeEl(0, 0);
  const f = bindFlip(el as unknown as HTMLElement, { axes: "size", params: PARAMS });
  console.warn = origWarn;
  assert(warnings.length === 1, "28. axes:'size' warns exactly ONCE per element (not doubled by makeFlipUnit)", `${warnings.length} warnings`);
  assert(/size/.test(warnings[0] ?? ""), "28. the size warning names the Phase-6 deferral", warnings[0]);
  f.dispose();
}

console.log(`\n${failed ? "✗ verify-flip-clock FAILED" : "✓ verify-flip-clock passed"}`);
process.exit(failed ? 1 : 0);
