// Headless proof: does a pure-CSS linear() spring match motion.dev's runtime?
// Spawns a vite dev server, plays the bench, asserts divergence, screenshots.
import { chromium, type Browser } from "playwright-core";
import { spawn } from "node:child_process";

const PORT = 4174;
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.argv[2] || ".";

function waitForServer(url: string, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  return new Promise<void>((resolve, reject) => {
    (async function poll() {
      try {
        const r = await fetch(url);
        if (r.ok) return resolve();
      } catch {}
      if (Date.now() - start > timeoutMs) return reject(new Error("server timeout"));
      setTimeout(poll, 250);
    })();
  });
}

const server = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
  stdio: "ignore",
});

let browser: Browser | undefined;
let failures = 0;
const ok = (cond: boolean, msg: string): void => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failures++;
};

try {
  await waitForServer(`${BASE}/springs.html`);
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 980, height: 1400 } });
  page.on("pageerror", (e) => { console.log("  PAGE ERROR:", e.message); failures++; });

  await page.goto(`${BASE}/springs.html`, { waitUntil: "load" });

  // wait for the auto-play pass to finish
  await page.waitForFunction(
    () => (window as any).__springLab && (window as any).__springLab.done && (window as any).__springLab.rows.every((r: any) => r.samples.length > 5),
    null,
    { timeout: 10000 }
  );

  const divergences = await page.evaluate(() => (window as any).__springLab.divergences());
  console.log("\nCSS linear() vs motion runtime — Δshape = curve difference, startup offset removed:");
  for (const d of divergences) {
    ok(
      d.pct < 1,
      `${d.name.padEnd(8)} Δshape ${d.alignedPx.toFixed(2)}px (${d.pct.toFixed(2)}%)   ` +
        `[raw ${d.rawPx.toFixed(1)}px incl. ${d.lagMs}ms start offset]`
    );
  }

  await page.screenshot({ path: `${SHOTS}/springs-compare.png`, fullPage: true });
  console.log(`\nsaved ${SHOTS}/springs-compare.png`);

  // interruption: motion should carry more momentum past the redirect than CSS
  await page.evaluate(() => (window as any).__springLab.runInterruption());
  await page.waitForFunction(() => (window as any).__springLab.lastInterruption !== null, null, { timeout: 5000 });
  const it = await page.evaluate(() => (window as any).__springLab.lastInterruption);
  console.log("\nInterruption (momentum carried past redirect):");
  console.log(`  motion +${it.motionCarry}px   css +${it.cssCarry}px`);
  ok(it.motionCarry > it.cssCarry + 5, "motion preserves velocity; CSS does not (the ceiling)");

  const section = await page.$("#interrupt-section");
  await section!.scrollIntoViewIfNeeded();
  await section!.screenshot({ path: `${SHOTS}/springs-interruption.png` });
  console.log(`saved ${SHOTS}/springs-interruption.png`);

  // drag-to-fling: the runtime carries release momentum past the release point
  await page.evaluate(() => { (window as any).__springLab.lastFling = null; (window as any).__springLab.runFling(); });
  await page.waitForFunction(() => (window as any).__springLab.lastFling !== null, null, { timeout: 5000 });
  const fl = await page.evaluate(() => (window as any).__springLab.lastFling);
  console.log("\nDrag-to-fling (momentum carried past release):");
  console.log(`  green +${fl.motionCarry}px   blue +${fl.cssCarry}px`);
  ok(fl.motionCarry > fl.cssCarry + 10, "runtime fling preserves release momentum; CSS does not");

  const flsec = await page.$("#fling-section");
  await flsec!.scrollIntoViewIfNeeded();
  await flsec!.screenshot({ path: `${SHOTS}/springs-fling.png` });
  console.log(`saved ${SHOTS}/springs-fling.png`);
} catch (err) {
  console.error("FATAL:", (err as Error).message);
  failures++;
} finally {
  if (browser) await browser.close();
  server.kill();
}

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED"}`);
process.exit(failures === 0 ? 0 : 1);
