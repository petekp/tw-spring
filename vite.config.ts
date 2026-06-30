import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

// Tailwind v4 is wired purely through its Vite plugin — no PostCSS, no config file.
// The "plugin" half of tw-spring lives in src/styles.css as CSS-first @utility rules.
export default defineConfig({
  plugins: [tailwindcss()],
  server: { port: 5173 },
});
