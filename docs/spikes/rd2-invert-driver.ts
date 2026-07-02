// rd2-invert-driver.ts — ROUND-2 spike: same-task FLIP invert ⇒ no flash frame (§3.1).
//
// docs/layout-animation-design.md §3.1 claims that because last() writes the inverse
// transform synchronously in the same task as the DOM mutation, the browser never
// paints the un-inverted layout. That was asserted, never executed. This driver
// measures it on real Chrome with TWO independent detectors:
//
//   1. OBJECTIVE painted pixels — CDP Page.startScreencast captures every composited
//      frame; each frame is decoded (createImageBitmap + OffscreenCanvas in a separate
//      analyzer page, post-hoc so decoding never perturbs test timing) and scanned for
//      red pixels in the box's x-column. A "flash frame" = any frame whose red region's
//      top edge sits >200px below baseline (baseline top=100, mutated top=500).
//      The page's rAF color ticker forces a composited frame every vsync, so zero
//      flash frames means "frames were painted, none showed the un-inverted layout" —
//      not "nothing was captured".
//   2. rAF sampling — a persistent in-page rAF loop records the box's painted top
//      (getBoundingClientRect, which includes the transform) every frame.
//
// Detector validation (controls that SHOULD flash):
//   double-raf  — invert deferred two rAFs ⇒ exactly ONE un-inverted painted frame.
//                 Catching it proves single-frame sensitivity.
//   timeout50   — invert deferred 50ms ⇒ ~3 un-inverted frames.
// If the controls don't flash, the detector is inconclusive and this script FAILS.
//
// Run: node docs/spikes/rd2-invert-driver.ts

import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";

const SCRATCH = "/private/tmp/claude-501/-Users-petepetrash-Code-tw-spring/0e2459f4-eb3a-44a9-a2fa-768ebf21b8be/scratchpad";
mkdirSync(SCRATCH, { recursive: true });

const VIEW = { width: 640, height: 800 };
const BOX_X0 = 100, BOX_X1 = 200;   // box's x-range in CSS px (stage pad-left 100, width 100)
const DELTA = 400;                   // layout jump the spacer causes
const FLASH_PAST = 200;              // painted top > baseline+200 ⇒ counts as un-inverted

let failed = false;
const check = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};
const info = (msg: string): void => { console.log(`INFO  ${msg}`); };

type RawFrame = { id: number; b64: string; ts: number };
type Ev = { cond: string; firstTop: number; lastTop: number; dy: number; mutT: number; invT: number };
type Sample = { t: number; top: number };
type Trial = {
  cond: string; run: number; holdMs: number;
  wStart: number; wEnd: number; pStart: number; pEnd: number;
  ev: Ev; samples: Sample[]; frameIds: number[];
};
type FrameStat = { id: number; w: number; h: number; minY: number; maxY: number; red: number };
type FrameJob = { id: number; b64: string; bx0: number; bx1: number; cssW: number; cssH: number };

const browser = await chromium.launch({ channel: "chrome", headless: true });
const version = browser.version();
info(`browser.version() = ${version} (playwright-core channel:'chrome', headless)`);

const frames: RawFrame[] = [];
const trials: Trial[] = [];
let baseTop = NaN;

try {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { console.log("PAGEERROR", e); failed = true; });
  await page.goto(new URL("rd2-invert.html", import.meta.url).href);

  // --- screencast: every composited frame, PNG, acked immediately -----------
  const cdp = await ctx.newCDPSession(page);
  cdp.on("Page.screencastFrame", (p) => {
    const q = p as { data: string; sessionId: number; metadata?: { timestamp?: number } };
    frames.push({
      id: frames.length,
      b64: q.data,
      ts: q.metadata?.timestamp ? q.metadata.timestamp * 1000 : Date.now(),
    });
    void cdp.send("Page.screencastFrameAck", { sessionId: q.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
  await page.waitForTimeout(500); // let ticker + screencast spin up

  baseTop = await page.evaluate(() => (window as any).__reset() as number);
  check(Math.abs(baseTop - 100) < 2, "baseline: box layout top = 100px (no spacer, no transform)", `top=${baseTop}`);

  const runTrial = async (cond: string, run: number, holdMs: number): Promise<Trial> => {
    await page.evaluate(() => (window as any).__reset());
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    await page.waitForTimeout(120);
    const pStart = await page.evaluate(() => performance.now());
    const wStart = Date.now();
    await page.evaluate((c) => { (window as any).__condition = c; }, cond);
    await page.click("#go"); // real input: button-triggered mutation
    await page.waitForTimeout(holdMs);
    const pEnd = await page.evaluate(() => performance.now());
    const wEnd = Date.now();
    const { samples, ev } = await page.evaluate(({ s, e }) => {
      const w = window as any;
      return {
        samples: (w.__samples as { t: number; top: number }[]).filter((x) => x.t >= s - 1 && x.t <= e + 1),
        ev: w.__events[w.__events.length - 1],
      };
    }, { s: pStart, e: pEnd });
    const t: Trial = { cond, run, holdMs, wStart, wEnd, pStart, pEnd, ev, samples, frameIds: [] };
    trials.push(t);
    return t;
  };

  const MAIN: [string, string][] = [
    ["same-task", "mutate + invert in ONE synchronous task (§3.1 claim)"],
    ["same-task-block-after", "mutate + invert, then 100ms busy block (same task)"],
    ["same-task-block-between", "mutate, 100ms busy block, THEN invert (same task)"],
    ["microtask", "invert deferred one microtask (queueMicrotask)"],
    ["raf", "invert deferred to next rAF (runs pre-paint)"],
    ["double-raf", "CONTROL: invert after two rAFs — expect exactly 1 flash frame"],
    ["timeout50", "CONTROL: invert after setTimeout(50) — expect ~3 flash frames"],
  ];
  for (const [cond] of MAIN) await runTrial(cond, 0, 450);

  const T0_REPS = 25;
  for (let i = 0; i < T0_REPS; i++) await runTrial("timeout0", i, 260);

  await cdp.send("Page.stopScreencast");
  await page.waitForTimeout(200); // let in-flight frames land

  // --- attribute frames to trials by capture timestamp ----------------------
  const need = new Set<number>();
  for (const t of trials) {
    for (const f of frames) {
      if (f.ts >= t.wStart - 5 && f.ts <= t.wEnd + 80) { t.frameIds.push(f.id); need.add(f.id); }
    }
  }
  info(`screencast frames captured=${frames.length}, attributed to trials=${need.size}`);
  check(frames.length > 100, "screencast produced a continuous frame stream (ticker forcing vsync damage)", `frames=${frames.length}`);

  // --- decode + scan frames in a separate analyzer page (post-hoc) ----------
  const analyzer = await ctx.newPage();
  const frameStats = new Map<number, FrameStat>();
  const list = frames.filter((f) => need.has(f.id));
  for (let i = 0; i < list.length; i += 40) {
    const batch: FrameJob[] = list.slice(i, i + 40).map((f) => ({
      id: f.id, b64: f.b64, bx0: BOX_X0, bx1: BOX_X1, cssW: VIEW.width, cssH: VIEW.height,
    }));
    const res: FrameStat[] = await analyzer.evaluate(async (jobs: FrameJob[]) => {
      const out: { id: number; w: number; h: number; minY: number; maxY: number; red: number }[] = [];
      for (const f of jobs) {
        const bin = atob(f.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const w = bmp.width, h = bmp.height;
        const canvas = new OffscreenCanvas(w, h);
        const g = canvas.getContext("2d");
        if (!g) throw new Error("no 2d context");
        g.drawImage(bmp, 0, 0);
        const d = g.getImageData(0, 0, w, h).data;
        const sx = w / f.cssW, sy = h / f.cssH;
        const x0 = Math.max(0, Math.floor(f.bx0 * sx) + 2);
        const x1 = Math.min(w - 1, Math.ceil(f.bx1 * sx) - 2);
        let minY = -1, maxY = -1, red = 0;
        for (let y = 0; y < h; y++) {
          let rowRed = false;
          for (let x = x0; x <= x1; x += 2) {
            const i = (y * w + x) * 4;
            if (d[i] > 180 && d[i + 1] < 100 && d[i + 2] < 100) { rowRed = true; red++; }
          }
          if (rowRed) { if (minY < 0) minY = y; maxY = y; }
        }
        bmp.close();
        out.push({ id: f.id, w, h, minY: minY < 0 ? -1 : minY / sy, maxY: maxY < 0 ? -1 : maxY / sy, red });
      }
      return out;
    }, batch);
    for (const r of res) frameStats.set(r.id, r);
  }

  // --- per-trial verdicts ----------------------------------------------------
  const flashThreshold = baseTop + FLASH_PAST;
  type Verdict = {
    total: number; withRed: number; flash: number; maxPaintedTop: number;
    samplesAtB: number; invDelayMs: number; flashIds: number[];
  };
  const evalTrial = (t: Trial): Verdict => {
    const fs = t.frameIds.map((id) => frameStats.get(id)).filter((x): x is FrameStat => !!x);
    const withRed = fs.filter((f) => f.minY >= 0);
    const flash = withRed.filter((f) => f.minY > flashThreshold);
    const maxPaintedTop = withRed.length ? Math.max(...withRed.map((f) => f.minY)) : NaN;
    const samplesAtB = t.samples.filter((s) => s.top > flashThreshold).length;
    return {
      total: fs.length, withRed: withRed.length, flash: flash.length, maxPaintedTop,
      samplesAtB, invDelayMs: t.ev.invT - t.ev.mutT, flashIds: flash.map((f) => f.id),
    };
  };

  const byCond = (c: string): Trial[] => trials.filter((t) => t.cond === c);
  const verdicts = new Map<string, Verdict>();
  for (const [cond, label] of MAIN) {
    const t = byCond(cond)[0]!;
    const v = evalTrial(t);
    verdicts.set(cond, v);
    // sanity: the mutation really moved layout by exactly DELTA and invert wrote -DELTA
    check(t.ev.lastTop - t.ev.firstTop === DELTA && t.ev.dy === -DELTA,
      `${cond}: mutation moved layout +${DELTA}px and invert wrote ${-DELTA}px`,
      `first=${t.ev.firstTop} last=${t.ev.lastTop} dy=${t.ev.dy}`);
    check(v.total >= 6, `${cond}: enough painted frames captured in window to judge`, `frames=${v.total}`);
    info(`${cond}: ${label}`);
    info(`  frames=${v.total} withRed=${v.withRed} FLASH=${v.flash} maxPaintedTop=${v.maxPaintedTop.toFixed(1)} rafSamplesAtB=${v.samplesAtB} mut→inv=${v.invDelayMs.toFixed(2)}ms`);
  }

  // (1) + (3): the §3.1 invariant conditions — must never flash on EITHER detector
  for (const cond of ["same-task", "same-task-block-after", "same-task-block-between", "microtask"]) {
    const v = verdicts.get(cond)!;
    check(v.flash === 0, `${cond}: ZERO un-inverted painted frames (screencast pixel scan)`,
      `flashFrames=${v.flash}/${v.total}, maxPaintedTop=${v.maxPaintedTop.toFixed(1)} (flash would be >${flashThreshold})`);
    check(v.samplesAtB === 0, `${cond}: ZERO rAF samples saw the un-inverted position`,
      `samplesAtB=${v.samplesAtB}/${byCond(cond)[0]!.samples.length}`);
  }

  // rAF-boundary condition: rAF runs pre-paint, so PAINTED flash expected zero even
  // though the sampler (an earlier-registered rAF callback) observes the gap.
  {
    const v = verdicts.get("raf")!;
    check(v.flash === 0, "raf: single-rAF invert never PAINTS un-inverted (rAF runs pre-paint)",
      `flashFrames=${v.flash}, rafSamplesAtB=${v.samplesAtB} (sampler CAN see the gap pre-paint)`);
    info(`raf: sampler saw ${v.samplesAtB} un-inverted rAF sample(s) yet 0 painted flash frames — rAF-observed ≠ painted`);
  }

  // (2) controls: detector MUST catch the deliberate flash or the nulls are inconclusive
  {
    const vd = verdicts.get("double-raf")!;
    check(vd.flash >= 1, "CONTROL double-raf: detector caught the single-frame flash (validates 1-frame sensitivity)",
      `flashFrames=${vd.flash}, maxPaintedTop=${vd.maxPaintedTop.toFixed(1)}`);
    const v50 = verdicts.get("timeout50")!;
    check(v50.flash >= 2, "CONTROL timeout50: detector caught the multi-frame flash",
      `flashFrames=${v50.flash}, maxPaintedTop=${v50.maxPaintedTop.toFixed(1)}, rafSamplesAtB=${v50.samplesAtB}`);
  }

  // timeout0: a RACE — measure the flash rate rather than asserting either way
  {
    const reps = byCond("timeout0");
    const vs = reps.map(evalTrial);
    const flashed = vs.filter((v) => v.flash > 0).length;
    const sampledB = vs.filter((v) => v.samplesAtB > 0).length;
    const delays = vs.map((v) => v.invDelayMs);
    const mean = delays.reduce((a, b) => a + b, 0) / delays.length;
    info(`timeout0 × ${reps.length}: painted flash in ${flashed}/${reps.length} runs; rAF-observed gap in ${sampledB}/${reps.length}; mut→inv delay mean=${mean.toFixed(2)}ms range=[${Math.min(...delays).toFixed(2)}, ${Math.max(...delays).toFixed(2)}]ms`);
    for (const t of reps) {
      if (t.ev.lastTop - t.ev.firstTop !== DELTA) { check(false, `timeout0 run ${t.run}: mutation delta wrong`, `${t.ev.lastTop - t.ev.firstTop}`); }
    }
  }

  // --- artifacts -------------------------------------------------------------
  const writeFrame = (id: number | undefined, name: string): string | null => {
    if (id === undefined) return null;
    const f = frames.find((x) => x.id === id);
    if (!f) return null;
    const p = `${SCRATCH}/${name}`;
    writeFileSync(p, Buffer.from(f.b64, "base64"));
    return p;
  };
  const sameTaskTrial = trials.find((t) => t.cond === "same-task")!;
  const steadyId = sameTaskTrial.frameIds.find((id) => {
    const f = frameStats.get(id);
    return !!f && f.minY >= 0 && f.minY < baseTop + 50;
  });
  const p1 = writeFrame(steadyId, "rd2-invert-sametask-frame.png");
  const p2 = writeFrame(verdicts.get("timeout50")!.flashIds[0], "rd2-invert-flash-timeout50.png");
  const p3 = writeFrame(verdicts.get("double-raf")!.flashIds[0], "rd2-invert-flash-doubleraf.png");
  await page.screenshot({ path: `${SCRATCH}/rd2-invert-page.png` });
  info(`artifacts: ${[p1, p2, p3, `${SCRATCH}/rd2-invert-page.png`].filter(Boolean).join(", ")}`);
} catch (err) {
  check(false, "FATAL", String(err instanceof Error && err.stack ? err.stack : err));
} finally {
  await browser.close();
}

console.log(failed ? "\nSOME CHECKS FAILED" : "\nALL CHECKS PASSED");
process.exit(failed ? 1 : 0);
