import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "@/components/Markdown";

afterEach(cleanup);

const CODE = "```\nconst long = 1;\n```";

/** jsdom lays nothing out: give the block's scroller a width, a scroll position and a scrollable width. */
function scroller(el: HTMLElement, scrollWidth: number, scrollLeft: number) {
  Object.defineProperty(el, "clientWidth", { configurable: true, value: 200 });
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "scrollLeft", { configurable: true, writable: true, value: scrollLeft });
  fireEvent.scroll(el);
}

describe("code blocks", () => {
  it("fade at the right edge only while more lies that way", () => {
    render(<Markdown text={CODE} />);
    const pre = document.querySelector("pre")!;
    expect(pre.hasAttribute("data-fade")).toBe(false);
    scroller(pre, 600, 0);
    expect(pre.hasAttribute("data-fade")).toBe(true);
    scroller(pre, 600, 400);
    expect(pre.hasAttribute("data-fade")).toBe(false);
    scroller(pre, 150, 0);
    expect(pre.hasAttribute("data-fade")).toBe(false);
  });

  it("wrap lines on a labeled toggle, and lose the fade while wrapped", () => {
    render(<Markdown text={CODE} />);
    const pre = document.querySelector("pre")!;
    scroller(pre, 600, 0);
    const wrap = screen.getByRole("button", { name: "Wrap lines" });
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
    expect(pre.className).toContain("overflow-x-auto");
    fireEvent.click(wrap);
    expect(wrap.getAttribute("aria-pressed")).toBe("true");
    expect(pre.className).toContain("whitespace-pre-wrap");
    expect(pre.className).not.toContain("overflow-x-auto");
    expect(pre.hasAttribute("data-fade")).toBe(false);
    fireEvent.click(wrap);
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
  });

  it("still copies the raw text", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<Markdown text={CODE} />);
    fireEvent.click(screen.getByRole("button", { name: "Wrap lines" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy code" })));
    expect(writeText).toHaveBeenCalledWith("const long = 1;\n");
    vi.unstubAllGlobals();
  });
});
