// Phase 0 verification: bindTransform gains NON-UNIFORM SCALE (two real spring
// channels, sx/sy) and an `origin` option — backward-compatible (§3.4 / §5 Phase 0
// of docs/layout-animation-design.md).
//
// Pins, against the REAL bundled spring-core.ts in headless Chrome, asserting on
// the PAINTED transform (house rule: test the view, not the model):
//   A. `origin` option maps to transform-origin and actually changes painted
//      geometry (gBCR edges under scaleX 2 differ between "0 0" and default center).
//   B. setScaleXY(sx, sy) drives two spring channels: mid-flight values are
//      strictly between start and target (animated, not instant), non-uniform
//      targets land per-axis, underdamped params overshoot (a real spring, not a
//      ramp), and both channels sleep at rest (shared-ticker hygiene).
//   C. setScale(s) ≡ setScaleXY(s, s) — the back-compat contract that keeps
//      existing demos untouched.
//   D. Scale composes with the translate springs in one painted matrix.
//   E. Compositor handoff bakes the scale ARC into the WAAPI keyframes (values
//      change across keyframes), covers the slowest channel's settle in the
//      duration, absorbs mid-flight scale seamlessly on redirect (no painted
//      jump at the seam), and returns to rAF mode at rest with the exact target
//      painted (scale-channel snap contract).
//   F. absorb-must-re-drive: set({raf:true}) and jump() during a composited
//      scale arc resume the absorbed scale toward its target (resumeScale).
//
// Review-round pins (adversarial review of Phase 0+1, 2026-06):
//   G. Composited stop(): absorb's anim.cancel() reverts paint to the stale
//      pre-arc inline style and Spring.stop() fires no onChange — stop() must
//      render() or the element teleports (HIGH finding). Painted continuity
//      at the stop, frozen after, mode back to rAF, springs asleep.
//   H. setRotate() during a composited arc absorbs + re-bakes ONE animation
//      whose keyframes carry the rotation; settled matrix = scale∘rotate.
//   I. Reduced-motion set() during a composited arc: absorb + jump EVERY
//      channel — the absorbed scale must land at its target instantly, not
//      keep animating (the sx.jump(sx.target) stranding guard).
//   J. dispose(): inline styles restored exactly, transform LEFT IN PLACE
//      (freeze, not a teleport to layout origin), springs parked.
//
// Run: node scripts/verify-transform.ts
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

const root = fileURLToPath(new URL("..", import.meta.url));
const esbuildBin = `${root}node_modules/.bin/esbuild`;
const bundle = execFileSync(
  esbuildBin,
  [`${root}src/spring/spring-core.ts`, "--bundle", "--format=iife", "--global-name=TWSpring"],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
);
assert(bundle.includes("bindTransform"), "esbuild bundle contains bindTransform", `${bundle.length} bytes`);

// Elements are absolutely positioned at known layout spots so gBCR geometry is
// predictable; 40×40 so the default transform-origin center is 20px 20px.
const html = `<!doctype html><html><head><style>
  body { margin: 0; }
  .box { position: absolute; width: 40px; height: 40px; background: rebeccapurple; }
</style></head><body>
  <div id="origin00" class="box" style="left:100px; top:100px"></div>
  <div id="originDef" class="box" style="left:300px; top:100px"></div>
  <div id="anim" class="box" style="left:100px; top:300px"></div>
  <div id="over" class="box" style="left:300px; top:300px"></div>
  <div id="compat" class="box" style="left:500px; top:300px"></div>
  <div id="comp" class="box" style="left:100px; top:500px"></div>
  <div id="comp2" class="box" style="left:300px; top:500px"></div>
  <div id="stopEl" class="box" style="left:500px; top:500px"></div>
  <div id="rot" class="box" style="left:100px; top:600px"></div>
  <div id="rm" class="box" style="left:300px; top:600px"></div>
  <div id="disp" class="box" style="left:500px; top:600px"></div>
</body></html>`;

interface InPage {
  originComputed00: string;
  originComputedDef: string;
  geom00: { left: number; width: number };
  geomDef: { left: number; width: number };
  midFlight: { m11: number; m22: number };
  settled: { m11: number; m22: number };
  snapExact: { dx11: number; dx22: number };
  asleep: { sx: boolean; sy: boolean };
  targetsExposed: { sx: number; sy: number };
  targetsAfterRedirect: { sx: number; sy: number };
  overshootPeak: number;
  compat: { m11: number; m22: number };
  composed: { m41: number; m42: number; m11: number; m22: number };
  handoff: {
    nAnims: number;
    composited: boolean;
    scaleSpringsAsleep: boolean;
    kfScales: number[];
    durMs: number;
    settledM11: number;
    settledM22: number;
    backToRaf: boolean;
  };
  seam: { paintedBefore: number; firstKfScale: number; settledM11: number; reArmed: boolean };
  mixed: { nAnims: number; m41: number; m11: number };
  rafInterrupt: { paintedAtInterrupt: number; compositedAfter: boolean; m41: number; m11: number };
  jumpResume: { paintedAtInterrupt: number; m41: number; m11: number };
  stopPin: { before: number; after: number; later: number; composited: boolean; nAnims: number; asleep: boolean };
  rotatePin: { nAnims: number; kfHasRotate: boolean; settledM11: number; settledM12: number; backToRaf: boolean };
  disposePin: {
    claimed: { tp: string; wc: string; to: string };
    restored: { tp: string; wc: string; to: string };
    before: number;
    after: number;
    later: number;
    inlineKept: boolean;
  };
}

interface RmPage {
  midM11: number;
  instant: { m41: number; m42: number; m11: number };
  composited: boolean;
  nAnims: number;
  later: { m41: number; m11: number };
  asleep: boolean;
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
let r: InPage;
let rm: RmPage;
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
  await page.setContent(html, { waitUntil: "load" });
  await page.addScriptTag({ content: bundle });

  r = await page.evaluate(async (): Promise<InPage> => {
    const TW = (window as any).TWSpring;
    const $ = (id: string) => document.getElementById(id) as HTMLElement;
    const mat = (el: Element) => new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const raf = () => new Promise<number>((res) => requestAnimationFrame(res));
    // Wait until pred() holds, sampling once per frame. Throws on timeout so a
    // hang shows up as a loud failure, not a stuck process.
    const until = async (pred: () => boolean, ms = 6000): Promise<void> => {
      const t0 = performance.now();
      while (!pred()) {
        if (performance.now() - t0 > ms) throw new Error("until(): timeout");
        await raf();
      }
    };
    const PARAMS = { stiffness: 170, damping: 26, mass: 1 };

    // ---- A. origin option --------------------------------------------------
    const b00 = TW.bindTransform($("origin00"), { params: PARAMS, origin: "0 0" });
    const bDef = TW.bindTransform($("originDef"), { params: PARAMS });
    const originComputed00 = getComputedStyle($("origin00")).transformOrigin;
    const originComputedDef = getComputedStyle($("originDef")).transformOrigin;
    // Painted geometry: scaleX 2 about "0 0" keeps the left edge; about center it
    // extends 20px each way. Settle both, then measure gBCR.
    b00.setScaleXY(2, 1);
    bDef.setScaleXY(2, 1);
    await until(() => Math.abs(mat($("origin00")).m11 - 2) < 1e-3 && Math.abs(mat($("originDef")).m11 - 2) < 1e-3);
    const r00 = $("origin00").getBoundingClientRect();
    const rDef = $("originDef").getBoundingClientRect();
    const geom00 = { left: r00.left, width: r00.width };
    const geomDef = { left: rDef.left, width: rDef.width };

    // ---- B. scale channels are real springs ---------------------------------
    const anim = TW.bindTransform($("anim"), { params: PARAMS });
    anim.setScaleXY(2, 0.5);
    // Sample the flight: catch at least one frame strictly between start and target.
    let midFlight = { m11: 1, m22: 1 };
    for (let i = 0; i < 30; i++) {
      await raf();
      const m = mat($("anim"));
      if (m.m11 > 1.05 && m.m11 < 1.9) {
        midFlight = { m11: m.m11, m22: m.m22 };
        break;
      }
    }
    await until(() => !anim.sx._alive && !anim.sy._alive);
    const mS = mat($("anim"));
    const settled = { m11: mS.m11, m22: mS.m22 };
    // Snap contract on the scale channel: rest pins x = target exactly, and
    // compose's toFixed(4) preserves round targets bit-exactly.
    const snapExact = { dx11: Math.abs(mS.m11 - 2), dx22: Math.abs(mS.m22 - 0.5) };
    const asleep = { sx: anim.sx._alive === false, sy: anim.sy._alive === false };
    const targetsExposed = { sx: anim.sx.target, sy: anim.sy.target };

    // Underdamped scale spring must overshoot its target — a ramp/lerp cannot.
    const over = TW.bindTransform($("over"), { params: { stiffness: 170, damping: 8, mass: 1 } });
    over.setScaleXY(1.5, 1.5);
    let overshootPeak = 1;
    const t0 = performance.now();
    while ((over.sx._alive || performance.now() - t0 < 100) && performance.now() - t0 < 6000) {
      await raf();
      overshootPeak = Math.max(overshootPeak, mat($("over")).m11);
    }

    // ---- C. setScale(s) back-compat ------------------------------------------
    const compatB = TW.bindTransform($("compat"), { params: PARAMS });
    compatB.setScale(1.25);
    await until(() => !compatB.sx._alive && !compatB.sy._alive);
    const mC = mat($("compat"));
    const compat = { m11: mC.m11, m22: mC.m22 };

    // ---- D. compose with the translate springs -------------------------------
    anim.set(100, 50);
    anim.setScaleXY(1.5, 1); // redirect scale mid-composition too
    await until(() => !anim.x._alive && !anim.y._alive && !anim.sx._alive && !anim.sy._alive);
    const mD = mat($("anim"));
    const composed = { m41: mD.m41, m42: mD.m42, m11: mD.m11, m22: mD.m22 };
    // Re-read the SAME spring objects captured in section B — a live binding
    // tracks the redirect; a snapshot would still show (2, 0.5).
    const targetsAfterRedirect = { sx: anim.sx.target, sy: anim.sy.target };

    // ---- E. compositor handoff with scale channels ---------------------------
    const comp = TW.bindTransform($("comp"), { params: PARAMS, compositor: true });
    comp.setScaleXY(2, 0.75);
    const anims0 = $("comp").getAnimations();
    const kfScales = anims0[0]
      ? (anims0[0].effect as KeyframeEffect).getKeyframes().map((k: any) => {
          const m = String(k.transform).match(/scale\(([\d.eE+-]+)/);
          return m ? parseFloat(m[1]) : NaN;
        })
      : [];
    const handoffSnapshot = {
      nAnims: anims0.length,
      composited: comp.composited === true,
      scaleSpringsAsleep: comp.sx._alive === false && comp.sy._alive === false,
      kfScales,
      durMs: Number(anims0[0]?.effect?.getTiming()?.duration ?? NaN),
    };
    await until(() => !comp.composited, 8000); // onfinish returns the binder to rAF mode
    const mE = mat($("comp"));
    const handoff = {
      ...handoffSnapshot,
      settledM11: mE.m11,
      settledM22: mE.m22,
      backToRaf: comp.composited === false,
    };

    // Seam: interrupt a composited scale arc mid-flight; the re-baked animation
    // must start at the live painted scale (absorb recovered the analytic x,v).
    comp.setScaleXY(3, 3);
    const a0 = $("comp").getAnimations()[0];
    await new Promise((res) => setTimeout(res, 120)); // fly partway
    const paintedBefore = mat($("comp")).m11;
    comp.setScaleXY(1.1, 1.1); // redirect
    const a1 = $("comp").getAnimations()[0];
    const firstKf = String((a1.effect as KeyframeEffect).getKeyframes()[0].transform);
    const firstKfScale = parseFloat(firstKf.match(/scale\(([\d.eE+-]+)/)?.[1] ?? "NaN");
    await until(() => !comp.composited, 8000);
    const seam = {
      paintedBefore,
      firstKfScale,
      settledM11: mat($("comp")).m11,
      reArmed: a1 !== a0,
    };

    // Mixed: a translate set() while a scale arc is in flight absorbs and re-bakes
    // ONE animation carrying both channels to their targets.
    const comp2 = TW.bindTransform($("comp2"), { params: PARAMS, compositor: true });
    comp2.setScaleXY(1.5, 1.5);
    await new Promise((res) => setTimeout(res, 80));
    comp2.set(200, 0);
    const mixedAnims = $("comp2").getAnimations().length;
    await until(() => !comp2.composited, 8000);
    const mF = mat($("comp2"));
    const mixed = { nAnims: mixedAnims, m41: mF.m41, m11: mF.m11 };

    // Absorb-must-resume-scale: set({raf:true}) during a composited scale arc
    // absorbs the arc back onto the rAF springs. absorb() recovers (x,v) into
    // SLEEPING springs — the binding must re-drive scale or it freezes at the
    // absorbed mid-flight value forever (the resumeScale contract).
    comp2.setScaleXY(2.5, 2.5); // composited arc from 1.5
    await new Promise((res) => setTimeout(res, 80));
    const paintedAtRafInterrupt = mat($("comp2")).m11; // strictly mid-flight
    comp2.set(50, 0, { raf: true });
    const compositedAfter = comp2.composited === true;
    await until(() => !comp2.x._alive && !comp2.sx._alive && !comp2.sy._alive);
    const mRi = mat($("comp2"));
    const rafInterrupt = { paintedAtInterrupt: paintedAtRafInterrupt, compositedAfter, m41: mRi.m41, m11: mRi.m11 };

    // Same contract on jump(): pins POSITION only — the absorbed scale arc must
    // resume toward its target on the rAF path, not freeze where absorb left it.
    comp.setScaleXY(2, 2); // composited arc from 1.1
    await new Promise((res) => setTimeout(res, 80));
    const paintedAtJump = mat($("comp")).m11;
    comp.jump(30, 30);
    await until(() => !comp.sx._alive && !comp.sy._alive);
    const mJr = mat($("comp"));
    const jumpResume = { paintedAtInterrupt: paintedAtJump, m41: mJr.m41, m11: mJr.m11 };

    // ---- G. composited stop(): paint must NOT revert to the stale inline pose --
    // absorb() cancels the WAAPI animation (its fill:forwards pose evaporates)
    // and Spring.stop() fires no onChange — without stop()'s explicit render the
    // element teleports back to the pre-arc inline style while the springs
    // correctly hold the mid-flight values (HIGH review finding).
    const stopB = TW.bindTransform($("stopEl"), { params: PARAMS, compositor: true });
    stopB.set(300, 0);
    await new Promise((res) => setTimeout(res, 150)); // fly partway on the compositor
    const stopBefore = mat($("stopEl")).m41;
    stopB.stop();
    const stopAfter = mat($("stopEl")).m41; // same task — stop()'s render is synchronous
    await raf();
    await raf();
    const stopPin = {
      before: stopBefore,
      after: stopAfter,
      later: mat($("stopEl")).m41,
      composited: stopB.composited === true,
      nAnims: $("stopEl").getAnimations().length,
      asleep: !stopB.x._alive && !stopB.y._alive && !stopB.sx._alive && !stopB.sy._alive,
    };

    // ---- H. setRotate during a composited arc: absorb + re-bake ----------------
    const rotB = TW.bindTransform($("rot"), { params: PARAMS, compositor: true });
    rotB.setScaleXY(1.5, 1.5);
    await new Promise((res) => setTimeout(res, 100)); // mid-flight
    rotB.setRotate(45);
    const rotAnims = $("rot").getAnimations();
    const rotKfs = rotAnims[0] ? (rotAnims[0].effect as KeyframeEffect).getKeyframes() : [];
    const kfHasRotate = rotKfs.length > 0 && rotKfs.every((k: any) => String(k.transform).includes("rotate(45"));
    await until(() => !rotB.composited, 8000);
    const mRot = mat($("rot"));
    const rotatePin = {
      nAnims: rotAnims.length,
      kfHasRotate,
      settledM11: mRot.m11,
      settledM12: mRot.m12,
      backToRaf: rotB.composited === false,
    };

    // ---- J. dispose(): styles restored, transform left in place (freeze) -------
    const d = $("disp");
    d.style.transitionProperty = "opacity";
    d.style.willChange = "opacity";
    d.style.transformOrigin = "10px 10px";
    const dispB = TW.bindTransform(d, { params: PARAMS, origin: "0 0" });
    const claimed = { tp: d.style.transitionProperty, wc: d.style.willChange, to: d.style.transformOrigin };
    dispB.set(200, 0); // rAF path — dispose mid-flight must freeze, not teleport
    await new Promise((res) => setTimeout(res, 100));
    const dspBefore = mat(d).m41;
    dispB.dispose();
    const dspAfter = mat(d).m41;
    await raf();
    await raf();
    const disposePin = {
      claimed,
      restored: { tp: d.style.transitionProperty, wc: d.style.willChange, to: d.style.transformOrigin },
      before: dspBefore,
      after: dspAfter,
      later: mat(d).m41,
      inlineKept: d.style.transform !== "",
    };

    return {
      originComputed00,
      originComputedDef,
      geom00,
      geomDef,
      midFlight,
      settled,
      snapExact,
      asleep,
      targetsExposed,
      targetsAfterRedirect,
      overshootPeak,
      compat,
      composed,
      handoff,
      seam,
      mixed,
      rafInterrupt,
      jumpResume,
      stopPin,
      rotatePin,
      disposePin,
    };
  });

  // ---- I. reduced-motion set() during a composited arc -------------------------
  // Two evaluates: the arc starts under normal motion, then the media emulation
  // flips BETWEEN them, so set() takes the prefers-reduced-motion branch with a
  // genuinely mid-flight absorbed scale (the jump-stranding guard's real case).
  await page.evaluate(() => {
    const TW = (window as any).TWSpring;
    const el = document.getElementById("rm") as HTMLElement;
    // Slow underdamped params ⇒ a seconds-long arc: still strictly mid-flight
    // at the flip no matter how slowly the harness gets there.
    (window as any).__rmB = TW.bindTransform(el, { params: { stiffness: 40, damping: 5, mass: 1 }, compositor: true });
    (window as any).__rmB.setScaleXY(3, 3);
  });
  await page.waitForTimeout(150);
  await page.emulateMedia({ reducedMotion: "reduce" });
  rm = await page.evaluate(async (): Promise<RmPage> => {
    const b = (window as any).__rmB;
    const el = document.getElementById("rm") as HTMLElement;
    const mat = () => new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const raf = () => new Promise<number>((res) => requestAnimationFrame(res));
    const midM11 = mat().m11; // strictly mid-flight when reduce flips (teeth)
    b.set(100, 50); // reduced-motion branch: absorb + jump EVERY channel
    const instant = { m41: mat().m41, m42: mat().m42, m11: mat().m11 }; // same task
    const composited = b.composited === true;
    const nAnims = el.getAnimations().length;
    await raf();
    await raf();
    const later = { m41: mat().m41, m11: mat().m11 };
    const asleep = !b.x._alive && !b.y._alive && !b.sx._alive && !b.sy._alive;
    return { midM11, instant, composited, nAnims, later, asleep };
  });
} finally {
  await browser.close();
}

// ---- A. origin ---------------------------------------------------------------
console.log("--- A) origin option ---");
assert(r.originComputed00 === "0px 0px", `origin:"0 0" maps to transform-origin 0px 0px`, r.originComputed00);
assert(r.originComputedDef === "20px 20px", "default binding leaves transform-origin at CSS center", r.originComputedDef);
assert(
  Math.abs(r.geom00.left - 100) < 0.5 && Math.abs(r.geom00.width - 80) < 0.5,
  "scaleX 2 about origin 0 0 keeps the left edge, extends right",
  `left ${r.geom00.left.toFixed(1)} width ${r.geom00.width.toFixed(1)}`
);
assert(
  Math.abs(r.geomDef.left - 280) < 0.5 && Math.abs(r.geomDef.width - 80) < 0.5,
  "scaleX 2 about default center extends 20px both ways",
  `left ${r.geomDef.left.toFixed(1)} width ${r.geomDef.width.toFixed(1)}`
);

// ---- B. scale channels are springs --------------------------------------------
console.log("--- B) setScaleXY spring channels ---");
assert(
  r.midFlight.m11 > 1.05 && r.midFlight.m11 < 1.9,
  "scaleX animates through mid-flight values (spring, not instant write)",
  `caught m11=${r.midFlight.m11.toFixed(3)}`
);
assert(
  r.midFlight.m22 < 1 && r.midFlight.m22 > 0.5,
  "scaleY animates DOWN concurrently (independent channel)",
  `caught m22=${r.midFlight.m22.toFixed(3)}`
);
assert(
  Math.abs(r.settled.m11 - 2) < 1e-3 && Math.abs(r.settled.m22 - 0.5) < 1e-3,
  "non-uniform targets land per-axis (2, 0.5)",
  `m11=${r.settled.m11} m22=${r.settled.m22}`
);
assert(
  r.snapExact.dx11 < 1e-6 && r.snapExact.dx22 < 1e-6,
  "rest snap pins the painted scale EXACTLY at target (scale-unit snap contract)",
  `Δ11=${r.snapExact.dx11.toExponential(1)} Δ22=${r.snapExact.dx22.toExponential(1)}`
);
assert(r.asleep.sx && r.asleep.sy, "both scale springs sleep at rest (shared-ticker hygiene)");
assert(
  r.targetsExposed.sx === 2 && r.targetsExposed.sy === 0.5,
  "sx/sy exposed on the binding report the current targets",
  `targets ${r.targetsExposed.sx}, ${r.targetsExposed.sy}`
);
assert(
  r.overshootPeak > 1.52,
  "underdamped scale spring overshoots its target (real physics, not a ramp)",
  `peak ${r.overshootPeak.toFixed(3)} vs target 1.5`
);

// ---- C. back-compat ------------------------------------------------------------
console.log("--- C) setScale back-compat ---");
assert(
  Math.abs(r.compat.m11 - 1.25) < 1e-3 && r.compat.m11 === r.compat.m22,
  "setScale(s) ≡ setScaleXY(s, s) — uniform, both axes",
  `m11=${r.compat.m11} m22=${r.compat.m22}`
);

// ---- D. composition -------------------------------------------------------------
console.log("--- D) scale + translate compose ---");
assert(
  Math.abs(r.composed.m41 - 100) < 0.5 && Math.abs(r.composed.m42 - 50) < 0.5,
  "translate channels land while scale channels flew concurrently",
  `t=(${r.composed.m41.toFixed(1)}, ${r.composed.m42.toFixed(1)})`
);
assert(
  Math.abs(r.composed.m11 - 1.5) < 1e-3 && Math.abs(r.composed.m22 - 1) < 1e-3,
  "scale redirect mid-composition lands (1.5, 1)",
  `s=(${r.composed.m11}, ${r.composed.m22})`
);
assert(
  r.targetsAfterRedirect.sx === 1.5 && r.targetsAfterRedirect.sy === 1,
  "the SAME sx/sy objects track the redirect (live springs, not snapshots)",
  `targets ${r.targetsAfterRedirect.sx}, ${r.targetsAfterRedirect.sy}`
);

// ---- E. compositor handoff --------------------------------------------------------
console.log("--- E) WAAPI handoff bakes the scale arc ---");
assert(r.handoff.nAnims === 1, "setScaleXY in compositor mode creates exactly one WAAPI animation", `${r.handoff.nAnims}`);
assert(r.handoff.composited, "binder reports composited during the scale arc");
assert(r.handoff.scaleSpringsAsleep, "scale springs parked (asleep) while WAAPI owns the arc");
const kfValid = r.handoff.kfScales.filter((s) => Number.isFinite(s));
const kfSpread = kfValid.length ? Math.max(...kfValid) - Math.min(...kfValid) : 0;
assert(
  kfValid.length >= 8 && kfSpread > 0.5,
  "keyframes carry a CHANGING scale arc (baked spring curve, not a constant)",
  `${kfValid.length} kfs, spread ${kfSpread.toFixed(3)}`
);
assert(
  Number.isFinite(r.handoff.durMs) && r.handoff.durMs > 300,
  "baked duration covers the scale channel's settle",
  `${Math.round(r.handoff.durMs)}ms`
);
assert(
  Math.abs(r.handoff.settledM11 - 2) < 1e-3 && Math.abs(r.handoff.settledM22 - 0.75) < 1e-3,
  "composited scale arc settles at the exact targets (2, 0.75)",
  `m11=${r.handoff.settledM11} m22=${r.handoff.settledM22}`
);
assert(r.handoff.backToRaf, "binder returns to rAF mode after the composited settle");

assert(r.seam.reArmed, "mid-flight scale redirect re-bakes a new animation");
assert(
  Math.abs(r.seam.firstKfScale - r.seam.paintedBefore) < 0.1,
  "re-baked arc starts at the live painted scale (absorb: no jump at the seam)",
  `seam Δ${Math.abs(r.seam.firstKfScale - r.seam.paintedBefore).toFixed(3)} (painted ${r.seam.paintedBefore.toFixed(3)} → kf0 ${r.seam.firstKfScale.toFixed(3)})`
);
assert(Math.abs(r.seam.settledM11 - 1.1) < 1e-3, "redirected scale settles at the new target (1.1)", `${r.seam.settledM11}`);

assert(r.mixed.nAnims === 1, "translate set() during a scale arc re-bakes ONE combined animation", `${r.mixed.nAnims}`);
assert(
  Math.abs(r.mixed.m41 - 200) < 1e-3 && Math.abs(r.mixed.m11 - 1.5) < 1e-3,
  "combined arc lands both channels (tx 200, scale 1.5)",
  `m41=${r.mixed.m41} m11=${r.mixed.m11}`
);

console.log("--- F) absorb resumes scale on the rAF paths ---");
assert(
  r.rafInterrupt.paintedAtInterrupt > 1.5 && r.rafInterrupt.paintedAtInterrupt < 2.4,
  "raf-interrupt caught the scale arc strictly mid-flight (test has teeth)",
  `painted ${r.rafInterrupt.paintedAtInterrupt.toFixed(3)} en route 1.5→2.5`
);
assert(!r.rafInterrupt.compositedAfter, "set({raf:true}) absorbs the composited arc back to rAF mode");
assert(
  Math.abs(r.rafInterrupt.m41 - 50) < 1e-3 && Math.abs(r.rafInterrupt.m11 - 2.5) < 1e-3,
  "absorbed scale arc RESUMES to its target on the rAF path (no mid-flight freeze)",
  `m41=${r.rafInterrupt.m41} m11=${r.rafInterrupt.m11}`
);
assert(
  r.jumpResume.paintedAtInterrupt > 1.15 && r.jumpResume.paintedAtInterrupt < 1.95,
  "jump-interrupt caught the scale arc strictly mid-flight (test has teeth)",
  `painted ${r.jumpResume.paintedAtInterrupt.toFixed(3)} en route 1.1→2`
);
assert(
  Math.abs(r.jumpResume.m41 - 30) < 1e-3 && Math.abs(r.jumpResume.m11 - 2) < 1e-3,
  "jump() pins position but the absorbed scale arc resumes to target",
  `m41=${r.jumpResume.m41} m11=${r.jumpResume.m11}`
);

// ---- G. composited stop() paint pin --------------------------------------------
console.log("--- G) composited stop() keeps the painted pose ---");
assert(
  r.stopPin.before > 30 && r.stopPin.before < 285,
  "stop() interrupted the composited arc strictly mid-flight (test has teeth)",
  `painted m41=${r.stopPin.before.toFixed(1)} en route 0→300`
);
assert(
  Math.abs(r.stopPin.after - r.stopPin.before) < 25,
  "painted position continuous through stop() — no teleport to the stale inline pose",
  `Δ${Math.abs(r.stopPin.after - r.stopPin.before).toFixed(2)}px (pre-fix: reverts to 0, Δ~${r.stopPin.before.toFixed(0)}px)`
);
assert(
  Math.abs(r.stopPin.later - r.stopPin.after) < 0.01,
  "stopped element is FROZEN — no residual motion on later frames",
  `Δ${Math.abs(r.stopPin.later - r.stopPin.after).toFixed(4)}px over 2 frames`
);
assert(!r.stopPin.composited && r.stopPin.nAnims === 0, "stop() leaves rAF mode, zero WAAPI animations", `${r.stopPin.nAnims} anims`);
assert(r.stopPin.asleep, "all four springs parked asleep after stop()");

// ---- H. setRotate re-bake ---------------------------------------------------------
console.log("--- H) setRotate absorbs + re-bakes the composited arc ---");
assert(r.rotatePin.nAnims === 1, "setRotate mid-arc re-bakes exactly ONE animation", `${r.rotatePin.nAnims}`);
assert(r.rotatePin.kfHasRotate, "every re-baked keyframe carries rotate(45deg)");
const c45 = 1.5 * Math.SQRT1_2; // 1.5·cos45° = 1.5·sin45°
assert(
  Math.abs(r.rotatePin.settledM11 - c45) < 1e-3 && Math.abs(r.rotatePin.settledM12 - c45) < 1e-3,
  "settled matrix composes scale(1.5)·rotate(45°)",
  `m11=${r.rotatePin.settledM11.toFixed(4)} m12=${r.rotatePin.settledM12.toFixed(4)} vs ${c45.toFixed(4)}`
);
assert(r.rotatePin.backToRaf, "binder returns to rAF mode after the rotated settle");

// ---- I. reduced-motion set() during a composited arc ------------------------------
console.log("--- I) reduced-motion absorb jumps EVERY channel ---");
assert(
  rm.midM11 > 1.05 && rm.midM11 < 2.9,
  "reduce flipped while the scale arc was strictly mid-flight (test has teeth)",
  `painted m11=${rm.midM11.toFixed(3)} en route 1→3`
);
assert(
  Math.abs(rm.instant.m41 - 100) < 1e-3 && Math.abs(rm.instant.m42 - 50) < 1e-3,
  "reduced-motion set() lands the translate targets in the SAME task",
  `t=(${rm.instant.m41}, ${rm.instant.m42})`
);
assert(
  Math.abs(rm.instant.m11 - 3) < 1e-3,
  "the absorbed mid-flight scale JUMPS to its target too (no stranded animation)",
  `m11=${rm.instant.m11}`
);
assert(!rm.composited && rm.nAnims === 0, "no WAAPI animation survives the reduced-motion jump", `${rm.nAnims} anims`);
assert(
  Math.abs(rm.later.m41 - 100) < 1e-3 && Math.abs(rm.later.m11 - 3) < 1e-3 && rm.asleep,
  "pose holds on later frames with every spring asleep (motion removed, correctness preserved)",
  `later t=${rm.later.m41} s=${rm.later.m11}`
);

// ---- J. dispose() -------------------------------------------------------------------
console.log("--- J) dispose restores styles, leaves the transform ---");
assert(
  r.disposePin.claimed.tp === "none" && r.disposePin.claimed.wc === "transform" && r.disposePin.claimed.to.startsWith("0"),
  "bind claims transition/will-change/origin (§3.1 guarantees)",
  `${r.disposePin.claimed.tp} | ${r.disposePin.claimed.wc} | ${r.disposePin.claimed.to}`
);
assert(
  r.disposePin.restored.tp === "opacity" && r.disposePin.restored.wc === "opacity" && r.disposePin.restored.to === "10px 10px",
  "dispose restores the prior inline styles exactly (origin too — it was claimed)",
  `${r.disposePin.restored.tp} | ${r.disposePin.restored.wc} | ${r.disposePin.restored.to}`
);
assert(
  r.disposePin.before > 20 && r.disposePin.before < 195,
  "dispose() interrupted the rAF arc strictly mid-flight (test has teeth)",
  `painted m41=${r.disposePin.before.toFixed(1)} en route 0→200`
);
assert(
  Math.abs(r.disposePin.after - r.disposePin.before) < 25 && r.disposePin.inlineKept,
  "transform LEFT IN PLACE — dispose freezes the pose, no teleport to layout origin",
  `Δ${Math.abs(r.disposePin.after - r.disposePin.before).toFixed(2)}px, inline transform kept`
);
assert(
  Math.abs(r.disposePin.later - r.disposePin.after) < 0.01,
  "disposed element is FROZEN — springs parked, no residual motion",
  `Δ${Math.abs(r.disposePin.later - r.disposePin.after).toFixed(4)}px over 2 frames`
);

console.log(`\n${failed ? "✗ verify-transform FAILED" : "✓ verify-transform passed"}`);
process.exit(failed ? 1 : 0);
