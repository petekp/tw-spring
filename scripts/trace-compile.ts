// Trace the class → linear() compilation for one preset, at low resolution so
// every control point is visible. Run: node scripts/trace-compile.mjs
import { spring, createGeneratorEasing } from "motion";
import { resolveSpringParams } from "../src/spring/spring-easing.ts";

const preset = { name: "bouncy", bounce: 0.5, visualDuration: 0.6 };
const SAMPLES = 10; // real build uses 70; 10 keeps the table readable

console.log(`INPUT (designer intent on the class):  spring-${preset.name}`);
console.log(`   → params { bounce: ${preset.bounce}, visualDuration: ${preset.visualDuration} }\n`);

// STEP 1 — resolve designer params to physical spring constants (motion's exact mapping)
const phys = resolveSpringParams(preset);
console.log("STEP 1  resolve to physics (k/c/m):");
console.log(`   stiffness=${phys.stiffness.toFixed(2)}  damping=${phys.damping.toFixed(2)}  mass=${phys.mass}\n`);

// STEP 2 — motion's own solver returns the normalized curve + the duration it picks
const { ease, duration } = createGeneratorEasing(
  { bounce: preset.bounce, visualDuration: preset.visualDuration },
  100,
  spring
);
console.log("STEP 2  motion solves the spring → ease(progress) + natural duration:");
console.log(`   duration = ${(duration * 1000).toFixed(0)}ms  (becomes transition-duration)\n`);

// STEP 3 — sample ease() at evenly spaced progress points; these ARE the linear() stops
console.log(`STEP 3  sample ease(progress) at ${SAMPLES + 1} points → control points:`);
console.log("   progress   ease(progress)   meaning");
const points: number[] = [];
for (let i = 0; i <= SAMPLES; i++) {
  const p = i / SAMPLES;
  const v = +ease(p).toFixed(5);
  points.push(v);
  const note =
    v > 1 ? "← past target (overshoot)" : v === Math.max(...points) && i > 0 ? "" : "";
  console.log(`   ${p.toFixed(2).padStart(5)}      ${v.toFixed(5).padStart(9)}     ${note}`);
}
points[0] = 0;
points[SAMPLES] = 1;

// STEP 4 — assemble the CSS
console.log("\nSTEP 4  assemble the timing function + duration:");
console.log(`   .spring-${preset.name} {`);
console.log(`     transition-timing-function: linear(${points.join(",")});`);
console.log(`     transition-duration: ${(duration * 1000).toFixed(0)}ms;`);
console.log(`     --tw-spring-stiffness: ${phys.stiffness.toFixed(3)};`);
console.log(`     --tw-spring-damping: ${phys.damping.toFixed(3)};`);
console.log(`     --tw-spring-mass: ${phys.mass};`);
console.log(`   }`);
console.log("\n(the real build samples 70 points, so the polyline reads as a smooth curve)");
