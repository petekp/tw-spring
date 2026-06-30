// Regression test for the stagger-replay bug.
//   node scripts/repro-stagger.mjs
// Asserts replay actually (1) hides + re-reveals the tiles, (2) preserves the
// per-tile stagger (tile 11 reveals after tile 0 — the part the fix protects),
// and (3) survives a rapid double-click without stranding tiles hidden.
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
await page.goto("http://localhost:5173/showcase.html", { waitUntil: "load" });
await page.waitForTimeout(1200); // initial reveal settles → all tiles opacity 1

const op = (i: number): Promise<number> =>
  page.evaluate(
    (i: number) => parseFloat(getComputedStyle(document.querySelectorAll("#stage-stagger .tile")[i] as Element).opacity),
    i
  );

interface Result {
  name: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
const ok = (name: string, cond: unknown, detail = ""): unknown => (results.push({ name, pass: !!cond, detail }), cond);

// --- 1) replay hides then re-reveals -------------------------------------
await page.click('[data-replay="stagger"]');
let min = 1;
for (let i = 0; i < 30; i++) {
  await page.waitForTimeout(16);
  min = Math.min(min, await op(6));
}
ok("replay resets tiles to hidden", min < 0.3, `min opacity ${min.toFixed(2)}`);
await page.waitForTimeout(900);
ok("replay settles back to visible", (await op(6)) > 0.95, `final ${(await op(6)).toFixed(2)}`);

// --- 2) per-tile stagger survives replay ---------------------------------
// Right after a replay, the first tile should be further along than the last.
await page.click('[data-replay="stagger"]');
await page.waitForTimeout(120); // mid-reveal: early tiles ahead of late ones
const first = await op(0);
const last = await op(11);
ok("stagger delay preserved on replay", first > last + 0.1, `tile0 ${first.toFixed(2)} > tile11 ${last.toFixed(2)}`);
await page.waitForTimeout(1000);

// --- 3) rapid double-click doesn't strand tiles hidden -------------------
await page.click('[data-replay="stagger"]');
await page.click('[data-replay="stagger"]'); // second click mid-reset
await page.waitForTimeout(1100);
const after = await op(6);
ok("double-click still ends visible", after > 0.95, `final ${after.toFixed(2)}`);

await browser.close();

let failed = 0;
for (const r of results) {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  — ${r.detail}` : ""}`);
  if (!r.pass) failed++;
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
