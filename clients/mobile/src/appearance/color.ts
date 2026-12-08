// The needs-you highlight: the person picks one color and the app derives
// readable text, ink, fill and ring from it for each theme. Pure, so the
// math is tested without a phone.

import type { ThemeChoice } from "../platform/capabilities";
import { dark, fixed, HIGHLIGHT_PRESETS, INK_ON_DARK, INK_ON_LIGHT, light, type NeedColors, type Palette } from "../ui/tokens";

type Rgb = [number, number, number];
type Scheme = "dark" | "light";

export type NeedTokens = NeedColors;

/** Needs-you text aims for body-text contrast on the theme's surface. */
const TEXT_CONTRAST = 4.5;
/** How far needs-you text steps toward white or black per try. */
const TEXT_STEP = 0.04;
const SOFT_ALPHA = 0.1;
const LINE_ALPHA = { dark: 0.4, light: 0.45 } as const;
/** The share of the highlight in needs-you text; the rest is white (dark) or black (light). */
const TEXT_SHARE = { dark: 0.72, light: 0.62 } as const;
const MIX_WITH = { dark: fixed.white, light: fixed.black } as const;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isNaN(n) ? lo : n));
const hex2 = (n: number) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, "0");

/** `#rrggbb` in lowercase, or null. A leading `#` is optional. */
export function normalizeHex(input: string): string | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(input.trim());
  return m ? `#${m[1]!.toLowerCase()}` : null;
}

function rgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

const toHex = ([r, g, b]: Rgb) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => toLinear(c / 255));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio of two colors. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Text on a highlight: black or white, whichever contrasts more. */
export function inkOn(hex: string): typeof INK_ON_LIGHT | typeof INK_ON_DARK {
  return contrast(INK_ON_LIGHT, hex) >= contrast(INK_ON_DARK, hex) ? INK_ON_LIGHT : INK_ON_DARK;
}

/** `#rrggbbaa`. */
export function withAlpha(hex: string, alpha: number): string {
  return `${hex}${hex2(clamp(alpha, 0, 1) * 255)}`;
}

// OKLab (Björn Ottosson), so a mix moves in steps the eye reads as even.
function toOklab(hex: string): Rgb {
  const [r, g, b] = rgb(hex).map((c) => toLinear(c / 255)) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, A, B]: Rgb): string {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const lin: Rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return toHex(lin.map((c) => fromLinear(clamp(c, 0, 1)) * 255) as Rgb);
}

/** `a` and `b` mixed in OKLab; `t` is the share of `a`. */
export function mixOklab(a: string, b: string, t: number): string {
  const [x, y] = [toOklab(a), toOklab(b)];
  const k = clamp(t, 0, 1);
  return fromOklab(x.map((v, i) => v * k + y[i]! * (1 - k)) as Rgb);
}

/** The needs-you colors for one theme, from the person's highlight. */
export function needTokens(highlight: string, scheme: Scheme): NeedTokens {
  const surface = (scheme === "dark" ? dark : light).surface;
  let share: number = TEXT_SHARE[scheme];
  let needText = mixOklab(highlight, MIX_WITH[scheme], share);
  // A very dark or very pale pick: step toward white or black until it reads.
  while (contrast(needText, surface) < TEXT_CONTRAST && share > 0) {
    share = Math.max(0, share - TEXT_STEP);
    needText = mixOklab(highlight, MIX_WITH[scheme], share);
  }
  return {
    need: highlight,
    needText,
    needInk: inkOn(highlight),
    needSoft: withAlpha(highlight, SOFT_ALPHA),
    needLine: withAlpha(highlight, LINE_ALPHA[scheme]),
  };
}

/** Hue 0–360, saturation and value 0–1; out-of-range input is clamped. */
export function hsvToHex(h: number, s: number, v: number): string {
  const [hh, ss, vv] = [clamp(h, 0, 360), clamp(s, 0, 1), clamp(v, 0, 1)];
  const f = (n: number) => {
    const k = (n + hh / 60) % 6;
    return (vv - vv * ss * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return toHex([f(5), f(3), f(1)]);
}

export function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const [r, g, b] = rgb(hex).map((c) => c / 255) as Rgb;
  const v = Math.max(r, g, b);
  const d = v - Math.min(r, g, b);
  const h = d === 0 ? 0 : v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: v ? d / v : 0, v };
}

/**
 * The Appearance section's swatches: the presets with the current one
 * selected, or the person's own color first as "Yours" with the last preset
 * dropped, so the row keeps its length.
 */
export function swatchRow(current: string): { name: string; hex: string; selected: boolean }[] {
  const presets = HIGHLIGHT_PRESETS.map((p) => ({ ...p, selected: p.hex === current }));
  if (presets.some((p) => p.selected)) return presets;
  return [{ name: "Yours", hex: current, selected: true }, ...presets.slice(0, -1)];
}

/** The theme drawn: the choice, or the phone's setting under System (dark when it has none). */
export function resolveScheme(choice: ThemeChoice, os: string | null | undefined): Scheme {
  if (choice !== "system") return choice;
  return os === "light" ? "light" : "dark";
}

/** What native UI (keyboards, carets, alerts) is pinned to: the choice, or the phone's own under System. */
export function nativeScheme(choice: ThemeChoice): "light" | "dark" | "unspecified" {
  return choice === "system" ? "unspecified" : choice;
}

/** A theme's palette with the highlight's needs-you colors. */
export function paletteFor(scheme: Scheme, highlight: string): Palette {
  return { ...(scheme === "dark" ? dark : light), ...needTokens(highlight, scheme) };
}
