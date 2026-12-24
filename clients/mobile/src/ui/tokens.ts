// The design tokens (DESIGN.md): both palettes, the type scale, spacing and
// radii. Pure values (no React), so tests import them; screens take colors
// through `useTheme()` (`./theme`); no hex values in screens.

import type { TextStyle } from "react-native";

export interface Palette {
  bg: string;
  surface: string;
  raised: string;
  code: string;
  fg: string;
  /** Rendered markdown body: agent replies, previews. */
  prose: string;
  mut: string;
  faint: string;
  line: string;
  /** A hairline that must read on `raised`: secondary buttons in sheets. */
  lineStrong: string;
  /** Ink: the primary action, send, the selected tab, selection, links, focus. */
  accent: string;
  /** Text on ink. */
  accentInk: string;
  /** The person's highlight: needs you, and only that (Host tab → Appearance). */
  need: string;
  /** Needs-you text: the highlight shaded to read on `surface`. */
  needText: string;
  needInk: string;
  /** A needs-you card's fill. */
  needSoft: string;
  /** A needs-you card's ring. */
  needLine: string;
  done: string;
  /** Text on `done`: the Merge button. */
  doneInk: string;
  err: string;
  /** The terminal's 16 ANSI colors, muted to sit on `code`. */
  ansi: readonly string[];
  /** File previews' syntax colors, muted to sit on `code`. */
  syntax: { keyword: string; string: string; number: string };
}

/** The colors that come from the highlight rather than the theme. */
export type NeedColors = Pick<Palette, "need" | "needText" | "needInk" | "needSoft" | "needLine">;
/** A theme's own colors; `paletteFor` adds the highlight's. */
export type BasePalette = Omit<Palette, keyof NeedColors>;

/** Warm graphite (DESIGN.md, Color, 2026-12-06). */
export const dark: BasePalette = {
  bg: "#0F0E0C",
  surface: "#191715",
  raised: "#252220",
  code: "#080706",
  fg: "#F2F0EC",
  prose: "#D3D1CD",
  mut: "#A4A19C",
  faint: "#6F6B67",
  line: "rgba(242,236,226,0.08)",
  lineStrong: "rgba(242,236,226,0.15)",
  accent: "#F2F0EC",
  accentInk: "#0F0E0C",
  done: "#6AC48C",
  doneInk: "#04150B",
  err: "#F0646F",
  ansi: [
    "#3A3A3E", "#FF6467", "#4CC38A", "#F5B544", "#7AA2F7", "#C597F0", "#5BC8D6", "#D6D6DA",
    "#75787C", "#FF8587", "#6FD8A3", "#F8C86B", "#9BB8FA", "#D5B0F5", "#7FD8E3", "#EDEFF0",
  ],
  syntax: { keyword: "#8EC5F3", string: "#9FD3B5", number: "#E3BFA0" },
};

/** Warm paper (DESIGN.md, Color, 2026-12-06). */
export const light: BasePalette = {
  bg: "#F5F3F0",
  surface: "#FEFDFB",
  raised: "#E9E6E1",
  code: "#F8F7F4",
  fg: "#191512",
  prose: "#36322F",
  mut: "#625D58",
  faint: "#908B86",
  line: "rgba(40,30,20,0.09)",
  lineStrong: "rgba(40,30,20,0.16)",
  accent: "#191512",
  accentInk: "#FEFDFB",
  done: "#187C49",
  doneInk: "#FFFFFF",
  err: "#C92F33",
  ansi: [
    "#101214", "#C8343A", "#1B7A50", "#B7791F", "#2F5FD0", "#8A3FC4", "#0F7F8C", "#5F6368",
    "#8C9094", "#E0524F", "#23A06A", "#C98A24", "#4574E0", "#9C55D4", "#1596A5", "#2B2B2E",
  ],
  syntax: { keyword: "#1A68B3", string: "#1F7A52", number: "#A1621B" },
};

/** Colors that stay the same in both themes: over the camera, on a filled control. */
export const fixed = { white: "#FFFFFF", black: "#000000" } as const;

/** Text on a highlight: whichever of these contrasts more with it. */
export const INK_ON_LIGHT = fixed.black;
export const INK_ON_DARK = fixed.white;

/** The needs-you highlight a new install starts with (Host tab → Appearance). */
export const DEFAULT_HIGHLIGHT = "#39b5ef";

/** The hue wheel's stops, red round to red: the custom swatch and the picker's hue bar. */
export const HUE_STOPS = ["#ff0000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff", "#ff0000"] as const;

/** The highlight swatches, in the order the Appearance section shows them. */
export const HIGHLIGHT_PRESETS: readonly { name: string; hex: string }[] = [
  { name: "Blue", hex: DEFAULT_HIGHLIGHT },
  { name: "Teal", hex: "#2ec4b6" },
  { name: "Lime", hex: "#a3d94f" },
  { name: "Violet", hex: "#9b87ff" },
  { name: "Rose", hex: "#ff5c8a" },
  { name: "Coral", hex: "#ff6b4a" },
  { name: "Orange", hex: "#ff7a1f" },
];

const CUBE = [0, 95, 135, 175, 215, 255];
const hex2 = (n: number) => n.toString(16).padStart(2, "0");

/**
 * A terminal color: one of the palette's 16, the xterm 256-color cube and
 * grays above them, or an RGB `#rrggbb` a program set itself.
 */
export function ansiColor(color: number | string, palette: Palette): string {
  if (typeof color === "string") return color;
  if (color < 16) return palette.ansi[color] ?? palette.fg;
  if (color < 232) {
    const i = color - 16;
    return `#${hex2(CUBE[Math.floor(i / 36)]!)}${hex2(CUBE[Math.floor(i / 6) % 6]!)}${hex2(CUBE[i % 6]!)}`;
  }
  const gray = 8 + (color - 232) * 10;
  return `#${hex2(gray)}${hex2(gray)}${hex2(gray)}`;
}

/**
 * Agent UI's series colors, in order: charts, avatars, sparklines. Taken
 * from the palette (no new hues), never the person's highlight, which means
 * needs you and nothing else.
 */
export function seriesColors(palette: Palette): readonly string[] {
  return [palette.accent, palette.done, palette.syntax.keyword, palette.syntax.number, palette.mut];
}

/** Font families, as loaded in `App.tsx`. */
export const fonts = {
  sans: "Geist_400Regular",
  sansMedium: "Geist_500Medium",
  sansSemi: "Geist_600SemiBold",
  mono: "GeistMono_400Regular",
  monoMedium: "GeistMono_500Medium",
} as const;

export const type = {
  display: { fontFamily: fonts.sansSemi, fontSize: 28, lineHeight: 34 },
  title: { fontFamily: fonts.sansSemi, fontSize: 20, lineHeight: 26 },
  headline: { fontFamily: fonts.sansSemi, fontSize: 17, lineHeight: 22 },
  body: { fontFamily: fonts.sans, fontSize: 15, lineHeight: 22 },
  callout: { fontFamily: fonts.sansMedium, fontSize: 13, lineHeight: 18 },
  caption: { fontFamily: fonts.sansSemi, fontSize: 11, lineHeight: 14, letterSpacing: 0.66, textTransform: "uppercase" },
  mono: { fontFamily: fonts.mono, fontSize: 12.5, lineHeight: 18 },
  monoSm: { fontFamily: fonts.mono, fontSize: 11.5, lineHeight: 16 },
  term: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 16 },
} satisfies Record<string, TextStyle>;

/** Mono text follows the OS font scale up to 1.3×. */
export const MONO_MAX_SCALE = 1.3;

export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const;
export const radius = { sm: 6, md: 10, lg: 14, xl: 16, sheet: 20, full: 999 } as const;

/** Durations (DESIGN.md, Motion): micro for a press, short for a row change, medium for a sheet. */
export const motion = { micro: 80, short: 180, medium: 280 } as const;

/**
 * The floating pill tab bar (DESIGN.md, Information Architecture): item size,
 * inner padding, gap, fill alpha over the blur (iOS; Android has no blur and
 * fills it solid), blur intensity, the selected tab's `fg` tint, and how far
 * the labels grow with the text size: past it "Workspaces" no longer fits its
 * item, and the icons carry the meaning (as in iOS's own tab bar).
 */
export const tabBar = {
  itemWidth: 84,
  itemHeight: 54,
  pad: 5,
  gap: 2,
  alpha: 0.78,
  blur: 40,
  selected: 0.1,
  labelMaxScale: 1.1,
} as const;

/** The dim behind sheets, the side button's tools and the session drawer. */
export const SCRIM = "rgba(0,0,0,0.45)";

/** The smallest tap target, in points: buttons, rows and fields are at least this tall, icon buttons this wide. */
export const TAP = 44;

/** A picker list's tallest share of the screen, so its sheet keeps the title and search on a small phone. */
export const SHEET_LIST_MAX = 0.6;

/** Room added above and below a text link in a header, so it is as easy to hit as a TAP-high row. */
export const HIT_SLOP_LINK = { top: 11, bottom: 11 } as const;

/** The start row at the top of the Sessions tab's lists: its round icon well and the well's accent tint. */
export const startRow = { well: 36, wellAlpha: 0.12 } as const;

/** A segmented switch (DESIGN.md, Screen 4): a `surface` track, the chosen segment `raised`. */
export const segmented = { height: 36, inset: 2 } as const;

/** The session's side button (DESIGN.md, Screen 5): a pill on the right edge, rounded on the left. */
export const sideButton = { width: TAP, radius: 18 } as const;

/** The session drawer: share of the screen's width and its left corners. */
export const drawer = { widthRatio: 0.92, radius: 30 } as const;

/** The shadow under surfaces that float over content (the tab bar, the review bar). */
export const FLOATING_SHADOW = {
  shadowColor: fixed.black,
  shadowOpacity: 0.28,
  shadowRadius: 15,
  shadowOffset: { width: 0, height: 9 },
  elevation: 8,
} as const;

/** A list row's height (DESIGN.md, rows ≥52pt). */
export const ROW_MIN_HEIGHT = 56;

/** A pressed control dims to this. */
export const PRESSED_OPACITY = 0.8;
/** A control that can't be used now (a button, a blocked Agent UI button) dims to this. */
export const DISABLED_OPACITY = 0.4;
/** A pressed button shrinks to this, as feedback under the thumb. */
export const PRESSED_SCALE = 0.98;

/** The phone layout's width on iPad (DESIGN.md, Layout). */
export const CONTENT_MAX_WIDTH = 560;
