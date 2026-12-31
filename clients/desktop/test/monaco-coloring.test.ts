// Code colored in Monaco by the highlighter the rest of the app uses, in the person's code theme.
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { EDITOR_THEMES } from "@/lib/editor-themes";
import { AS_CODE_THEME, rememberCodeTheme, rememberEditorTheme, tryEditorTheme } from "@/lib/prefs";
import { languageOf, startColors } from "@/panels/editor/code/coloring";
import { loadMonaco, type Model, type Monaco } from "@/panels/editor/code/monaco";

let monaco: Monaco;
beforeAll(async () => {
  monaco = await loadMonaco();
  startColors(monaco);
}, 60_000);

const root = document.documentElement;
const KEYWORD = "--syntax-token-keyword";
beforeEach(() => {
  root.style.setProperty("--syntax-foreground", "#101010");
  root.style.setProperty(KEYWORD, "#aa0001");
  for (const name of ["--syntax-token-string", "--syntax-token-string-expression"]) root.style.setProperty(name, "#00aa02");
});
const away: (() => void)[] = [];
afterEach(() => {
  away.splice(0).forEach((f) => f());
  rememberCodeTheme("zwiim");
  for (const dark of [false, true]) rememberEditorTheme(dark, AS_CODE_THEME);
  root.classList.remove("dark");
});

function open(path: string, text: string): Model {
  const box = document.body.appendChild(document.createElement("div"));
  const model = monaco.editor.createModel(text, languageOf(monaco, path));
  const editor = monaco.editor.create(box, { model, dimension: { width: 800, height: 600 } });
  away.push(() => (editor.dispose(), model.dispose(), box.remove()));
  return model;
}
/** The color `word` is drawn in on line `n`, as "#rrggbb". */
async function colorOf(model: Model, n: number, word: string): Promise<string | undefined> {
  const line = document.createElement("div");
  line.innerHTML = await monaco.editor.colorizeModelLine(model, n);
  const span = [...line.querySelectorAll("span")].reverse().find((s) => s.textContent!.replace(/\u00a0/g, " ").includes(word));
  const name = /mtk\d+/.exec(span?.className ?? "")?.[0];
  const css = [...document.querySelectorAll("style")].map((s) => s.textContent).join("\n");
  return new RegExp(`\\.${name} \\{ color: (#\\w+)`).exec(css)?.[1]?.toLowerCase();
}
const shows = (model: Model, n: number, word: string, color: string) =>
  vi.waitFor(async () => expect(await colorOf(model, n, word)).toBe(color), { timeout: 4000 });

it("colors a file in the app's own theme, from the page's variables", async () => {
  const model = open("a.ts", 'const a = "b";');
  await shows(model, 1, "const", "#aa0001");
  await shows(model, 1, '"b"', "#00aa02");
});

it("follows a change of palette, and of light and dark", async () => {
  const model = open("a.ts", "const a = 1;");
  await shows(model, 1, "const", "#aa0001");
  root.style.setProperty(KEYWORD, "#0000ff");
  root.classList.add("dark");
  await shows(model, 1, "const", "#0000ff");
});

it("follows the code theme chosen in Settings, in each of its looks", async () => {
  const model = open("a.ts", "const a = 1;");
  rememberCodeTheme("github");
  await shows(model, 1, "const", "#d73a49");
  root.classList.add("dark");
  await shows(model, 1, "const", "#f97583");
});

/** The Editor's own page: what the code's element has as the app's background, "" for the app's. */
const page = () => /\[data-code\] \{.*?--background: (#\w+)/.exec([...document.querySelectorAll("style")].map((s) => s.textContent).join("\n"))?.[1] ?? "";

it("has a theme of its own, with its page, and leaves the other kind of window as it was", async () => {
  const model = open("a.ts", "const a = 1;");
  rememberEditorTheme(true, "dracula");
  await shows(model, 1, "const", "#aa0001");
  expect(page()).toBe("");
  root.classList.add("dark");
  await shows(model, 1, "const", "#ff79c6");
  expect(page()).toBe("#282a36");
  root.classList.remove("dark");
  await shows(model, 1, "const", "#aa0001");
  expect(page()).toBe("");
});

it("shows a theme that is tried, and goes back to the chosen one", async () => {
  const model = open("a.ts", "const a = 1;");
  rememberEditorTheme(false, "github-light");
  await shows(model, 1, "const", "#d73a49");
  tryEditorTheme("solarized-light");
  await vi.waitFor(() => expect(page()).toBe("#fdf6e3"));
  tryEditorTheme(null);
  await shows(model, 1, "const", "#d73a49");
  expect(page()).toBe("#ffffff");
});

it("keeps the theme that is drawn until the next one has loaded", async () => {
  const model = open("a.ts", "const a = 1;");
  rememberEditorTheme(false, "github-light");
  await shows(model, 1, "const", "#d73a49");
  const next = EDITOR_THEMES.find((t) => t.id === "min-light")!;
  const { load } = next;
  let arrive = () => {};
  next.load = () => new Promise((done) => (arrive = () => void load().then(done)));
  away.push(() => (next.load = load));
  tryEditorTheme("min-light");
  await vi.waitFor(() => expect(arrive).not.toBe(undefined));
  // Something else on the page changes meanwhile.
  root.setAttribute("data-palette", "cool");
  await new Promise((done) => setTimeout(done, 30));
  expect(page()).toBe("#ffffff");
  expect(await colorOf(model, 1, "const")).toBe("#d73a49");
  arrive();
  await shows(model, 1, "const", "#d32f2f");
  root.removeAttribute("data-palette");
});

it("draws as the code theme does when a theme cannot be loaded", async () => {
  const model = open("a.ts", "const a = 1;");
  rememberEditorTheme(false, "github-light");
  await shows(model, 1, "const", "#d73a49");
  const broken = EDITOR_THEMES.find((t) => t.id === "slack-ochin")!;
  const { load } = broken;
  broken.load = () => Promise.reject(new Error("gone"));
  away.push(() => (broken.load = load));
  rememberEditorTheme(false, "slack-ochin");
  await shows(model, 1, "const", "#aa0001");
  expect(page()).toBe("");
});

it("reads a file again once for a theme, not for each language there is", async () => {
  const model = open("a.ts", "const a = 1;");
  open("a.css", "a { color: red; }");
  await shows(model, 1, "const", "#aa0001");
  const reads = vi.spyOn(monaco.languages, "setTokensProvider");
  away.push(() => reads.mockRestore());
  rememberEditorTheme(false, "vitesse-light");
  await shows(model, 1, "const", "#ab5959");
  await new Promise((done) => setTimeout(done, 50));
  const ids = reads.mock.calls.map(([id]) => id);
  expect(new Set(ids).size).toBe(ids.length);
});

it("takes a theme it does not have, or one for another kind of window, for none", async () => {
  const model = open("a.ts", "const a = 1;");
  for (const id of ["aurora-x", "dracula"]) {
    rememberEditorTheme(false, id);
    await shows(model, 1, "const", "#aa0001");
    expect(page()).toBe("");
  }
});

it("goes on with what a line left open", async () => {
  const model = open("a.ts", "const a = `one\ntwo`;\nconst b = 1;");
  await shows(model, 2, "two", "#00aa02");
  await shows(model, 3, "const", "#aa0001");
});

it("colors a language Monaco does not know, and leaves plain text plain", async () => {
  await shows(open("justfile", 'a := "b"'), 1, '"b"', "#00aa02");
  expect(languageOf(monaco, "a.unknown")).toBe("plaintext");
});

it("knows a language's comments and brackets, and a string from code", async () => {
  const model = open("a.tsx", "const a = 'b';");
  await shows(model, 1, "const", "#aa0001");
  const [editor] = monaco.editor.getEditors();
  editor!.setPosition({ lineNumber: 1, column: 1 });
  editor!.focus();
  await vi.waitFor(() => {
    editor!.trigger("test", "editor.action.commentLine", {});
    expect(model.getValue()).toBe("// const a = 'b';");
  });
});
