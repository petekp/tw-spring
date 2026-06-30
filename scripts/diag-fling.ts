// Reproduce the "janky / way off" fling. Drives my runtime integrator and
// motion's OWN spring solver with identical physics + identical initial
// velocity, then reports divergence and per-frame jerk. Assumes a vite dev
// server is already running on :5173 (npm run dev).
import { chromium } from "playwright-core";

type Sample = { t: number; runtime: number; motion: number };

const BASE = "http://localhost:5173";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 980, height: 1400 } });
page.on("pageerror", (e: Error) => console.log("PAGE ERROR:", e.message));

try {
  await page.goto(`${BASE}/springs.html`, { waitUntil: "load" });
  await page.waitForFunction(() => (window as any).__springLab && (window as any).__springLab.diagFling, null, { timeout: 10000 });

  for (const velocity of [0, 2600]) {
    const samples: Sample[] = await page.evaluate((v) => (window as any).__springLab.diagFling({ velocity: v }), velocity);

    // divergence between runtime and motion (both same physics → should overlay)
    let maxDiv = 0, maxDivT = 0;
    for (const s of samples) {
      const d = Math.abs(s.runtime - s.motion);
      if (d > maxDiv) { maxDiv = d; maxDivT = s.t; }
    }

    // per-frame jerk: change in frame-to-frame velocity (px/frame²). Smooth
    // motion has small, steadily-changing steps; jank shows up as spikes.
    const jerk = (key: "runtime" | "motion"): number => {
      let prevV = 0, prevX = samples[0][key], prevT = samples[0].t, maxJ = 0;
      for (let i = 1; i < samples.length; i++) {
        const dt = samples[i].t - prevT || 16;
        const v = (samples[i][key] - prevX) / dt;
        maxJ = Math.max(maxJ, Math.abs(v - prevV));
        prevV = v; prevX = samples[i][key]; prevT = samples[i].t;
      }
      return maxJ;
    };

    const peakR = Math.max(...samples.map((s) => s.runtime));
    const peakM = Math.max(...samples.map((s) => s.motion));
    const minR = Math.min(...samples.map((s) => s.runtime));
    const minM = Math.min(...samples.map((s) => s.motion));

    console.log(`\n=== velocity ${velocity} px/s ===`);
    console.log(`  frames: ${samples.length}`);
    console.log(`  runtime  peak ${peakR.toFixed(1)}  trough ${minR.toFixed(1)}  maxJerk ${jerk("runtime").toFixed(3)}`);
    console.log(`  motion   peak ${peakM.toFixed(1)}  trough ${minM.toFixed(1)}  maxJerk ${jerk("motion").toFixed(3)}`);
    console.log(`  runtime↔motion max divergence: ${maxDiv.toFixed(1)}px @ ${maxDivT.toFixed(0)}ms`);

    // dump first ~12 frames so we can see startup behavior (negative-dt glitch etc.)
    console.log("  t(ms)  runtime   motion   Δ");
    for (const s of samples.slice(0, 12)) {
      console.log(
        `  ${s.t.toFixed(0).padStart(4)}  ${s.runtime.toFixed(1).padStart(7)}  ${s.motion.toFixed(1).padStart(7)}  ${(s.runtime - s.motion).toFixed(1).padStart(6)}`
      );
    }
  }
} catch (err) {
  console.error("FATAL:", (err as Error).message);
} finally {
  await browser.close();
}
