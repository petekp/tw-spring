// Layout-animation showcase (layout.html).
//
// Everything here drives the REAL engine — bindFlip from src/spring/flip.ts —
// no faked motion. Position demos use the imperative FLIP (controller.animate:
// measure First, run my DOM mutation, measure Last, invert, spring). Height
// demos use the passive driver (controller.observe): a ResizeObserver + class
// MutationObserver that springs the element's own height whenever content moves.
import { bindFlip, type FlipController } from "./spring/flip.ts";

// One tasteful default spring for the whole page. Lively but settles clean.
const SPRING = { stiffness: 300, damping: 26, mass: 1 };

const el = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

// Distinct, trackable hue per index (so you can follow ONE tile through a move).
const hue = (i: number): number => Math.round((i * 47) % 360);

// Fisher–Yates, guaranteed to differ from the current order for n > 1.
function shuffled<T>(arr: T[]): T[] {
  if (arr.length < 2) return [...arr];
  let out: T[];
  do {
    out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
  } while (out.every((v, i) => v === arr[i]));
  return out;
}

// ---------------------------------------------------------------------------
// 01 · Reorder — stable node set, new order each click. Persistent controller
// so a click MID-FLIGHT redirects the springs instead of restarting them.
// ---------------------------------------------------------------------------
{
  const grid = el("reorder-grid");
  const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];
  LETTERS.forEach((ch, i) => {
    const t = document.createElement("div");
    t.className = "tile";
    t.textContent = ch;
    t.style.setProperty("--h", String(hue(i)));
    grid.appendChild(t);
  });

  const flip = bindFlip([...grid.children] as HTMLElement[], { params: SPRING });

  const apply = (order: HTMLElement[]) => order.forEach((n) => grid.appendChild(n));

  document.querySelectorAll<HTMLElement>("[data-reorder]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const kids = [...grid.children] as HTMLElement[];
      const mode = btn.dataset.reorder;
      const next =
        mode === "sort"
          ? [...kids].sort((a, b) => a.textContent!.localeCompare(b.textContent!))
          : mode === "reverse"
            ? [...kids].reverse()
            : shuffled(kids);
      flip.animate(() => apply(next));
    });
  });
}

// ---------------------------------------------------------------------------
// 02 · Grid ⇄ List — same nodes, a class toggle flips the whole arrangement.
// ---------------------------------------------------------------------------
{
  const grid = el("modes-grid");
  const toggle = el<HTMLButtonElement>("mode-toggle");
  for (let i = 0; i < 6; i++) {
    const t = document.createElement("div");
    t.className = "tile";
    t.textContent = String(i + 1);
    t.style.setProperty("--h", String(hue(i + 2)));
    grid.appendChild(t);
  }

  const flip = bindFlip([...grid.children] as HTMLElement[], { params: SPRING });

  toggle.addEventListener("click", () => {
    const toList = !grid.classList.contains("list");
    flip.animate(() => grid.classList.toggle("list"));
    toggle.textContent = toList ? "Switch to grid" : "Switch to list";
  });
}

// ---------------------------------------------------------------------------
// 03 · Add / Remove — the tracked set CHANGES, so bind the nodes that PERSIST
// through each mutation and animate around them. The newcomer eases in on its
// own (a plain CSS-ish fade); the survivors spring to their new slots.
// ---------------------------------------------------------------------------
{
  const rows = el("list-rows");
  const SEED = ["Inbox", "Drafts", "Starred", "Archive"];
  let counter = 0;
  let busy = false;

  const makeRow = (label: string): HTMLElement => {
    const r = document.createElement("div");
    r.className = "row";
    r.style.setProperty("--h", String(hue(counter++)));
    r.innerHTML = `<span class="dot"></span><span class="label"></span><button class="x" title="remove">×</button>`;
    r.querySelector<HTMLElement>(".label")!.textContent = label;
    r.querySelector<HTMLButtonElement>(".x")!.addEventListener("click", () => removeRow(r));
    return r;
  };

  // Bind the survivors, run `mutate`, spring them to their new positions.
  const flipAround = async (survivors: HTMLElement[], mutate: () => void): Promise<void> => {
    if (!survivors.length) return void mutate();
    const flip = bindFlip(survivors, { params: SPRING });
    await flip.animate(mutate);
    flip.dispose();
  };

  const addRow = async () => {
    if (busy) return;
    busy = true;
    const fresh = makeRow(`New item ${counter}`);
    // start hidden so the insert doesn't flash before it eases in
    fresh.style.opacity = "0";
    fresh.style.transition = "opacity 260ms ease";
    await flipAround([...rows.children] as HTMLElement[], () => rows.insertBefore(fresh, rows.firstChild));
    requestAnimationFrame(() => (fresh.style.opacity = "1"));
    busy = false;
  };

  async function removeRow(target: HTMLElement) {
    if (busy) return;
    busy = true;
    const survivors = ([...rows.children] as HTMLElement[]).filter((r) => r !== target);
    target.style.transition = "opacity 160ms ease";
    target.style.opacity = "0";
    await flipAround(survivors, () => target.remove());
    busy = false;
  }

  const reset = () => {
    if (busy) return;
    rows.replaceChildren();
    counter = 0;
    SEED.forEach((s) => rows.appendChild(makeRow(s)));
  };

  el<HTMLButtonElement>("list-add").addEventListener("click", addRow);
  el<HTMLButtonElement>("list-reset").addEventListener("click", reset);
  SEED.forEach((s) => rows.appendChild(makeRow(s)));
}

// ---------------------------------------------------------------------------
// 04 · Expand / collapse — passive HEIGHT driver. We only toggle a class; the
// controller sees the natural-height change and springs the card's height.
// ---------------------------------------------------------------------------
{
  const card = el("expand-card");
  const toggle = el<HTMLButtonElement>("expand-toggle");
  const flip: FlipController = bindFlip(card, { axes: "height", params: SPRING });
  flip.observe();

  toggle.addEventListener("click", () => {
    const expanded = card.classList.toggle("expanded");
    toggle.textContent = expanded ? "Show less" : "Read more";
  });
}

// ---------------------------------------------------------------------------
// 05 · Content-driven — same passive height driver, but the trigger is content
// arriving, not a user toggling state. The button ONLY appends a paragraph.
// ---------------------------------------------------------------------------
{
  const card = el("grow-card");
  const base = card.innerHTML;
  let n = 0;
  const LINES = [
    "Someone mentioned you in #design.",
    "Your export finished — 2,481 rows.",
    "3 new comments on “Layout spikes.”",
    "Build passed on main in 41s.",
    "Reminder: validation review at 4pm.",
  ];

  bindFlip(card, { axes: "height", params: SPRING }).observe();

  el<HTMLButtonElement>("grow-add").addEventListener("click", () => {
    const p = document.createElement("p");
    p.textContent = LINES[n % LINES.length];
    n++;
    card.appendChild(p); // no animate() call — .observe() springs the height
  });
  el<HTMLButtonElement>("grow-reset").addEventListener("click", () => {
    n = 0;
    card.innerHTML = base;
  });
}
