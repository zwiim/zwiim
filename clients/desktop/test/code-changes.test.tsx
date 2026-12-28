import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { findMatches } from "@zwiim/preview";
import { fullFile, type FileLine } from "@zwiim/sdk";
import { createRef, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeChanges } from "@/panels/editor/code/CodeChanges";
import type { Place } from "@/panels/files/place";
import { caretOf, caretTo, codeLines, codeView } from "./code";

afterEach(cleanup);

const NAME = "Changes to a.ts";
type Props = ComponentProps<typeof CodeChanges>;
const place = () => createRef<Place>() as Props["place"];
function show(lines: readonly FileLine[], over: Partial<Props> = {}) {
  let props: Props = { path: "a.ts", lines, label: NAME, testId: "file-changes-view", layout: "unified", wrap: false, place: place(), matches: [], current: 0, ...over };
  const { rerender, unmount } = render(<CodeChanges {...props} />);
  return { set: (next: Partial<Props>) => rerender(<CodeChanges {...(props = { ...props, ...next })} />), unmount, place: props.place };
}

/** Lines as they read in a diff: " kept", "-removed", "+added". */
function diff(...rows: string[]): FileLine[] {
  let old = 1;
  let now = 1;
  return rows.map((r) =>
    r[0] === "-"
      ? { kind: "del", text: r.slice(1), old: old++, new: null }
      : r[0] === "+"
        ? { kind: "add", text: r.slice(1), old: null, new: now++ }
        : { kind: "ctx", text: r.slice(1), old: old++, new: now++ },
  );
}
const kept = (n: number, word = "line") => Array.from({ length: n }, (_, i) => ` ${word} ${i + 1}`);
const frame = () => screen.getByTestId("file-changes-view");
/** The lines drawn with a tint, as they would read in a diff. */
const tinted = (root: Element = frame()) =>
  [...root.querySelectorAll(".cm-line")].flatMap((l) =>
    l.classList.contains("bg-add") ? [`+${l.textContent}`] : l.classList.contains("bg-del") ? [`-${l.textContent}`] : [],
  );
/** The text of a column beside the lines: 0 is their numbers, 1 their signs. */
const column = (n: number) =>
  [...frame().querySelectorAll(".cm-gutter")[n]!.querySelectorAll<HTMLElement>(".cm-gutterElement")]
    .filter((e) => e.style.visibility !== "hidden")
    .map((e) => e.textContent);
const press = (key: string, name = NAME) => act(() => void fireEvent.keyDown(codeView(name).contentDOM, { key, keyCode: { Enter: 13, " ": 32 }[key] }));
const said = () => frame().querySelector(".cm-announced")?.textContent;

export const EDGES: [string, FileLine[], string[]][] = [
  ["the first line removed", diff("-a", " b", " c"), ["-a"]],
  ["the last line removed", diff(" a", " b", "-c"), ["-c"]],
  ["the last line added", diff(" a", " b", "+c"), ["+c"]],
  ["an empty last line removed", diff(" a", "-"), ["-"]],
  ["a new file", fullFile("@@ -0,0 +1,2 @@\n+a\n+b\n", "a\nb\n"), ["+a", "+b"]],
  ["a deleted file", fullFile("@@ -1,2 +0,0 @@\n-a\n-b\n", null), ["-a", "-b"]],
  ["no newline at the end", fullFile("@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n", "a\nc"), ["-b", "+c"]],
  ["changes one kept line apart", diff("-a", " k", "+b"), ["-a", "+b"]],
];

describe("a file's changes as lines", () => {
  const FAR = diff(...kept(30), "-old", "+new", "+more", ...kept(3, "end"));

  it("draws kept, removed, added and folded rows as lines, numbered as the file is now", () => {
    show(FAR);
    expect(codeLines(NAME)).toEqual(["27 unmodified lines", "line 28", "line 29", "line 30", "old", "new", "more", "end 1", "end 2", "end 3"]);
    expect(column(0)).toEqual(["", "28", "29", "30", "", "31", "32", "33", "34", "35"]);
    expect(column(1)).toEqual(["↕", "", "", "", "−", "+", "+", "", "", ""]);
    expect(tinted()).toEqual(["-old", "+new", "+more"]);
  });

  it("starts on the first change", () => {
    show(FAR);
    expect(caretOf(NAME).line).toBe(5);
  });

  it("walks removed lines and says what each is", () => {
    show(FAR);
    caretTo(NAME, 4);
    caretTo(NAME, 5);
    expect(said()).toBe("Removed line");
    caretTo(NAME, 6);
    expect(said()).toBe("Added line 31");
    caretTo(NAME, 8);
    expect(said()).toBe("Line 33");
    caretTo(NAME, 1);
    expect(said()).toBe("27 unmodified lines. Enter shows them.");
  });

  it.each(["Enter", " "])("opens a fold with %j, a step at a time, the caret on what it opened", (key) => {
    show(diff(...kept(303), "+new"));
    caretTo(NAME, 1);
    press(key);
    const lines = codeLines(NAME);
    expect(lines.slice(0, 2)).toEqual(["line 1", "line 2"]);
    expect(lines[100]).toBe("200 unmodified lines");
    expect(caretOf(NAME)).toEqual({ line: 1, column: 1 });
  });

  it("opens a fold with a click, and leaves other lines alone", () => {
    show(FAR);
    const line = (n: number) => frame().querySelectorAll(".cm-line")[n]!;
    act(() => void fireEvent.mouseDown(line(1)));
    expect(codeLines(NAME)[0]).toBe("27 unmodified lines");
    act(() => void fireEvent.mouseDown(line(0)));
    expect(codeLines(NAME)[0]).toBe("line 1");
  });

  it("types nothing", () => {
    show(FAR);
    press("Enter");
    fireEvent.paste(codeView(NAME).contentDOM, { clipboardData: { getData: () => "x", types: ["text/plain"] } });
    expect(codeLines(NAME)).toHaveLength(10);
    expect(codeView(NAME).contentDOM.getAttribute("aria-readonly")).toBe("true");
  });

  it.each(EDGES)("tints only what changed: %s", (_, lines, want) => {
    show(lines);
    expect(tinted()).toEqual(want);
  });

  it("keeps opened folds and the caret's line when the agent writes", () => {
    const s = show(FAR);
    caretTo(NAME, 1);
    press("Enter");
    caretTo(NAME, 20, 3);
    // Two lines more at the top: everything after moved down.
    s.set({ lines: diff("+first", "+second", ...kept(30), "-old", "+new", "+more", ...kept(3, "end")) });
    const at = caretOf(NAME);
    expect(codeLines(NAME)[at.line - 1]).toBe("line 20");
    expect(at.column).toBe(3);
    expect(codeLines(NAME)).toContain("line 5");
    expect(s.place.current?.line).toBe(22);
  });

  it("keeps the caret's line and its fold open when the agent writes above and below", () => {
    const long = (top: string, end: string) => diff(top, ...kept(60), "-old", "+new", ...kept(60, "tail"), end);
    const s = show(long("+a", "+z"));
    caretTo(NAME, codeLines(NAME).findIndex((l) => l.endsWith("unmodified lines")) + 1);
    press("Enter");
    caretTo(NAME, 21, 2);
    const was = codeLines(NAME)[20];
    s.set({ lines: diff("+a", "+b", ...kept(60), "-old", "+new", ...kept(60, "tail"), "+z", "+y") });
    expect(codeLines(NAME)[caretOf(NAME).line - 1]).toBe(was);
  });

  it("is an empty page when a new file is emptied", () => {
    const s = show(diff("+a", "+b"));
    s.set({ lines: [] });
    expect(codeLines(NAME)).toEqual([""]);
    s.set({ lines: diff("+a") });
    expect(codeLines(NAME)).toEqual(["a"]);
  });

  it("copies the caret's line when nothing is selected", () => {
    show(FAR);
    act(() => codeView(NAME).focus());
    caretTo(NAME, 5);
    const setData = vi.fn();
    act(() => void fireEvent.copy(codeView(NAME).contentDOM, { clipboardData: { setData, clearData: () => {} } }));
    expect(setData).toHaveBeenCalledWith("text/plain", "old");
  });

  it("numbers a deleted file's lines as they were, and goes to one", () => {
    const s = show(diff("-a", "-b", "-c"));
    expect(column(0)).toEqual(["1", "2", "3"]);
    s.set({ goTo: { line: 3, n: 1 } });
    expect(caretOf(NAME).line).toBe(3);
  });

  it("leaves the text to show the caret's line, wherever it is", () => {
    expect(show(FAR).place.current).toMatchObject({ line: 31, top: 0 });
  });

  it("finds in removed and folded lines, opening the fold a match is in", () => {
    const text = FAR.map((l) => l.text).join("\n");
    const s = show(FAR, { matches: findMatches(text, "old") });
    const marks = () => [...frame().querySelectorAll("[data-match]")].map((m) => m.textContent);
    expect(marks()).toEqual(["old"]);
    s.set({ matches: findMatches(text, "line 9"), current: 0 });
    expect(marks()).toEqual(["line 9"]);
    expect(frame().querySelector("[data-current]")!.textContent).toBe("line 9");
  });

  it("goes to a line inside a fold, opening it", () => {
    const s = show(FAR);
    s.set({ goTo: { line: 12, n: 1 } });
    expect(codeLines(NAME)[caretOf(NAME).line - 1]).toBe("line 12");
  });

  it("opens where the person was in the file, and says where the caret is", () => {
    const at = place();
    at.current = { line: 32, column: 2, top: 1 };
    const onCaret = vi.fn();
    const s = show(FAR, { place: at, onCaret });
    expect(codeLines(NAME)[caretOf(NAME).line - 1]).toBe("more");
    caretTo(NAME, 8);
    expect(onCaret).toHaveBeenLastCalledWith(33, 1);
    s.unmount();
    expect(at.current).toMatchObject({ line: 33, column: 1 });
  });

  it("leaves fold rows out of what is copied", () => {
    show(FAR);
    const view = codeView(NAME);
    act(() => view.focus());
    act(() => view.dispatch({ selection: { anchor: 0, head: view.state.doc.line(3).to } }));
    const setData = vi.fn();
    act(() => void fireEvent.copy(view.contentDOM, { clipboardData: { setData, clearData: () => {} } }));
    expect(setData).toHaveBeenCalledWith("text/plain", "line 28\nline 29");
  });
});

describe("a file's changes side by side", () => {
  const BEFORE = "a.ts before";
  const NOW = "a.ts now";
  const FAR = diff(...kept(30), "-old", "+new", "+more", ...kept(3, "end"));
  const side = (name: string) => codeView(name).dom;
  const numbers = (name: string) =>
    [...side(name).querySelector(".cm-gutter")!.querySelectorAll<HTMLElement>(".cm-gutterElement")]
      .filter((e) => e.style.visibility !== "hidden" && e.textContent)
      .map((e) => e.textContent);

  it("shows the file before beside the file now, each with its own numbers", () => {
    show(FAR, { layout: "split" });
    expect(codeLines(BEFORE)).toEqual(["27 unmodified lines", "line 28", "line 29", "line 30", "old", "end 1", "end 2", "end 3"]);
    expect(codeLines(NOW)).toEqual(["27 unmodified lines", "line 28", "line 29", "line 30", "new", "more", "end 1", "end 2", "end 3"]);
    expect(numbers(BEFORE)).toEqual(["28", "29", "30", "31", "32", "33", "34"]);
    expect(numbers(NOW)).toEqual(["28", "29", "30", "31", "32", "33", "34", "35"]);
  });

  it.each(EDGES.filter(([, lines]) => lines.some((l) => l.kind !== "add") && lines.some((l) => l.kind !== "del")))(
    "tints only what changed on each side: %s",
    (_, lines, want) => {
      show(lines, { layout: "split" });
      expect([...tinted(side(BEFORE)), ...tinted(side(NOW))]).toEqual([...want.filter((w) => w[0] === "-"), ...want.filter((w) => w[0] === "+")]);
    },
  );

  it.each(EDGES.filter(([name]) => /new file|deleted file/.test(name)))("is one column for %s", (_, lines) => {
    show(lines, { layout: "split" });
    expect(codeView(NAME)).toBeTruthy();
  });

  it("opens a fold on both sides at once, with focus where it was", () => {
    show(FAR, { layout: "split" });
    act(() => codeView(BEFORE).focus());
    caretTo(BEFORE, 1);
    press("Enter", BEFORE);
    expect(codeLines(BEFORE)[0]).toBe("line 1");
    expect(codeLines(NOW)[0]).toBe("line 1");
    expect(document.activeElement).toBe(codeView(BEFORE).contentDOM);
    expect(caretOf(BEFORE).line).toBe(1);
  });

  it("keeps the caret's line from one column to two and back", () => {
    const s = show(FAR);
    caretTo(NAME, 7, 3);
    s.set({ layout: "split" });
    expect(codeLines(NOW)[caretOf(NOW).line - 1]).toBe("more");
    s.set({ layout: "unified" });
    expect(codeLines(NAME)[caretOf(NAME).line - 1]).toBe("more");
    expect(caretOf(NAME).column).toBe(3);
  });

  it("finds on the side that has it", () => {
    const text = FAR.map((l) => l.text).join("\n");
    show(FAR, { layout: "split", matches: findMatches(text, "old") });
    expect(side(BEFORE).querySelectorAll("[data-current]")).toHaveLength(1);
    expect(side(NOW).querySelectorAll("[data-match]")).toHaveLength(0);
  });

  it("is where the keyboard lands in the file now", () => {
    show(FAR, { layout: "split" });
    expect(codeView(NOW).contentDOM.hasAttribute("data-code-scroll")).toBe(true);
    expect(codeView(BEFORE).contentDOM.hasAttribute("data-code-scroll")).toBe(false);
  });
});

describe("the rows over changes side by side", () => {
  beforeEach(() => vi.stubGlobal("innerWidth", 1440));
  const rowsIn = (name: string) => [...codeView(name).contentDOM.querySelectorAll<HTMLElement>(".bg-card")];
  function marked(lines: readonly FileLine[]) {
    const els = lines.reduce((n, l, i) => n + (l.kind !== "ctx" && (i === 0 || lines[i - 1]!.kind === "ctx") ? 1 : 0), 0);
    const marks = { els: Array.from({ length: els }, () => document.createElement("div")), onAt: vi.fn(), onPast: vi.fn(), handle: { current: null }, room: null };
    show(lines, { layout: "split", marks });
    return marks.els;
  }

  it("puts the buttons where the lines are when the file opens with a removal, and no row beside them", () => {
    const [top, next] = marked(diff("-a", "-b", " c", " d", "-e", "+f"));
    // The merge view makes the room on the side without the lines; a row there too would put the sides out of level.
    expect(rowsIn("a.ts before")).toHaveLength(2);
    expect(rowsIn("a.ts before")[0]).toBe(top);
    expect(rowsIn("a.ts now")).toEqual([next]);
  });

  it("does the same when it opens with an addition", () => {
    const els = marked(diff("+a", " c", "-e", "+f"));
    expect(rowsIn("a.ts now")).toEqual(els);
    expect(rowsIn("a.ts before")).toHaveLength(1);
  });
});
