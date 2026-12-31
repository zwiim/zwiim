import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { COPYLEFT_GRAMMARS } from "./src/lib/copyleft-grammars";

const src = (path: string) => fileURLToPath(new URL(`./src${path}`, import.meta.url));

// Tauri serves the built UI from `dist/`; `tauri dev` loads the dev server.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: "@", replacement: src("") },
      { find: new RegExp(`^@shikijs/langs/(${COPYLEFT_GRAMMARS.join("|")})$`), replacement: src("/lib/no-grammar.ts") },
    ],
  },
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    target: "es2022",
    outDir: "dist",
    // File-type icons stay separate files, loaded as shown, not inlined into the bundle.
    assetsInlineLimit: (file) => (file.includes("material-icon-theme") ? false : undefined),
  },
  test: { environment: "jsdom", include: ["test/**/*.test.{ts,tsx}"], setupFiles: ["test/setup.ts"], server: { deps: { inline: [/monaco-editor/] } } },
});
