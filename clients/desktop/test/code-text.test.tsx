import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, StrictMode, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { platform } from "@/lib/platform";
import { SHORTCUTS } from "@/lib/shortcuts";
import { CodeText } from "@/panels/editor/code/CodeText";
import { indentOf } from "@/panels/editor/code/text";
import type { Place } from "@/panels/files/place";
import { loadMonaco } from "@/panels/editor/code/monaco";
import { caretOf, caretTo, codeEditor, codeInput, codeLines, codeText, focusCode, marked, typeCode, undoCode } from "./code";
import { KEY_CODES } from "./key-codes";

afterEach(cleanup);

const NAME = "Code of a.ts";
type Props = ComponentProps<typeof CodeText>;
const base = (over: Partial<Props>): Props => ({
  text: "",
  path: "a.ts",
  label: NAME,
  wrap: false,
  place: createRef<Place>() as Props["place"],
  epoch: 0,
  mine: false,
  onChange: () => {},
  ...over,
});
/** Mounts it, and gives back a way to change its props. */
function show(over: Partial<Props>) {
  let props = base(over);
  const { rerender, unmount } = render(<CodeText {...props} />);
  return { set: (next: Partial<Props>) => rerender(<CodeText {...(props = { ...props, ...next })} />), unmount };
}
const undoes = () => undoCode(NAME);
const key = (init: KeyboardEventInit) => {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => void codeInput(NAME).dispatchEvent(e));
  return e;
};

describe("a JSON file's mistakes", () => {
  const LATE = { timeout: 5_000 };
  const said = async () => {
    const monaco = await loadMonaco();
    return monaco.editor.getModelMarkers({}).map((m) => [m.startLineNumber, m.message]);
  };

  it("are marked as it is typed, and go once it is right", async () => {
    show({ path: "a.json", text: '{\n  "a": 1,\n}' });
    expect(await said()).toEqual([[3, "Trailing comma"]]);
    typeCode(NAME, '"b": 2\n', 12);
    await vi.waitFor(async () => expect(await said()).toEqual([]), LATE);
  });

  it("are no matter in another file, or in one that is only read", async () => {
    const s = show({ path: "a.ts", text: "{,}" });
    expect(await said()).toEqual([]);
    s.unmount();
    show({ path: "a.json", text: '{"cut": ', onChange: undefined });
    expect(await said()).toEqual([]);
  });
});

describe("typing in the code surface", () => {
  it("takes back what the agent wrote as a step of its own, and never mixes it with typing", () => {
    const onChange = vi.fn();
    const s = show({ text: "one\ntwo\n", onChange });
    typeCode(NAME, "!", 3);
    expect(onChange).toHaveBeenLastCalledWith("one!\ntwo\n");
    s.set({ text: "zero\none!\ntwo\n" });
    expect(caretOf(NAME)).toEqual({ line: 2, column: 5 });
    undoes();
    expect(codeText(NAME)).toBe("one!\ntwo\n");
    // It is not what is on disk any more: to be saved, or not.
    expect(onChange).toHaveBeenLastCalledWith("one!\ntwo\n");
    undoes();
    expect(codeText(NAME)).toBe("one\ntwo\n");
  });

  it("undoes a deletion where it was when the agent wrote above and below it", () => {
    const s = show({ text: "one\ntwo\nkeep this word here\ntwo\nend\n" });
    act(() => codeEditor(NAME).executeEdits("test", [{ range: { startLineNumber: 3, startColumn: 6, endLineNumber: 3, endColumn: 11 }, text: "" }]));
    caretTo(NAME, 3, 6);
    s.set({ text: "ONE\nnew\ntwo\nkeep word here\ntwo\nEND\n" });
    expect(caretOf(NAME)).toEqual({ line: 4, column: 6 });
    undoes();
    undoes();
    expect(codeText(NAME)).toBe("one\ntwo\nkeep this word here\ntwo\nend\n");
  });

  it("types into a file with a byte order mark and no newline at its end, and changes nothing else of it", () => {
    const onChange = vi.fn();
    show({ text: "\uFEFFone\r\ntwo\u2028x", onChange });
    expect(codeText(NAME)).toBe("one\ntwo\u2028x");
    typeCode(NAME, "!", 3);
    // The viewer puts the file's line endings back.
    expect(onChange).toHaveBeenLastCalledWith("\uFEFFone!\ntwo\u2028x");
  });

  it("keeps the caret on its line when the agent adds lines right above it", () => {
    const s = show({ text: "one\ntwo\n" });
    caretTo(NAME, 2, 1);
    s.set({ text: "one\nnew\ntwo\n" });
    expect(caretOf(NAME)).toEqual({ line: 3, column: 1 });
  });

  it.each([
    ["a\nb", "a"],
    ["a", "a\nb\n"],
    ["", "a\n"],
    ["a\n", ""],
    ["a\nb\nc", "b"],
    ["a\n\n\nb", "x\n\nb\n"],
    ["b\nc\n", "a\nb\nx\nc"],
  ])("goes from %j to %j exactly", (from, to) => {
    const s = show({ text: from });
    s.set({ text: to });
    expect(codeText(NAME)).toBe(to);
    s.set({ text: from });
    expect(codeText(NAME)).toBe(from);
  });

  it("pastes Windows line endings as lines of the file", () => {
    const onChange = vi.fn();
    show({ text: "one\n", onChange });
    act(() => codeEditor(NAME).trigger("keyboard", "paste", { text: "x\r\ny\r\n" }));
    expect(onChange).toHaveBeenLastCalledWith("x\ny\none\n");
  });

  it("does not report what came from outside as typing", () => {
    const onChange = vi.fn();
    const s = show({ text: "one\n", onChange });
    s.set({ text: "two\n" });
    expect(codeText(NAME)).toBe("two\n");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("takes back a Replace with undo", () => {
    const s = show({ text: "one one\n" });
    s.set({ text: "two two\n", mine: true });
    undoes();
    expect(codeText(NAME)).toBe("one one\n");
  });

  it("starts undo afresh with a new epoch", () => {
    const s = show({ text: "one\n" });
    typeCode(NAME, "!", 3);
    s.set({ text: "one\n", epoch: 1 });
    undoes();
    expect(codeText(NAME)).toBe("one\n");
  });

  it("undoes typing after it is unmounted and mounted again", () => {
    const place = createRef<Place>() as Props["place"];
    const s = show({ text: "one\ntwo\n", place });
    typeCode(NAME, "!", 7);
    s.unmount();
    show({ text: "one\ntwo!\n", place });
    expect(caretOf(NAME)).toEqual({ line: 2, column: 5 });
    undoes();
    expect(codeText(NAME)).toBe("one\ntwo\n");
  });

  it("marks finds and says Ln and Col right in a CRLF file", () => {
    const onCaret = vi.fn();
    show({ text: "ab\r\ncd\r\n", matches: [{ start: 4, end: 6 }], onCaret });
    expect(marked(NAME, "code-match").map((m) => m.textContent)).toEqual(["cd"]);
    caretTo(NAME, 2, 2);
    expect(onCaret).toHaveBeenLastCalledWith(2, 2);
  });

  it.each([
    ["    a\n        b\n", "ts", "    "],
    ["  a\n    b\n", "ts", "  "],
    ["\ta\n", "ts", "\t"],
    ["a\n", "ts", "  "],
    ["a\n", "go", "\t"],
  ])("indents %j as the file does", (text, lang, unit) => expect(indentOf(text, lang)).toBe(unit));

  it("leaves the app's keys to the app", () => {
    show({ text: "one\ntwo\n" });
    const mac = platform() === "macos";
    focusCode(NAME);
    for (const s of SHORTCUTS.filter((x) => x.scope === "app")) {
      // Typed in, this one is the code's own.
      if (s.combo === "Mod+/") continue;
      const parts = s.combo.split("+");
      const last = parts.pop()!;
      const has = (m: string) => parts.includes(m);
      const e = key({
        key: last.length === 1 ? last.toLowerCase() : last,
        metaKey: has("Mod") && mac,
        ctrlKey: has("Ctrl") || (has("Mod") && !mac),
        altKey: has("Alt"),
        shiftKey: has("Shift"),
        keyCode: KEY_CODES[last] ?? (last.length === 1 ? last.toUpperCase().charCodeAt(0) : 0),
      });
      expect([s.id, e.defaultPrevented]).toEqual([s.id, false]);
    }
  });

  it("types an indent with Tab, and lets Esc then Tab leave", () => {
    show({ text: "one\n" });
    focusCode(NAME);
    expect(key({ key: "Tab", keyCode: 9 }).defaultPrevented).toBe(true);
    expect(codeText(NAME)).toBe("  one\n");
    key({ key: "Escape", keyCode: 27 });
    expect(key({ key: "Tab", keyCode: 9 }).defaultPrevented).toBe(false);
  });

  it("reads without typing when it has no onChange", () => {
    show({ text: "one\n", onChange: undefined });
    focusCode(NAME);
    const content = codeInput(NAME);
    expect(content.hasAttribute("readonly")).toBe(true);
    expect(content.closest("[data-code-scroll]")).toBeTruthy();
    expect(key({ key: "Tab", keyCode: 9 }).defaultPrevented).toBe(false);
    key({ key: "Enter", keyCode: 13 });
    key({ key: "Backspace", keyCode: 8 });
    fireEvent.paste(content, { clipboardData: { getData: () => "pasted", types: ["text/plain"] } });
    expect(codeText(NAME)).toBe("one\n");
  });

  it("goes to a line, and marks it until the caret moves", () => {
    const s = show({ text: "one\ntwo\nthree\n" });
    s.set({ goTo: { line: 3, n: 1 } });
    expect(caretOf(NAME)).toEqual({ line: 3, column: 1 });
    expect(marked(NAME, "code-here")).toHaveLength(1);
    caretTo(NAME, 1);
    expect(marked(NAME, "code-here")).toHaveLength(0);
    s.set({ goTo: { line: 99, n: 2 } });
    expect(caretOf(NAME).line).toBe(4);
  });

  it("marks changed lines beside their numbers, and glows lines that just changed", () => {
    show({
      text: "one\ntwo\nthree\n",
      changes: { added: new Set([1]), removedBefore: new Set([2]) },
      bars: true,
      flash: new Set([0]),
    });
    expect(marked(NAME, "code-changed")).toHaveLength(1);
    expect(marked(NAME, "code-removed-above").length).toBeGreaterThan(0);
    expect(marked(NAME, "code-flash")).toHaveLength(1);
  });

  it("comments a line with the key other editors have for it, where it is typed in", async () => {
    show({ text: "one\n" });
    focusCode(NAME);
    const mac = platform() === "macos";
    const slash = () => key({ key: "/", code: "Slash", keyCode: 191, metaKey: mac, ctrlKey: !mac });
    await vi.waitFor(() => {
      slash();
      expect(codeText(NAME)).toBe("// one\n");
    });
    cleanup();
    show({ text: "one\n", onChange: undefined });
    focusCode(NAME);
    expect(slash().defaultPrevented).toBe(false);
  });

  it("stands on the same line of a text that changed while it was away, and says so", () => {
    const place = createRef<Place>() as Props["place"];
    const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`).join("");
    const s = show({ text, place });
    caretTo(NAME, 20);
    s.unmount();
    // Drawn another way meanwhile, the place moved with the text.
    place.current = { ...place.current!, line: 23, top: 0 };
    const onCaret = vi.fn();
    show({ text: `a\nb\nc\n${text}`, place, onCaret });
    expect(codeLines(NAME)[caretOf(NAME).line - 1]).toBe("line 20");
    expect(place.current.line).toBe(23);
  });

  it("says where the caret is once the agent wrote above it", () => {
    const onCaret = vi.fn();
    const s = show({ text: "one\ntwo\n", onCaret });
    caretTo(NAME, 2, 2);
    s.set({ text: "zero\none\ntwo\n" });
    expect(onCaret).toHaveBeenLastCalledWith(3, 2);
  });

  it("draws its marks where React mounts it twice, as it does while the app is developed", () => {
    render(
      <StrictMode>
        <CodeText {...base({ text: "one\ntwo\n", matches: [{ start: 0, end: 3 }], changes: { added: new Set([1]), removedBefore: new Set() }, bars: true })} />
      </StrictMode>,
    );
    expect(marked(NAME, "code-match")).toHaveLength(1);
    expect(marked(NAME, "code-changed")).toHaveLength(1);
  });

  it("takes a new code font at once", async () => {
    show({ text: "one\n" });
    document.documentElement.style.setProperty("--font-mono", "Courier");
    await vi.waitFor(() => expect(codeEditor(NAME).getRawOptions().fontFamily).toBe("Courier"));
    document.documentElement.style.removeProperty("--font-mono");
  });

  it("shows a lone carriage return in its line, where a file is read", () => {
    show({ text: "a\rb\nc", onChange: undefined });
    expect(codeLines(NAME)).toEqual(["a␍b", "c"]);
  });

  it("makes no editor for a file that is gone before Monaco has loaded", async () => {
    const monaco = await loadMonaco();
    const before = monaco.editor.getEditors().length;
    show({ text: "one\n" }).unmount();
    expect(monaco.editor.getEditors()).toHaveLength(before);
  });

  it("has the editor's colors on its menu, which Monaco draws beside the code, not in it", () => {
    show({ text: "one\n" });
    focusCode(NAME);
    act(() => codeEditor(NAME).trigger("test", "editor.action.showContextMenu", null));
    const menu = document.querySelector(".shadow-root-host")!;
    expect(menu.shadowRoot!.querySelector(".monaco-menu")).not.toBeNull();
    // Where Monaco's theme says its colors: a menu in none of these is clear.
    expect(menu.closest(".monaco-editor, .monaco-diff-editor, .monaco-component")).not.toBeNull();
  });
});
