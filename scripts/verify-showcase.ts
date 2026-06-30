// Headless verification for showcase.html.
//   node scripts/verify-showcase.mjs [url]
// Checks: no console/page errors, every demo initialized, the spring ticker
// actually runs (needle auto-sweeps), and the thesis holds — green carries
// velocity through a redirect while blue (CSS) restarts from a standstill.
import { chromium } from "playwright-core";

const url: string = process.argv[2] || "http://localhost:5173/showcase.html";
const errors: string[] = [];

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } });
page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

await page.goto(url, { waitUntil: "load" });
await page.waitForTimeout(900); // let tier-1 enters settle + ticker spin up

interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
}
const results: CheckResult[] = [];
const ok = (name: string, cond: unknown, detail = ""): number => results.push({ name, pass: !!cond, detail });

// 1) elements + init -------------------------------------------------------
const counts = await page.evaluate(() => ({
  tiles: document.querySelectorAll("#stage-stagger .tile").length,
  tilesIn: document.querySelectorAll("#stage-stagger .tile.in").length,
  swipeRows: document.querySelectorAll("#stage-swipe .swipe-row").length,
  segs: document.querySelectorAll("#segmented .seg").length,
  hasNeedle: !!document.getElementById("needle"),
  // bindTransform must have killed the CSS transition on runtime elements
  flingTP: getComputedStyle(document.getElementById("fling-puck")!).transitionProperty,
  rtDotTP: getComputedStyle(document.getElementById("redirect-rt")!).transitionProperty,
}));
ok("stagger built 12 tiles", counts.tiles === 12, `${counts.tiles}`);
ok("stagger tiles entered", counts.tilesIn === 12, `${counts.tilesIn}/12 .in`);
ok("swipe built rows", counts.swipeRows === 4, `${counts.swipeRows}`);
ok("pill has segments", counts.segs === 4, `${counts.segs}`);
ok("needle present", counts.hasNeedle);
ok("runtime owns transform (fling)", counts.flingTP === "none", counts.flingTP);
ok("runtime owns transform (redirect)", counts.rtDotTP === "none", counts.rtDotTP);

// helper: read painted translateX/Y/rotate of an element
async function paint(id: string): Promise<{ x: number; y: number; angle: number }> {
  return page.evaluate((id) => {
    const el = document.getElementById(id)!;
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return { x: m.m41, y: m.m42, angle: (Math.atan2(m.m21, m.m11) * 180) / Math.PI };
  }, id);
}

// 2) the ticker runs: needle auto-sweeps -----------------------------------
const n0 = await paint("needle");
await page.waitForTimeout(700);
const n1 = await paint("needle");
ok("needle auto-sweeps (ticker live)", Math.abs(n1.angle - n0.angle) > 1, `Δ${(n1.angle - n0.angle).toFixed(1)}°`);

// 3) pill moves on tap -----------------------------------------------------
const p0 = await paint("seg-pill");
await page.evaluate(() => (document.querySelectorAll("#segmented .seg")[3] as HTMLElement).click());
await page.waitForTimeout(450);
const p1 = await paint("seg-pill");
ok("pill slides to tab", Math.abs(p1.x - p0.x) > 30, `Δx ${(p1.x - p0.x).toFixed(0)}px`);

// 4) THE THESIS: momentum through a redirect -------------------------------
// click far right, let both travel, then redirect left mid-flight. Measure how
// far each travels PAST its position-at-redirect in the original (right) dir.
const thesis = await page.evaluate(async () => {
  const stage = document.getElementById("stage-redirect")!;
  const r = stage.getBoundingClientRect();
  const send = (clientX: number) =>
    stage.dispatchEvent(new PointerEvent("pointerdown", { clientX, clientY: r.top + r.height / 2, bubbles: true, pointerId: 1 }));
  const xOf = (id: string) => new DOMMatrixReadOnly(getComputedStyle(document.getElementById(id)!).transform).m41;
  const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));

  send(r.left + r.width - 20); // launch hard right
  await wait(110); // both now moving right
  const rtAt = xOf("redirect-rt");
  const cssAt = xOf("redirect-css");
  send(r.left + 20); // redirect hard left, mid-flight

  let rtMax = rtAt, cssMax = cssAt;
  for (let i = 0; i < 40; i++) {
    await wait(16);
    rtMax = Math.max(rtMax, xOf("redirect-rt"));
    cssMax = Math.max(cssMax, xOf("redirect-css"));
  }
  return { rtCarry: rtMax - rtAt, cssCarry: cssMax - cssAt };
});
ok(
  "green carries momentum through redirect",
  thesis.rtCarry > thesis.cssCarry + 8,
  `green +${thesis.rtCarry.toFixed(0)}px vs css +${thesis.cssCarry.toFixed(0)}px past redirect`
);

// 5) screenshot for visual review -----------------------------------------
await page.screenshot({ path: "showcase-verify.png", fullPage: true });

ok("no console/page errors", errors.length === 0, errors.join(" | "));

await browser.close();

// report -------------------------------------------------------------------
let failed = 0;
for (const r of results) {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  — ${r.detail}` : ""}`);
  if (!r.pass) failed++;
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
console.log("screenshot → showcase-verify.png");
process.exit(failed ? 1 : 0);
