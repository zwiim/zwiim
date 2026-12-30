// Monaco as the Editor starts it: once, with Zwiim's own comparison in place of the one it would make itself.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { compareAs, loadMonaco, type Monaco } from "@/panels/editor/code/monaco";

// Reading all of Monaco takes seconds while the whole suite runs.
beforeAll(() => loadMonaco(), 60_000);

const away: (() => void)[] = [];
afterEach(() => away.splice(0).forEach((f) => f()));

function diffOf(monaco: Monaco, before: string, now: string) {
  const box = document.body.appendChild(document.createElement("div"));
  const [original, modified] = [monaco.editor.createModel(before), monaco.editor.createModel(now)];
  const editor = monaco.editor.createDiffEditor(box, { dimension: { width: 800, height: 600 } });
  away.push(() => {
    editor.dispose();
    original.dispose();
    modified.dispose();
    box.remove();
  });
  return { editor, original, modified };
}
const spans = (editor: ReturnType<typeof diffOf>["editor"]) =>
  editor.getLineChanges()?.map((c) => [c.originalStartLineNumber, c.originalEndLineNumber, c.modifiedStartLineNumber, c.modifiedEndLineNumber]);

it("loads once, however often it is asked", async () => {
  const [a, b] = await Promise.all([loadMonaco(), loadMonaco()]);
  expect(a).toBe(b);
  expect(await loadMonaco()).toBe(a);
});

it("draws the changes it is given, not the ones it would find, and fewer once one is decided", async () => {
  const monaco = await loadMonaco();
  const text = (put: string) => Array.from({ length: 60 }, (_, i) => (i === 9 ? put : `line ${i + 1}`)).join("\n");
  const { editor, original, modified } = diffOf(monaco, text("old"), text("new"));
  // Line 10 is what differs; lines 41 and 42 are what is said to.
  compareAs(modified, [
    { before: [20, 21], now: [20, 21] },
    { before: [41, 43], now: [41, 43] },
  ]);
  editor.setModel({ original, modified });
  await vi.waitFor(() => expect(spans(editor)).toEqual([[20, 20, 20, 20], [41, 42, 41, 42]]));
  compareAs(modified, [{ before: [41, 43], now: [41, 43] }]);
  await vi.waitFor(() => expect(spans(editor)).toEqual([[41, 42, 41, 42]]));
});
