// Reproduction + regression guard for the scroll-jank bug.
//   node scripts/verify-scroll-flip.ts [url]
// Requires the vite dev server running (npm run dev → http://localhost:5173).
//
// BUG: scroll the page, then trigger a PASSIVE height demo (04 expand / 05 grow).
// The cached-First box was captured in VIEWPORT coordinates at an earlier scroll
// position, so redirect()'s position reflow (L0.y − m.y) picks up the scroll
// delta and seeds `dy` — the element springs from a scroll-displaced offset. It
// only janks on the FIRST trigger after a scroll (the cache then refreshes).
//
// House rule (memory: test-the-view-not-the-model): assert on PAINTED geometry.
// A passive height demo grows DOWNWARD — its viewport `top` must stay put. Any
// first-frame jump in `top` proportional to the scroll offset IS the bug.
import { chromium } from "playwright-core";

const url: string = process.argv[2] || "http://localhost:5173/layout.html";

let failed = false;
const assert = (cond: boolean, msg: string, detail = ""): void => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}${detail ? "  (" + detail + ")" : ""}`);
  if (!cond) failed = true;
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 800 } });

  // Each case starts from a FRESH load — this mirrors the user's actual workflow
  // (open page → scroll → trigger one demo) and avoids one demo's growth shifting
  // another's document position (a distinct staleness cause, not the scroll bug).
  const fresh = async () => {
    await page.goto(url, { waitUntil: "load" });
    await page.waitForTimeout(250);
  };

  // Scroll the card to viewport center, then click `trigger`. Track the card's
  // painted viewport `top` across frames. A height demo grows downward, so `top`
  // should barely move; jump = max |topK − top0|. With the bug, frame 1 jumps by
  // ~scrollY. Returns { scrollY, jump, firstJump, grew }.
  async function scrollThenTrigger(cardSel: string, triggerSel: string, frames = 12) {
    return page.evaluate(
      async ({ cardSel, triggerSel, frames }) => {
        const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
        const card = document.querySelector(cardSel) as HTMLElement;
        card.scrollIntoView({ block: "center" });
        await raf();
        await raf();
        const scrollY = window.scrollY;
        const top0 = card.getBoundingClientRect().top;
        const h0 = card.getBoundingClientRect().height;
        (document.querySelector(triggerSel) as HTMLElement).click();
        const tops: number[] = [];
        for (let i = 0; i < frames; i++) {
          await raf();
          tops.push(card.getBoundingClientRect().top);
        }
        const jumps = tops.map((t) => Math.abs(t - top0));
        return {
          scrollY,
          firstJump: jumps[0],
          jump: Math.max(...jumps),
          grew: card.getBoundingClientRect().height - h0,
        };
      },
      { cardSel, triggerSel, frames }
    );
  }

  // Track a REORDER tile's motion after a scroll (imperative path: First+Last in
  // one tick, already scroll-safe — this guards the document-coord change against
  // regressing it). Returns { scrollY, moved, firstJump }.
  async function scrollThenReorder(gridSel: string, tileSel: string, btnSel: string, frames = 40) {
    return page.evaluate(
      async ({ gridSel, tileSel, btnSel, frames }) => {
        const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
        const grid = document.querySelector(gridSel) as HTMLElement;
        grid.scrollIntoView({ block: "center" });
        await raf();
        await raf();
        const scrollY = window.scrollY;
        const tile = document.querySelector(tileSel) as HTMLElement;
        const r0 = tile.getBoundingClientRect();
        (document.querySelector(btnSel) as HTMLElement).click();
        const pts: { x: number; y: number }[] = [];
        for (let i = 0; i < frames; i++) {
          await raf();
          const r = tile.getBoundingClientRect();
          pts.push({ x: r.left, y: r.top });
        }
        // First frame must sit near the OLD spot (no pop); total travel proves it moved.
        const firstJump = Math.hypot(pts[0].x - r0.left, pts[0].y - r0.top);
        const end = pts[pts.length - 1];
        return { scrollY, moved: Math.hypot(end.x - r0.left, end.y - r0.top), firstJump };
      },
      { gridSel, tileSel, btnSel, frames }
    );
  }

  // 04 · Expand — passive height channel.
  await fresh();
  const e = await scrollThenTrigger("#expand-card", "#expand-toggle");
  assert(e.scrollY > 100, "04 expand: page is meaningfully scrolled (test has teeth)", `scrollY ${e.scrollY.toFixed(0)}px`);
  assert(e.grew > 20, "04 expand: card actually grew (the animation ran)", `+${e.grew.toFixed(0)}px`);
  assert(e.jump < 4, "04 expand: card top does NOT jump when triggered after a scroll", `max jump ${e.jump.toFixed(1)}px, first ${e.firstJump.toFixed(1)}px, scrolled ${e.scrollY.toFixed(0)}px`);

  // 05 · Content-driven — passive height channel, append a paragraph.
  await fresh();
  const g = await scrollThenTrigger("#grow-card", "#grow-add");
  assert(g.scrollY > 100, "05 grow: page is meaningfully scrolled (test has teeth)", `scrollY ${g.scrollY.toFixed(0)}px`);
  assert(g.grew > 5, "05 grow: card actually grew (the animation ran)", `+${g.grew.toFixed(0)}px`);
  assert(g.jump < 4, "05 grow: card top does NOT jump when triggered after a scroll", `max jump ${g.jump.toFixed(1)}px, first ${g.firstJump.toFixed(1)}px, scrolled ${g.scrollY.toFixed(0)}px`);

  // 01 · Reorder AFTER a scroll — imperative path must still animate cleanly.
  await fresh();
  const r = await scrollThenReorder("#reorder-grid", "#reorder-grid .tile:first-child", '[data-reorder="reverse"]');
  assert(r.moved > 40, "01 reorder-after-scroll: tile still travels to its new slot", `moved ${r.moved.toFixed(0)}px`);
  assert(r.firstJump < 12, "01 reorder-after-scroll: first frame near OLD spot (no scroll-seeded pop)", `first jump ${r.firstJump.toFixed(1)}px, scrolled ${r.scrollY.toFixed(0)}px`);

  console.log(failed ? "\n✗ verify-scroll-flip FAILED" : "\n✓ verify-scroll-flip passed");
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
