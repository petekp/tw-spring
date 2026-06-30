// tw-spring applications showcase.
// Tier 1 (pure CSS) uses only the generated .spring-* classes — no JS physics.
// Tier 2 (runtime) drives transforms per-frame through spring-core, which reads
// the SAME --tw-spring-* physics the plugin bakes onto each class.
import "./showcase.css";
import {
  bindTransform,
  makeSpring,
  makeVelocityTracker,
  project,
} from "./spring/spring-core.ts";
import { SPRING_CURVES } from "./spring/curves.generated.ts";

const clamp = (lo: number, hi: number, v: number): number => Math.max(lo, Math.min(hi, v));
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

// ============================ TIER 1 — pure CSS =========================

// Staggered reveal — each tile gets spring-snappy + an incremental delay.
function initStagger(): void {
  const stage = $("stage-stagger");
  if (!stage) return;
  const N = 12;
  for (let i = 0; i < N; i++) {
    const t = document.createElement("div");
    t.className = "tile spring-snappy";
    t.style.transitionDelay = `${i * 40}ms`;
    stage.appendChild(t);
  }
  const tiles = [...stage.children] as HTMLElement[];
  const play = () => {
    // Reset to the hidden state WITHOUT animating — disable only transition-property
    // (not the `transition` shorthand, which would wipe each tile's transition-delay
    // and kill the stagger on replay). Then re-enable and re-enter from a committed
    // hidden baseline so the spring transition actually fires.
    tiles.forEach((t) => {
      t.style.transitionProperty = "none";
      t.classList.remove("in");
    });
    void stage.offsetWidth; // commit { hidden, no transition }
    tiles.forEach((t) => (t.style.transitionProperty = ""));
    void stage.offsetWidth; // commit { hidden, transition enabled }
    tiles.forEach((t) => t.classList.add("in")); // 0 → 1 now animates, per-tile delay intact
  };
  play();
  document.querySelector('[data-replay="stagger"]')?.addEventListener("click", play);
}

// Scale-in popover — toggle .open; spring-bouncy on the panel does the rest.
function initPopover(): void {
  const btn = $("popover-trigger");
  const panel = $("popover-panel");
  if (!btn) return;
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    panel.classList.toggle("open");
  });
  document.addEventListener("click", (e) => {
    if (e.target !== btn && !panel.contains(e.target as Node)) panel.classList.remove("open");
  });
}

// Overshoot toggle — flip aria-pressed; CSS moves the spring-bouncy thumb.
function initToggle(): void {
  const sw = $("toggle-switch");
  if (!sw) return;
  sw.addEventListener("click", () =>
    sw.setAttribute("aria-pressed", sw.getAttribute("aria-pressed") === "true" ? "false" : "true")
  );
}

// ============================ TIER 2 — runtime ==========================

// B1 — Interruptible redirect. Green carries velocity through the redirect;
// blue (a CSS transition with the SAME baked curve) restarts from zero velocity.
function initRedirect(): void {
  const stage = $("stage-redirect");
  if (!stage) return;
  const rtDot = $("redirect-rt");
  const cssDot = $("redirect-css");
  const { phys, easing, durationMs } = SPRING_CURVES.bouncy; // matched physics
  const rt = bindTransform(rtDot, { params: phys, restDist: 0.3, restVel: 4 });
  const pad = 16;

  const center = () => {
    const r = stage.getBoundingClientRect();
    return { x: r.width / 2, y: r.height / 2 };
  };
  const c = center();
  rt.jump(c.x, c.y);
  cssDot.style.transition = "none";
  cssDot.style.transform = `translate(${c.x}px, ${c.y}px)`;

  stage.addEventListener("pointerdown", (e) => {
    const r = stage.getBoundingClientRect();
    const x = clamp(pad, r.width - pad, e.clientX - r.left);
    const y = clamp(pad, r.height - pad, e.clientY - r.top);
    rt.set(x, y); // velocity preserved → momentum through the turn
    cssDot.style.transition = `transform ${durationMs}ms ${easing}`;
    cssDot.style.transform = `translate(${x}px, ${y}px)`; // eases from a dead stop
  });
}

// B1b — Velocity-coupled pill. One translateX spring slides between tab centers;
// each frame maps |velocity| → scaleX stretch / scaleY squash. The deformation
// is impossible to express in CSS because it depends on the derivative of position.
function initPill(): void {
  const wrap = $("segmented");
  if (!wrap) return;
  const pill = $("seg-pill");
  const segs = [...wrap.querySelectorAll(".seg")];

  let centers: number[] = [],
    widths: number[] = [],
    baseW = 0;
  const measure = () => {
    const wr = wrap.getBoundingClientRect();
    centers = segs.map((s) => {
      const r = s.getBoundingClientRect();
      return r.left - wr.left + r.width / 2;
    });
    widths = segs.map((s) => s.getBoundingClientRect().width);
    baseW = widths[0];
    pill.style.width = `${baseW}px`;
  };
  measure();
  window.addEventListener("resize", () => {
    measure();
    sp.jump(centers[active]);
  });

  let active = 0;
  const sp = makeSpring({
    stiffness: 260,
    damping: 24,
    mass: 1,
    from: centers[0],
    restDist: 0.1,
    restVel: 2,
    onChange: (x, s) => {
      const d = clamp(0, 0.4, Math.abs(s.velocity) * 0.0007); // speed → deform amount
      const sx = (widths[active] / baseW) * (1 + d);
      const sy = 1 - d * 0.6;
      pill.style.transform = `translateX(${(x - baseW / 2).toFixed(1)}px) scaleX(${sx.toFixed(
        3
      )}) scaleY(${sy.toFixed(3)})`;
    },
  });
  const go = (i: number) => {
    active = i;
    segs.forEach((s, j) => s.classList.toggle("active", j === i));
    sp.set(centers[i]); // velocity preserved across rapid taps → momentum arc
  };
  segs.forEach((s, i) => s.addEventListener("click", () => go(i)));
  go(0);
}

// B2 — Drag & fling. Reads spring-bouncy off the puck's class; release velocity
// is carried into the spring so it overshoots before settling at center.
function initFling(): void {
  const stage = $("stage-fling");
  const puck = $("fling-puck");
  if (!puck) return;
  const t = bindTransform(puck); // params from --tw-spring-* (spring-bouncy)
  const track = makeVelocityTracker();
  let dragging = false,
    startX = 0,
    startY = 0,
    ox = 0,
    oy = 0;

  const bounds = () => {
    const r = stage.getBoundingClientRect();
    return { bx: r.width / 2 - 44, by: r.height / 2 - 44 };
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
  const end = () => {
    if (!dragging) return;
    dragging = false;
    const { vx, vy } = track.velocity();
    t.set(0, 0, { vx, vy }); // fling home WITH momentum
  };
  puck.addEventListener("pointerup", end);
  puck.addEventListener("pointercancel", end);
}

// B3 — Swipe to dismiss. Keep-or-dismiss is decided by distance OR velocity.
function initSwipe(): void {
  const stage = $("stage-swipe");
  if (!stage) return;
  const phys = SPRING_CURVES.snappy.phys;
  const DIST = 120,
    VEL = 650;

  function wireRow(row: HTMLElement) {
    const sp = makeSpring({
      ...phys,
      restDist: 0.2,
      restVel: 3,
      onChange: (x) => {
        row.style.transform = `translateX(${x.toFixed(1)}px)`;
        row.style.opacity = String(clamp(0, 1, 1 - Math.abs(x) / 280));
      },
    });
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
    const end = () => {
      if (!dragging) return;
      dragging = false;
      const { vx } = track.velocity();
      const x = sp.value;
      if (Math.abs(x) > DIST || Math.abs(vx) > VEL) {
        const dir = (x || vx) > 0 ? 1 : -1;
        sp.set(dir * 460, { velocity: vx }); // fly off carrying the throw
        row.classList.add("gone");
        setTimeout(() => collapse(row), 110);
      } else {
        sp.set(0, { velocity: vx }); // not enough → spring back
      }
    };
    row.addEventListener("pointerup", end);
    row.addEventListener("pointercancel", end);
  }

  function collapse(row: HTMLElement) {
    row.style.transition =
      "height 0.28s ease, margin 0.28s ease, padding 0.28s ease, opacity 0.2s ease";
    row.style.height = "0";
    row.style.marginTop = "-8px";
    row.style.paddingTop = "0";
    row.style.paddingBottom = "0";
    row.style.opacity = "0";
    setTimeout(() => row.remove(), 300);
  }

  function build() {
    stage.innerHTML = "";
    for (let i = 0; i < 4; i++) {
      const row = document.createElement("div");
      row.className = "swipe-row";
      row.innerHTML =
        '<div class="swipe-av"></div><div class="swipe-meta"><div class="l1"></div><div class="l2"></div></div>';
      stage.appendChild(row);
      wireRow(row);
    }
  }
  build();
  document.querySelector('[data-replay="swipe"]')?.addEventListener("click", build);
}

// B4 — Sheet detents. The target stop is chosen from PROJECTED landing (velocity),
// so a quick flick reaches past the nearest detent.
function initSheet(): void {
  const sheet = $("sheet");
  if (!sheet) return;
  const phys = SPRING_CURVES.smooth.phys;
  const DETENTS = [0, 120, 210]; // open / half / peek (translateY)
  const sp = makeSpring({
    ...phys,
    from: 120,
    restDist: 0.3,
    restVel: 3,
    onChange: (y) => (sheet.style.transform = `translateY(${y.toFixed(1)}px)`),
  });
  sheet.style.transform = "translateY(120px)";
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
    const y = clamp(-20, 232, origin + (e.clientY - startY));
    sp.jump(y);
    track.add(0, y);
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    const { vy } = track.velocity();
    const landing = project(sp.value, vy, 0.12); // where the flick "wants" to go
    let best = DETENTS[0];
    for (const d of DETENTS) if (Math.abs(d - landing) < Math.abs(best - landing)) best = d;
    sp.set(best, { velocity: vy }); // momentum carried into the snap
  };
  sheet.addEventListener("pointerup", end);
  sheet.addEventListener("pointercancel", end);
}

// B5 — Spring-follow. Continuous retargeting; the ring lags (soft), dot tracks
// (stiff). A CSS transition would restart on every mousemove and stutter.
function initMagnetic(): void {
  const stage = $("stage-magnetic");
  if (!stage) return;
  const ring = bindTransform($("magnetic-ring"), {
    params: { stiffness: 120, damping: 14, mass: 1 },
    restDist: 0.2,
    restVel: 2,
  });
  const dot = bindTransform($("magnetic-dot"), {
    params: { stiffness: 420, damping: 32, mass: 1 },
    restDist: 0.2,
    restVel: 2,
  });
  const center = () => {
    const r = stage.getBoundingClientRect();
    return { x: r.width / 2, y: r.height / 2 };
  };
  const c = center();
  ring.jump(c.x, c.y);
  dot.jump(c.x, c.y);

  stage.addEventListener("pointermove", (e) => {
    const r = stage.getBoundingClientRect();
    const x = e.clientX - r.left,
      y = e.clientY - r.top;
    ring.set(x, y);
    dot.set(x, y);
  });
  stage.addEventListener("pointerleave", () => {
    const q = center();
    ring.set(q.x, q.y);
    dot.set(q.x, q.y);
  });
}

// B5b — Live needle. An angular spring chases a value that changes faster than
// it settles, so it lives in perpetual retargeting — carrying angular velocity
// through each new reading and overshooting like a real meter.
function initNeedle(): void {
  const needle = $("needle");
  const val = $("needle-val");
  if (!needle) return;
  const toDeg = (v: number) => -80 + (v / 100) * 160; // 0..100 → -80°..+80°
  const sp = makeSpring({
    stiffness: 120,
    damping: 11,
    mass: 1,
    from: -80,
    restDist: 0.05,
    restVel: 0.5,
    onChange: (deg) => (needle.style.transform = `translateX(-50%) rotate(${deg.toFixed(2)}deg)`),
  });
  let cur = 12;
  const feed = () => {
    cur = clamp(2, 98, cur + (Math.random() * 64 - 32));
    sp.set(toDeg(cur)); // retarget mid-sweep; velocity carries through
    val.textContent = `${cur.toFixed(0)}%`;
    setTimeout(feed, 360 + Math.random() * 280);
  };
  feed();
}

// B6 — Rubber-band pull. Non-linear resistance while dragging, spring snap-back
// on release; past the line it "refreshes".
function initPull(): void {
  const stage = $("stage-pull");
  if (!stage) return;
  const list = $("pull-list");
  const ind = $("pull-indicator");
  const phys = SPRING_CURVES.bouncy.phys;
  const THRESH = 64;
  let refreshing = false;

  const sp = makeSpring({
    ...phys,
    restDist: 0.3,
    restVel: 3,
    onChange: (y) => {
      list.style.transform = `translateY(${y.toFixed(1)}px)`;
      if (!refreshing) {
        ind.classList.toggle("armed", y > THRESH);
        ind.textContent = y > THRESH ? "↑ release to refresh" : "↓ pull to refresh";
      }
    },
  });
  const resist = (d: number) => {
    const max = 150;
    return max * (1 - 1 / (d / max + 1)); // diminishing returns the further you pull
  };
  const track = makeVelocityTracker();
  let dragging = false,
    startY = 0;

  list.addEventListener("pointerdown", (e) => {
    if (refreshing) return;
    dragging = true;
    list.setPointerCapture(e.pointerId);
    startY = e.clientY;
    track.reset();
  });
  list.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const d = e.clientY - startY;
    const y = d > 0 ? resist(d) : 0;
    sp.jump(y);
    track.add(0, y);
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    const { vy } = track.velocity();
    if (sp.value > THRESH) {
      refreshing = true;
      ind.classList.add("spin");
      ind.textContent = "↻ refreshing…";
      sp.set(48, { velocity: vy });
      setTimeout(() => {
        refreshing = false;
        ind.classList.remove("spin", "armed");
        ind.textContent = "↓ pull to refresh";
        sp.set(0);
      }, 1100);
    } else {
      sp.set(0, { velocity: vy });
    }
  };
  list.addEventListener("pointerup", end);
  list.addEventListener("pointercancel", end);
}

// ============================ boot ======================================
for (const init of [
  initStagger,
  initPopover,
  initToggle,
  initRedirect,
  initPill,
  initFling,
  initSwipe,
  initSheet,
  initMagnetic,
  initNeedle,
  initPull,
]) {
  try {
    init();
  } catch (err) {
    console.error("[showcase] init failed:", err);
  }
}
