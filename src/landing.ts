// tw-spring landing page.
//
// The whole demo grid runs on ONE spring — the one the parameter bar at the top
// sets. That's the page's thesis made literal: bounce shapes the curve, duration
// scales the time, and the exact same numbers drive both tiers at once.
//   · The pure-CSS tiles (toggle, pop-open, stagger) read two custom properties
//     we live-bake here — --demo-spring-ease (a linear() curve) and
//     --demo-spring-duration — so they need zero per-frame JS.
//   · The runtime tiles (fling, swipe, sheet) register their springs with us, so
//     one setParams() call retargets every live spring with your momentum intact.
// The hero wordmark springs in with pure CSS (see landing.css).
import "./landing.css";
import {
  bindTransform,
  makeSpring,
  makeVelocityTracker,
  project,
  type Spring,
} from "./spring/spring-core.ts";
import { resolveSpringParams, bakePreset } from "./spring/baker.ts";

// ---- tiny DOM helpers ------------------------------------------------------
const clamp = (lo: number, hi: number, v: number): number => Math.max(lo, Math.min(hi, v));
const $ = (id: string): HTMLElement | null => document.getElementById(id);
const reduced = (): boolean =>
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Terse element factory: el("div", "cls", "<i>html</i>"). */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  html = ""
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html) node.innerHTML = html;
  return node;
}

// ============================ Global spring bus =========================
//
// One shared physics config, and two ways it reaches the grid: CSS custom
// properties for the static tiles, and a live registry of runtime springs. The
// parameter bar (initGlobalControls) is the only writer; every demo is a reader.

interface Phys {
  stiffness: number;
  damping: number;
  mass: number;
}

const DEFAULT_BOUNCE = 0.2; // a small, crisp overshoot — clearly a spring, never mushy
const DEFAULT_DURATION = 400; // ms — the actual transition time, not a settle-to-0.5% tail

const springRegistry = new Set<Spring>();
let globalPhys: Phys = resolveSpringParams({
  bounce: DEFAULT_BOUNCE,
  visualDuration: DEFAULT_DURATION / 1000,
});

/** Register a runtime spring so the parameter bar retargets it. Returns an
 *  unregister fn (swipe rows come and go, so they must clean up). */
function registerSpring(sp: Spring): () => void {
  sp.setParams(globalPhys);
  springRegistry.add(sp);
  return () => springRegistry.delete(sp);
}

/** Push the current config to both tiers at once: bake a linear() + duration for
 *  the CSS tiles, and setParams every live runtime spring. */
function applyGlobal(ease: string, durationMs: number, phys: Phys): void {
  const root = document.documentElement;
  root.style.setProperty("--demo-spring-ease", ease);
  root.style.setProperty("--demo-spring-duration", `${Math.round(durationMs)}ms`);
  globalPhys = phys;
  for (const sp of springRegistry) sp.setParams(phys);
}

/** "Play all" fires each tile's self-demo, lightly staggered. */
const pulses: Array<() => void> = [];
function registerPulse(fn: () => void): void {
  pulses.push(fn);
}

// ============================ CSS-tier tiles ============================
// No physics in JS — these just toggle a class/state. The transition they ride
// (--demo-spring-ease / --demo-spring-duration) is written by the parameter bar.

// 01 · Toggle — flip aria-pressed; the thumb's transform transition carries the
// overshoot. Pure CSS motion; JS only sets state.
function initToggle(): void {
  const mount = $("card-toggle-stage");
  if (!mount) return;
  const wrap = el("div", "demo-fill demo-center");
  const sw = el("button", "sw");
  sw.setAttribute("aria-pressed", "false");
  sw.setAttribute("aria-label", "Overshoot toggle");
  sw.appendChild(el("span", "sw-thumb"));
  wrap.appendChild(sw);
  mount.append(wrap);

  const setPressed = (on: boolean): void => sw.setAttribute("aria-pressed", String(on));
  sw.addEventListener("click", () => setPressed(sw.getAttribute("aria-pressed") !== "true"));
  registerPulse(() => {
    setPressed(true);
    setTimeout(() => setPressed(false), 560);
  });
}

// 02 · Pop-open menu — toggle .open; the panel springs its scale + opacity.
function initPopover(): void {
  const mount = $("card-popover-stage");
  if (!mount) return;
  const wrap = el("div", "demo-fill pop-wrap");
  const trigger = el("button", "pop-trigger", 'Options <span class="caret">▾</span>');
  const panel = el(
    "div",
    "pop-panel",
    "<button>Rename</button><button>Duplicate</button><button class='danger'>Delete</button>"
  );
  wrap.append(trigger, panel);
  mount.append(wrap);
  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    panel.classList.toggle("open");
  });
  document.addEventListener("click", (e) => {
    if (e.target !== trigger && !panel.contains(e.target as Node)) panel.classList.remove("open");
  });
  registerPulse(() => {
    panel.classList.add("open");
    setTimeout(() => panel.classList.remove("open"), 760);
  });
}

// 03 · Staggered reveal — each tile transitions with an incremental delay. The
// stagger is the delay ladder; the spring is the shared CSS curve.
function initStagger(): void {
  const mount = $("card-stagger-stage");
  if (!mount) return;
  const grid = el("div", "stagger-grid");
  const N = 12;
  for (let i = 0; i < N; i++) {
    const t = el("div", "stagger-tile");
    t.style.transitionDelay = `${i * 42}ms`;
    grid.appendChild(t);
  }
  const replay = el("button", "demo-replay", "↻ replay");
  mount.append(grid, replay);
  const tiles = [...grid.children] as HTMLElement[];
  const play = (): void => {
    // Reset to hidden WITHOUT animating: kill transition-property only (not the
    // per-tile delay, which lives on transition-delay and must survive).
    tiles.forEach((t) => {
      t.style.transitionProperty = "none";
      t.classList.remove("in");
    });
    void grid.offsetWidth;
    tiles.forEach((t) => (t.style.transitionProperty = ""));
    void grid.offsetWidth;
    tiles.forEach((t) => t.classList.add("in"));
  };
  play();
  replay.addEventListener("click", play);
  registerPulse(play);
}

// ============================ Runtime tiles ============================
// These register their springs with the global bus, so one setParams() call
// from the parameter bar retargets them — velocity through the change included.

// 04 · Drag & fling — release velocity is carried into the spring, so it
// overshoots home. bindTransform's two axis springs join the registry.
function initFling(): void {
  const stage = $("card-fling-stage");
  if (!stage) return;
  const puck = el("div", "fling-puck", "drag");
  stage.append(puck);

  const t = bindTransform(puck, { params: globalPhys });
  registerSpring(t.x);
  registerSpring(t.y);
  const track = makeVelocityTracker();
  let dragging = false,
    startX = 0,
    startY = 0,
    ox = 0,
    oy = 0;

  const bounds = () => {
    const r = stage.getBoundingClientRect();
    return { bx: Math.max(20, r.width / 2 - 46), by: Math.max(20, r.height / 2 - 46) };
  };

  puck.addEventListener("pointerdown", (e) => {
    dragging = true;
    puck.setPointerCapture(e.pointerId);
    startX = e.clientX;
    startY = e.clientY;
    ox = t.x.value;
    oy = t.y.value;
    track.reset();
    track.add(ox, oy);
  });
  puck.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const { bx, by } = bounds();
    const nx = clamp(-bx, bx, ox + (e.clientX - startX));
    const ny = clamp(-by, by, oy + (e.clientY - startY));
    t.jump(nx, ny);
    track.add(nx, ny);
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    const { vx, vy } = track.velocity();
    t.set(0, 0, { vx, vy }); // fling home WITH momentum
  };
  puck.addEventListener("pointerup", endDrag);
  puck.addEventListener("pointercancel", endDrag);
  registerPulse(() => {
    t.set(74, -48);
    setTimeout(() => t.set(0, 0), 470);
  });
}

// 05 · Swipe to dismiss — keep-or-dismiss decided by distance OR throw velocity.
// Rows are rebuilt on reset, so each row's spring registers and cleans up.
function initSwipe(): void {
  const stage = $("card-swipe-stage");
  if (!stage) return;
  const DIST = 96,
    VEL = 620;
  const list = el("div", "swipe-list");
  stage.append(list, el("button", "demo-replay", "↻ reset"));
  const replay = stage.querySelector(".demo-replay") as HTMLElement;

  let cleanups: Array<() => void> = [];
  let firstSpring: Spring | null = null;

  function wireRow(row: HTMLElement): Spring {
    const sp = makeSpring({
      ...globalPhys,
      restDist: 0.2,
      restVel: 3,
      onChange: (x) => {
        row.style.transform = `translateX(${x.toFixed(1)}px)`;
        row.style.opacity = String(clamp(0, 1, 1 - Math.abs(x) / 240));
      },
    });
    cleanups.push(registerSpring(sp));
    const track = makeVelocityTracker();
    let dragging = false,
      startX = 0,
      origin = 0;
    row.addEventListener("pointerdown", (e) => {
      dragging = true;
      row.setPointerCapture(e.pointerId);
      startX = e.clientX;
      origin = sp.value;
      track.reset();
      track.add(origin);
    });
    row.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const x = origin + (e.clientX - startX);
      sp.jump(x);
      track.add(x);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      const { vx } = track.velocity();
      const x = sp.value;
      if (Math.abs(x) > DIST || Math.abs(vx) > VEL) {
        const dir = (x || vx) > 0 ? 1 : -1;
        sp.set(dir * 420, { velocity: vx }); // fly off carrying the throw
        row.classList.add("gone");
        setTimeout(() => collapse(row), 120);
      } else {
        sp.set(0, { velocity: vx }); // not enough → spring back
      }
    };
    row.addEventListener("pointerup", endDrag);
    row.addEventListener("pointercancel", endDrag);
    return sp;
  }

  function collapse(row: HTMLElement): void {
    row.style.transition = "height 0.26s ease, margin 0.26s ease, opacity 0.18s ease";
    row.style.height = "0";
    row.style.marginTop = "-8px";
    row.style.opacity = "0";
    setTimeout(() => row.remove(), 280);
  }

  function build(): void {
    cleanups.forEach((fn) => fn());
    cleanups = [];
    list.innerHTML = "";
    firstSpring = null;
    for (let i = 0; i < 3; i++) {
      const row = el(
        "div",
        "swipe-row",
        '<div class="swipe-av"></div><div class="swipe-meta"><div class="l1"></div><div class="l2"></div></div>'
      );
      list.appendChild(row);
      const sp = wireRow(row);
      if (i === 0) firstSpring = sp;
    }
  }
  build();
  replay.addEventListener("click", build);
  registerPulse(() => {
    if (!firstSpring) return;
    firstSpring.set(88);
    setTimeout(() => firstSpring?.set(0), 460);
  });
}

// 06 · Bottom sheet — the target detent is chosen from the PROJECTED landing
// (position + velocity), so a quick flick reaches past the nearest stop.
function initSheet(): void {
  const stage = $("card-sheet-stage");
  if (!stage) return;
  const H = stage.clientHeight || 200;
  const DETENTS = [6, Math.round(H * 0.4), Math.round(H * 0.68)]; // open / half / peek
  const start = DETENTS[1];

  const sheet = el(
    "div",
    "sheet",
    '<div class="sheet-grip"></div><div class="sheet-body">' +
      '<p class="sheet-title">Drag me</p>' +
      '<div class="sheet-row"></div><div class="sheet-row short"></div><div class="sheet-row"></div>' +
      "</div>"
  );
  stage.appendChild(sheet); // the "Drag me" title carries the affordance; no hint needed

  const sp = makeSpring({
    ...globalPhys,
    from: start,
    restDist: 0.3,
    restVel: 3,
    onChange: (y) => (sheet.style.transform = `translateY(${y.toFixed(1)}px)`),
  });
  registerSpring(sp);
  sheet.style.transform = `translateY(${start}px)`;
  const track = makeVelocityTracker();
  let dragging = false,
    startY = 0,
    origin = 0;

  sheet.addEventListener("pointerdown", (e) => {
    dragging = true;
    sheet.setPointerCapture(e.pointerId);
    startY = e.clientY;
    origin = sp.value;
    track.reset();
    track.add(0, origin);
  });
  sheet.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const y = clamp(-12, H * 0.82, origin + (e.clientY - startY));
    sp.jump(y);
    track.add(0, y);
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    const { vy } = track.velocity();
    const landing = project(sp.value, vy, 0.12); // where the flick "wants" to go
    let best = DETENTS[0];
    for (const d of DETENTS) if (Math.abs(d - landing) < Math.abs(best - landing)) best = d;
    sp.set(best, { velocity: vy }); // momentum carried into the snap
  };
  sheet.addEventListener("pointerup", endDrag);
  sheet.addEventListener("pointercancel", endDrag);
  registerPulse(() => {
    sp.set(DETENTS[2]);
    setTimeout(() => sp.set(DETENTS[1]), 520);
  });
}

// ============================ Parameter bar ============================
//
// The one writer to the global bus. Two modes: perceptual (bounce + duration,
// motion.dev's convention) or physical (stiffness · damping · mass, the numbers
// you'd paste from motion.dev). Move a slider → we bake a fresh linear() for the
// CSS tiles, retarget every runtime spring, and echo the exact Tailwind class.
interface SliderSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  fmt: (v: number) => string;
}

function initGlobalControls(): void {
  const slidersMount = document.querySelector<HTMLElement>("[data-live-sliders]");
  const classEl = document.querySelector<HTMLElement>("[data-live-class]");
  const modesEl = document.querySelector<HTMLElement>("[data-live-modes]");
  const playBtn = document.querySelector<HTMLButtonElement>("[data-live-play]");
  if (!slidersMount || !classEl || !modesEl) return;

  const PERCEPTUAL: SliderSpec[] = [
    { key: "bounce", label: "bounce", min: 0, max: 0.6, step: 0.05, value: DEFAULT_BOUNCE, fmt: (v) => v.toFixed(2) },
    { key: "duration", label: "duration", min: 150, max: 800, step: 10, value: DEFAULT_DURATION, fmt: (v) => `${v}ms` },
  ];
  const PHYSICS: SliderSpec[] = [
    // Seeded to match the perceptual default so flipping modes doesn't jump.
    { key: "stiffness", label: "stiffness", min: 40, max: 600, step: 10, value: 170, fmt: (v) => String(v) },
    { key: "damping", label: "damping", min: 2, max: 40, step: 1, value: 21, fmt: (v) => String(v) },
    { key: "mass", label: "mass", min: 0.4, max: 3, step: 0.1, value: 1, fmt: (v) => v.toFixed(1) },
  ];
  const vals: Record<string, number> = {};
  for (const s of [...PERCEPTUAL, ...PHYSICS]) vals[s.key] = s.value;
  let mode: "perceptual" | "physics" = "perceptual";

  // ---- build the two slider groups ----
  const buildSliders = (specs: SliderSpec[], forMode: string): HTMLElement => {
    const group = el("div", "live-slider-group");
    group.dataset.for = forMode;
    if (forMode !== mode) group.hidden = true;
    for (const s of specs) {
      const rowEl = el("div", "live-slider");
      const label = el("label", "", s.label);
      label.htmlFor = `live-${s.key}`;
      const input = el("input");
      input.type = "range";
      input.id = `live-${s.key}`;
      input.min = String(s.min);
      input.max = String(s.max);
      input.step = String(s.step);
      input.value = String(s.value);
      const out = el("output", "", s.fmt(s.value));
      rowEl.append(label, input, out);
      group.appendChild(rowEl);
      input.addEventListener("input", () => {
        vals[s.key] = parseFloat(input.value);
        out.textContent = s.fmt(vals[s.key]);
        sync();
      });
    }
    return group;
  };
  const groupP = buildSliders(PERCEPTUAL, "perceptual");
  const groupK = buildSliders(PHYSICS, "physics");
  slidersMount.append(groupP, groupK);

  // ---- config → CSS ease/duration + runtime phys ----
  const nearestBounce = (b: number): number => clamp(0, 80, Math.round((b * 100) / 10) * 10);

  const resolve = (): { ease: string; durationMs: number; phys: Phys } => {
    if (mode === "perceptual") {
      const params = { bounce: vals.bounce, visualDuration: vals.duration / 1000 };
      // The linear() SHAPE depends only on bounce; we apply the duration slider
      // as the transition-duration directly (honest: the number you set is the
      // time it takes), rather than a settle-to-threshold that runs ~2× longer.
      const { easing } = bakePreset(params);
      return { ease: easing, durationMs: vals.duration, phys: resolveSpringParams(params) };
    }
    const phys: Phys = { stiffness: vals.stiffness, damping: vals.damping, mass: vals.mass };
    const { easing, durationMs } = bakePreset(phys); // physical params → natural settle
    return { ease: easing, durationMs, phys };
  };

  const classString = (): string =>
    mode === "perceptual"
      ? `.spring-bounce-${nearestBounce(vals.bounce)} duration-${vals.duration}`
      : `.spring-stiffness-${vals.stiffness} spring-damping-${vals.damping}` +
        (vals.mass !== 1 ? ` spring-mass-${vals.mass}` : "");

  function sync(): void {
    const { ease, durationMs, phys } = resolve();
    applyGlobal(ease, durationMs, phys);
    classEl!.textContent = classString();
  }

  // ---- mode toggle ----
  const modeBtns = [...modesEl.querySelectorAll<HTMLButtonElement>(".live-mode")];
  const switchMode = (next: "perceptual" | "physics"): void => {
    if (next === mode) return;
    mode = next;
    modeBtns.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.mode === mode)));
    groupP.hidden = mode !== "perceptual";
    groupK.hidden = mode !== "physics";
    sync();
  };
  modeBtns.forEach((b) =>
    b.addEventListener("click", () => switchMode((b.dataset.mode as "perceptual" | "physics") ?? "perceptual"))
  );

  // ---- play all ----
  playBtn?.addEventListener("click", () => {
    pulses.forEach((p, i) => setTimeout(p, i * 95));
  });

  sync(); // seed the CSS vars + registry before first interaction
}

// ============================ Install chip copy =========================

// Copy the git-clone command; flash the command text, run the accent sweep, and
// flip the icon to a check. A small touch that makes the page feel finished.
function initInstallCopy(): void {
  const btn = document.querySelector<HTMLButtonElement>("[data-copy-install]");
  const cmd = document.querySelector<HTMLElement>("[data-install-command]");
  const sweep = document.querySelector<HTMLElement>("[data-install-sweep]");
  const status = document.querySelector<HTMLElement>("[data-copy-install-status]");
  if (!btn || !cmd) return;
  let resetTimer = 0;

  btn.addEventListener("click", async () => {
    const text = cmd.textContent?.trim() ?? "";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for insecure contexts / older browsers.
      const ta = el("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* give up silently */
      }
      ta.remove();
    }

    btn.dataset.copied = "true";
    cmd.classList.add("is-flashing");
    if (status) status.textContent = "Copied to clipboard";
    if (sweep && !reduced()) {
      sweep.animate(
        [
          { transform: "translate3d(-320px,0,0)", opacity: 0 },
          { opacity: 1, offset: 0.18 },
          { opacity: 1, offset: 0.62 },
          { transform: "translate3d(340px,0,0)", opacity: 0 },
        ],
        { duration: 720, easing: "cubic-bezier(0.4,0,0.2,1)" }
      );
    }
    clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => {
      btn.dataset.copied = "false";
      cmd.classList.remove("is-flashing"); // color eases back over 1.5s (CSS)
      if (status) status.textContent = "";
    }, 1600);
  });
}

// ============================ boot ======================================
// Demos first (they register springs/pulses), then the parameter bar seeds the
// bus and drives them all.
for (const init of [
  initToggle,
  initPopover,
  initStagger,
  initFling,
  initSwipe,
  initSheet,
  initGlobalControls,
  initInstallCopy,
]) {
  try {
    init();
  } catch (err) {
    console.error("[landing] init failed:", err);
  }
}
