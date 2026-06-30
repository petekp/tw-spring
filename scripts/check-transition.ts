import { chromium } from "playwright-core";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 980, height: 1400 } });
await page.goto("http://localhost:5173/springs.html", { waitUntil: "load" });
await page.waitForFunction(() => (window as any).__springLab && (window as any).__springLab.diagFling);

// 1) What transition is actually applied to the runtime-driven green box?
const cs = await page.evaluate(() => {
  const s = getComputedStyle(document.getElementById("f-motion")!);
  return {
    transitionProperty: s.transitionProperty,
    transitionDuration: s.transitionDuration,
    timing: s.transitionTimingFunction.slice(0, 36) + "…",
  };
});
console.log("green #f-motion computed transition:", cs);

// 2) During a fling, compare the integrator MODEL to the PAINTED view each frame.
const trace = await page.evaluate(() => {
  return new Promise<{ t: number; painted: number }[]>((resolve) => {
    const el = document.getElementById("f-motion")!;
    const tx = () => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
    const L = (window as any).__springLab;
    L.diagFling({ velocity: 2600 });
    const out: { t: number; painted: number }[] = [];
    const t0 = performance.now();
    (function f(now: number) {
      const t = now - t0;
      out.push({ t, painted: tx() });
      if (t < 700) requestAnimationFrame(f);
      else resolve(out);
    })(performance.now());
  });
});
console.log("\nPAINTED transform (what the user actually sees), velocity 2600:");
console.log("t(ms)  painted");
for (const r of trace.filter((_, i) => i % 3 === 0)) {
  console.log(`  ${r.t.toFixed(0).padStart(4)}  ${r.painted.toFixed(1).padStart(7)}`);
}
await browser.close();
