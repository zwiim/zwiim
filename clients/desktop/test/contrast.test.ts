import { describe, expect, it } from "vitest";

// Vitest hands CSS imports back empty, so read the file; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
const css: string = fs.readFileSync(path.join(process.cwd(), "src", "styles.css"), "utf8");

// The token blocks sit ahead of `@theme`; parse only that part of styles.css.
const tokenCss = css.slice(0, css.indexOf("@theme")).replace(/\/\*[\s\S]*?\*\//g, "");

const blocks = new Map<string, Record<string, string>>();
for (const [, selector, body] of tokenCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const props: Record<string, string> = {};
  const name = selector.split(";").pop()!.trim();
  for (const [, prop, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) props[prop] = value.trim();
  blocks.set(name, { ...blocks.get(name), ...props });
}

const LAYERS = {
  "cool-light": [":root"],
  "cool-dark": [":root", ".dark"],
  "cool-soft": [":root", ".dark", ".dark.soft-dark"],
  "warm-light": [":root", ':root[data-palette="warm"]'],
  "warm-dark": [":root", ".dark", ':root.dark[data-palette="warm"]'],
  "warm-soft": [":root", ".dark", ':root.dark[data-palette="warm"]', ':root.dark.soft-dark[data-palette="warm"]'],
} as const;
const MODES = Object.keys(LAYERS) as (keyof typeof LAYERS)[];

// `.dark` sits on <html> beside `data-palette`, so a mode is its layers applied in order.
function tokens(mode: keyof typeof LAYERS): Record<string, string> {
  return Object.assign({}, ...LAYERS[mode].map((selector) => blocks.get(selector) ?? {}));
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

  it.each(MODES)("%s: off-state control graphics are at least 3:1", (mode) => {
    const t = tokens(mode);
    for (const bg of ["--background", "--card"]) expect(ratio(t["--control-off"], t[bg])).toBeGreaterThanOrEqual(3);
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

  it("leaves the terminal dark and identical in every palette and mode", () => {
    for (const mode of MODES) expect(tokens(mode)["--terminal"]).toBe(tokens("cool-light")["--terminal"]);
  });

  it("lets color-vision overrides win over the Warm palette", () => {
    const at = (selector: string) => css.indexOf(selector);
    expect(at(':root.dark.soft-dark[data-palette="warm"]')).toBeGreaterThan(-1);
    for (const warm of [':root[data-palette="warm"]', ':root.dark[data-palette="warm"]', ':root.dark.soft-dark[data-palette="warm"]'])
      for (const vision of [':root[data-color-vision="red_green"]', ':root.dark[data-color-vision="blue_yellow"]'])
        expect(at(warm)).toBeLessThan(at(vision));
  });
});
