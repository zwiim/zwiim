// The Editor's colors made from a theme: whatever the theme, what is read as words can be read.
import { describe, expect, it } from "vitest";
import { EDITOR_THEMES } from "@/lib/editor-themes";
import { colorsFrom } from "@/panels/editor/code/theme-colors";

/** The app's own, in a light and a dark window (styles.css). */
const APP = {
  light: { done: "#1b7a50", destructive: "#c8343a", brand: "#1a68b3" },
  dark: { done: "#4cc38a", destructive: "#ff6467", brand: "#6cb4f0" },
};
const WORDS = ["--foreground", "--muted-foreground", "--done", "--destructive", "--brand"];

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const channels = (hex: string) => [1, 3, 5, 7].map((i) => (hex.length > i ? Number.parseInt(hex.slice(i, i + 2), 16) : 255));
/** A color as it shows on `under`. */
function over(color: string, under: string): string {
  const [c, page] = [channels(color), channels(under)];
  return `#${[0, 1, 2].map((i) => Math.round(page[i]! + ((c[i]! - page[i]!) * c[3]!) / 255).toString(16).padStart(2, "0")).join("")}`;
}
const colors = async (id: string) => {
  const t = EDITOR_THEMES.find((x) => x.id === id)!;
  const { default: theme } = await t.load();
  const page = theme.colors!["editor.background"]!;
  return colorsFrom({ bg: page, fg: theme.colors!["editor.foreground"] ?? theme.fg ?? (t.dark ? "#d4d4d4" : "#333333"), colors: theme.colors }, t.dark, APP[t.dark ? "dark" : "light"]);
};

describe("a theme's colors", () => {
  it.each(EDITOR_THEMES.map((t) => [t.label, t.id]))("%s: words are at least 4.5:1 on all they stand on", async (_, id) => {
    const { vars } = await colors(id);
    const below: string[] = [];
    const check = (word: string, on: string) => ratio(vars[word]!, over(vars[on]!, vars["--background"]!)) < 4.5 && below.push(`${word} ${vars[word]} on ${on} ${vars[on]}`);
    for (const word of WORDS) for (const on of ["--background", "--card", "--popover"]) check(word, on);
    for (const [word, on] of [["--foreground", "--add-bg"], ["--foreground", "--del-bg"], ["--done", "--add-bg"], ["--destructive", "--del-bg"]] as const) check(word, on);
    expect(below).toEqual([]);
  });

  it.each(EDITOR_THEMES.map((t) => [t.label, t.id]))("%s: a line's number can be made out, the caret's too", async (_, id) => {
    const { vars, parts } = await colors(id);
    const page = vars["--background"]!;
    for (const number of [parts["editorLineNumber.foreground"] ?? vars["--muted-foreground"]!, parts["editorLineNumber.activeForeground"] ?? vars["--foreground"]!])
      for (const on of ["--background", "--add-bg", "--del-bg"]) expect(ratio(number, over(vars[on]!, page))).toBeGreaterThanOrEqual(3);
  });

  it.each(EDITOR_THEMES.map((t) => [t.label, t.id]))("%s: what is selected can be read, and seen through the tint of a changed line", async (_, id) => {
    const { vars } = await colors(id);
    expect(ratio(vars["--foreground"]!, over(vars["--selection"]!, vars["--background"]!))).toBeGreaterThanOrEqual(3);
    // Monaco draws a line's tint over the selection.
    for (const tint of ["--add-bg", "--del-bg"]) expect(channels(vars[tint]!)[3]).toBeLessThan(64);
  });

  it("are the theme's own where it has them", async () => {
    const { vars, parts } = await colors("dracula");
    expect(vars["--background"]).toBe("#282a36");
    expect(vars["--foreground"]).toBe("#f8f8f2");
    expect(parts["editorCursor.foreground"] ?? vars["--foreground"]).toBe("#f8f8f2");
    expect(vars["--selection"]?.toLowerCase()).toBe("#44475a");
  });
});

it("lists no theme the app may not carry", () => {
  expect(EDITOR_THEMES.map((t) => t.id)).not.toContain("aurora-x");
  expect(new Set(EDITOR_THEMES.map((t) => t.id)).size).toBe(EDITOR_THEMES.length);
});
