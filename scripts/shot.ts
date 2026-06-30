// Quick headless screenshot helper: node scripts/shot.mjs <url> <outPath>
import { chromium } from "playwright-core";

const url: string = process.argv[2] || "http://localhost:5173/playground.html";
const out: string = process.argv[3] || "shot.png";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 900, height: 950 } });
await page.goto(url, { waitUntil: "load" });
await page.waitForTimeout(1600); // let enters settle
await page.screenshot({ path: out });
await browser.close();
console.log("saved", out);
