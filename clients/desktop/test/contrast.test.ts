import { describe, expect, it } from "vitest";

// Vitest hands CSS imports back empty, so read the file; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
const css: string = fs.readFileSync(path.join(process.cwd(), "src", "styles.css"), "utf8");

// The token blocks sit ahead of `@theme`; parse only that part of styles.css.
const tokenCss = css.slice(0, css.search(/@theme\b/)).replace(/\/\*[\s\S]*?\*\//g, "");

const blocks = new Map<string, Record<string, string>>();
for (const [, selector, body] of tokenCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const props: Record<string, string> = {};
  const name = selector.split(";").pop()!.trim();
  for (const [, prop, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) props[prop] = value.trim();
  blocks.set(name, { ...blocks.get(name), ...props });
}

const WARM_LIGHT = ':root[data-palette="warm"]';
const WARM_DARK = ':root.dark[data-palette="warm"]';
const WARM_SOFT = ':root.dark.soft-dark[data-palette="warm"]';

const LAYERS = {
  "cool-light": [":root"],
  "cool-dark": [":root", ".dark"],
  "cool-soft": [":root", ".dark", ".dark.soft-dark"],
  "warm-light": [":root", ':root[data-palette="warm"]'],
  "warm-dark": [":root", ".dark", WARM_LIGHT, WARM_DARK],
  "warm-soft": [":root", ".dark", ".dark.soft-dark", WARM_LIGHT, WARM_DARK, WARM_SOFT],
} as const;
const MODES = Object.keys(LAYERS) as (keyof typeof LAYERS)[];

// `.dark` sits on <html> beside `data-palette`, so a mode is its layers applied in order
// of specificity, then source: the Warm light block outranks `.dark` and applies in every Warm mode.
function tokens(mode: keyof typeof LAYERS): Record<string, string> {
  return Object.assign({}, ...LAYERS[mode].map((selector) => {
      const block = blocks.get(selector);
      if (!block) throw new Error(`styles.css has no ${selector} block`);
      return block;
    }));
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a 6-digit hex color: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = ["--foreground", "--muted-foreground", "--brand", "--done", "--destructive", "--warn-text"];
const SURFACES = ["--background", "--card", "--sidebar", "--popover"];

// A color-vision choice lays its overrides over a mode; dark modes also take the `.dark` ones.
const VISIONS = ["red_green", "blue_yellow"];
const VISION_MODES = MODES.flatMap((mode) => VISIONS.map((vision) => [mode, vision] as const));
function visionTokens(mode: keyof typeof LAYERS, vision: string): Record<string, string> {
  const dark = mode.endsWith("dark") || mode.endsWith("soft");
  const layers = [`:root[data-color-vision="${vision}"]`, ...(dark ? [`:root.dark[data-color-vision="${vision}"]`] : [])];
  return Object.assign({}, tokens(mode), ...layers.map((selector) => blocks.get(selector) ?? {}));
}

describe("palette contrast", () => {
  it.each(MODES)("%s: readable text is at least 4.5:1 on every surface", (mode) => {
    const t = tokens(mode);
    const below: string[] = [];
    for (const fg of TEXT)
      for (const bg of SURFACES) {
        const r = ratio(t[fg], t[bg]);
        if (r < 4.5) below.push(`${fg} ${t[fg]} on ${bg} ${t[bg]} = ${r.toFixed(2)}`);
      }
    expect(below).toEqual([]);
  });

  it.each(VISION_MODES)("%s with %s colors: done and failed text is at least 4.5:1 on every surface", (mode, vision) => {
    const t = visionTokens(mode, vision);
    const below: string[] = [];
    for (const fg of ["--done", "--destructive"])
      for (const bg of SURFACES) {
        const r = ratio(t[fg], t[bg]);
        if (r < 4.5) below.push(`${fg} ${t[fg]} on ${bg} ${t[bg]} = ${r.toFixed(2)}`);
      }
    expect(below).toEqual([]);
  });

  it.each(MODES)("%s: a function's name is at least 4.5:1 on the code and on both diff tints", (mode) => {
    const t = tokens(mode);
    const channels = (c: string) =>
      c.startsWith("#") ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : c.match(/[\d.]+/g)!.map(Number);
    const over = (tint: string, under: string) => {
      const [r, g, b, a] = channels(tint) as [number, number, number, number];
      const page = channels(under);
      return `#${[r, g, b].map((v, i) => Math.round(v * a + page[i]! * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
    };
    const page = t["--background"]!;
    for (const bg of [page, over(t["--add-bg"]!, page), over(t["--del-bg"]!, page)])
      expect(ratio(t["--syntax-token-function"]!, bg), bg).toBeGreaterThanOrEqual(4.5);
  });

  it.each(MODES)("%s: off-state control graphics are at least 3:1", (mode) => {
    const t = tokens(mode);
    for (const bg of ["--background", "--card"]) expect(ratio(t["--control-off"], t[bg])).toBeGreaterThanOrEqual(3);
  });

  it.each(MODES)("%s: an on switch's thumb is at least 3:1 on its track", (mode) => {
    const t = tokens(mode);
    expect(ratio(t["--brand-foreground"], t["--brand"])).toBeGreaterThanOrEqual(3);
  });

  it.each(MODES)("%s: defines the new tokens", (mode) => {
    const t = tokens(mode);
    for (const k of ["--warn", "--warn-text", "--control-off", "--popover-foreground"]) expect(t[k]).toBeTruthy();
  });
});

describe("palette values", () => {
  it("keeps Warm light at the spec's values", () => {
    const t = tokens("warm-light");
    const expected = {
      "--background": "#FAF9F6",
      "--sidebar": "#F2F1EC",
      "--foreground": "#1F1E1C",
      "--muted-foreground": "#6E6C66",
      "--brand": "#2B6CB0",
      "--warn-text": "#925F17",
      "--control-off": "#8F8C85",
    };
    expect(Object.fromEntries(Object.keys(expected).map((k) => [k, t[k].toUpperCase()]))).toEqual(expected);
  });

  it("lets the terminal follow the theme, its text and colors 4.5:1 on its own background", () => {
    const block = (selector: string) =>
      [...blocks.entries()].find(([k]) => k.replace(/\s+/g, " ") === selector)?.[1] ?? {};
    const coolLight = block(":root");
    const warmLight = { ...coolLight, ...block(':root[data-palette="warm"]:not(.dark)') };
    const coolDark = block(".dark, .terminal-dark");
    const warmDark = { ...coolDark, ...block(':root.dark[data-palette="warm"], :root[data-palette="warm"] .terminal-dark') };
    expect(coolLight["--terminal"]).not.toBe(coolDark["--terminal"]);
    const below: string[] = [];
    for (const [name, t] of Object.entries({ coolLight, warmLight, coolDark, warmDark }))
      for (const fg of ["foreground", "red", "green", "yellow", "blue", "magenta", "cyan", "white"]) {
        const r = ratio(t[`--terminal-${fg}`]!, t["--terminal"]!);
        if (r < 4.5) below.push(`${name} ${fg} = ${r.toFixed(2)}`);
      }
    expect(below).toEqual([]);
  });

  it("lets color-vision overrides win over the Warm palette", () => {
    const at = (selector: string) => {
      const i = css.indexOf(`${selector} {`);
      expect(i, selector).not.toBe(-1);
      return i;
    };
    for (const warm of [WARM_LIGHT, WARM_DARK, WARM_SOFT])
      for (const vision of [':root[data-color-vision="red_green"]', ':root.dark[data-color-vision="blue_yellow"]'])
        expect(at(warm)).toBeLessThan(at(vision));
  });

  it("sets every Warm light token in Warm dark, so none leaks through from light", () => {
    const dark = blocks.get(WARM_DARK) ?? {};
    expect(Object.keys(blocks.get(WARM_LIGHT) ?? {}).filter((k) => !(k in dark))).toEqual([]);
  });
});
