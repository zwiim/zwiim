import type { ITheme } from "@xterm/xterm";

/** Used where nothing can be read (no stylesheet): the dark terminal. */
const FALLBACK = {
  background: "#0f1113",
  foreground: "#dfe1e3",
  match: "#6b5420",
  matchActive: "#a07a2c",
};

/** The terminal's colours as its box draws them (styles.css `--terminal-*`), for xterm's canvas. */
export function terminalTheme(el: Element): ITheme & { match: string; matchActive: string } {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(`--terminal${name}`).trim();
  const background = v("") || FALLBACK.background;
  const foreground = v("-foreground") || FALLBACK.foreground;
  const color = (name: string) => v(`-${name}`) || undefined;
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: color("selection"),
    black: color("black"),
    red: color("red"),
    green: color("green"),
    yellow: color("yellow"),
    blue: color("blue"),
    magenta: color("magenta"),
    cyan: color("cyan"),
    white: color("white"),
    brightBlack: color("dim"),
    brightRed: color("red"),
    brightGreen: color("green"),
    brightYellow: color("yellow"),
    brightBlue: color("blue"),
    brightMagenta: color("magenta"),
    brightCyan: color("cyan"),
    brightWhite: foreground,
    match: v("-match") || FALLBACK.match,
    matchActive: v("-match-active") || FALLBACK.matchActive,
  };
}

/** Calls `run` whenever the window's theme, palette or colour set changes. */
export function onThemeChange(run: () => void): () => void {
  const observer = new MutationObserver(run);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-palette", "data-color-vision"],
  });
  return () => observer.disconnect();
}
