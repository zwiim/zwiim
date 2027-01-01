// The snippets of extensions, among what the Editor suggests.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SnippetPack } from "@zwiim/sdk";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { languageOf } from "@/panels/editor/code/coloring";
import { loadMonaco, type Monaco } from "@/panels/editor/code/monaco";
import { codeIdOf, modelFor, setPacks, snippetsAt } from "@/panels/editor/code/snippets";

let monaco: Monaco;
beforeAll(async () => {
  monaco = await loadMonaco();
}, 60_000);

const away: { dispose(): void }[] = [];
afterEach(() => {
  setPacks([]);
  away.splice(0).forEach((a) => a.dispose());
});

const pack = (...snippets: Partial<SnippetPack["snippets"][number]>[]): SnippetPack => ({
  extension_id: "pack",
  name: "Pack",
  snippets: snippets.map((s) => ({ prefixes: ["imp"], body: "import $2 from '$1'$0", description: "Import a module", languages: ["typescript"], ...s })),
});

/** What is suggested where "|" stands in `text`, the file at `path`. */
function at(path: string, text: string) {
  const offset = text.indexOf("|");
  const model = modelFor(monaco, text.slice(0, offset) + text.slice(offset + 1), languageOf(monaco, path), path);
  away.push(model);
  return snippetsAt(monaco, model, model.getPositionAt(offset)).suggestions;
}
const labels = (path: string, text: string) => at(path, text).map((s) => (s.label as { label: string }).label);

describe("the snippets suggested", () => {
  it("are those for the file's language, or for every one", () => {
    setPacks([pack({ prefixes: ["ts"] }, { prefixes: ["py"], languages: ["python"] }, { prefixes: ["any"], languages: null })]);
    expect(labels("a.ts", "|")).toEqual(["ts", "any"]);
    expect(labels("b/a.py", "|")).toEqual(["py", "any"]);
    expect(labels("notes.txt", "|")).toEqual(["any"]);
  });

  it("have one for each prefix, with what it is and whose", () => {
    setPacks([pack({ prefixes: ["a", "aa"] })]);
    const [first] = at("a.ts", "|");
    expect(labels("a.ts", "|")).toEqual(["a", "aa"]);
    expect(first).toMatchObject({ label: { label: "a", description: "Import a module" }, detail: "Pack", insertText: "import $2 from '$1'$0" });
    expect(first!.insertTextRules).toBe(monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet);
  });

  it("take the place of what was typed of them, more than a word of it too", () => {
    setPacks([pack({ prefixes: ["imp"] }, { prefixes: ["def.function()"] }, { prefixes: ["append -list"] })]);
    const span = (text: string) => at("a.ts", text).map((s) => (s.range as { startColumn: number; endColumn: number }).startColumn);
    // "im" starts at 3; the others begin no word there and stand where the word does.
    expect(span("  im|")).toEqual([3, 3, 3]);
    expect(span("  def.fu|")[1]).toBe(3);
    expect(span("append -l|")[2]).toBe(1);
  });

  it("go when their extension does", () => {
    setPacks([pack({})]);
    expect(labels("a.ts", "|")).toEqual(["imp"]);
    setPacks([]);
    expect(labels("a.ts", "|")).toEqual([]);
  });
});

it("knows a file's language as VS Code calls it", () => {
  const ids = { "a.ts": "typescript", "a.tsx": "typescriptreact", "a.jsx": "javascriptreact", "a.mjs": "javascript", "a.py": "python", "a.rs": "rust", "a.sh": "shellscript", "a.html": "html", "a.htm": "html", "a.pcss": "postcss", "a.vue": "vue", "a.go": "go", "a.php": "php", "a.blade.php": "php", "a.rb": "ruby", "a.dart": "dart", "a.swift": "swift", "a.bash": "shellscript", "a.md": "markdown", "a.txt": "plaintext" };
  for (const [path, id] of Object.entries(ids)) expect(codeIdOf(path), path).toBe(id);
});

it("puts one in with the file's own name, where it asks for that", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  const model = modelFor(monaco, "", languageOf(monaco, "a.tsx"), "src/UserCard.tsx");
  const code: editor.IStandaloneCodeEditor = monaco.editor.create(box, { model });
  away.push(code, model, { dispose: () => box.remove() });
  const insert = code.getContribution("snippetController2") as unknown as { insert(body: string): void };
  insert.insert("function ${1:${TM_FILENAME_BASE}}() {}$0");
  expect(model.getValue()).toBe("function UserCard() {}");
});

it("gives two texts of one file a model each", () => {
  const two = [modelFor(monaco, "a", languageOf(monaco, "a.ts"), "a.ts"), modelFor(monaco, "b", languageOf(monaco, "a.ts"), "a.ts")];
  away.push(...two);
  expect(two.map((m) => m.getValue())).toEqual(["a", "b"]);
});
