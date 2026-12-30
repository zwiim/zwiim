import { act, cleanup, render, screen } from "@testing-library/react";
import { findMatches } from "@zwiim/preview";
import { fullFile, type FileLine } from "@zwiim/sdk";
import { createRef, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeChanges } from "@/panels/editor/code/CodeChanges";
import { loadMonaco } from "@/panels/editor/code/monaco";
import { ROW, type Handle } from "@/panels/editor/review/marks";
import type { Place } from "@/panels/files/place";
import { caretOf, caretTo, codeEditor, codeInput, codeLines, drawnLines, drawNow, focusCode, marked } from "./code";
import { diff, kept } from "./diff-lines";

afterEach(cleanup);

const NAME = "Changes to a.ts";
const BEFORE = "a.ts before";
const NOW = "a.ts now";
type Props = ComponentProps<typeof CodeChanges>;
const place = () => createRef<Place>() as Props["place"];
/** Mounts it, and waits for its changes to be drawn. */
async function show(lines: readonly FileLine[], over: Partial<Props> = {}) {
  let props: Props = { path: "a.ts", lines, label: NAME, testId: "file-changes-view", layout: "unified", wrap: false, place: place(), matches: [], current: 0, ...over };
  const { rerender, unmount } = render(<CodeChanges {...props} />);
  const settled = () => act(() => new Promise((done) => setTimeout(done, 30)));
  await settled();
  return {
    set: async (next: Partial<Props>) => {
      rerender(<CodeChanges {...(props = { ...props, ...next })} />);
      await settled();
    },
    unmount,
    place: props.place,
  };
}
const caretLine = (name = NAME) => codeLines(name)[caretOf(name).line - 1];
const said = () => screen.getByRole("status").textContent;
const numbers = (name: string) => {
  drawNow(name);
  const host = codeEditor(name).getContainerDomNode();
  return [...host.querySelectorAll<HTMLElement>(".line-numbers")].map((e) => [Number.parseInt(e.parentElement!.style.top), e.textContent] as const).sort((a, b) => a[0] - b[0]).flatMap(([, n]) => n || []);
};
/** The lines (1-based) some lines of the code are hidden between. */
const hidden = (name: string) => (codeEditor(name) as unknown as { _getViewModel(): { getHiddenAreas(): { startLineNumber: number; endLineNumber: number }[] } })._getViewModel().getHiddenAreas().map((r) => [r.startLineNumber, r.endLineNumber]);

// Vitest hands CSS imports back empty, so read the file; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
const styles: string = fs.readFileSync(path.join(process.cwd(), "src", "styles.css"), "utf8");
/** What it says about the changes view. */
const looks = [...styles.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/^\.monaco-diff-editor [^{}]+\{[^{}]*\}/gm)].map(([rule]) => rule).join("\n");

const EDGES: [string, FileLine[], string[]][] = [
  ["the first line removed", diff("-a", " b", " c"), ["-a"]],
  ["the last line removed", diff(" a", " b", "-c"), ["-c"]],
  ["the last line added", diff(" a", " b", "+c"), ["+c"]],
  ["an empty last line removed", diff(" a", "-"), ["-"]],
  ["no newline at the end", fullFile("@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n", "a\nc"), ["-b", "+c"]],
  ["changes one kept line apart", diff("-a", " k", "+b"), ["-a", "+b"]],
];
const FAR = diff(...kept(30), "-old", "+new", "+more", ...kept(3, "end"));

describe("a file's changes in a tab that is not shown", () => {
  it.each(["unified", "split"] as const)("are not drawn over the one that is (%s)", async (layout) => {
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = looks;
    const tab = document.body.appendChild(document.createElement("div"));
    try {
      render(<CodeChanges path="a.ts" lines={FAR} label={NAME} testId="file-changes-view" layout={layout} wrap={false} place={place()} matches={[]} current={0} />, { container: tab });
      await act(() => new Promise((done) => setTimeout(done, 30)));
      const sides = () => [...tab.querySelectorAll(".monaco-diff-editor > .editor")].map((e) => getComputedStyle(e).visibility);
      expect(sides()).toEqual(["visible", "visible"]);
      tab.style.visibility = "hidden";
      expect(sides()).toEqual(["hidden", "hidden"]);
    } finally {
      cleanup();
      tab.remove();
      sheet.remove();
    }
  });
});

describe("a file's changes in one column", () => {
  it("draws the file as it is now, the lines that went above those that came, and hides what is far from both", async () => {
    await show(FAR);
    expect(codeLines(NAME)).toEqual([...kept(30).map((l) => l.slice(1)), "new", "more", "end 1", "end 2", "end 3"]);
    expect(marked(NAME, "line-delete").length).toBeGreaterThan(0);
    expect(codeEditor(NAME).getContainerDomNode().textContent).toContain("old");
    expect(hidden(NAME)).toEqual([[1, 27]]);
    expect(numbers(NAME)).toEqual(["28", "29", "30", "31", "32", "33", "34", "35"]);
  });

  it("starts on the first change, and leaves the text to show the caret's line", async () => {
    const s = await show(FAR);
    expect(caretLine()).toBe("new");
    expect(s.place.current).toMatchObject({ line: 31, top: 0 });
  });

  it("says what each line is, and what went before it", async () => {
    await show(FAR);
    caretTo(NAME, 30);
    expect(said()).toBe("Line 30");
    caretTo(NAME, 31);
    expect(said()).toBe("Added line 31, after 1 removed line");
    caretTo(NAME, 32);
    expect(said()).toBe("Added line 32");
  });

  it("types nothing", async () => {
    await show(FAR);
    focusCode(NAME);
    act(() => codeEditor(NAME).trigger("keyboard", "type", { text: "x" }));
    act(() => codeEditor(NAME).trigger("keyboard", "paste", { text: "x" }));
    expect(codeLines(NAME)).toHaveLength(35);
    expect(codeInput(NAME).hasAttribute("readonly")).toBe(true);
  });

  it("keeps the caret's line when the agent writes above and below it", async () => {
    const s = await show(FAR);
    caretTo(NAME, 20, 3);
    await s.set({ lines: diff("+first", "+second", ...kept(30), "-old", "+new", "+more", ...kept(3, "end"), "+tail") });
    expect(caretLine()).toBe("line 20");
    expect(caretOf(NAME).column).toBe(3);
    expect(s.place.current?.line).toBe(22);
  });

  it("keeps the box under its lines when the agent writes above them, and when it grows after", async () => {
    let tall = 40;
    let grown = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { grown = run; } observe() {} unobserve() {} disconnect() {} });
    const box = document.createElement("div");
    box.getBoundingClientRect = () => ({ height: tall }) as DOMRect;
    const drive = { wanted: { current: false }, bar: document.createElement("div"), box, open: false, onPick: vi.fn(), onDrawn: vi.fn() };
    const s = await show(diff(" a", " b", "+c", " d"), { drive });
    caretTo(NAME, 3);
    await s.set({ drive: { ...drive, open: true } });
    act(() => grown());
    await s.set({ lines: diff("+x", "+y", " a", " b", "+c", " d") });
    tall = 60;
    act(() => grown());
    const code = codeEditor(NAME);
    expect(code.getTopForLineNumber(6) - code.getBottomForLineNumber(5)).toBe(60);
    vi.unstubAllGlobals();
  });

  it("draws lines with Windows endings and lone carriage returns as one line each", async () => {
    await show(diff(" a\r", "-b\r", "+b\rc", " d\r"));
    expect(codeLines(NAME)).toEqual(["a", "b␍c", "d"]);
  });

  it("is one editor and two texts however often its lines change, and none once it is gone", async () => {
    const monaco = await loadMonaco();
    const [editors, models] = [monaco.editor.getEditors().length, monaco.editor.getModels().length];
    const s = await show(FAR);
    const drawnBy = codeEditor(NAME);
    for (let i = 0; i < 20; i++) await s.set({ lines: diff(...kept(30), "-old", ...Array.from({ length: i + 1 }, (_, n) => `+new ${n}`), ...kept(3, "end")) });
    expect(codeEditor(NAME)).toBe(drawnBy);
    expect(codeLines(NAME)).toContain("new 19");
    expect(monaco.editor.getModels()).toHaveLength(models + 2);
    s.unmount();
    expect(monaco.editor.getEditors()).toHaveLength(editors);
    expect(monaco.editor.getModels()).toHaveLength(models);
  });

  it("finds in hidden lines, showing them, and goes to where a removed one was", async () => {
    const text = FAR.map((l) => l.text).join("\n");
    const s = await show(FAR, { matches: findMatches(text, "line 9") });
    expect(marked(NAME, "code-match-here").map((m) => m.textContent).join("").replace(/\u00a0/g, " ")).toBe("line 9");
    expect(caretLine()).toBe("line 9");
    await s.set({ matches: findMatches(text, "old"), current: 0 });
    expect(caretLine()).toBe("new");
  });

  it("goes to a hidden line, showing it", async () => {
    const s = await show(FAR);
    await s.set({ goTo: { line: 12, n: 1 } });
    expect(caretLine()).toBe("line 12");
    expect(hidden(NAME).some(([a, b]) => a! <= 12 && 12 <= b!)).toBe(false);
  });

  it("opens where the person was in the file, and says where the caret is", async () => {
    const at = place();
    at.current = { line: 32, column: 2, top: 1 };
    const onCaret = vi.fn();
    const s = await show(FAR, { place: at, onCaret });
    expect(caretLine()).toBe("more");
    caretTo(NAME, 33);
    expect(onCaret).toHaveBeenLastCalledWith(33, 1);
    s.unmount();
    expect(at.current).toMatchObject({ line: 33, column: 1 });
  });
});

describe("a file that is new or gone", () => {
  const NEW = fullFile("@@ -0,0 +1,2 @@\n+a\n+b\n", "a\nb\n");
  const GONE = fullFile("@@ -1,2 +0,0 @@\n-a\n-b\n", null);

  it.each([
    ["new", NEW, "code-added"],
    ["gone", GONE, "code-removed"],
  ])("is one column with every line tinted: %s", async (_, lines, look) => {
    await show(lines, { layout: "split" });
    expect(codeLines(NAME)).toEqual(["a", "b"]);
    expect(marked(NAME, look)).toHaveLength(2);
    expect(numbers(NAME)).toEqual(["1", "2"]);
  });

  it("numbers a deleted file's lines as they were, and goes to one", async () => {
    const s = await show(diff("-a", "-b", "-c"));
    await s.set({ goTo: { line: 3, n: 1 } });
    expect(caretOf(NAME).line).toBe(3);
    caretTo(NAME, 2);
    expect(said()).toBe("Removed line");
  });

  it("is an empty page when it is emptied", async () => {
    const s = await show(diff("+a", "+b"));
    await s.set({ lines: [] });
    expect(codeLines(NAME)).toEqual([""]);
    await s.set({ lines: diff("+a") });
    expect(codeLines(NAME)).toEqual(["a"]);
  });
});

describe("a file's changes side by side", () => {
  it("shows the file before beside the file now, each with its own numbers", async () => {
    await show(FAR, { layout: "split" });
    expect(codeLines(BEFORE).slice(-4)).toEqual(["old", "end 1", "end 2", "end 3"]);
    expect(codeLines(NOW).slice(-5)).toEqual(["new", "more", "end 1", "end 2", "end 3"]);
    expect(numbers(BEFORE)).toEqual(["28", "29", "30", "31", "32", "33", "34"]);
    expect(numbers(NOW)).toEqual(["28", "29", "30", "31", "32", "33", "34", "35"]);
  });

  it.each(EDGES)("draws what changed in one column too: %s", async (_, lines, want) => {
    await show(lines);
    expect(drawnLines(NAME)).toEqual(lines.map((l) => l.text));
    expect(marked(NAME, "line-insert.cdr").length).toBe(want.filter((w) => w[0] === "+").length);
  });

  it.each(EDGES)("tints only what changed: %s", async (_, lines, want) => {
    await show(lines, { layout: "split" });
    expect(marked(BEFORE, "line-delete.cdr").length).toBe(want.filter((w) => w[0] === "-").length);
    expect(marked(NOW, "line-insert.cdr").length).toBe(want.filter((w) => w[0] === "+").length);
  });

  it("says a removed line is one, on the side that has it", async () => {
    await show(FAR, { layout: "split" });
    caretTo(BEFORE, 30);
    expect(said()).toBe("Line 30");
    caretTo(BEFORE, 31);
    expect(said()).toBe("Removed line");
  });

  it("keeps the caret's line from one column to two and back", async () => {
    const s = await show(FAR);
    caretTo(NAME, 32, 3);
    await s.set({ layout: "split" });
    expect(caretLine(NOW)).toBe("more");
    await s.set({ layout: "unified" });
    expect(caretLine()).toBe("more");
    expect(caretOf(NAME).column).toBe(3);
  });

  it("finds on the side that has it", async () => {
    const text = FAR.map((l) => l.text).join("\n");
    await show(FAR, { layout: "split", matches: findMatches(text, "old") });
    expect(marked(BEFORE, "code-match-here")).toHaveLength(1);
    expect(marked(NOW, "code-match")).toHaveLength(0);
  });

  it("is where the keyboard lands in the file now", async () => {
    const s = await show(FAR);
    focusCode(NAME);
    await s.set({ layout: "split" });
    expect(document.activeElement).toBe(codeInput(NOW));
  });
});

describe("the rows over changes", () => {
  async function rowsOver(lines: readonly FileLine[], layout: Props["layout"]) {
    const n = lines.reduce((n, l, i) => n + (l.kind !== "ctx" && (i === 0 || lines[i - 1]!.kind === "ctx") ? 1 : 0), 0);
    const marks = { els: Array.from({ length: n }, () => document.createElement("div")), onAt: vi.fn(), onPast: vi.fn(), handle: { current: null }, room: null };
    await show(lines, { layout, marks });
    return marks.els;
  }

  it.each(["unified", "split"] as const)("stay over their own changes when the agent writes above them: %s", async (layout) => {
    const marks = { els: [0, 1].map(() => document.createElement("div")), onAt: vi.fn(), onPast: vi.fn(), handle: { current: null }, room: null };
    const s = await show(diff(" a", " b", "+P", " c", "+Q", " d", " e", " f"), { layout, marks });
    // Three now: the second stands where the first stood, two lines further down.
    const more = { ...marks, els: [...marks.els, document.createElement("div")] };
    await s.set({ lines: diff("+x", "+y", " a", " b", "+P", " c", "+Q", " d", " e", " f"), marks: more });
    const name = layout === "split" ? NOW : NAME;
    const now = codeEditor(name);
    const line = now.getBottomForLineNumber(1) - now.getTopForLineNumber(1);
    const over = codeLines(name).map((_, i) => (i ? now.getTopForLineNumber(i + 1) - now.getBottomForLineNumber(i) : now.getTopForLineNumber(1)));
    expect(line).toBeGreaterThan(0);
    // One row over each of x, P and Q, and none anywhere else.
    expect(over).toEqual([ROW, 0, 0, 0, ROW, 0, ROW, 0, 0, 0]);
  });

  it("keep a removal at the end the current one when the agent writes elsewhere", async () => {
    const marks = { els: [0, 1].map(() => document.createElement("div")), onAt: vi.fn(), onPast: vi.fn(), handle: { current: null as Handle | null }, room: null };
    const s = await show(diff("+a", " b", " c", "-z"), { marks });
    act(() => marks.handle.current!.go(1));
    expect(marks.onAt).toHaveBeenLastCalledWith(1);
    await s.set({ lines: diff("+a", "+a2", " b", " c", "-z") });
    expect(marks.onAt).toHaveBeenLastCalledWith(1);
  });

  it.each(["unified", "split"] as const)("stand on the side of the file now, each before its change's lines: %s", async (layout) => {
    const els = await rowsOver(diff("-a", "-b", " c", " d", "-e", "+f"), layout);
    const now = codeEditor(layout === "split" ? NOW : NAME);
    for (const el of els) expect(now.getContainerDomNode().contains(el)).toBe(true);
    // The first line there is stands under the first row; "f" under both.
    const line = now.getTopForLineNumber(2) - now.getTopForLineNumber(1);
    expect(now.getTopForLineNumber(1)).toBeGreaterThanOrEqual(ROW);
    expect(now.getTopForLineNumber(3) - now.getTopForLineNumber(2)).toBeGreaterThanOrEqual(line + ROW);
  });
});
