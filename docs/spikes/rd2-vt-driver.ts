// rd2-vt-driver.ts — ROUND-2 spike: View Transitions capability day (design doc §0.1).
//
// The Tier-1.5 lane routes discrete, user-initiated changes to same-document View
// Transitions, styled with our baked linear() spring curves. Those claims were prose,
// never executed. This driver measures them on the real system Chrome:
//
//   Q1 SPRING EASING  — does `::view-transition-group(box) { animation-timing-function:
//       linear(<bounce-70>) }` from a plain stylesheet actually drive the UA group
//       animation? Proof = overshoot: the painted box travels PAST its target
//       (peak 1.37223 @ 18.33% ⇒ x ≈ 20 + 400·1.37223 ≈ 568.9px vs target 420px),
//       which no default ease can produce. Measured two independent ways:
//         (a) per-rAF samples of the group pseudo's computed transform, paired with the
//             group Animation's currentTime, checked against the curve evaluated in Node;
//         (b) OBJECTIVE painted pixels — CDP Page.startScreencast frames decoded
//             (createImageBitmap + OffscreenCanvas in a separate analyzer page, post-hoc)
//             and scanned for the red box's left edge.
//       Control: same move with the spring stylesheet disabled ⇒ no overshoot.
//   Q2 LIVENESS — during an active transition: (a) does a CSS transform animation
//       elsewhere on the page keep VISUALLY advancing (screencast pixel probe on a
//       rotating conic-gradient — color at a fixed point cycles iff painted rotation
//       advances)? (b) do rAF callbacks keep firing at frame rate (in-page timestamp
//       log)? (c) how long is the render pause around capture (largest screencast
//       inter-frame gap; the spinner damages every vsync, so a gap = paused rendering)?
//       Variant: spinner given its own view-transition-name — is a NAMED element's
//       ::view-transition-new rendered live or frozen (the doc's "video freezes" claim)?
//   Q3 INTERRUPT — startViewTransition #2 while #1 is mid-flight (at the overshoot peak,
//       painted x ≈ 560): hard cut or handoff? Measured as painted group transform
//       immediately before the call vs the first painted frame of transition #2, plus
//       transition #2's UA "from" keyframe. Same for transition.skipTransition().
//   Q4 INPUT — is the page click/hover-dead during a transition (overlay intercepts)?
//       Real CDP mouse input mid-flight vs after; plus the escape hatch
//       `::view-transition { pointer-events: none; }`.
//
// Run: node docs/spikes/rd2-vt-driver.ts
// Headless-first; relaunches headed automatically if VT is unsupported/inert headless.

import { chromium, type Browser, type Page, type CDPSession } from "playwright-core";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";

const SCRATCH = "/private/tmp/claude-501/-Users-petepetrash-Code-tw-spring/0e2459f4-eb3a-44a9-a2fa-768ebf21b8be/scratchpad";
mkdirSync(SCRATCH, { recursive: true });

const VIEW = { width: 900, height: 600 };
const BOX = { x0: 20, y0: 40, w: 80, h: 80 };  // rest position (className "")
const MOVED_X = 420;                            // body.moved  → left: 420px
const TRAVEL = MOVED_X - BOX.x0;                // 400px
const PEAK = 1.37223;                           // bounce-70 peak (from the baked curve)
const PEAK_X = BOX.x0 + TRAVEL * PEAK;          // 568.9px painted overshoot peak

let failed = false;
const check = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};
const info = (msg: string): void => { console.log(`INFO  ${msg}`); };
const fmt = (n: number, d = 1): string => Number.isFinite(n) ? n.toFixed(d) : "NaN";

// ---------- evaluate the baked linear() curve in Node (ground truth for Q1a) ----------
const html = readFileSync(new URL("rd2-vt.html", import.meta.url), "utf8");
const curveSrc = html.match(/linear\(([^)]*)\)/)?.[1];
if (!curveSrc) throw new Error("could not find linear() curve in rd2-vt.html");
type Stop = { out: number; at: number };
const parseLinear = (body: string): Stop[] => {
  const raw = body.split(",").map((s) => s.trim()).filter(Boolean);
  const stops: { out: number; at: number | null }[] = raw.map((entry) => {
    const parts = entry.split(/\s+/);
    const out = parseFloat(parts[0]!);
    const at = parts[1] ? parseFloat(parts[1]) / 100 : null;
    return { out, at };
  });
  if (stops[0]!.at === null) stops[0]!.at = 0;
  if (stops[stops.length - 1]!.at === null) stops[stops.length - 1]!.at = 1;
  // (all interior stops in our baked curves carry explicit percentages)
  for (const s of stops) if (s.at === null) throw new Error("interior stop without % — not handled");
  return stops as Stop[];
};
const stops = parseLinear(curveSrc);
const evalCurve = (t: number): number => {
  if (t <= stops[0]!.at) return stops[0]!.out;
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]!, b = stops[i]!;
    if (t <= b.at) return b.at === a.at ? b.out : a.out + (b.out - a.out) * ((t - a.at) / (b.at - a.at));
  }
  return stops[stops.length - 1]!.out;
};
const curvePeak = Math.max(...stops.map((s) => s.out));
check(Math.abs(curvePeak - PEAK) < 1e-5, "curve sanity: parsed bounce-70 peaks at 1.37223", `peak=${curvePeak}`);

// ---------- page-side type mirror ----------
type Marks = { call?: number; callback?: number; ready?: number; readyRejected?: number; finished?: number; finishedRejected?: number };
type Sample = { t: number; ct: number | null; transform: string };
type RunResult = { marks: Marks; samples: Sample[]; keyframes: string[] | null; rafLog: number[]; timing: string; duration: string; boxAfterCallback: { x: number; y: number } };
type InterruptR = {
  beforeTransform: string; beforeCt: number | null; callAt: number; firstFinished: string;
  liveBoxAfterCall: { x: number; y: number; w: number; h: number };
  readyAt?: number; afterTransform?: string; afterCt?: number | null; secondKeyframes?: string[]; secondReadyRejected?: string;
};
type SkipR = { beforeTransform: string; beforeCt: number | null; callAt: number; afterPseudoTransform: string; afterBoxRect: { x: number; y: number; w: number; h: number }; afterAt: number };
type RawFrame = { id: number; b64: string; ts: number };

const parseTx = (transform: string): { x: number; y: number } | null => {
  const m = transform.match(/matrix\(([^)]*)\)/);
  if (!m) return null;
  const p = m[1]!.split(",").map((s) => parseFloat(s.trim()));
  return { x: p[4]!, y: p[5]! };
};

// ---------- launch (headless first, headed fallback) ----------
const PAGE_URL = new URL("rd2-vt.html", import.meta.url).href;
const launch = async (headless: boolean): Promise<{ browser: Browser; page: Page; ok: boolean }> => {
  const browser = await chromium.launch({ channel: "chrome", headless });
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { console.log("PAGEERROR", e); failed = true; });
  await page.goto(PAGE_URL);
  const supported = await page.evaluate(() => (window as any).__vt.supported as boolean);
  if (!supported) return { browser, page, ok: false };
  // smoke: does a transition actually ANIMATE here (samples with a group animation)?
  await page.evaluate(() => { document.documentElement.style.setProperty("--vt-dur", "300ms"); });
  await page.evaluate(() => (window as any).__vt.runMove("moved"));
  await page.waitForFunction(() => (window as any).__vt.done, undefined, { timeout: 5000 }).catch(() => {});
  const smoke = await page.evaluate(() => {
    const S = (window as any).__vt;
    return { done: S.done as boolean, animatedSamples: (S.samples as Sample[]).filter((s) => s.ct !== null).length };
  });
  await page.evaluate(() => { document.body.className = ""; });
  await page.waitForTimeout(150);
  return { browser, page, ok: smoke.done && smoke.animatedSamples >= 2 };
};

let headlessUsed = true;
let { browser, page, ok } = await launch(true);
if (!ok) {
  info("headless smoke failed — relaunching with headless:false");
  await browser.close();
  headlessUsed = false;
  ({ browser, page, ok } = await launch(false));
}
const version = browser.version();
info(`browser.version() = ${version} (playwright-core channel:'chrome', headless=${headlessUsed})`);
check(ok, "document.startViewTransition supported and animates in this mode", `headless=${headlessUsed}`);

// ---------- screencast (objective painted pixels for Q1/Q2) ----------
const frames: RawFrame[] = [];
const ctx = page.context();
const cdp: CDPSession = await ctx.newCDPSession(page);
cdp.on("Page.screencastFrame", (p) => {
  const q = p as { data: string; sessionId: number; metadata?: { timestamp?: number } };
  frames.push({ id: frames.length, b64: q.data, ts: q.metadata?.timestamp ? q.metadata.timestamp * 1000 : Date.now() });
  void cdp.send("Page.screencastFrameAck", { sessionId: q.sessionId }).catch(() => {});
});

// wall-clock ↔ page performance.now() mapping (for tagging frames to phases)
const clock = await page.evaluate(() => ({ d: Date.now(), p: performance.now() }));
const epochOf = (pageT: number): number => pageT + (clock.d - clock.p);

// ---------- shared helpers ----------
const reset = async (cls = ""): Promise<void> => {
  await page.evaluate((c) => { document.body.className = c; }, cls);
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  await page.waitForTimeout(120);
};
const setDur = async (ms: number): Promise<void> => {
  await page.evaluate((d) => { document.documentElement.style.setProperty("--vt-dur", d); }, `${ms}ms`);
};
const startMove = async (cls: string): Promise<void> => {
  await page.evaluate((c) => {
    const S = (window as any).__vt;
    S.rafLog = []; S.rafOn = true;
    return S.runMove(c) as Promise<string>; // resolves at `ready`
  }, cls);
};
const waitDone = async (): Promise<string> =>
  await page.evaluate(() => (window as any).__vt.pending as Promise<string>);
const collectRun = async (): Promise<RunResult> => {
  const r = await page.evaluate(() => {
    const S = (window as any).__vt;
    S.rafOn = false;
    const box = document.getElementById("box")!.getBoundingClientRect();
    return {
      marks: S.marks, samples: S.samples, keyframes: S.keyframes, rafLog: S.rafLog,
      timing: S.lastTiming || "", duration: S.lastDuration || "",
      boxAfterCallback: { x: box.x, y: box.y },
    } as RunResult;
  });
  return r;
};
// poll the group animation's currentTime from Node until it enters [lo, hi]
const pollCt = async (lo: number, hi: number): Promise<number> => {
  const deadline = Date.now() + 5000;
  for (;;) {
    const ct = await page.evaluate(() => (window as any).__vt.groupCt() as number | null);
    if (ct !== null && ct >= lo) {
      if (ct <= hi) return ct;
      throw new Error(`pollCt overshot window: ct=${ct} > ${hi}`);
    }
    if (Date.now() > deadline) throw new Error("pollCt timeout");
    await page.waitForTimeout(5);
  }
};
// stash the mid-flight computed timing/duration of the group pseudo on the page object
const snapGroupStyle = async (): Promise<{ timing: string; duration: string }> =>
  await page.evaluate(() => {
    const S = (window as any).__vt;
    const g = S.readGroup();
    S.lastTiming = g.timing; S.lastDuration = g.duration;
    return { timing: g.timing as string, duration: g.duration as string };
  });

type Window_ = { name: string; from: number; to: number }; // epoch ms
const windows: Window_[] = [];

try {
  await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
  await page.waitForTimeout(400); // let ticker + screencast spin up

  const baseRect = await page.evaluate(() => (window as any).__vt.boxRect() as { x: number; y: number; w: number; h: number });
  check(baseRect.x === BOX.x0 && baseRect.y === BOX.y0, "baseline: box rests at (20, 40)", JSON.stringify(baseRect));

  // ======================= Q1 — spring easing on the group pseudo =======================
  const Q1_DUR = 2000;
  await setDur(Q1_DUR);
  await startMove("moved");
  await pollCt(250, 900);
  const midStyle = await snapGroupStyle();
  const midShot = `${SCRATCH}/rd2-vt-overshoot-mid.png`;
  await page.screenshot({ path: midShot }); // human artifact: box painted past its target
  const q1End = await waitDone();
  const q1 = await collectRun();
  windows.push({ name: "q1", from: epochOf(q1.marks.call!) - 50, to: epochOf(q1.marks.finished ?? q1.marks.call! + Q1_DUR + 500) + 80 });

  // (a) stylesheet actually applied to the UA pseudo?
  const appliedStops = midStyle.timing.startsWith("linear(") ? parseLinear(midStyle.timing.slice(7, -1)) : [];
  const appliedPeak = appliedStops.length ? Math.max(...appliedStops.map((s) => s.out)) : NaN;
  check(appliedStops.length === stops.length && Math.abs(appliedPeak - curvePeak) < 1e-3,
    "Q1: ::view-transition-group(box) computed animation-timing-function IS our baked linear() spring",
    `stops=${appliedStops.length}/${stops.length}, peak=${appliedPeak}`);
  check(midStyle.duration === "2s" || midStyle.duration === "2000ms",
    "Q1: --vt-dur custom property reached the pseudo (computed animation-duration = 2s)",
    `duration=${midStyle.duration}`);

  // (b) computed-transform trajectory matches the curve evaluated in Node
  const traj = q1.samples
    .map((s) => ({ ct: s.ct, tx: parseTx(s.transform) }))
    .filter((s): s is { ct: number; tx: { x: number; y: number } } => s.ct !== null && s.ct > 0 && s.ct < Q1_DUR && s.tx !== null);
  check(traj.length > 60, "Q1: enough per-rAF trajectory samples to judge", `samples=${traj.length}`);
  let maxErr = 0, maxProgress = -Infinity;
  for (const s of traj) {
    const expectedX = BOX.x0 + TRAVEL * evalCurve(s.ct / Q1_DUR);
    maxErr = Math.max(maxErr, Math.abs(s.tx.x - expectedX));
    maxProgress = Math.max(maxProgress, (s.tx.x - BOX.x0) / TRAVEL);
  }
  check(maxErr < 10, "Q1: sampled transform follows the spring trajectory (computed x vs curve eval at the animation's own currentTime)",
    `maxErr=${fmt(maxErr, 2)}px over ${traj.length} samples`);
  check(maxProgress >= 1.25, "Q1: OVERSHOOT observed in computed transform — impossible for any default ease",
    `maxProgress=${fmt(maxProgress, 4)} (curve peak ${PEAK}); peak x=${fmt(BOX.x0 + TRAVEL * maxProgress)}px vs target ${MOVED_X}px`);
  info(`Q1: live #box getBoundingClientRect right after finish = (${fmt(q1.boxAfterCallback.x)}, ${fmt(q1.boxAfterCallback.y)}) — the REAL element teleports at callback time; only the overlay animates`);
  info(`Q1: phases — call→callback=${fmt(q1.marks.callback! - q1.marks.call!)}ms, callback→ready=${fmt(q1.marks.ready! - q1.marks.callback!)}ms, ready→finished=${fmt(q1.marks.finished! - q1.marks.ready!)}ms (configured 2000ms), finished promise: ${q1End}`);
  info(`Q1: UA group keyframes (from = old snapshot position): ${JSON.stringify(q1.keyframes)}`);

  // (c) control 1: disable the spring stylesheet entirely — record the UA defaults
  await reset("");
  await page.evaluate(() => { (document.getElementById("vt-style") as HTMLStyleElement).disabled = true; });
  await startMove("moved");
  await pollCt(30, 240).catch(() => null); // default is only 250ms long; best-effort
  const ctrlStyle = await snapGroupStyle();
  await waitDone();
  const ctrl = await collectRun();
  await page.evaluate(() => { (document.getElementById("vt-style") as HTMLStyleElement).disabled = false; });
  const ctrlTraj = ctrl.samples.map((s) => parseTx(s.transform)).filter((t): t is { x: number; y: number } => t !== null);
  const ctrlMaxP = Math.max(...ctrlTraj.map((t) => (t.x - BOX.x0) / TRAVEL));
  check(!ctrlStyle.timing.startsWith("linear("), "Q1 control: without our stylesheet the group uses the UA default easing",
    `timing=${ctrlStyle.timing}, duration=${ctrlStyle.duration}`);
  check(ctrlMaxP <= 1.005, "Q1 control: default easing never overshoots in computed transform (validates the overshoot detector)",
    `maxProgress=${fmt(ctrlMaxP, 4)} over ${ctrlTraj.length} samples`);

  // (c') control 2: SAME 2s duration but timing forced to `ease` — full-length run for the
  // PIXEL detector (control 1 is only 250ms, too short for a meaningful screencast window)
  await reset("");
  await page.evaluate(() => { (document.getElementById("ctrl-ease") as HTMLStyleElement).disabled = false; });
  await startMove("moved");
  await pollCt(250, 900);
  const ctrl2Style = await snapGroupStyle();
  await waitDone();
  const ctrl2 = await collectRun();
  windows.push({ name: "ctrl", from: epochOf(ctrl2.marks.call!) - 50, to: epochOf(ctrl2.marks.finished!) + 80 });
  await page.evaluate(() => { (document.getElementById("ctrl-ease") as HTMLStyleElement).disabled = true; });
  check(ctrl2Style.timing === "ease" && (ctrl2Style.duration === "2s" || ctrl2Style.duration === "2000ms"),
    "Q1 control-2: 2s run with easing forced back to `ease` (full-length pixel control)",
    `timing=${ctrl2Style.timing}, duration=${ctrl2Style.duration}`);

  // ======================= Q2 — liveness during an active transition =======================
  const Q2_DUR = 2000;
  await setDur(Q2_DUR);

  // 2A: unnamed spinner (lives inside the root's NEW snapshot)
  await reset("");
  await startMove("moved");
  const q2aEnd = await waitDone();
  const q2a = await collectRun();
  windows.push({ name: "q2a", from: epochOf(q2a.marks.call!) - 400, to: epochOf(q2a.marks.finished!) + 80 });

  // 2B: spinner carries its own view-transition-name (own snapshot pair)
  await reset("namespin");
  await startMove("namespin moved");
  await waitDone();
  const q2b = await collectRun();
  windows.push({ name: "q2b", from: epochOf(q2b.marks.call!) - 400, to: epochOf(q2b.marks.finished!) + 80 });
  await reset("");

  await cdp.send("Page.stopScreencast");
  await page.waitForTimeout(250); // let in-flight frames land

  // rAF liveness (Q2b of the question): rate during animation phase vs stall around capture
  const rafStats = (run: RunResult, label: string): { median: number; maxGapCapture: number; ticksCapture: number } => {
    const log = run.rafLog;
    const anim = log.filter((t) => t > run.marks.ready! + 50 && t < run.marks.finished! - 50);
    const deltas = anim.slice(1).map((t, i) => t - anim[i]!).sort((a, b) => a - b);
    const median = deltas[Math.floor(deltas.length / 2)] ?? NaN;
    const capWin = log.filter((t) => t >= run.marks.call! - 20 && t <= run.marks.ready! + 20);
    let maxGapCapture = 0;
    // gap measured across [call, ready] including the edges of the window
    const edges = [run.marks.call!, ...log.filter((t) => t > run.marks.call! && t < run.marks.ready!), run.marks.ready!];
    for (let i = 1; i < edges.length; i++) maxGapCapture = Math.max(maxGapCapture, edges[i]! - edges[i - 1]!);
    info(`Q2 ${label}: rAF ticks total=${log.length}, animation-phase median delta=${fmt(median, 2)}ms, ticks inside [call,ready]=${capWin.length}, max rAF gap across capture=${fmt(maxGapCapture)}ms`);
    return { median, maxGapCapture, ticksCapture: capWin.length };
  };
  const rA = rafStats(q2a, "(unnamed)");
  const rB = rafStats(q2b, "(named spinner)");
  check(rA.median < 25, "Q2b: rAF keeps firing at ~frame rate DURING the animation phase (page JS is not frozen)",
    `median inter-rAF=${fmt(rA.median, 2)}ms over ${q2a.rafLog.length} ticks`);
  info(`Q2: capture-phase rAF stall — max gap ${fmt(rA.maxGapCapture)}ms (unnamed) / ${fmt(rB.maxGapCapture)}ms (named); callback→ready = ${fmt(q2a.marks.ready! - q2a.marks.callback!)}ms / ${fmt(q2b.marks.ready! - q2b.marks.callback!)}ms`);

  // ---------- decode screencast frames post-hoc in a separate analyzer page ----------
  type FrameStat = { id: number; redLeft: number; spinColor: string; counterHash: number };
  const need = new Map<number, string>(); // frame id -> window name
  for (const w of windows) for (const f of frames) if (f.ts >= w.from && f.ts <= w.to) need.set(f.id, w.name);
  info(`screencast: ${frames.length} frames captured, ${need.size} attributed to Q1/Q2 windows`);
  check(frames.length > 100, "screencast produced a continuous frame stream (spinner forces vsync damage)", `frames=${frames.length}`);

  const analyzer = await ctx.newPage();
  const frameStats = new Map<number, FrameStat>();
  const list = frames.filter((f) => need.has(f.id));
  type Job = { id: number; b64: string };
  for (let i = 0; i < list.length; i += 40) {
    const batch: Job[] = list.slice(i, i + 40).map((f) => ({ id: f.id, b64: f.b64 }));
    const res: FrameStat[] = await analyzer.evaluate(async (jobs: Job[]) => {
      // page CSS coords == frame pixels (deviceScaleFactor: 1)
      const SPIN = { x: 100, y: 220 };            // spinner center (80,240) + (20,-20): starts in the blue quadrant
      const COUNTER = { x0: 40, y0: 300, x1: 260, y1: 330 };
      const ROWS = { y0: 30, y1: 130 };           // box travel band for red-left-edge
      const classify = (r: number, g: number, b: number): string => {
        // nearest of the four conic-gradient quadrant colors (or "other" for AA blends)
        const refs: [string, number, number, number][] = [
          ["blue", 0x00, 0x44, 0xff], ["yellow", 0xff, 0xdd, 0x00],
          ["green", 0x00, 0xcc, 0x44], ["pink", 0xff, 0x00, 0xcc]];
        let best = "other", bd = 90 * 90 * 3;
        for (const [n, rr, gg, bb] of refs) {
          const d = (r - rr) ** 2 + (g - gg) ** 2 + (b - bb) ** 2;
          if (d < bd) { bd = d; best = n; }
        }
        return best;
      };
      const out: { id: number; redLeft: number; spinColor: string; counterHash: number }[] = [];
      for (const f of jobs) {
        const bin = atob(f.b64);
        const bytes = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
        const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const w = bmp.width, h = bmp.height;
        const canvas = new OffscreenCanvas(w, h);
        const g = canvas.getContext("2d")!;
        g.drawImage(bmp, 0, 0);
        const d = g.getImageData(0, 0, w, h).data;
        const px = (x: number, y: number): [number, number, number] => {
          const k = (y * w + x) * 4; return [d[k]!, d[k + 1]!, d[k + 2]!];
        };
        // red box left edge within the travel band
        let redLeft = -1;
        outer: for (let x = 0; x < w; x += 1) {
          for (let y = ROWS.y0; y <= Math.min(ROWS.y1, h - 1); y += 4) {
            const [r, gg, b] = px(x, y);
            if (r > 180 && gg < 90 && b < 90) { redLeft = x; break outer; }
          }
        }
        // spinner probe color
        const [sr, sg, sb] = px(SPIN.x, SPIN.y);
        // counter region rolling hash
        let hash = 0;
        for (let y = COUNTER.y0; y < Math.min(COUNTER.y1, h); y += 2)
          for (let x = COUNTER.x0; x < Math.min(COUNTER.x1, w); x += 2) {
            const k = (y * w + x) * 4;
            hash = (hash * 31 + d[k]! + d[k + 1]! * 7 + d[k + 2]! * 13) | 0;
          }
        bmp.close();
        out.push({ id: f.id, redLeft, spinColor: classify(sr, sg, sb), counterHash: hash });
      }
      return out;
    }, batch);
    for (const r of res) frameStats.set(r.id, r);
  }
  await analyzer.close();

  const inWindow = (name: string): FrameStat[] =>
    frames.filter((f) => need.get(f.id) === name).map((f) => frameStats.get(f.id)).filter((x): x is FrameStat => !!x);

  // (Q1 painted proof) max red-left-edge across the spring run vs the control run
  const q1Frames = inWindow("q1").filter((f) => f.redLeft >= 0);
  const q1PaintedPeak = Math.max(...q1Frames.map((f) => f.redLeft));
  check(q1PaintedPeak >= 500,
    "Q1: PAINTED overshoot — screencast pixel scan shows the red box's left edge travels far past its 420px target",
    `painted peak x=${q1PaintedPeak}px across ${q1Frames.length} frames; analytic peak=${fmt(PEAK_X)}px; target=${MOVED_X}px`);
  const ctrlFrames = inWindow("ctrl").filter((f) => f.redLeft >= 0);
  const ctrlPaintedPeak = Math.max(...ctrlFrames.map((f) => f.redLeft));
  check(ctrlFrames.length > 60 && ctrlPaintedPeak <= MOVED_X + 2,
    "Q1 control-2: `ease` at the same 2s duration paints NO overshoot (pixel detector validated both ways)",
    `painted peak x=${ctrlPaintedPeak}px over ${ctrlFrames.length} frames (target ${MOVED_X}px)`);

  // (Q2a) does the spinner keep visually rotating during the animation phase?
  const spinChanges = (name: string, run: RunResult): { changes: number; frames: number; counterChanges: number } => {
    const w = windows.find((x) => x.name === name)!;
    const animFrom = epochOf(run.marks.ready!) + 350; // skip root/spin crossfade (250ms default)
    const animTo = epochOf(run.marks.finished!) - 50;
    const fs = frames.filter((f) => need.get(f.id) === name && f.ts >= animFrom && f.ts <= animTo)
      .map((f) => frameStats.get(f.id)).filter((x): x is FrameStat => !!x);
    let changes = 0, counterChanges = 0;
    for (let i = 1; i < fs.length; i++) {
      const a = fs[i - 1]!, b = fs[i]!;
      if (a.spinColor !== b.spinColor && b.spinColor !== "other" && a.spinColor !== "other") changes++;
      if (a.counterHash !== b.counterHash) counterChanges++;
    }
    void w;
    return { changes, frames: fs.length, counterChanges };
  };
  const sA = spinChanges("q2a", q2a);
  const sB = spinChanges("q2b", q2b);
  // 1s rotation, probe crosses a quadrant boundary every 250ms → expect ~6 changes in ~1.6s
  check(sA.changes >= 3,
    "Q2a: CSS animation elsewhere on the page KEEPS VISUALLY ADVANCING mid-transition (probe color cycles through the rotating gradient's quadrants on painted screencast frames)",
    `colorChanges=${sA.changes} over ${sA.frames} frames in the animation phase (~6 expected for a live 1s rotation)`);
  check(sA.counterChanges >= Math.floor(sA.frames * 0.5),
    "Q2a: main-thread rAF paints (counter textContent) keep LANDING ON SCREEN mid-transition",
    `counter region changed in ${sA.counterChanges}/${sA.frames - 1} consecutive frame pairs`);
  info(`Q2b (named spinner): its own ::view-transition-new — colorChanges=${sB.changes} over ${sB.frames} frames ⇒ ${sB.changes >= 3 ? "LIVE (named new-snapshots keep rendering — the blanket freeze claim only holds for OLD snapshots)" : "FROZEN (named element snapshot is static for the whole transition)"}`);
  check(sB.frames > 20, "Q2b: enough painted frames of the named-spinner run to judge", `frames=${sB.frames}`);
  // render pause around capture, measured as the largest screencast gap near the call
  const pauseGap = (name: string, run: RunResult): number => {
    const from = epochOf(run.marks.call!) - 30, to = epochOf(run.marks.ready!) + 30;
    const ts = frames.filter((f) => need.get(f.id) === name && f.ts >= from - 200 && f.ts <= to + 100).map((f) => f.ts).sort((a, b) => a - b);
    let g = 0;
    for (let i = 1; i < ts.length; i++) g = Math.max(g, ts[i]! - ts[i - 1]!);
    return g;
  };
  info(`Q2: render pause around capture (largest screencast inter-frame gap near the call; baseline vsync ≈ 16.7ms): unnamed=${fmt(pauseGap("q2a", q2a))}ms, named=${fmt(pauseGap("q2b", q2b))}ms`);
  info(`Q2a finished: ${q2aEnd}`);

  // ======================= Q3 — interrupt semantics =======================
  const Q3_DUR = 1500;
  await setDur(Q3_DUR);

  // 3a: second startViewTransition at the overshoot peak (painted x ≈ 560)
  await reset("");
  await startMove("moved");
  await pollCt(240, 340); // 16–23% of 1500ms ⇒ progress ≈ 1.30–1.37 ⇒ x ≈ 540–569
  const ir: InterruptR = await page.evaluate(() => (window as any).__vt.interrupt("moved2") as Promise<InterruptR>);
  const irEnd = await waitDone();
  await collectRun();
  const beforeI = parseTx(ir.beforeTransform)!;
  const afterI = ir.afterTransform ? parseTx(ir.afterTransform) : null;
  check(afterI !== null, "Q3a: second transition produced a group animation frame to measure", ir.secondReadyRejected ?? "");
  if (afterI) {
    const jump = Math.hypot(afterI.x - beforeI.x, afterI.y - beforeI.y);
    check(Math.abs(afterI.x - MOVED_X) < 6 && Math.abs(afterI.y - BOX.y0) < 6,
      "Q3a: HARD CUT — transition #2 starts from transition #1's END state (x=420), not from the painted mid-flight position",
      `painted before 2nd call: x=${fmt(beforeI.x)} (ct=${fmt(ir.beforeCt ?? NaN)}ms); first painted frame after: x=${fmt(afterI.x)}, y=${fmt(afterI.y)}`);
    check(jump > 80, "Q3a: the visual jump at interrupt is large and user-visible (measured px)",
      `jump=${fmt(jump)}px (from x=${fmt(beforeI.x)} to x=${fmt(afterI.x)})`);
    info(`Q3a: live #box rect the instant after the 2nd call: (${fmt(ir.liveBoxAfterCall.x)}, ${fmt(ir.liveBoxAfterCall.y)}) — DOM was already at #1's end state`);
    info(`Q3a: transition #1's finished promise: ${ir.firstFinished}; transition #2 finished: ${irEnd}`);
    info(`Q3a: transition #2 UA "from" keyframes: ${JSON.stringify(ir.secondKeyframes)}`);
  }

  // 3b: skipTransition at the overshoot peak
  await reset("");
  await startMove("moved");
  await pollCt(240, 340);
  const sk: SkipR = await page.evaluate(() => (window as any).__vt.skipNow() as Promise<SkipR>);
  await waitDone();
  await collectRun();
  const beforeS = parseTx(sk.beforeTransform)!;
  const skipJump = Math.hypot(sk.afterBoxRect.x - beforeS.x, sk.afterBoxRect.y - beforeS.y);
  check(Math.abs(sk.afterBoxRect.x - MOVED_X) < 1,
    "Q3b: skipTransition() hard-cuts to the live DOM end state (box at x=420 next frame)",
    `painted before skip: x=${fmt(beforeS.x)} (ct=${fmt(sk.beforeCt ?? NaN)}ms); live box after: x=${fmt(sk.afterBoxRect.x)}; pseudo transform after: ${sk.afterPseudoTransform}`);
  check(skipJump > 80, "Q3b: skip jump is large and user-visible (measured px)", `jump=${fmt(skipJump)}px`);

  // ======================= Q4 — input during the transition =======================
  const Q4_DUR = 1500;
  await setDur(Q4_DUR);
  const BTN = { x: 700, y: 464 }; // center of #btn (620,440,160x48)

  const inputProbe = async (): Promise<{ hover: boolean; outline: string; btnClicks: number; clicks: { targetTag: string; targetId: string }[] }> => {
    await page.mouse.move(BTN.x, BTN.y);
    await page.waitForTimeout(60);
    const hoverState = await page.evaluate(() => {
      const b = document.getElementById("btn")!;
      return { hover: b.matches(":hover"), outline: getComputedStyle(b).outlineWidth };
    });
    const before = await page.evaluate(() => {
      const S = (window as any).__vt; return { n: S.clicks.length as number, b: S.btnClicks as number };
    });
    await page.mouse.click(BTN.x, BTN.y);
    await page.waitForTimeout(80);
    const after = await page.evaluate(() => {
      const S = (window as any).__vt;
      return { clicks: (S.clicks as { targetTag: string; targetId: string }[]).slice(), btnClicks: S.btnClicks as number };
    });
    await page.mouse.move(10, 580); // park the mouse away
    return { hover: hoverState.hover, outline: hoverState.outline, btnClicks: after.btnClicks - before.b, clicks: after.clicks.slice(before.n) };
  };

  // 4a: stock behavior mid-transition
  await reset("");
  await startMove("moved");
  await pollCt(150, 500);
  const q4mid = await inputProbe();
  const stillActive = await page.evaluate(() => !(window as any).__vt.done);
  await waitDone();
  await collectRun();
  check(stillActive, "Q4: probe ran while the transition was still active", "");
  check(q4mid.btnClicks === 0,
    "Q4a: mid-transition click does NOT reach the button (overlay intercepts input)",
    `btnClicks delta=${q4mid.btnClicks}; document-level click target=${q4mid.clicks.map((c) => c.targetTag + (c.targetId ? "#" + c.targetId : "")).join(",") || "NONE (click fully swallowed)"}`);
  check(!q4mid.hover, "Q4a: :hover does not match on the button mid-transition",
    `matches(':hover')=${q4mid.hover}, outline-width=${q4mid.outline}`);
  info(`Q4a: document capture-phase listener ${q4mid.clicks.length ? `DID fire — target ${q4mid.clicks.map((c) => c.targetTag).join(",")} (input lands on the root, not the controls)` : "did NOT fire — the click never reached the document"}`);

  // 4b: escape hatches, three variants. A = the widely-cited
  // `::view-transition{pointer-events:none}` tip alone; B = opting the root out of
  // capture alone (`:root{view-transition-name:none}`); C = both together.
  const hatchRun = async (hatch: boolean, unname: boolean): Promise<Awaited<ReturnType<typeof inputProbe>> & { efp: string }> => {
    await reset("");
    await page.evaluate(({ h, u }) => {
      (document.getElementById("vt-passthrough") as HTMLStyleElement).disabled = !h;
      (document.getElementById("unname-root") as HTMLStyleElement).disabled = !u;
    }, { h: hatch, u: unname });
    await startMove("moved");
    await pollCt(150, 500);
    const efp = await page.evaluate(() => {
      const e = document.elementFromPoint(700, 464);
      return e ? e.tagName + (e.id ? "#" + e.id : "") : "null";
    });
    const probe = await inputProbe();
    await waitDone();
    await collectRun();
    await page.evaluate(() => {
      (document.getElementById("vt-passthrough") as HTMLStyleElement).disabled = true;
      (document.getElementById("unname-root") as HTMLStyleElement).disabled = true;
    });
    return { ...probe, efp };
  };
  const q4A = await hatchRun(true, false);
  const q4B = await hatchRun(false, true);
  const q4C = await hatchRun(true, true);
  check(q4A.btnClicks === 0,
    "Q4b-A: `::view-transition{pointer-events:none}` ALONE does NOT restore input (captured root content is unhittable — the cited tip is insufficient on this Chrome)",
    `btnClicks delta=${q4A.btnClicks}, hover=${q4A.hover}, elementFromPoint=${q4A.efp}`);
  check(q4B.btnClicks === 0,
    "Q4b-B: `:root{view-transition-name:none}` ALONE does NOT restore input (the fullscreen ::view-transition pseudo still intercepts)",
    `btnClicks delta=${q4B.btnClicks}, hover=${q4B.hover}, elementFromPoint=${q4B.efp}`);
  check(q4C.btnClicks === 1 && q4C.hover,
    "Q4b-C: BOTH together fully restore interactivity mid-transition (click reaches the button, :hover matches)",
    `btnClicks delta=${q4C.btnClicks}, hover=${q4C.hover}, elementFromPoint=${q4C.efp}`);

  // 4c: after the transition, input works again
  await reset("");
  const q4after = await inputProbe();
  check(q4after.btnClicks === 1 && q4after.hover,
    "Q4c: after the transition ends, click + hover work normally again",
    `btnClicks delta=${q4after.btnClicks}, hover=${q4after.hover}, outline=${q4after.outline}`);

  // ---------- artifacts ----------
  const writeFrame = (id: number | undefined, name: string): string | null => {
    if (id === undefined) return null;
    const f = frames.find((x) => x.id === id);
    if (!f) return null;
    const p = `${SCRATCH}/${name}`;
    writeFileSync(p, Buffer.from(f.b64, "base64"));
    return p;
  };
  const peakFrame = inWindow("q1").reduce<FrameStat | null>((best, f) => (f.redLeft >= 0 && (!best || f.redLeft > best.redLeft) ? f : best), null);
  const q2aFrames = frames.filter((f) => need.get(f.id) === "q2a");
  const midQ2 = q2aFrames[Math.floor(q2aFrames.length * 0.5)];
  const lateQ2 = q2aFrames[Math.floor(q2aFrames.length * 0.75)];
  const a1 = writeFrame(peakFrame?.id, "rd2-vt-painted-peak.png");
  const a2 = writeFrame(midQ2?.id, "rd2-vt-liveness-frameA.png");
  const a3 = writeFrame(lateQ2?.id, "rd2-vt-liveness-frameB.png");
  await page.screenshot({ path: `${SCRATCH}/rd2-vt-settled.png` });
  info(`artifacts: ${[midShot, a1, a2, a3, `${SCRATCH}/rd2-vt-settled.png`].filter(Boolean).join(", ")}`);
} catch (err) {
  check(false, "FATAL", String(err instanceof Error && err.stack ? err.stack : err));
} finally {
  await browser.close();
}

console.log(failed ? "\nSOME CHECKS FAILED" : "\nALL CHECKS PASSED");
process.exit(failed ? 1 : 0);
