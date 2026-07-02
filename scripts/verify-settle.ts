// Settle/rest lifecycle pins for the runtime springs — the "can never silently
// hang" test. Two subjects:
//
//   A) src/spring/spring-core.ts  makeSpring — the shared-ticker analytic spring
//   B) src/spring/runtime.ts      springs    — the minimal per-element integrator
//
// Pinned behaviors:
//   1. onRest fires exactly ONCE per settle (and once more per subsequent journey).
//   2. set() with target ≈ current value and ~0 velocity takes the restDist snap
//      path: paints once, schedules NO rAF, and (documented contract —
//      docs/layout-animation-design.md §3.4) does NOT fire onRest. Awaitables must
//      use a settle() helper, never a bare onRest.
//   3. A mid-flight redirect settles exactly once, at the NEW target, and the
//      post-redirect painted arc is the closed form seeded from the live (x, v)
//      — i.e. velocity survived the redirect with no positional seam.
//   4. The sleep test: after settle, the instrumented rAF stub holds ZERO pending
//      callbacks and no timers were ever scheduled — an idle page costs nothing.
//
// Follows verify-spring-core.ts: fake rAF + manual clock, drive the real modules
// headlessly, assert on PAINTED values (onChange emissions / style.transform).
//
// Run: node scripts/verify-settle.ts

import { seed, evalAt } from "../src/spring/solver.ts";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};
const bugs: string[] = [];
// Non-fatal pin for a confirmed defect in src/ (characterize, don't fix).
const knownBug = (cond: boolean, msg: string, detail = ""): void => {
  if (cond) console.log(`PASS  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  else {
    console.log(`KNOWN-BUG  ${msg}${detail ? "  (" + detail + ")" : ""}`);
    bugs.push(`${msg}${detail ? " — " + detail : ""}`);
  }
};

// --- instrumented fake rAF + clock -------------------------------------------
// A Map (not a single slot) because runtime.ts schedules one rAF per element
// while spring-core has one shared ticker. pendingRafs.size IS the sleep test.
let CLOCK = 0; // ms
let nextRafId = 1;
const pendingRafs = new Map<number, FrameRequestCallback>();
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback): number => {
  const id = nextRafId++;
  pendingRafs.set(id, cb);
  return id;
};
(globalThis as any).cancelAnimationFrame = (id: number): void => {
  pendingRafs.delete(id);
};
// runtime.ts stamps lastT/lastMoveT from performance.now(); pin it to the fake clock.
Object.defineProperty(globalThis, "performance", { value: { now: () => CLOCK }, configurable: true });
// runtime.ts reads --tw-spring-* via getComputedStyle; empty ⇒ its documented fallback params.
(globalThis as any).getComputedStyle = () => ({ getPropertyValue: (_: string) => "" });

function pumpFrames(n: number, fps = 60): void {
  const dt = 1000 / fps;
  for (let i = 0; i < n && pendingRafs.size; i++) {
    CLOCK += dt;
    const batch = [...pendingRafs.entries()];
    for (const [id] of batch) pendingRafs.delete(id);
    for (const [, cb] of batch) cb(CLOCK); // re-schedules land in the map for the next frame
  }
}
function pumpMs(ms: number, fps = 60): void {
  const limit = CLOCK + ms;
  let guard = 0;
  while (pendingRafs.size && CLOCK < limit && guard++ < 200000) pumpFrames(1, fps);
}

// import AFTER the shims are installed
const { makeSpring } = await import("../src/spring/spring-core.ts");
const { springs } = await import("../src/spring/runtime.ts");

// Count timers only during the tests themselves (not module load).
let timerCalls = 0;
const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;
(globalThis as any).setTimeout = ((...args: unknown[]) => {
  timerCalls++;
  return (realSetTimeout as unknown as (...a: unknown[]) => unknown)(...args);
}) as typeof setTimeout;
(globalThis as any).setInterval = ((...args: unknown[]) => {
  timerCalls++;
  return (realSetInterval as unknown as (...a: unknown[]) => unknown)(...args);
}) as typeof setInterval;

// ============================================================================
// A) spring-core.ts — makeSpring
// ============================================================================

// === A1: onRest fires exactly once per settle; ticker sleeps after ==========
{
  let rests = 0;
  let changes = 0;
  let lastPainted = NaN;
  let paintedAtRest = NaN;
  const sp = makeSpring({
    stiffness: 170,
    damping: 26,
    mass: 1,
    from: 0,
    onChange: (x: number) => {
      changes++;
      lastPainted = x;
    },
    onRest: () => {
      rests++;
      paintedAtRest = lastPainted; // onRest must come AFTER the final snapped paint
    },
  });
  sp.set(100);
  pumpMs(10000);
  assert(rests === 1, "A1: onRest fires exactly once for the first settle", `fired ${rests}x`);
  assert(paintedAtRest === 100 && sp.value === 100, "A1: at rest the painted value is EXACTLY the target", `painted ${paintedAtRest}`);
  assert(pendingRafs.size === 0, "A1: sleep test — zero pending rAF after settle", `${pendingRafs.size} pending`);

  const changesAtRest = changes;
  pumpMs(500); // nothing is scheduled; must be a no-op
  assert(changes === changesAtRest && rests === 1, "A1: no zombie onChange/onRest after sleep");

  sp.set(-40); // second journey: exactly one MORE rest
  pumpMs(10000);
  assert(rests === 2, "A1: a second journey settles exactly once more", `total ${rests}`);
  assert(sp.value === -40 && sp.velocity === 0, "A1: second settle snaps exactly to the new target");
  assert(pendingRafs.size === 0, "A1: ticker back asleep after second settle");
}

// === A2: shared ticker — one spring resting doesn't stall the other =========
{
  let restsFast = 0;
  let restsSlow = 0;
  const fast = makeSpring({ stiffness: 500, damping: 45, mass: 1, from: 0, onRest: () => restsFast++ });
  const slow = makeSpring({ stiffness: 60, damping: 8, mass: 1, from: 0, onRest: () => restsSlow++ });
  fast.set(100);
  slow.set(100);
  pumpMs(800); // fast (~0.35s) has settled; slow (~1.7s) is still flying
  assert(restsFast === 1 && restsSlow === 0, "A2: fast spring rests once while slow still animates", `fast ${restsFast}, slow ${restsSlow}`);
  assert(pendingRafs.size === 1, "A2: shared ticker keeps running for the still-live spring", `${pendingRafs.size} pending`);
  pumpMs(10000);
  assert(restsFast === 1 && restsSlow === 1, "A2: each spring rested exactly once", `fast ${restsFast}, slow ${restsSlow}`);
  assert(pendingRafs.size === 0, "A2: ticker sleeps only when EVERY spring has settled");
}

// === A3: mid-flight redirect — one settle, at the NEW target, velocity kept =
{
  const cfg = { stiffness: 170, damping: 14, mass: 1 };
  let rests = 0;
  let targetAtRest = NaN;
  const samples: { t: number; x: number }[] = [];
  const sp = makeSpring({
    ...cfg,
    from: 0,
    onChange: (x: number) => samples.push({ t: CLOCK, x }),
    onRest: (s) => {
      rests++;
      targetAtRest = s.target;
    },
  });
  sp.set(300);
  pumpMs(180); // partway — still moving fast
  const vI = sp.velocity;
  const xI = sp.value;
  const nBefore = samples.length;
  sp.set(80); // redirect mid-flight; velocity is implicitly preserved
  pumpMs(10000);

  assert(rests === 1, "A3: interrupted journey settles exactly ONCE (old arc never fires rest)", `fired ${rests}x`);
  assert(targetAtRest === 80 && sp.value === 80, "A3: the one rest lands on the NEW target", `target ${targetAtRest}`);
  assert(vI > 50, "A3: a real velocity was carried into the redirect", `${vI.toFixed(0)} px/s`);

  // Painted continuity: no positional jump across the redirect frame.
  const gap = Math.abs(samples[nBefore].x - samples[nBefore - 1].x);
  assert(gap < Math.abs(vI) / 60 + 0.5, "A3: painted values are continuous across the redirect", `gap ${gap.toFixed(2)}px`);

  // Velocity preservation, proven on the VIEW: the post-redirect painted arc is
  // exactly the closed form seeded from the live (x, v) at the interrupt.
  const tI = samples[nBefore].t;
  const ref = seed({ ...cfg, from: xI, target: 80, velocity: vI });
  let maxErr = 0;
  for (let i = nBefore; i < samples.length - 1; i++)
    maxErr = Math.max(maxErr, Math.abs(samples[i].x - evalAt(ref, (samples[i].t - tI) / 1000).x));
  assert(maxErr < 1e-9, "A3: post-redirect arc == closed form seeded from live (x,v) — momentum survived", `max err ${maxErr.toExponential(2)}`);
  assert(pendingRafs.size === 0, "A3: ticker asleep after the redirected settle");
}

// === A4: no-op set() at rest — the restDist snap path (spring-core.ts:170) ==
// Documented contract (docs/layout-animation-design.md §3.4): the snap path
// paints once and returns WITHOUT firing onRest and WITHOUT waking the ticker.
// Awaitables must wrap this in a settle() helper that resolves synchronously
// when already at rest — a bare `new Promise(res => onRest: res)` would hang.
{
  let rests = 0;
  let changes = 0;
  let lastPainted = NaN;
  const sp = makeSpring({ from: 50, onChange: (x: number) => { changes++; lastPainted = x; }, onRest: () => rests++ });

  sp.set(50.05); // within restDist (0.1) of current x, v = 0 → snap path
  assert(pendingRafs.size === 0, "A4: snap-path set() schedules NO rAF (stays asleep — no hang)", `${pendingRafs.size} pending`);
  assert(changes === 1 && lastPainted === 50.05 && sp.value === 50.05, "A4: snap paints exactly once, exactly at the target", `painted ${lastPainted}`);
  assert(rests === 0, "A4: snap path does NOT fire onRest (documented — settle() helpers own this case)", `fired ${rests}x`);

  sp.set(50.05); // exact no-op re-set: still synchronous, still silent
  pumpMs(500);
  assert(changes === 2 && rests === 0 && pendingRafs.size === 0, "A4: exact no-op re-set stays synchronous and scheduled nothing");
}

// === A5: jump() mid-flight — ticker drains, no rest event, paint pinned =====
{
  let rests = 0;
  let changes = 0;
  let lastPainted = NaN;
  const sp = makeSpring({ from: 0, onChange: (x: number) => { changes++; lastPainted = x; }, onRest: () => rests++ });
  sp.set(200);
  pumpMs(120);
  sp.jump(77);
  assert(lastPainted === 77 && sp.value === 77 && sp.velocity === 0, "A5: jump() paints the pinned position immediately");
  const changesAtJump = changes;
  pumpFrames(3); // the already-scheduled frame fires once over an empty live set, then nothing
  assert(pendingRafs.size === 0, "A5: ticker drains after a mid-flight jump()", `${pendingRafs.size} pending`);
  assert(changes === changesAtJump && rests === 0, "A5: jump() emits no onRest and no further paints", `rests ${rests}`);
}

// === A6: mid-flight HALT — set(current x, {velocity: 0}) while flying =======
// Same snap path as A4, but taken while the spring is ALIVE with a stale seed.
// Contract: "halt here" must sleep the spring at the halt point.
{
  let rests = 0;
  let lastPainted = NaN;
  const sp = makeSpring({
    stiffness: 170,
    damping: 26,
    mass: 1,
    from: 0,
    onChange: (x: number) => { lastPainted = x; },
    onRest: () => rests++,
  });
  sp.set(300);
  pumpMs(180); // mid-flight, moving fast toward 300
  const here = sp.value;
  sp.set(here, { velocity: 0 }); // "stop where you are" → snap early-return
  assert(sp.value === here && sp.velocity === 0 && lastPainted === here, "A6: halt snaps state+paint to the halt point synchronously");

  pumpMs(3000);
  // Regression pins (round-2 bug, FIXED): the snap early-return in set() now
  // pins like jump() — marks _dirty and sleeps the spring — so a mid-flight
  // halt can no longer leave the ticker re-evaluating the stale seed (element
  // flying on to the old target, rest condition never met, rAF looping forever).
  assert(pendingRafs.size === 0, "A6: ticker sleeps after a mid-flight halt", `pending rAF ${pendingRafs.size}`);
  assert(
    Math.abs(lastPainted - here) < 0.25,
    "A6: painted value stays at the halt point",
    `expected ~${here.toFixed(2)}, painted ${lastPainted.toFixed(2)}`,
  );
  assert(rests === 0, "A6: snap-path halt fires no onRest (documented snap contract, same as A4)", `fired ${rests}x`);

  // Cleanup so a hung ticker can't poison the runtime.ts section below.
  sp.stop();
  pumpFrames(3);
  assert(pendingRafs.size === 0, "A6: stop() + one drain frame puts the ticker to sleep (cleanup)");
}

// ============================================================================
// B) runtime.ts — springs (per-element integrator; settle == raf handle cleared)
// ============================================================================
interface FakeEl { style: Record<string, string> }
const paintedX = (el: FakeEl): number => {
  const m = /translateX\((-?[\d.]+)px\)/.exec(el.style.transform ?? "");
  return m ? parseFloat(m[1]) : NaN;
};
const asEl = (el: FakeEl): Element => el as unknown as Element;

// === B1: set() → settles, snaps the painted transform, clears its rAF =======
{
  const el: FakeEl = { style: {} };
  springs.set(asEl(el), 100);
  pumpMs(15000);
  const st = springs.state(asEl(el))!;
  assert(st.raf === 0, "B1: runtime settle clears the element's rAF handle", `raf ${st.raf}`);
  assert(el.style.transform === "translateX(100.00px)", "B1: painted transform snaps exactly to the target", `"${el.style.transform}"`);
  assert(st.x === 100 && st.vx === 0, "B1: state snaps to (target, 0)");
  assert(pendingRafs.size === 0, "B1: sleep test — zero pending rAF after runtime settle");

  // === B2: no-op re-set at rest resolves within a frame (no hang) ===========
  springs.set(asEl(el), 100); // target == x, vx == 0
  pumpFrames(5);
  assert(springs.state(asEl(el))!.raf === 0 && pendingRafs.size === 0, "B2: no-op set() at rest settles within a frame — no hang", `${pendingRafs.size} pending`);
  assert(el.style.transform === "translateX(100.00px)", "B2: painted transform undisturbed by the no-op set");
}

// === B3: mid-flight redirect preserves velocity and settles at the new target
{
  const el: FakeEl = { style: {} };
  springs.set(asEl(el), 300);
  pumpMs(180);
  const st = springs.state(asEl(el))!;
  const vBefore = st.vx;
  const xBefore = st.x;
  assert(vBefore > 200, "B3: moving fast at the moment of redirect", `${vBefore.toFixed(0)} px/s`);

  springs.set(asEl(el), 80); // no explicit velocity, never dragged → momentum must carry
  assert(springs.state(asEl(el))!.vx === vBefore, "B3: redirect preserves the live velocity exactly", `${vBefore.toFixed(0)} px/s carried`);

  // Momentum is visible on the VIEW: painted x keeps rising past the redirect
  // point before turning toward the (lower) new target.
  let maxX = -Infinity;
  const limit = CLOCK + 15000;
  while (pendingRafs.size && CLOCK < limit) {
    pumpFrames(1);
    const x = paintedX(el);
    if (!Number.isNaN(x)) maxX = Math.max(maxX, x);
  }
  assert(maxX > xBefore + 10, "B3: momentum carries the paint PAST the redirect point before turning", `peak ${maxX.toFixed(1)} vs ${xBefore.toFixed(1)} at redirect`);
  assert(el.style.transform === "translateX(80.00px)", "B3: settles painted exactly on the new target", `"${el.style.transform}"`);
  assert(springs.state(asEl(el))!.raf === 0 && pendingRafs.size === 0, "B3: rAF handle cleared and stub shows zero pending");
}

// === Sleep test, global: springs never touch timers ==========================
assert(timerCalls === 0, "GLOBAL: no setTimeout/setInterval ever scheduled by either spring module", `${timerCalls} timer calls`);

// ---- summary ----------------------------------------------------------------
if (bugs.length) {
  console.log("\nKnown bugs characterized (non-fatal, see KNOWN BUG comments):");
  for (const b of bugs) console.log("  • " + b);
}
console.log(failed ? "\n✗ settle/rest lifecycle verification FAILED" : "\n✓ settle/rest lifecycle verification passed");
process.exit(failed ? 1 : 0);
