// Entry point. The demo markup is plain HTML in index.html — this file does
// nothing per-element. It imports the styles (which carry the tw-spring
// vocabulary) and arms the runtime once. That single init() is the entire
// integration surface a consuming app needs.
import "./styles.css";
import { initTwSpring } from "./tw-spring/runtime.ts";

function start(): void {
  const { count } = initTwSpring(document);
  // eslint-disable-next-line no-console
  console.log(`[tw-spring] armed ${count} element(s) from classes alone`);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
