import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { undo } from "@codemirror/commands";
import { createRef, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepare } from "@/lib/highlight";
import { platform } from "@/lib/platform";
import { SHORTCUTS } from "@/lib/shortcuts";
import { CodeText } from "@/panels/editor/code/CodeText";
import { indentOf } from "@/panels/editor/code/text";
import type { Place } from "@/panels/files/place";
import { caretOf, caretTo, codeLines, codeText, codeView, typeCode } from "./code";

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
const undoes = () => act(() => void undo(codeView(NAME)));
const key = (init: KeyboardEventInit) => {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => void codeView(NAME).contentDOM.dispatchEvent(e));
  return e;
};

describe("typing in the code surface", () => {
  it("keeps the person's undo across what the agent writes", () => {
    const onChange = vi.fn();
    const s = show({ text: "one\ntwo\n", onChange });
    typeCode(NAME, "!", 3);
    expect(onChange).toHaveBeenLastCalledWith("one!\ntwo\n");
    s.set({ text: "zero\none!\ntwo\n" });
    expect(caretOf(NAME)).toEqual({ line: 2, column: 5 });
    undoes();
    expect(onChange).toHaveBeenLastCalledWith("zero\none\ntwo\n");
    const calls = onChange.mock.calls.length;
    undoes();
    expect(onChange).toHaveBeenCalledTimes(calls);
    expect(codeText(NAME)).toBe("zero\none\ntwo\n");
  });

  it("undoes a deletion where it was when the agent wrote above and below it", () => {
    const onChange = vi.fn();
    const s = show({ text: "one\ntwo\nkeep this word here\ntwo\nend\n", onChange });
    act(() => codeView(NAME).dispatch({ changes: { from: 13, to: 18 }, userEvent: "delete" }));
    caretTo(NAME, 3, 6);
    s.set({ text: "ONE\nnew\ntwo\nkeep word here\ntwo\nEND\n" });
    expect(caretOf(NAME)).toEqual({ line: 4, column: 6 });
    undoes();
    expect(codeText(NAME)).toBe("ONE\nnew\ntwo\nkeep this word here\ntwo\nEND\n");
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
    act(() => void fireEvent.paste(codeView(NAME).contentDOM, { clipboardData: { getData: () => "x\r\ny\r\n", types: ["text/plain"] } }));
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
    const marks = [...screen.getByTestId("file-content").querySelectorAll("[data-match]")];
    expect(marks.map((m) => m.textContent)).toEqual(["cd"]);
    caretTo(NAME, 2, 2);
    expect(onCaret).toHaveBeenLastCalledWith(2, 2);
  });

  it("keeps a lone carriage return in its line", () => {
    show({ text: "a\rb\nc", onChange: undefined });
    expect(codeLines(NAME)).toEqual(["a\rb", "c"]);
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
    for (const s of SHORTCUTS.filter((x) => x.scope === "app")) {
      const parts = s.combo.split("+");
      const last = parts.pop()!;
      const has = (m: string) => parts.includes(m);
      const e = key({
        key: last.length === 1 ? last.toLowerCase() : last,
        metaKey: has("Mod") && mac,
        ctrlKey: has("Ctrl") || (has("Mod") && !mac),
        altKey: has("Alt"),
        shiftKey: has("Shift"),
      });
      expect([s.id, e.defaultPrevented]).toEqual([s.id, false]);
    }
  });

  it("types an indent with Tab, and lets Esc then Tab leave", () => {
    show({ text: "one\n" });
    expect(key({ key: "Tab", keyCode: 9 }).defaultPrevented).toBe(true);
    expect(codeText(NAME)).toBe("  one\n");
    key({ key: "Escape", keyCode: 27 });
    expect(key({ key: "Tab", keyCode: 9 }).defaultPrevented).toBe(false);
  });

  it("reads without typing when it has no onChange", () => {
    show({ text: "one\n", onChange: undefined });
    const content = codeView(NAME).contentDOM;
    expect(content.getAttribute("aria-readonly")).toBe("true");
    expect(content.getAttribute("contenteditable")).toBe("true");
    expect(content.hasAttribute("data-code-scroll")).toBe(true);
    expect(key({ key: "Tab", keyCode: 9 }).defaultPrevented).toBe(false);
    key({ key: "Enter", keyCode: 13 });
    key({ key: "Backspace", keyCode: 8 });
    fireEvent.paste(content, { clipboardData: { getData: () => "pasted", types: ["text/plain"] } });
    expect(codeText(NAME)).toBe("one\n");
  });

  it("goes to a line, and marks it until the caret moves", () => {
    const s = show({ text: "one\ntwo\nthree\n" });
    s.set({ goTo: { line: 3, n: 1 } });
    const here = () => screen.getByTestId("file-content").querySelector('[aria-current="true"]')?.textContent;
    expect(caretOf(NAME)).toEqual({ line: 3, column: 1 });
    expect(here()).toBe("three");
    caretTo(NAME, 1);
    expect(here()).toBeUndefined();
    s.set({ goTo: { line: 99, n: 2 } });
    expect(caretOf(NAME).line).toBe(4);
  });

  it("colours the lines on screen in the code theme, and keeps colours while typing", async () => {
    await prepare("ts", "zwiim");
    show({ text: "const a = 1;\nlet b;\n" });
    const line = () => screen.getByTestId("file-content").querySelector(".cm-line")!;
    expect(line().querySelectorAll(".tok").length).toBeGreaterThan(1);
    typeCode(NAME, "2", 11);
    expect(line().textContent).toBe("const a = 12;");
    expect(line().querySelectorAll(".tok").length).toBeGreaterThan(1);
  });

  it("marks changed lines beside their numbers, and glows lines that just changed", () => {
    show({
      text: "one\ntwo\nthree\n",
      changes: { added: new Set([1]), removedBefore: new Set([2]) },
      bars: true,
      flash: new Set([0]),
    });
    const frame = screen.getByTestId("file-content");
    expect([...frame.querySelectorAll("[data-changed]")].map((n) => n.textContent)).toEqual(["2"]);
    expect([...frame.querySelectorAll(".cm-line")].map((l) => l.className.includes("motion-safe:animate-line-flash"))).toEqual([true, false, false, false]);
  });
});
