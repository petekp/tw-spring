// rd2-heightperf-driver.ts — ROUND-2 platform spike driver.
//
// Question: the v1 default `spring-layout-height` animates height in px on the
// main thread (reflow per frame). At what card-count x CPU-throttle does that
// start dropping frames, and how does it compare to the Phase-6 compositor
// scaleY path and to `contain:layout` / `content-visibility:auto` mitigation?
//
// Method: playwright-core + system Chrome (channel:'chrome', headless; one
// headed confirmation pass at the end). The page (rd2-heightperf.html, served
// via file://) runs a per-frame rAF px spring on 1/4/12 of 30 realistic text
// cards and reports (a) natural-pipeline rAF-timestamp deltas (p50/p95/worst,
// counts >16.7ms and >33ms) + PerformanceObserver longtasks, and (b) a
// SENSITIVE probe: per-frame write + forced style/layout flush duration
// (list.offsetHeight), which resolves the reflow cost even when it fits far
// inside the frame budget. REAL CPU throttling via CDP
// Emulation.setCPUThrottlingRate, with an in-driver busy-loop efficacy check.
// A breaking-point sweep grows the list (30→600 cards) at 6x to find where the
// height spring actually starts dropping frames.
//
// Run: node docs/spikes/rd2-heightperf-driver.ts

import { chromium, type Page, type CDPSession, type Browser } from "playwright-core";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE_URL = "file://" + path.join(HERE, "rd2-heightperf.html");
const SHOT_DIR =
  "/private/tmp/claude-501/-Users-petepetrash-Code-tw-spring/0e2459f4-eb3a-44a9-a2fa-768ebf21b8be/scratchpad";
const DURATION_MS = 1400; // ~settle time of the k=170,c=12 spring

interface Scenario {
  label: string;
  mode: "height" | "scaleY";
  count: number;
  throttle: number;
  contain?: "layout" | "cv";
  listSize?: number;
  probe?: "flush";
}
interface Metrics {
  frames: number;
  wallMs: number;
  p50: number;
  p95: number;
  worst: number;
  over16_7: number;
  over33: number;
  flushP50: number;
  flushP95: number;
  flushWorst: number;
  flushMean: number;
  longtaskCount: number;
  longtaskTotalMs: number;
  longtaskMaxMs: number;
}

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

async function runScenario(page: Page, cdp: CDPSession, s: Scenario): Promise<Metrics> {
  await page.goto(PAGE_URL, { waitUntil: "load" }); // fresh DOM + render state per run
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: s.throttle });
  const opts = {
    count: s.count, mode: s.mode, contain: s.contain ?? null,
    listSize: s.listSize ?? 30, probe: s.probe ?? null,
  };
  // warm-up pass (same shape, short) so JIT/style-resolution cost lands outside the measurement
  await page.evaluate(
    (o) => (window as unknown as { runScenario: (o: object) => Promise<Metrics> }).runScenario(o),
    { ...opts, durationMs: 350 },
  );
  return page.evaluate(
    (o) => (window as unknown as { runScenario: (o: object) => Promise<Metrics> }).runScenario(o),
    { ...opts, durationMs: DURATION_MS },
  );
}

function report(s: Scenario, m: Metrics): void {
  const flush = s.probe === "flush"
    ? ` | flush mean=${m.flushMean.toFixed(2)} p50=${m.flushP50.toFixed(2)} p95=${m.flushP95.toFixed(2)} worst=${m.flushWorst.toFixed(2)}ms`
    : "";
  console.log(
    `${s.label.padEnd(36)} frames=${String(m.frames).padStart(3)} ` +
      `p50=${m.p50.toFixed(1).padStart(5)} p95=${m.p95.toFixed(1).padStart(6)} worst=${m.worst.toFixed(1).padStart(6)}ms ` +
      `>16.7=${String(m.over16_7).padStart(3)} >33=${String(m.over33).padStart(3)} ` +
      `longtasks=${m.longtaskCount}/${m.longtaskTotalMs.toFixed(0)}ms${flush}`,
  );
}

async function throttleEfficacy(page: Page, cdp: CDPSession): Promise<number[]> {
  const spin = (): Promise<number> =>
    page.evaluate(() => {
      const t0 = performance.now();
      let acc = 0;
      for (let i = 0; i < 30_000_000; i++) acc += Math.sqrt(i);
      (window as unknown as { __acc: number }).__acc = acc; // defeat DCE
      return performance.now() - t0;
    });
  const out: number[] = [];
  for (const rate of [1, 4, 6]) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    await spin(); // warmup
    out.push(await spin());
  }
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  return out;
}

const NATURAL: Scenario[] = [
  { label: "idle 0 cards @1x", mode: "height", count: 0, throttle: 1 },
  { label: "idle 0 cards @6x", mode: "height", count: 0, throttle: 6 },
  { label: "height 1/30  @1x", mode: "height", count: 1, throttle: 1 },
  { label: "height 4/30  @1x", mode: "height", count: 4, throttle: 1 },
  { label: "height 12/30 @1x", mode: "height", count: 12, throttle: 1 },
  { label: "height 1/30  @4x", mode: "height", count: 1, throttle: 4 },
  { label: "height 4/30  @4x", mode: "height", count: 4, throttle: 4 },
  { label: "height 12/30 @4x", mode: "height", count: 12, throttle: 4 },
  { label: "height 1/30  @6x", mode: "height", count: 1, throttle: 6 },
  { label: "height 4/30  @6x", mode: "height", count: 4, throttle: 6 },
  { label: "height 12/30 @6x", mode: "height", count: 12, throttle: 6 },
  { label: "scaleY 12/30 @6x", mode: "scaleY", count: 12, throttle: 6 },
  { label: "height 12/30 @6x contain:layout", mode: "height", count: 12, throttle: 6, contain: "layout" },
  { label: "height 12/30 @6x content-vis", mode: "height", count: 12, throttle: 6, contain: "cv" },
];

// Sensitive probe: forced style+layout flush duration per frame (write + read).
const FLUSH: Scenario[] = [
  { label: "FLUSH height 1/30  @1x", mode: "height", count: 1, throttle: 1, probe: "flush" },
  { label: "FLUSH height 4/30  @1x", mode: "height", count: 4, throttle: 1, probe: "flush" },
  { label: "FLUSH height 12/30 @1x", mode: "height", count: 12, throttle: 1, probe: "flush" },
  { label: "FLUSH height 1/30  @4x", mode: "height", count: 1, throttle: 4, probe: "flush" },
  { label: "FLUSH height 4/30  @4x", mode: "height", count: 4, throttle: 4, probe: "flush" },
  { label: "FLUSH height 12/30 @4x", mode: "height", count: 12, throttle: 4, probe: "flush" },
  { label: "FLUSH height 1/30  @6x", mode: "height", count: 1, throttle: 6, probe: "flush" },
  { label: "FLUSH height 4/30  @6x", mode: "height", count: 4, throttle: 6, probe: "flush" },
  { label: "FLUSH height 12/30 @6x", mode: "height", count: 12, throttle: 6, probe: "flush" },
  { label: "FLUSH scaleY 12/30 @6x", mode: "scaleY", count: 12, throttle: 6, probe: "flush" },
  { label: "FLUSH height 12/30 @6x contain", mode: "height", count: 12, throttle: 6, contain: "layout", probe: "flush" },
  { label: "FLUSH height 12/30 @6x cv", mode: "height", count: 12, throttle: 6, contain: "cv", probe: "flush" },
  // bigger lists: costs rise above the 0.1ms timer floor → resolvable multipliers
  { label: "FLUSH height 12/300 @1x", mode: "height", count: 12, throttle: 1, listSize: 300, probe: "flush" },
  { label: "FLUSH height 12/300 @6x", mode: "height", count: 12, throttle: 6, listSize: 300, probe: "flush" },
  { label: "FLUSH height 12/300 @6x contain", mode: "height", count: 12, throttle: 6, listSize: 300, contain: "layout", probe: "flush" },
  { label: "FLUSH height 12/300 @6x cv", mode: "height", count: 12, throttle: 6, listSize: 300, contain: "cv", probe: "flush" },
  { label: "FLUSH height 12/600 @6x", mode: "height", count: 12, throttle: 6, listSize: 600, probe: "flush" },
  { label: "FLUSH scaleY 12/600 @6x", mode: "scaleY", count: 12, throttle: 6, listSize: 600, probe: "flush" },
];

// Where DOES it break? Grow total list size (reflow scope) at the worst cell.
const SWEEP: Scenario[] = [
  { label: "SWEEP height 12/600 @1x", mode: "height", count: 12, throttle: 1, listSize: 600 },
  { label: "SWEEP height 12/30  @6x", mode: "height", count: 12, throttle: 6, listSize: 30 },
  { label: "SWEEP height 12/120 @6x", mode: "height", count: 12, throttle: 6, listSize: 120 },
  { label: "SWEEP height 12/300 @6x", mode: "height", count: 12, throttle: 6, listSize: 300 },
  { label: "SWEEP height 12/600 @6x", mode: "height", count: 12, throttle: 6, listSize: 600 },
  { label: "SWEEP scaleY 12/600 @6x", mode: "scaleY", count: 12, throttle: 6, listSize: 600 },
  { label: "SWEEP height 12/600 @6x cv", mode: "height", count: 12, throttle: 6, listSize: 600, contain: "cv" },
];

async function runMatrix(browser: Browser, headless: boolean, scenarios: Scenario[]): Promise<Map<string, Metrics>> {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const out = new Map<string, Metrics>();
  if (headless) {
    const [t1, t4, t6] = await throttleEfficacy(page, cdp);
    console.log(`throttle efficacy (30M-iter busy loop): 1x=${t1!.toFixed(1)}ms 4x=${t4!.toFixed(1)}ms 6x=${t6!.toFixed(1)}ms`);
    assert(t4! / t1! > 3 && t6! / t1! > 4.5, "CDP CPU throttle is REAL (busy-loop scales ~rate)",
      `ratios ${(t4! / t1!).toFixed(2)}x @4x, ${(t6! / t1!).toFixed(2)}x @6x`);
  }
  for (const s of scenarios) {
    const m = await runScenario(page, cdp, s);
    out.set(s.label, m);
    report(s, m);
  }
  if (headless) {
    // --- screenshots (non-measured passes; measurement is never perturbed) --
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await page.goto(PAGE_URL, { waitUntil: "load" });
    await page.screenshot({ path: path.join(SHOT_DIR, "rd2-heightperf-baseline.png") });
    await page.evaluate(
      (o) => (window as unknown as { startAnimationOnly: (o: object) => boolean }).startAnimationOnly(o),
      { count: 12, mode: "height", durationMs: DURATION_MS, contain: null, listSize: 30 },
    );
    await page.waitForTimeout(180); // mid-spring (~overshoot region)
    await page.screenshot({ path: path.join(SHOT_DIR, "rd2-heightperf-midflight-12cards.png") });
    await page.waitForTimeout(DURATION_MS);
    await page.screenshot({ path: path.join(SHOT_DIR, "rd2-heightperf-settled-12cards.png") });
  }
  await ctx.close();
  return out;
}

// ---------------------------------------------------------------------------
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  console.log(`# Chrome ${browser.version()} — headless, file:// page, CDP CPU throttle, ${DURATION_MS}ms runs\n`);
  console.log("== natural pipeline (rAF deltas; saturates at vsync floor when under budget) ==");
  const natural = await runMatrix(browser, true, NATURAL);
  console.log("\n== forced-flush probe (per-frame write + style/layout flush duration) ==");
  const flush = await runMatrix(browser, true, FLUSH);
  console.log("\n== breaking-point sweep: total list size grows, 12 cards animate, 6x throttle ==");
  const sweep = await runMatrix(browser, true, SWEEP);

  // --- harness sanity assertions -------------------------------------------
  const idle1x = natural.get("idle 0 cards @1x")!;
  assert(idle1x.p95 - idle1x.p50 < 4, "idle rAF cadence is stable (p95-p50 < 4ms)",
    `idle p50=${idle1x.p50.toFixed(2)}ms p95=${idle1x.p95.toFixed(2)}ms → observed ~${(1000 / idle1x.p50).toFixed(0)}Hz`);
  assert([...natural.values(), ...flush.values(), ...sweep.values()].every((m) => m.frames > 20),
    "every run produced enough frames for percentiles");
  // NOTE on throttle mechanics (observed): the CDP throttle suspends the
  // renderer in coarse quanta rather than slowing every operation, so a 16ms
  // busy-loop scales ~6x while a sub-ms layout flush often completes inside a
  // run quantum (300-card flush mean: 0.14ms @1x → ~0.26ms @6x, only ~1.9x).
  // The load-bearing check is therefore the measured END-TO-END phenomenon:
  // at the breaking cell the height spring misses vsync beats while the same
  // writes as compositor scaleY stay clean.
  const s600h = sweep.get("SWEEP height 12/600 @6x")!;
  const s600t = sweep.get("SWEEP scaleY 12/600 @6x")!;
  assert(s600h.over16_7 >= 10 && s600t.over16_7 <= 2,
    "breaking cell found: height 12/600 @6x misses vsync beats; scaleY same-cell stays clean",
    `height >16.7ms=${s600h.over16_7} (p95=${s600h.p95.toFixed(1)}ms) vs scaleY >16.7ms=${s600t.over16_7} (p95=${s600t.p95.toFixed(1)}ms)`);
  const f300_1x = flush.get("FLUSH height 12/300 @1x")!;
  const f300_6x = flush.get("FLUSH height 12/300 @6x")!;
  console.log(`note: 300-card flush mean 1x=${f300_1x.flushMean.toFixed(2)}ms vs 6x=${f300_6x.flushMean.toFixed(2)}ms (throttle multiplier on sub-ms tasks is coarse, not linear)`);
} catch (err) {
  assert(false, "FATAL(headless)", String(err instanceof Error ? err.stack : err));
} finally {
  await browser.close();
}

// --- headed confirmation: real-display vsync pacing for the key cells --------
// Headless rAF pacing is synthetic; confirm the worst cells against a real
// compositor/display. This launches OUR OWN Chrome instance (not the user's).
const headedBrowser = await chromium.launch({ channel: "chrome", headless: false });
try {
  console.log("\n== headed confirmation (real display vsync) ==");
  await runMatrix(headedBrowser, false, [
    { label: "HEADED idle 0 cards @1x", mode: "height", count: 0, throttle: 1 },
    { label: "HEADED height 12/30 @6x", mode: "height", count: 12, throttle: 6 },
    { label: "HEADED height 12/300 @6x", mode: "height", count: 12, throttle: 6, listSize: 300 },
    { label: "HEADED height 12/600 @6x", mode: "height", count: 12, throttle: 6, listSize: 600 },
    { label: "HEADED scaleY 12/600 @6x", mode: "scaleY", count: 12, throttle: 6, listSize: 600 },
  ]);
} catch (err) {
  assert(false, "FATAL(headed)", String(err instanceof Error ? err.stack : err));
} finally {
  await headedBrowser.close();
}

console.log(failed ? "\nHARNESS FAILED" : "\nHARNESS OK — measurements above are trustworthy");
process.exit(failed ? 1 : 0);
