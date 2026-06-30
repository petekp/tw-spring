import "./spring-lab.css";
import "./spring/springs.generated.css"; // .spring-* classes (curve + --tw-spring-* params)
import { animate, motionValue } from "motion";
import { SPRING_CURVES } from "./spring/curves.generated.ts";
import { SPRING_PRESETS } from "./spring/presets.ts";
import { springToLinear } from "./spring/spring-easing.ts";
import { springs } from "./spring/runtime.ts";

// Shape of a single entry in the generated SPRING_CURVES table.
type SpringCurve = {
  easing: string;
  durationMs: number;
  params: { bounce: number; visualDuration?: number };
  phys: { stiffness: number; damping: number; mass: number };
};

// Travel distance for every demo (px of translateX).
const D = 320;
const names = Object.keys(SPRING_PRESETS);

// Read an element's current translateX from its *computed* transform.
function tx(el: Element): number {
  const t = getComputedStyle(el).transform;
  if (!t || t === "none") return 0;
  return new DOMMatrixReadOnly(t).m41;
}

// Linear-interpolate a {t,v} series at an arbitrary time.
function lerpAt(series: { t: number; v: number }[], t: number): number {
  if (t <= series[0].t) return series[0].v;
  const last = series[series.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 1; i < series.length; i++) {
    if (series[i].t >= t) {
      const a = series[i - 1], b = series[i];
      return a.v + (b.v - a.v) * ((t - a.t) / (b.t - a.t));
    }
  }
  return last.v;
}

// One per-frame sample for the compare rows.
type CompareSample = { t: number; css: number; motion: number };

// Compare the CSS curve to the motion curve. rawPx includes the ~1-frame
// startup offset between the two animation mechanisms; alignedPx removes that
// constant time-shift to isolate the true SHAPE difference between the curves.
function computeDivergence(samples: CompareSample[]): { rawPx: number; alignedPx: number; lagMs: number } {
  const motion = samples.map((s) => ({ t: s.t, v: s.motion }));
  let raw = 0;
  for (const s of samples) raw = Math.max(raw, Math.abs(s.css - s.motion));
  let best = Infinity, bestLag = 0;
  for (let lag = -40; lag <= 40; lag += 1) {
    let m = 0;
    for (const s of samples) m = Math.max(m, Math.abs(s.css - lerpAt(motion, s.t + lag)));
    if (m < best) { best = m; bestLag = lag; }
  }
  return { rawPx: raw, alignedPx: best, lagMs: bestLag };
}

// ---------------------------------------------------------------------------
// Build the compare rows
// ---------------------------------------------------------------------------
const compare = document.getElementById("compare") as HTMLElement;

type Row = {
  name: string;
  curve: SpringCurve;
  cssDot: HTMLElement;
  motionDot: HTMLElement;
  canvas: HTMLCanvasElement;
  verdict: HTMLElement;
  samples: CompareSample[];
};

const rows: Row[] = names.map((name) => {
  const curve = (SPRING_CURVES as Record<string, SpringCurve>)[name];
  const overshoot = ((maxOf(curve.easing) - 1) * 100).toFixed(0);

  const row = document.createElement("div");
  row.className = "row";
  row.innerHTML = `
    <div class="row-head">
      <span class="name">${name}</span>
      <span class="meta mono">bounce ${curve.params.bounce} · ${curve.durationMs}ms · overshoot ${overshoot}%</span>
      <span class="verdict" data-verdict>—</span>
    </div>
    <div class="track"><span class="lane-label">css linear()</span><div class="dot css"></div></div>
    <div class="track"><span class="lane-label">motion.dev</span><div class="dot motion"></div></div>
    <div class="trace-wrap"><canvas height="150"></canvas></div>
  `;
  compare.appendChild(row);
  return {
    name,
    curve,
    cssDot: row.querySelector(".dot.css") as HTMLElement,
    motionDot: row.querySelector(".dot.motion") as HTMLElement,
    canvas: row.querySelector("canvas") as HTMLCanvasElement,
    verdict: row.querySelector("[data-verdict]") as HTMLElement,
    samples: [], // { t, css, motion }
  };
});

function maxOf(linearStr: string): number {
  return Math.max(
    ...linearStr
      .slice("linear(".length, -1)
      .split(",")
      .map(Number)
  );
}

// ---------------------------------------------------------------------------
// Play: run CSS transition + motion spring together, sample every frame
// ---------------------------------------------------------------------------
let running = false;
let motionControls: ReturnType<typeof animate>[] = [];

function reset(): void {
  motionControls.forEach((c) => c?.stop?.());
  motionControls = [];
  for (const r of rows) {
    r.samples = [];
    r.cssDot.style.transition = "none";
    r.cssDot.style.transform = "translateX(0px)";
    r.motionDot.style.transition = "none";
    r.motionDot.style.transform = "translateX(0px)";
  }
  // force reflow so the reset commits before the next play
  void compare.offsetWidth;
}

function play(): void {
  if (running) return;
  reset();
  running = true;

  const maxDur = Math.max(...rows.map((r) => r.curve.durationMs));
  void compare.offsetWidth; // ensure the "from" state is committed

  const t0 = performance.now();
  for (const r of rows) {
    // Pure CSS: a transition with the generated linear() timing function.
    r.cssDot.style.transition = `transform ${r.curve.durationMs}ms ${r.curve.easing}`;
    r.cssDot.style.transform = `translateX(${D}px)`;
    // Reference: motion's real spring runtime, same params.
    motionControls.push(
      animate(r.motionDot, { x: D }, { type: "spring", ...r.curve.params })
    );
  }

  function frame(now: number): void {
    const t = now - t0;
    for (const r of rows) r.samples.push({ t, css: tx(r.cssDot), motion: tx(r.motionDot) });
    if (t < maxDur + 250) {
      requestAnimationFrame(frame);
    } else {
      running = false;
      for (const r of rows) finalize(r);
    }
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
// Draw the overlay trace + compute max divergence
// ---------------------------------------------------------------------------
function finalize(r: Row): void {
  const { canvas, samples } = r;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = 150;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  const pad = 10;
  const maxT = samples[samples.length - 1].t;
  const maxVal = Math.max(D, ...samples.map((s) => Math.max(s.css, s.motion))) * 1.04;
  const X = (t: number) => pad + (t / maxT) * (w - 2 * pad);
  const Y = (v: number) => h - pad - (v / maxVal) * (h - 2 * pad);

  // target gridline
  ctx.strokeStyle = "#262626";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, Y(D));
  ctx.lineTo(w - pad, Y(D));
  ctx.stroke();

  const line = (key: "css" | "motion", color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = "round";
    ctx.beginPath();
    samples.forEach((s, i) => {
      const x = X(s.t), y = Y(s[key]);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.stroke();
  };

  // motion as a thick translucent band, css as a thin line on top:
  // if they overlap, the blue line sits dead-center in the green band.
  line("motion", "rgba(52,211,153,0.45)", 8);
  line("css", "#60a5fa", 2);

  // divergence: shape (startup offset removed) is the curve-fidelity number.
  const dv = computeDivergence(samples);
  const pct = (dv.alignedPx / D) * 100;
  const pass = pct < 1; // <1% of travel == indistinguishable
  r.verdict.textContent = `Δshape ${dv.alignedPx.toFixed(1)}px (${pct.toFixed(2)}%)`;
  r.verdict.title = `raw Δ ${dv.rawPx.toFixed(1)}px incl. ${dv.lagMs}ms startup offset`;
  r.verdict.className = `verdict ${pass ? "pass" : "warn"}`;
}

// ---------------------------------------------------------------------------
// Interruption demo: the ceiling. Retarget mid-flight.
//   CSS transition restarts from the current position with ZERO velocity.
//   motion preserves momentum through the redirect.
// ---------------------------------------------------------------------------
const iCanvas = document.getElementById("interrupt-canvas") as HTMLCanvasElement;
const iVerdict = document.getElementById("interrupt-verdict") as HTMLElement;
const iCssDot = document.getElementById("i-css") as HTMLElement;
const iMotionDot = document.getElementById("i-motion") as HTMLElement;
const RAIL = 560;

// A PERSISTENT motion value is what makes velocity preservation possible: when
// we redirect it mid-flight, motion reads its current velocity and carries the
// momentum into the new spring. (Re-creating the animation each time would reset
// velocity to zero — which is exactly what the CSS transition is forced to do.)
const iMv = motionValue(0);
iMv.on("change", (v: number) => { iMotionDot.style.transform = `translateX(${v}px)`; });
let iMotionCtl: ReturnType<typeof animate> | null = null;

// One per-frame sample for the interruption demo.
type InterruptSample = { t: number; css: number; motion: number; redirected: boolean };

function runInterruption(): void {
  iMotionCtl?.stop?.();
  iMv.jump(0); // reset position AND velocity for a clean run
  iCssDot.style.transition = "none";
  iCssDot.style.transform = "translateX(0px)";
  void iCanvas.offsetWidth;

  // A soft spring makes momentum visible; CSS and motion use identical physics.
  const params = I_PARAMS;
  const { durationMs: dur, easing: ease } = I_CURVE;
  const A = RAIL, B = 120; // launch toward A, then yank toward B mid-flight
  const samples: InterruptSample[] = [];
  const t0 = performance.now();
  let redirected = false;

  // launch
  iCssDot.style.transition = `transform ${dur}ms ${ease}`;
  iCssDot.style.transform = `translateX(${A}px)`;
  iMotionCtl = animate(iMv, A, { type: "spring", ...params });

  function frame(now: number): void {
    const t = now - t0;
    // redirect at 140ms, while both are still travelling right toward A
    if (!redirected && t >= 140) {
      redirected = true;
      iCssDot.style.transition = `transform ${dur}ms ${ease}`;
      iCssDot.style.transform = `translateX(${B}px)`;
      // Seed the new spring with the value's CURRENT velocity → momentum carries
      // through the redirect. The CSS transition has no way to express this.
      const v = iMv.getVelocity();
      if ((window as any).__springLab) (window as any).__springLab._vAtRedirect = v;
      iMotionCtl = animate(iMv, B, { type: "spring", ...params, velocity: v });
    }
    samples.push({ t, css: tx(iCssDot), motion: iMv.get(), redirected });
    if (t < 1400) requestAnimationFrame(frame);
    else drawInterruption(samples);
  }
  requestAnimationFrame(frame);
}
// Soft spring for the interruption demo. Use the classic stiffness/damping form
// because motion's visualDuration API doesn't thread an initial velocity.
const I_PARAMS = { stiffness: 220, damping: 20, mass: 1 };
const I_CURVE = springToLinear(I_PARAMS);

function drawInterruption(samples: InterruptSample[]): void {
  const dpr = window.devicePixelRatio || 1;
  const w = iCanvas.clientWidth, h = 180;
  iCanvas.width = w * dpr; iCanvas.height = h * dpr;
  const ctx = iCanvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  const pad = 12;
  const maxT = samples[samples.length - 1].t;
  const maxVal = RAIL * 1.05;
  const X = (t: number) => pad + (t / maxT) * (w - 2 * pad);
  const Y = (v: number) => h - pad - (v / maxVal) * (h - 2 * pad);

  // mark the redirect moment
  const rdx = samples.find((s) => s.redirected);
  if (rdx) {
    ctx.strokeStyle = "#52525b";
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(X(rdx.t), pad); ctx.lineTo(X(rdx.t), h - pad); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#a1a1aa"; ctx.font = "11px ui-monospace, monospace";
    ctx.fillText("redirect", X(rdx.t) + 5, pad + 12);
  }

  const line = (key: "css" | "motion", color: string, width: number) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = "round";
    ctx.beginPath();
    samples.forEach((s, i) => { const x = X(s.t), y = Y(s[key]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
  };
  line("motion", "#34d399", 2.5);
  line("css", "#60a5fa", 2.5);

  // quantify the overshoot-past-redirect (momentum): how far each travels
  // BEYOND its position at the redirect instant, in the original direction.
  const atRedirect = samples.find((s) => s.redirected)!;
  const cssPeak = Math.max(...samples.filter((s) => s.redirected).map((s) => s.css));
  const motionPeak = Math.max(...samples.filter((s) => s.redirected).map((s) => s.motion));
  const cssCarry = (cssPeak - atRedirect.css).toFixed(0);
  const motionCarry = (motionPeak - atRedirect.motion).toFixed(0);
  iVerdict.innerHTML =
    `momentum carried past redirect → ` +
    `<b style="color:#34d399">motion +${motionCarry}px</b> · ` +
    `<b style="color:#60a5fa">css +${cssCarry}px</b> ` +
    `<span style="color:#737373">(css can't preserve velocity — that's the ceiling)</span>`;

  if ((window as any).__springLab) {
    (window as any).__springLab.lastInterruption = { cssCarry: +cssCarry, motionCarry: +motionCarry };
    (window as any).__springLab.lastInterruptionSamples = samples;
  }
}

// ---------------------------------------------------------------------------
// Drag-to-fling: the opt-in runtime (green, momentum) vs pure CSS (blue).
// Both boxes share the SAME spring-bouncy physics; only velocity handling differs.
// ---------------------------------------------------------------------------
const fRail = document.getElementById("fling-rail") as HTMLElement;
const fMotion = document.getElementById("f-motion") as HTMLElement;
const fCss = document.getElementById("f-css") as HTMLElement;
const fCanvas = document.getElementById("fling-canvas") as HTMLCanvasElement;
const fVerdict = document.getElementById("fling-verdict") as HTMLElement;
const BOUNCY = SPRING_CURVES.bouncy as SpringCurve;
springs.init(document); // registers [data-spring] (#f-motion); reads --tw-spring-* off its class

const railCenter = (): number => { const r = fRail.getBoundingClientRect(); return r.left + r.width / 2; };
const clampX = (x: number): number => {
  const lim = fRail.getBoundingClientRect().width / 2 - 36;
  return Math.max(-lim, Math.min(lim, x));
};

let dragging = false;
fRail.addEventListener("pointerdown", (e) => {
  dragging = true;
  fRail.setPointerCapture(e.pointerId);
  const x = clampX(e.clientX - railCenter());
  springs.jump(fMotion, x);
  fCss.style.transition = "none";
  fCss.style.transform = `translateX(${x}px)`;
});
fRail.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  const x = clampX(e.clientX - railCenter());
  springs.jump(fMotion, x); // tracks release velocity
  fCss.style.transform = `translateX(${x}px)`;
});
function endDrag(): void {
  if (!dragging) return;
  dragging = false;
  springs.set(fMotion, 0); // fling home WITH momentum (uses tracked velocity)
  fCss.style.transition = `transform ${BOUNCY.durationMs}ms ${BOUNCY.easing}`;
  fCss.style.transform = "translateX(0px)"; // pure CSS: eases home, no velocity
}
fRail.addEventListener("pointerup", endDrag);
fRail.addEventListener("pointercancel", endDrag);

// One per-frame sample for the fling demo.
type FlingSample = { t: number; motion: number; css: number };

// Scripted version (button + headless proof): release at +200px with a rightward
// velocity. Green carries momentum PAST the release point; blue cannot.
function runFling(): void {
  const startX = 200, velocity = 2600;
  springs.jump(fMotion, startX); // place green at +200, no spring yet
  fCss.style.transition = "none";
  fCss.style.transform = `translateX(${startX}px)`;
  void fRail.offsetWidth;

  const samples: FlingSample[] = [];
  const t0 = performance.now();
  springs.set(fMotion, 0, { velocity }); // green: momentum fling to center
  fCss.style.transition = `transform ${BOUNCY.durationMs}ms ${BOUNCY.easing}`;
  fCss.style.transform = "translateX(0px)"; // blue: eases to center, zero velocity

  function frame(now: number): void {
    const t = now - t0;
    // Sample the PAINTED transform of BOTH boxes — what the user actually sees —
    // not the runtime's internal model. (Measuring the model is what hid the
    // competing-CSS-transition bug: the integrator was clean while the view lagged.)
    samples.push({ t, motion: tx(fMotion), css: tx(fCss) });
    if (t < 1500) requestAnimationFrame(frame);
    else drawFling(samples, startX);
  }
  requestAnimationFrame(frame);
}

// DIAGNOSTIC: drive my runtime integrator AND motion's own solver with the
// IDENTICAL physical spring (stiffness/damping/mass) and the IDENTICAL initial
// velocity, then overlay. If they don't sit on top of each other, the runtime
// integrator is wrong (not just "the params feel wild"). Returns the traces.
function diagFling({ velocity = 2600, start = 200 }: { velocity?: number; start?: number } = {}): Promise<{ t: number; runtime: number; motion: number }[]> {
  return new Promise((resolve) => {
    const phys = (SPRING_CURVES.bouncy as SpringCurve).phys; // { stiffness, damping, mass }
    springs.jump(fMotion, start);
    const mv = motionValue(start);
    const samples: { t: number; runtime: number; motion: number }[] = [];
    const t0 = performance.now();
    springs.set(fMotion, 0, { velocity });
    const ctrl = animate(mv, 0, { type: "spring", ...phys, velocity });
    function frame(now: number): void {
      const t = now - t0;
      const st = springs.state(fMotion)!; // just jumped+set above, so always present
      samples.push({ t, runtime: st.x, motion: mv.get() });
      const runtimeDone = !st.raf;
      if (t < 2200 && !(runtimeDone && t > 250)) requestAnimationFrame(frame);
      else { ctrl.stop(); resolve(samples); }
    }
    requestAnimationFrame(frame);
  });
}

function drawFling(samples: FlingSample[], startX: number): void {
  const dpr = window.devicePixelRatio || 1;
  const w = fCanvas.clientWidth, h = 180;
  fCanvas.width = w * dpr; fCanvas.height = h * dpr;
  const ctx = fCanvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.scale(dpr, dpr); ctx.clearRect(0, 0, w, h);

  const pad = 12;
  const maxT = samples[samples.length - 1].t;
  const maxVal = Math.max(startX, ...samples.map((s) => Math.max(s.motion, s.css))) * 1.06;
  const X = (t: number) => pad + (t / maxT) * (w - 2 * pad);
  const Y = (v: number) => h - pad - (v / maxVal) * (h - 2 * pad);

  ctx.strokeStyle = "#3f3f46"; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(pad, Y(startX)); ctx.lineTo(w - pad, Y(startX)); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#a1a1aa"; ctx.font = "11px ui-monospace, monospace";
  ctx.fillText("release point", pad + 4, Y(startX) - 5);

  const line = (key: "css" | "motion", color: string) => {
    ctx.strokeStyle = color; ctx.lineWidth = 2.5; ctx.lineJoin = "round";
    ctx.beginPath();
    samples.forEach((s, i) => { const x = X(s.t), y = Y(s[key]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
  };
  line("css", "#60a5fa");
  line("motion", "#34d399");

  const motionPeak = Math.max(...samples.map((s) => s.motion));
  const cssPeak = Math.max(...samples.map((s) => s.css));
  const mCarry = (motionPeak - startX).toFixed(0);
  const cCarry = Math.max(0, cssPeak - startX).toFixed(0);
  fVerdict.innerHTML =
    `flung right, released at +${startX}px → ` +
    `<b style="color:#34d399">green carries +${mCarry}px past release</b> · ` +
    `<b style="color:#60a5fa">blue +${cCarry}px</b> ` +
    `<span style="color:#737373">(momentum vs none)</span>`;
  if ((window as any).__springLab) (window as any).__springLab.lastFling = { motionCarry: +mCarry, cssCarry: +cCarry };
}

// ---------------------------------------------------------------------------
// wire up
// ---------------------------------------------------------------------------
document.getElementById("play")!.addEventListener("click", play);
document.getElementById("reset")!.addEventListener("click", reset);
document.getElementById("run-interrupt")!.addEventListener("click", runInterruption);
document.getElementById("run-fling")!.addEventListener("click", runFling);

// expose for headless verification
(window as any).__springLab = {
  play, reset, runInterruption, rows,
  get done() { return !running; },
  divergences() {
    return rows.map((r) => {
      const dv = computeDivergence(r.samples);
      return {
        name: r.name,
        rawPx: dv.rawPx,
        alignedPx: dv.alignedPx,
        pct: (dv.alignedPx / D) * 100,
        lagMs: dv.lagMs,
      };
    });
  },
  lastInterruption: null,
  runFling,
  lastFling: null,
  diagFling,
};

// auto-play once on load
requestAnimationFrame(() => requestAnimationFrame(play));
