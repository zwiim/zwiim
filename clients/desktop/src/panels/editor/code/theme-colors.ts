// The app's own color names, filled from a theme: set on the code, they make all that is drawn in it (Monaco, the rows over
// changes, the box under selected lines) of that theme. What is read as words is moved until it can be read on it.

import type { ThemeRegistrationResolved } from "shiki/core";

type Rgb = readonly [number, number, number];
/** WCAG AA for text. */
const READABLE = 4.5;
/** How much of its color a changed line has. It is see-through: Monaco draws it over what is selected. */
const TINT = 0.14;
/** What a line's number is read at, at least: many themes all but hide them, and a review goes by them. */
const SEEN = 3;
/** How much of the accent stands for a selection, where a theme's own would hide the words (it means to recolor them). */
const SELECTED = 0.28;

function parse(hex: string): [...Rgb, number] {
  const h = hex.slice(1);
  const full = h.length < 6 ? [...h].map((c) => c + c).join("") : h;
  const at = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
  return [at(0), at(2), at(4), full.length > 6 ? at(6) / 255 : 1];
}
const hex = (c: Rgb) => `#${c.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
/** `a` with `part` of `b` in it, as it can be written: what is measured is what is drawn. */
const mixed = (a: Rgb, b: Rgb, part: number): Rgb => [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * part)) as unknown as Rgb;
/** `color` as it shows on `under`. */
function over(color: string, under: Rgb): Rgb {
  const [r, g, b, a] = parse(color);
  return mixed(under, [r, g, b], a);
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((n) => (n / 255 <= 0.03928 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4)) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** `color`, or the nearest to it on the way to white (or black) that can be read on every one of `on`. */
function readable(color: Rgb, dark: boolean, on: readonly Rgb[], least = READABLE): Rgb {
  const end: Rgb = dark ? [255, 255, 255] : [0, 0, 0];
  let c = color;
  for (let part = 0; part <= 1 && on.some((bg) => contrast(c, bg) < least); part += 0.05) c = mixed(color, end, part);
  return c;
}

/** The app's colors that mean something, which stay what they are in every theme but for being readable. */
export interface Meanings {
  done: string;
  destructive: string;
  brand: string;
}

export interface ThemeColors {
  /** The app's variables. */
  vars: Record<string, string>;
  /** Parts of Monaco the app has no variable for. */
  parts: Record<string, string>;
}

export function colorsFrom(theme: Pick<ThemeRegistrationResolved, "bg" | "fg" | "colors">, dark: boolean, app: Meanings): ThemeColors {
  const said = (...names: string[]) => names.map((n) => theme.colors?.[n]).find((c) => c && /^#[\da-f]{3,8}$/i.test(c));
  const page = over(said("editor.background") ?? theme.bg, dark ? [0, 0, 0] : [255, 255, 255]);
  const ink = over(said("editor.foreground") ?? theme.fg, page);
  const step = (part: number) => mixed(page, ink, part);
  const [card, popover] = [step(0.05), step(0.08)];
  const see = (c: Rgb, alpha: number) => hex(c) + Math.round(alpha * 255).toString(16).padStart(2, "0");
  const [added, removed] = [over(app.done, page), over(app.destructive, page)];
  const [add, del] = [over(see(added, TINT), page), over(see(removed, TINT), page)];
  // A button's own shade comes over what it stands on.
  const on = [page, card, popover, mixed(popover, ink, 0.09)];
  const words = (c: Rgb, also: readonly Rgb[] = []) => hex(readable(c, dark, [...on, ...also]));
  const ink2 = words(ink, [add, del]);
  const selection = said("editor.selectionBackground");
  const selected = selection && contrast(ink, over(selection, page)) >= SEEN ? selection : see(over(app.brand, page), SELECTED);
  const vars = {
    "--background": hex(page),
    "--foreground": ink2,
    "--card": hex(card),
    "--card-foreground": ink2,
    "--popover": hex(popover),
    "--popover-foreground": ink2,
    "--muted": see(ink, 0.05),
    "--muted-foreground": words(mixed(ink, page, 0.3)),
    "--faint": hex(step(0.5)),
    "--accent": see(ink, 0.09),
    "--accent-foreground": ink2,
    "--border": see(ink, 0.14),
    "--input": see(ink, 0.2),
    "--selection": selected,
    "--brand": words(over(app.brand, page)),
    "--done": words(over(app.done, page), [add]),
    "--destructive": words(over(app.destructive, page), [del]),
    "--add-bg": see(added, TINT),
    "--del-bg": see(removed, TINT),
  };
  const number = (name: string) => {
    const c = said(name);
    return c && hex(readable(over(c, page), dark, [page, add, del], SEEN));
  };
  const brackets = [1, 2, 3].map((n) => said(`editorBracketHighlight.foreground${n}`));
  const parts: Record<string, string | undefined> = {
    "editorCursor.foreground": said("editorCursor.foreground"),
    "editorLineNumber.foreground": number("editorLineNumber.foreground"),
    "editorLineNumber.activeForeground": number("editorLineNumber.activeForeground"),
    "editor.lineHighlightBackground": said("editor.lineHighlightBackground"),
    // With none of its own, VS Code's.
    ...Object.fromEntries((dark ? ["#ffd700", "#da70d6", "#179fff"] : ["#0431fa", "#319331", "#7b3814"]).map((c, i) => [`editorBracketHighlight.foreground${i + 1}`, brackets.every(Boolean) ? brackets[i] : c])),
  };
  return { vars, parts: Object.fromEntries(Object.entries(parts).filter((e): e is [string, string] => !!e[1])) };
}
