// @vitest-environment node
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { expect, it } from "vitest";
import { COPYLEFT_GRAMMARS } from "@/lib/copyleft-grammars";
import noGrammar from "@/lib/no-grammar";

it("leaves the grammars under a copyleft license out of the app, and only those", async () => {
  const server = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  try {
    const file = async (id: string) => (await server.pluginContainer.resolveId(`@shikijs/langs/${id}`))?.id.split("?")[0] ?? "";
    for (const id of COPYLEFT_GRAMMARS) expect(await file(id), id).toMatch(/\/src\/lib\/no-grammar\.ts$/);
    for (const id of ["vue", "verilog", "lua"]) expect(await file(id), id).toMatch(new RegExp(`/${id}\\.mjs$`));
  } finally {
    await server.close();
  }
  expect(noGrammar).toEqual([]);
});
