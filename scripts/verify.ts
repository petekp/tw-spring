import { chromium } from "playwright-core";
import { spawn } from "node:child_process";

const PORT = 4173;
const URL = `http://localhost:${PORT}/`;
const SHOT = "tw-spring-final.png";

// Serve the built site ourselves so `npm run verify` is self-contained.
const server = spawn("npx", ["vite", "preview", "--port", String(PORT)], {
  stdio: "ignore",
});
async function waitForServer(deadlineMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    try {
      const r = await fetch(URL);
      if (r.ok) return;
    } catch {}
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error("preview server did not start in time");
}
await waitForServer();

const browser = await chromium.launch({ channel: "chrome", headless: true });
type Result = { name: string; ok: boolean; detail: string };
const results: Result[] = [];
const pass = (name: string, ok: boolean, detail: string): void => { results.push({ name, ok, detail }); };

try {
  // ---- 1. Animation actually runs (opacity + transform interpolate) ----
  const ctx = await browser.newContext({ viewport: { width: 900, height: 800 } });
  const page = await ctx.newPage();
  const logs: string[] = [];
  page.on("console", (m) => logs.push(m.text()));

  await page.goto(URL, { waitUntil: "load" });

  // ---- 1a. FOUC guard, isolated & deterministic ----
  // Prove the guard hides BOTH opacity and the preset transform while armed,
  // and fully reveals on disarm — independent of any animation timing.
  const guard = await page.evaluate(() => {
    const el = document.createElement("div");
    el.className = "spring-enter-slide-up";
    document.body.appendChild(el);
    document.documentElement.setAttribute("data-tw-spring", "");
    const a = getComputedStyle(el);
    const armed = { opacity: parseFloat(a.opacity), transform: a.transform };
    document.documentElement.removeAttribute("data-tw-spring");
    const disarmed = parseFloat(getComputedStyle(el).opacity);
    el.remove();
    return { armed, disarmed };
  });
  pass("FOUC guard hides opacity while armed", guard.armed.opacity < 0.5,
    `armed opacity=${guard.armed.opacity}`);
  pass("FOUC guard plants preset transform (slide, not just fade)",
    guard.armed.transform !== "none" && guard.armed.transform.includes("matrix"),
    `armed transform=${guard.armed.transform}`);
  pass("Disarm reveals content", guard.disarmed > 0.95, `disarmed opacity=${guard.disarmed}`);

  // ---- 1b. The actual enter animation settled correctly ----
  await page.waitForTimeout(1600); // let enters settle
  const settled = await page.evaluate(() => {
    const el = document.querySelector("h1")!;
    const cs = getComputedStyle(el);
    return {
      opacity: parseFloat(cs.opacity),
      transform: cs.transform,
      enterProp: cs.getPropertyValue("--tw-spring-enter").trim(),
      durProp: cs.getPropertyValue("--tw-spring-duration").trim(),
      hasControls: !!(el as any).__twSpring,
    };
  });
  pass("H1 animates to visible", settled.opacity > 0.95, `settled opacity=${settled.opacity}`);
  pass("H1 transform settles to identity (slide resolved, not stuck)",
    settled.transform === "none" || settled.transform === "matrix(1, 0, 0, 1, 0, 0)",
    `transform=${settled.transform}`);
  pass("Duration reached runtime as a COMPUTED time (0.7s/700ms, not the calc() token)",
    /^(700ms|0\.7s)$/.test(settled.durProp),
    `--tw-spring-enter=${settled.enterProp} --tw-spring-duration=${settled.durProp}`);
  pass("Escape hatch present (el.__twSpring)", settled.hasControls, "");
  pass("Runtime logged arm count",
    logs.some((l) => /\[tw-spring\] armed \d+/.test(l)),
    logs.find((l) => l.includes("tw-spring")) || "no log");

  // ---- 2. In-view element (footer, guaranteed below the fold) ----
  const beforeScroll = await page.$eval("footer", (el) => parseFloat(getComputedStyle(el).opacity));
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(1200);
  const afterScroll = await page.$eval("footer", (el) => parseFloat(getComputedStyle(el).opacity));
  pass("In-view element hidden before scroll", beforeScroll < 0.5, `opacity=${beforeScroll}`);
  pass("In-view element revealed after scroll", afterScroll > 0.95, `opacity=${afterScroll}`);

  // Capture a settled screenshot as a visual artifact
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
  await page.screenshot({ path: SHOT });
  await ctx.close();

  // ---- 3. JS-disabled degradation: content must be fully visible ----
  const ctx2 = await browser.newContext({ javaScriptEnabled: false });
  const page2 = await ctx2.newPage();
  await page2.goto(URL, { waitUntil: "load" });
  await page2.waitForTimeout(200);
  const noJsOpacity = await page2.$eval("h1", (el) => parseFloat(getComputedStyle(el).opacity));
  pass("JS-disabled: content fully visible (no permanent hiding)",
    noJsOpacity > 0.95, `opacity=${noJsOpacity}`);
  await ctx2.close();

  // ---- 4. Reduced-motion: content visible, no hidden state ----
  const ctx3 = await browser.newContext({ reducedMotion: "reduce" });
  const page3 = await ctx3.newPage();
  await page3.goto(URL, { waitUntil: "load" });
  await page3.waitForTimeout(400);
  const rmOpacity = await page3.$eval("h1", (el) => parseFloat(getComputedStyle(el).opacity));
  pass("Reduced-motion: content visible immediately", rmOpacity > 0.95, `opacity=${rmOpacity}`);
  await ctx3.close();
} catch (err) {
  pass("FATAL", false, String(err && (err as any).stack ? (err as any).stack : err));
} finally {
  await browser.close();
  server.kill();
}

let allOk = true;
for (const r of results) {
  if (!r.ok) allOk = false;
  console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.detail ? "  — " + r.detail : ""}`);
}
console.log(allOk ? "\nALL CHECKS PASSED" : "\nSOME CHECKS FAILED");
process.exit(allOk ? 0 : 1);
