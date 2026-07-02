// Characterization test for the FEEL-PARAMETER PIPELINE round-trip:
//
//   presets.ts ──resolveSpringParams──▶ physical {k,c,m}
//        │                                   │
//        └──gen-springs.ts (bakePreset)──────┤
//              │                             │
//              ├─▶ curves.generated.ts       │  (bench data)
//              └─▶ springs.generated.css ────┘  (--tw-spring-* planted on .spring-*)
//                          │
//                          ▼  real getComputedStyle in Chrome
//              readSpringParams(el)  (src/spring/spring-core.ts)
//
// Pins, against the REAL functions (no reimplementations):
//   1. readSpringParams on each preset/bounce class returns exactly the params
//      the generated CSS documents, and the {170,26,1} fallback on a bare element.
//   2. readSpringParams does NOT read --tw-spring-duration (that channel belongs
//      to the enter runtime, src/tw-spring/core.ts — different pipeline).
//   3. resolveSpringParams/bakePreset recomputed TODAY match curves.generated.ts
//      and springs.generated.css byte-for-byte — drift here means the static CSS
//      and the live runtime silently disagree about the physics.
//   4. Discovery via class substring ([class*="spring-"]) + readSpringParams
//      still works when the element carries a pile of unrelated custom props.
//
// DOM checks run the real bundled spring-core.ts in headless Chrome
// (playwright-core, channel "chrome"); the bundle comes from the esbuild binary
// in node_modules, piped through stdout (no temp files).
//
// Run: node scripts/verify-params.ts

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { SPRING_PRESETS } from "../src/spring/presets.ts";
import { resolveSpringParams, bakePreset } from "../src/spring/baker.ts";
import { SPRING_CURVES } from "../src/spring/curves.generated.ts";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

const root = fileURLToPath(new URL("..", import.meta.url));
const round3 = (n: number): number => Math.round(n * 1000) / 1000; // gen-springs.ts rounding
type PhysFull = { stiffness: number; damping: number; mass: number };
const physEq = (a: PhysFull, b: PhysFull): boolean =>
  a.stiffness === b.stiffness && a.damping === b.damping && a.mass === b.mass;
const fmt = (p: PhysFull): string => `k=${p.stiffness} c=${p.damping} m=${p.mass}`;

// ============================================================================
// PART A — node-side: resolveSpringParams / bakePreset vs the generated artifacts
// ============================================================================
console.log("--- A) resolveSpringParams + bake drift vs generated artifacts ---");

// A1. resolveSpringParams designer mapping is the documented closed form:
//     k = (2π / (visualDuration·1.2))²,  c = 2·clamp(0.05,1,1−bounce)·√k,  m = 1
for (const [name, dp] of Object.entries(SPRING_PRESETS)) {
  const got = resolveSpringParams(dp);
  const rootFreq = (2 * Math.PI) / (dp.visualDuration * 1.2);
  const k = rootFreq * rootFreq;
  const c = 2 * Math.min(Math.max(1 - dp.bounce, 0.05), 1) * Math.sqrt(k);
  const ok = Math.abs(got.stiffness - k) < 1e-9 && Math.abs(got.damping - c) < 1e-9 && got.mass === 1;
  assert(ok, `resolveSpringParams(${name}) matches documented designer→physical mapping`, fmt({ ...got }));
}

// A2. Physical passthrough: {stiffness,damping,mass} go through untouched;
//     missing damping resolves to 0 (NOT the runtime's 26 fallback) and missing
//     mass to 1 — pinned as documented baker behavior.
{
  const full = resolveSpringParams({ stiffness: 170, damping: 26, mass: 2 });
  assert(physEq(full, { stiffness: 170, damping: 26, mass: 2 }), "physical params pass through untouched", fmt(full));
  const partial = resolveSpringParams({ stiffness: 100 });
  assert(physEq(partial, { stiffness: 100, damping: 0, mass: 1 }),
    "stiffness-only resolves damping→0, mass→1 (baker convention, unlike readSpringParams' 26)", fmt(partial));
}

// A3. Bounce clamp floor: bounce ≥ 0.95 clamps the damping ratio at 0.05.
{
  const p = resolveSpringParams({ bounce: 1, visualDuration: 0.5 });
  const expected = 2 * 0.05 * Math.sqrt(p.stiffness);
  assert(Math.abs(p.damping - expected) < 1e-9, "bounce=1 clamps damping ratio at 0.05 (never zero)", fmt(p));
}

// A4. curves.generated.ts is exactly what bakePreset produces TODAY.
//     Drift here = generated CSS/TS disagree with the live runtime's physics.
for (const [name, rec] of Object.entries(SPRING_CURVES)) {
  const re = bakePreset(rec.params);
  assert(re.easing === rec.easing, `curves.generated[${name}].easing == recomputed bakePreset easing`,
    re.easing === rec.easing ? `${rec.easing.length} chars` : `recomputed ${re.easing.slice(0, 60)}…`);
  assert(re.durationMs === rec.durationMs, `curves.generated[${name}].durationMs == recomputed`,
    `${rec.durationMs}ms vs ${re.durationMs}ms`);
  const rePhys: PhysFull = { stiffness: round3(re.phys.stiffness), damping: round3(re.phys.damping), mass: re.phys.mass };
  assert(physEq(rePhys, rec.phys), `curves.generated[${name}].phys == recomputed (3dp)`, fmt(rePhys));
  // presets.ts is the source the record claims to be baked from
  const src = SPRING_PRESETS[name as keyof typeof SPRING_PRESETS];
  assert(src.bounce === rec.params.bounce && src.visualDuration === rec.params.visualDuration,
    `curves.generated[${name}].params == SPRING_PRESETS.${name}`);
}

// A5. springs.generated.css declares the same params (parse the real file).
interface CssClass {
  phys: PhysFull;
  durationMs: number;
  bounce: number | null;
}
const cssText = readFileSync(new URL("../src/spring/springs.generated.css", import.meta.url), "utf8");
const cssClasses = new Map<string, CssClass>();
for (const m of cssText.matchAll(/\.spring-([a-z0-9-]+)\s*\{([^}]*)\}/g)) {
  const body = m[2];
  const num = (prop: string): number => {
    const mm = body.match(new RegExp(`${prop}:\\s*([-\\d.]+)`));
    return mm ? parseFloat(mm[1]) : NaN;
  };
  const dur = body.match(/transition-duration:\s*var\(--tw-duration,\s*(\d+)ms\)/);
  cssClasses.set(m[1], {
    phys: { stiffness: num("--tw-spring-stiffness"), damping: num("--tw-spring-damping"), mass: num("--tw-spring-mass") },
    durationMs: dur ? parseInt(dur[1], 10) : NaN,
    bounce: /--tw-spring-bounce:/.test(body) ? num("--tw-spring-bounce") : null,
  });
}
assert(cssClasses.size === 13, "springs.generated.css declares 4 presets + 9 bounce steps", `found ${cssClasses.size}`);

for (const [name, rec] of Object.entries(SPRING_CURVES)) {
  const cls = cssClasses.get(name);
  assert(!!cls && physEq(cls.phys, rec.phys) && cls.durationMs === rec.durationMs,
    `.spring-${name} CSS params/duration == curves.generated.ts`, cls ? `${fmt(cls.phys)} ${cls.durationMs}ms` : "class missing");
}

// A6. Bounce family: each .spring-bounce-<b> matches a fresh bake at the
//     documented reference visualDuration of 0.5s, and records its bounce.
const BOUNCE_REF_VISUAL = 0.5;
const BOUNCE_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80];
for (const b of BOUNCE_STEPS) {
  const cls = cssClasses.get(`bounce-${b}`);
  const re = bakePreset({ bounce: b / 100, visualDuration: BOUNCE_REF_VISUAL });
  const rePhys: PhysFull = { stiffness: round3(re.phys.stiffness), damping: round3(re.phys.damping), mass: re.phys.mass };
  assert(!!cls && physEq(cls.phys, rePhys) && cls.durationMs === re.durationMs && cls.bounce === b / 100,
    `.spring-bounce-${b} == recomputed bake at visualDuration=${BOUNCE_REF_VISUAL}s`,
    cls ? `${fmt(cls.phys)} ${cls.durationMs}ms bounce=${cls.bounce}` : "class missing");
}

// ============================================================================
// PART B — DOM: the real readSpringParams against a real getComputedStyle
// ============================================================================
console.log("--- B) readSpringParams in headless Chrome ---");

// Bundle the real module (IIFE so window.TWSpring is directly reachable).
const esbuildBin = `${root}node_modules/.bin/esbuild`;
const bundle = execFileSync(
  esbuildBin,
  [`${root}src/spring/spring-core.ts`, "--bundle", "--format=iife", "--global-name=TWSpring"],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
);
assert(bundle.includes("readSpringParams"), "esbuild bundle contains readSpringParams", `${bundle.length} bytes`);

const html = `<!doctype html><html><head><style>${cssText}</style></head><body>
  <div id="p-gentle" class="spring-gentle"></div>
  <div id="p-smooth" class="spring-smooth"></div>
  <div id="p-snappy" class="spring-snappy"></div>
  <div id="p-bouncy" class="spring-bouncy"></div>
  ${BOUNCE_STEPS.map((b) => `<div id="b-${b}" class="spring-bounce-${b}"></div>`).join("\n  ")}
  <div id="bare"></div>
  <div id="duration-only" style="--tw-spring-duration: 700ms"></div>
  <div id="preset-plus-duration" class="spring-snappy" style="--tw-spring-duration: 9999ms"></div>
  <div id="noise" class="card spring-host" style="
    --tw-shadow: 0 1px 2px rgb(0 0 0 / 0.1);
    --tw-gradient-from: #fff;
    --radius: 8px;
    --not-tw-spring-stiffness: 9999;
    --tw-springiness: 42;
    --tw-spring-durationx: 5s;
    --tw-spring-stiffness: 314.5;
    --tw-spring-damping: 27.25;
    --tw-spring-mass: 2;
  "></div>
  <div class="spring-bouncy"><span id="child"></span></div>
  <div id="stiffness-only" style="--tw-spring-stiffness: 200"></div>
  <div id="mass-zero" style="--tw-spring-stiffness: 100; --tw-spring-damping: 10; --tw-spring-mass: 0"></div>
</body></html>`;

const browser = await chromium.launch({ channel: "chrome", headless: true });
interface DomResults {
  byId: Record<string, PhysFull>;
  discovered: { id: string; cls: string; phys: PhysFull }[];
}
let dom: DomResults;
try {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: "load" });
  await page.addScriptTag({ content: bundle });
  dom = await page.evaluate((): DomResults => {
    const read = (window as unknown as { TWSpring: { readSpringParams(el: Element): PhysFull } }).TWSpring
      .readSpringParams;
    const byId: Record<string, PhysFull> = {};
    for (const el of document.querySelectorAll<HTMLElement>("[id]")) byId[el.id] = read(el);
    // Mirror the runtime's element-discovery idiom (class substring scan) and
    // read params off everything it finds.
    const discovered = [...document.querySelectorAll<HTMLElement>('[class*="spring-"]')].map((el) => ({
      id: el.id,
      cls: el.className,
      phys: read(el),
    }));
    return { byId, discovered };
  });
} finally {
  await browser.close();
}

// B1. Each preset class round-trips to EXACTLY the documented (3dp) params —
//     the same numbers curves.generated.ts records and Part A recomputed.
for (const name of Object.keys(SPRING_CURVES) as (keyof typeof SPRING_CURVES)[]) {
  const got = dom.byId[`p-${name}`];
  const want = SPRING_CURVES[name].phys;
  assert(physEq(got, want), `readSpringParams(.spring-${name}) == documented params`, `${fmt(got)} vs ${fmt(want)}`);
  // and within CSS-rounding of the exact analytic resolution
  const exact = resolveSpringParams(SPRING_CURVES[name].params);
  const close =
    Math.abs(got.stiffness - exact.stiffness) < 5e-4 &&
    Math.abs(got.damping - exact.damping) < 5e-4 &&
    got.mass === (exact.mass ?? 1);
  assert(close, `readSpringParams(.spring-${name}) within 5e-4 of exact resolveSpringParams`);
}
for (const b of BOUNCE_STEPS) {
  const got = dom.byId[`b-${b}`];
  const want = cssClasses.get(`bounce-${b}`)!.phys;
  assert(physEq(got, want), `readSpringParams(.spring-bounce-${b}) == CSS-declared params`, `${fmt(got)}`);
}

// B2. Fallback: nothing planted → exactly {170, 26, 1}.
assert(physEq(dom.byId["bare"], { stiffness: 170, damping: 26, mass: 1 }),
  "bare element falls back to {170, 26, 1}", fmt(dom.byId["bare"]));

// B3. --tw-spring-duration is NOT an input to readSpringParams:
//     alone it still yields the fallback; alongside a preset it changes nothing.
assert(physEq(dom.byId["duration-only"], { stiffness: 170, damping: 26, mass: 1 }),
  "--tw-spring-duration alone does not feed readSpringParams (still fallback)", fmt(dom.byId["duration-only"]));
assert(physEq(dom.byId["preset-plus-duration"], SPRING_CURVES.snappy.phys),
  "--tw-spring-duration next to .spring-snappy leaves its params untouched", fmt(dom.byId["preset-plus-duration"]));

// B4. Unrelated custom props (including near-miss names like --tw-springiness,
//     --not-tw-spring-stiffness, --tw-spring-durationx) don't confuse the read,
//     and the element is still discoverable via the class-substring scan.
assert(physEq(dom.byId["noise"], { stiffness: 314.5, damping: 27.25, mass: 2 }),
  "exact --tw-spring-* read among unrelated/near-miss custom props", fmt(dom.byId["noise"]));
{
  const found = dom.discovered.find((d) => d.id === "noise");
  assert(!!found && physEq(found.phys, { stiffness: 314.5, damping: 27.25, mass: 2 }),
    'noise element discovered via [class*="spring-"] and read correctly', found ? found.cls : "not discovered");
  const presetIds = ["p-gentle", "p-smooth", "p-snappy", "p-bouncy", ...BOUNCE_STEPS.map((b) => `b-${b}`)];
  const discoveredIds = new Set(dom.discovered.map((d) => d.id));
  assert(presetIds.every((id) => discoveredIds.has(id)),
    "class-substring discovery finds every preset/bounce fixture", `${dom.discovered.length} discovered`);
}

// B5. Custom props inherit: a child inside .spring-bouncy reads the parent's
//     physics through getComputedStyle inheritance.
assert(physEq(dom.byId["child"], SPRING_CURVES.bouncy.phys),
  "child of .spring-bouncy inherits the parent's params", fmt(dom.byId["child"]));

// B6. Partial plant (stiffness without damping) is rejected wholesale → fallback.
assert(physEq(dom.byId["stiffness-only"], { stiffness: 170, damping: 26, mass: 1 }),
  "stiffness without damping falls back entirely (no half-read physics)", fmt(dom.byId["stiffness-only"]));

// B7. --tw-spring-mass: 0 coerces to 1 (`|| 1` treats 0 as unset) — pinned as
//     a guard against a division-by-zero mass, not a bug.
assert(physEq(dom.byId["mass-zero"], { stiffness: 100, damping: 10, mass: 1 }),
  "mass:0 coerces to 1 (falsy guard in readSpringParams)", fmt(dom.byId["mass-zero"]));

console.log(failed ? "\n✗ params pipeline verification FAILED" : "\n✓ params pipeline verification passed");
process.exit(failed ? 1 : 0);
