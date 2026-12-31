import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThemedToken } from "@/lib/highlight";
import { FileText, lineColorer, textChange, useSettled } from "@/panels/FilesPanel";

afterEach(cleanup);

describe("typing in a file", () => {
  it("finds the one span two texts differ in", () => {
    expect(textChange("hello world", "hello brave world")).toEqual({ start: 6, end: 6, text: "brave " });
    expect(textChange("abc", "aXc")).toEqual({ start: 1, end: 2, text: "X" });
    expect(textChange("aaa", "aa")).toEqual({ start: 2, end: 3, text: "" });
    expect(textChange("same", "same")).toBeNull();
  });

  it("keeps the caret where it was when the text changes from outside", () => {
    const onChange = () => {};
    const { rerender } = render(<FileText text={"one\ntwo\n"} onChange={onChange} />);
    const area = screen.getByRole("textbox", { name: "File text" }) as HTMLTextAreaElement;
    // Caret inside "two"; a replace adds a line above it.
    area.setSelectionRange(5, 5);
    rerender(<FileText text={"zero\none\ntwo\n"} onChange={onChange} />);
    expect(area.value).toBe("zero\none\ntwo\n");
    expect([area.selectionStart, area.selectionEnd]).toEqual([10, 10]);
    // A change after the caret leaves it alone.
    rerender(<FileText text={"zero\none\ntwo\nthree\n"} onChange={onChange} />);
    expect([area.selectionStart, area.selectionEnd]).toEqual([10, 10]);
  });
});

describe("coloring while typing", () => {
  afterEach(() => vi.useRealTimers());

  it("recolors once typing settles, not on every keystroke", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ v }) => useSettled(v, 300), { initialProps: { v: "a" } });
    expect(result.current).toBe("a");
    rerender({ v: "ab" });
    act(() => vi.advanceTimersByTime(200));
    rerender({ v: "abc" });
    act(() => vi.advanceTimersByTime(200));
    expect(result.current).toBe("a");
    act(() => vi.advanceTimersByTime(100));
    expect(result.current).toBe("abc");
  });

  it("keeps a moved line's colors until the file is colored again", () => {
    const tok = (content: string): ThemedToken[] => [{ content, offset: 0 }];
    const colors = lineColorer([tok("const a = 1;"), tok("let b;")]);
    expect(colors(0, "const a = 1;")).toEqual(tok("const a = 1;"));
    // A line typed above pushed both down a line.
    expect(colors(2, "let b;")).toEqual(tok("let b;"));
    // A line changed by typing draws plain.
    expect(colors(1, "let bc;")).toBeNull();
    expect(lineColorer(null)(0, "x")).toBeNull();
  });
});

describe("a long file", () => {
  const n = 5_000;
  const text = Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const rows = () => [...screen.getByTestId("file-content").querySelectorAll<HTMLElement>("[data-line]")];
  const drawn = () => [rows()[0]!.textContent, rows().at(-1)!.textContent];
  /** The column of the text, beside the numbers. */
  const column = () => rows()[0]!.parentElement!;
  /** What the column takes in lines: a row each, or as tall as the lines a far part stands for. */
  const tall = () => [...column().children].reduce((h, el) => h + (el.hasAttribute("data-line") ? 1 : parseInt((el as HTMLElement).style.height) / 20), 0);

  it("draws rows for the lines near the screen, and the others as text of their height", () => {
    render(<FileText text={text} />);
    expect(drawn()).toEqual(["line 1", "line 300"]);
    expect(tall()).toBe(n);
    expect([...column().children].map((el) => el.textContent).join("\n").split(/\n|(?<=\d)(?=line)/).length).toBe(n);
  });

  it("draws the rows it is scrolled to", () => {
    render(<FileText text={text} />);
    const box = screen.getByTestId("file-content");
    box.scrollTop = 3_000 * 20;
    act(() => void box.dispatchEvent(new Event("scroll", { bubbles: true })));
    expect(drawn()).toEqual(["line 2801", "line 3300"]);
    expect(tall()).toBe(n);
  });

  const scrollTo = (line: number) => {
    const box = screen.getByTestId("file-content");
    box.scrollTop = line * 20;
    act(() => void box.dispatchEvent(new Event("scroll", { bubbles: true })));
  };
  const select = (from: Node, to: Node) => getSelection()!.setBaseAndExtent(from, 0, to, to.textContent!.length);

  it("keeps what is selected as it scrolls away, and lets the rows go once nothing is", () => {
    render(<FileText text={text} />);
    select(rows()[9]!.firstChild!, rows()[19]!.firstChild!);
    const chosen = String(getSelection());
    expect(chosen).toContain("line 20");
    for (let to = 100; to <= 4_000; to += 100) scrollTo(to);
    expect(String(getSelection())).toBe(chosen);
    expect(drawn()).toEqual(["line 1", "line 4300"]);
    getSelection()!.removeAllRanges();
    scrollTo(4_200);
    expect(drawn()).toEqual(["line 4001", "line 4500"]);
  });

  it("leaves alone a selection that ends among the far lines", () => {
    render(<FileText text={text} />);
    select(rows()[0]!.firstChild!, column().lastElementChild!.firstChild!);
    const chosen = String(getSelection()).length;
    scrollTo(2_000);
    expect(String(getSelection()).length).toBe(chosen);
  });

  it("keeps the place of a click for a ⇧-click further on, but not the whole file for it", () => {
    render(<FileText text={text} />);
    getSelection()!.collapse(rows()[4]!.firstChild!, 2);
    scrollTo(900);
    expect(getSelection()!.anchorNode!.textContent).toBe("line 5");
    scrollTo(4_000);
    expect(rows().length).toBe(500);
    getSelection()!.removeAllRanges();
  });

  it("stays at the start when the line asked for is past the end", () => {
    render(<FileText text={text} goTo={{ line: n + 9, n: 1 }} />);
    expect(drawn()).toEqual(["line 1", "line 300"]);
  });

  it("goes to a line, and to a match, that had no row", () => {
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this.textContent!);
    };
    const { rerender } = render(<FileText text={text} />);
    rerender(<FileText text={text} goTo={{ line: 4_000, n: 1 }} />);
    expect(shown).toEqual(["line 4000"]);
    const start = text.indexOf("line 1500");
    rerender(<FileText text={text} goTo={{ line: 4_000, n: 1 }} matches={[{ start, end: start + 4 }]} current={0} />);
    expect(shown).toEqual(["line 4000", "line"]);
    expect(rows().some((r) => r.textContent === "line 1500")).toBe(true);
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });
});
