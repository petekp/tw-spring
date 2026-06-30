import "./styles.css";
import "./playground.css";
import { initTwSpring, replay } from "./tw-spring/runtime.ts";

function start(): void {
  initTwSpring(document);
  // Wire the Replay button to re-run every enter without a reload.
  document.getElementById("replay")?.addEventListener("click", () => {
    const n = replay(document);
    console.log(`[tw-spring] replayed ${n} enter(s)`);
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
