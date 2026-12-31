import { StrictMode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Coloring, type ColorLine } from "@/lib/coloring";
import { prepare, tokensNow, useHighlighted, type ColoredLines } from "@/lib/highlight";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

// A grammar where "/*" opens a comment that its end closes; `seen` is every line it was asked for.
function grammar() {
  const seen: string[] = [];
  const at = (open: boolean) => ({ themes: ["t"], getInternalStack: () => ({ open, equals: (o: { open: boolean }) => o.open === open }) });
  const color = ((line: string, before: ReturnType<typeof at> | undefined) => {
    seen.push(line);
    let open = !!before?.getInternalStack().open;
    const kind = open || line.includes("/*") ? "comment" : "code";
    if (line.includes("/*")) open = true;
    if (line.includes("*/")) open = false;
    return { tokens: [{ content: line, offset: 0, color: kind }], after: at(open) };
  }) as unknown as ColorLine;
  return { seen, color };
}
const kinds = (c: Coloring) => c.tokens.map((t) => t?.[0]?.color ?? null).join(" ");
const whole = (c: Coloring) => {
  while (!c.finished) c.work(1000);
  return c;
};

describe("a text's colors, line by line", () => {
  it("colors only the line typed in, and goes over the rest without coloring it", () => {
    const g = grammar();
    const c = whole(new Coloring("a\nb\nc\nd", g.color));
    expect(g.seen).toEqual(["a", "b", "c", "d"]);
    g.seen.length = 0;
    c.update("a\nbx\nc\nd");
    whole(c);
    expect(g.seen).toEqual(["bx"]);
    expect(c.tokens.map((t) => t![0]!.content)).toEqual(["a", "bx", "c", "d"]);
  });

  it("colors on for as long as a change bears on the lines after it, and no further", () => {
    const g = grammar();
    const c = whole(new Coloring("a\nb\nc\nd */\ne\nf", g.color));
    g.seen.length = 0;
    c.update("a /*\nb\nc\nd */\ne\nf");
    whole(c);
    expect(kinds(c)).toBe("comment comment comment comment code code");
    expect(g.seen).toEqual(["a /*", "b", "c", "d */"]);
  });

  it("is right after edits that come before the last one was gone over", () => {
    const g = grammar();
    const lines = Array.from({ length: 100 }, (_, i) => `l${i}`);
    const c = whole(new Coloring(lines.join("\n"), g.color));
    const type = (i: number, text: string) => {
      lines[i] = text;
      c.update(lines.join("\n"));
      // Stops partway, with the lines after it still as they were.
      c.work(-1);
    };
    type(40, "l40 /*");
    type(10, "l10 x");
    type(5, "l5 /*");
    type(5, "l5");
    whole(c);
    expect(kinds(c)).toBe(kinds(whole(new Coloring(lines.join("\n"), grammar().color))));
  });

  it("keeps the colors of lines that lines put in or taken out only moved", () => {
    const g = grammar();
    const c = whole(new Coloring("a\nb\nc", g.color));
    g.seen.length = 0;
    c.update("a\nnew\nb\nc");
    whole(c);
    c.update("a\nc");
    whole(c);
    expect(g.seen).toEqual(["new"]);
    expect(c.tokens.map((t) => t![0]!.content)).toEqual(["a", "c"]);
  });

  it("gives what it has so far when its time is up, and the same array while nothing changes", () => {
    const g = grammar();
    const c = new Coloring(Array.from({ length: 50 }, (_, i) => `l${i}`).join("\n"), g.color);
    c.work(-1);
    expect(c.finished).toBe(false);
    const so = c.tokens;
    expect(so[0]).toBeTruthy();
    expect(so[49]).toBeUndefined();
    expect(c.tokens).toBe(so);
    expect(whole(c).tokens).not.toBe(so);
  });

  it("goes its own way as a copy", () => {
    const g = grammar();
    const c = whole(new Coloring("a\nb", g.color));
    const other = c.copy();
    other.update("a\nz");
    whole(other);
    expect(c.tokens[1]![0]!.content).toBe("b");
  });
});

describe("a file's colors on screen", () => {
  const code = Array.from({ length: 300 }, (_, i) => (i % 50 === 7 ? "/* a comment\n   over lines */" : `export const v${i} = \`n \${${i}}\`;`)).join("\n");
  const looks = (lines: ColoredLines | null) => lines?.map((l) => l?.map((t) => [t.content, t.htmlStyle]));

  it.each(["zwiim", "github"] as const)("are those of the file colored whole, in the %s theme, through edits", async (theme) => {
    window.localStorage.setItem("zwiim.desktop.code_theme", JSON.stringify(theme));
    await prepare("ts", theme);
    const { result, rerender } = renderHook(({ texts }) => useHighlighted(texts, "ts"), { initialProps: { texts: [code] } });
    for (const text of [code, code.replace("v3 ", "v3 /* "), code.replace("v3 ", "w3 "), `// first\n${code}`]) {
      rerender({ texts: [text] });
      const wanted = looks(tokensNow(text, "ts", theme));
      // The colors come a little at a time, which a busy machine draws out.
      await waitFor(() => expect(looks(result.current[0]!)).toEqual(wanted), { timeout: 10_000 });
    }
  }, 45_000);

  it("come at once when the file shows again in another view", async () => {
    await prepare("ts", "zwiim");
    const texts = [`${code}\n// again`];
    const first = renderHook(() => useHighlighted(texts, "ts"));
    await waitFor(() => expect(first.result.current[0]!.every(Boolean)).toBe(true));
    first.unmount();
    // No time passes for it to color in.
    vi.spyOn(performance, "now").mockReturnValue(Infinity);
    const again = renderHook(() => useHighlighted([...texts], "ts"));
    expect(again.result.current[0]!.every(Boolean)).toBe(true);
    vi.restoreAllMocks();
  });

  /** Time that is always up: each look at it colors one line. */
  const noTime = () => vi.spyOn(performance, "now").mockImplementation(((t = 0) => () => (t += 1_000))());
  const soon = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));

  it("stop coming once it is gone", async () => {
    await prepare("ts", "zwiim");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    noTime();
    const texts = [`${code}\n// gone`];
    const { result, unmount } = renderHook(() => useHighlighted(texts, "ts"));
    expect(result.current[0]!.every(Boolean)).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("are left at rest when its language goes before they have all come", async () => {
    await prepare("ts", "zwiim");
    noTime();
    let renders = 0;
    const texts = [`${code}\n// no language`];
    const { result, rerender } = renderHook(({ lang }: { lang: string | null }) => (renders++, useHighlighted(texts, lang)), { initialProps: { lang: "ts" as string | null } });
    rerender({ lang: null });
    renders = 0;
    await soon();
    expect(renders).toBe(0);
    expect(result.current).toEqual([null]);
    vi.restoreAllMocks();
  });

  it("all come where React renders twice", async () => {
    await prepare("ts", "zwiim");
    // The first look colors one line, the second all of them.
    let looks = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (looks++ < 2 ? looks * 1_000 : 5));
    const texts = ["const a = 1;\nconst b = 2;\nconst c = 3;"];
    const { result } = renderHook(() => useHighlighted(texts, "ts"), { wrapper: StrictMode });
    await soon();
    expect(result.current[0]!.every(Boolean)).toBe(true);
    vi.restoreAllMocks();
  });

  it("are right after another language made the grammar anew", async () => {
    await prepare("markdown", "zwiim");
    const text = '# One\n\n<div class="a">\n<b>two</b>\n</div>\n\n```python\ndef f(): pass\n```\n\n<p>\nthree\n</p>\n';
    const { result, rerender } = renderHook(({ texts }) => useHighlighted(texts, "markdown"), { initialProps: { texts: [text] } });
    await waitFor(() => expect(result.current[0]!.every(Boolean)).toBe(true));
    for (const lang of ["python", "yaml", "go"]) {
      await prepare(lang, "zwiim");
      const next = text.replace("two", lang);
      rerender({ texts: [next] });
      await waitFor(() => expect(looks(result.current[0]!)).toEqual(looks(tokensNow(next, "markdown", "zwiim"))));
    }
  });

  it("are the same for Windows line endings", async () => {
    await prepare("bash", "zwiim");
    const text = "# one \\\necho two \\\n  three # four\n";
    const { result } = renderHook(({ texts }) => useHighlighted(texts, "bash"), { initialProps: { texts: [text.replace(/\n/g, "\r\n")] } });
    await waitFor(() => expect(looks(result.current[0]!)).toEqual(looks(tokensNow(text, "bash", "zwiim"))));
  });
});
