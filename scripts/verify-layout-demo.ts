// Headless verification for layout.html (the layout-animation showcase).
//   node scripts/verify-layout-demo.ts [url]
// Requires the vite dev server running (npm run dev → http://localhost:5173).
//
// House rule (memory: test-the-view-not-the-model): assert on PAINTED geometry
// (getBoundingClientRect), never on animator internals. Each demo must ANIMATE —
// i.e. pass through an intermediate position/height — not jump/pop to the end.
import { chromium } from "playwright-core";

const url: string = process.argv[2] || "http://localhost:5173/layout.html";
const errors: string[] = [];

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 1400 } });
  const ignorable = (s: string) => /favicon\.ico/.test(s); // browser auto-request, not our bug
  page.on("console", (m) => m.type() === "error" && !ignorable(m.text()) && errors.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => !ignorable(e.message) && errors.push(`pageerror: ${e.message}`));

  await page.goto(url, { waitUntil: "load" });
  await page.waitForTimeout(300);

  // Track an element's PAINTED distance from its starting position across frames
  // after clicking `sel`. Returns { moved, sawMid } — sawMid proves it animated
  // (was caught strictly between start and end) rather than teleporting.
  async function trackMove(sel: string, targetSel: string, frames = 70) {
    return page.evaluate(
      async ({ sel, targetSel, frames }) => {
        const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
        const t = document.querySelector(targetSel) as HTMLElement;
        const r0 = t.getBoundingClientRect();
        const sx = r0.left, sy = r0.top;
        const d = () => {
          const r = t.getBoundingClientRect();
          return Math.hypot(r.left - sx, r.top - sy);
        };
        (document.querySelector(sel) as HTMLElement).click();
        const dist: number[] = [];
        for (let i = 0; i < frames; i++) { await raf(); dist.push(d()); }
        const end = dist[dist.length - 1];
        return {
          moved: end,
          first: dist[0],
          sawMid: dist.some((v) => v > 4 && v < end - 4), // caught mid-flight
        };
      },
      { sel, targetSel, frames }
    );
  }

  // Track an element's PAINTED height across frames after clicking `sel`.
  async function trackHeight(sel: string, targetSel: string, frames = 80) {
    return page.evaluate(
      async ({ sel, targetSel, frames }) => {
        const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
        const t = document.querySelector(targetSel) as HTMLElement;
        const h = () => t.getBoundingClientRect().height;
        const old = h();
        (document.querySelector(sel) as HTMLElement).click();
        const hs: number[] = [];
        for (let i = 0; i < frames; i++) { await raf(); hs.push(h()); }
        const end = hs[hs.length - 1];
        const lo = Math.min(old, end), hi = Math.max(old, end);
        let maxDrop = 0;
        for (let i = 1; i < hs.length; i++) maxDrop = Math.max(maxDrop, Math.abs(hs[i] - hs[i - 1]));
        return {
          old, end, first: hs[0],
          sawMid: hs.some((v) => v > lo + 4 && v < hi - 4),
        };
      },
      { sel, targetSel, frames }
    );
  }

  // 01 · Reorder — reverse deterministically moves tile "A" from slot 0 → slot 7.
  const revBtn = '[data-reorder="reverse"]';
  const tileA = "#reorder-grid .tile:first-child"; // "A" starts first
  const r1 = await trackMove(revBtn, tileA);
  assert(r1.moved > 40, "01 reorder: tile A travels to its new slot", `moved ${r1.moved.toFixed(0)}px`);
  assert(r1.first < r1.moved - 10, "01 reorder: no pop — first frame near the OLD position", `first ${r1.first.toFixed(0)}px`);
  assert(r1.sawMid, "01 reorder: tile animates through intermediate positions (spring, not jump)");

  // 02 · Grid ⇄ List — the FIRST tile sits at the container origin in both
  // layouts (a near-fixed point), so track the LAST tile, which relocates most.
  const m1 = await trackMove("#mode-toggle", "#modes-grid .tile:last-child");
  assert(m1.moved > 20, "02 grid⇄list: a tile relocates on toggle", `moved ${m1.moved.toFixed(0)}px`);
  assert(m1.sawMid, "02 grid⇄list: tiles animate between arrangements");

  // 03 · Add — inserting a row at the top pushes the existing first row down.
  const firstRowBefore = "#list-rows .row:first-child";
  const a1 = await trackMove("#list-add", firstRowBefore);
  assert(a1.moved > 20, "03 add: existing rows slide down to make room", `moved ${a1.moved.toFixed(0)}px`);
  assert(a1.sawMid, "03 add: neighbors animate (spring), not snap");
  const rowCount = await page.evaluate(() => document.querySelectorAll("#list-rows .row").length);
  assert(rowCount === 5, "03 add: a row was inserted", `${rowCount} rows`);

  // 04 · Expand — height springs UP as content is revealed.
  const e1 = await trackHeight("#expand-toggle", "#expand-card");
  assert(e1.end > e1.old + 30, "04 expand: card grows to the new natural height", `${e1.old.toFixed(0)}→${e1.end.toFixed(0)}px`);
  assert(e1.first < e1.old + 20, "04 expand: no pop — first frame near the OLD height", `first ${e1.first.toFixed(0)}px`);
  assert(e1.sawMid, "04 expand: height animates through intermediate values");

  // 05 · Content-driven — appending a paragraph springs the height with NO animate() call.
  const g1 = await trackHeight("#grow-add", "#grow-card");
  assert(g1.end > g1.old + 10, "05 content-driven: card springs taller when content is appended", `${g1.old.toFixed(0)}→${g1.end.toFixed(0)}px`);
  assert(g1.sawMid, "05 content-driven: passive .observe() animates the height (no imperative call)");

  // console hygiene
  assert(errors.length === 0, "no console/page errors", errors.slice(0, 3).join(" | "));

  // capture a screenshot for the human
  const shot = "/private/tmp/claude-501/-Users-petepetrash-Code-tw-spring/0e2459f4-eb3a-44a9-a2fa-768ebf21b8be/scratchpad/layout-demo.png";
  await page.screenshot({ path: shot, fullPage: true });
  console.log(`\nscreenshot → ${shot}`);

  const total = 14;
  console.log(failed ? "\n✗ verify-layout-demo FAILED" : `\n✓ verify-layout-demo passed (${total} checks)`);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
