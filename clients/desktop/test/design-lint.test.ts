import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "@/components/ui/button";
import { mergeTheme } from "@/lib/utils";

// Reads src with node fs, as contrast.test.ts does; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
const src: string = path.join(process.cwd(), "src");
const css: string = fs.readFileSync(path.join(src, "styles.css"), "utf8");

const files: string[] = [];
const walk = (dir: string) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.tsx?$/.test(entry.name)) files.push(full);
  }
};
walk(src);

const hits = (re: RegExp): string[] =>
  files.flatMap((file) =>
    (fs.readFileSync(file, "utf8") as string)
      .split("\n")
      .flatMap((line, i) => (re.test(line) ? [`${path.relative(src, file)}:${i + 1}: ${line.trim()}`] : [])),
  );

const FORBIDDEN = [
  { name: "arbitrary text size", re: /\btext-\[[0-9.]+px\]/ },
  { name: "arbitrary radius", re: /\brounded(-[a-z]+)?-\[[0-9.]+(px|r?em)\]/ },
  {
    name: "arbitrary spacing",
    re: /\b(p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y)-\[[0-9.]+(px|r?em)\]/,
  },
  { name: "transition-all", re: /\btransition-all\b|transition:\s*all\b/ },
  // A frequent menu's exit keyframes set transform-origin from `--origin`, overriding an `origin-*` class.
  { name: "origin class on a presence-menu", re: /presence-menu[^"]*\borigin-/ },
  // Model names use the UI face everywhere (DESIGN.md "Type").
  { name: "mono model name", re: /font-mono[^"]*">\{currentLabel\(/ },
];

describe("design lint", () => {
  it("finds source files to lint", () => expect(files.length).toBeGreaterThan(20));
  it.each(FORBIDDEN)("src has no $name", ({ re }) => expect(hits(re)).toEqual([]));
  it.each([
    ["arbitrary radius", "rounded-[0.5rem]"],
    ["arbitrary radius", "rounded-t-[1em]"],
    ["arbitrary spacing", "pl-[2.5rem]"],
    ["arbitrary spacing", "ps-[3px]"],
    ["arbitrary spacing", "pe-[3px]"],
    ["arbitrary spacing", "ms-[3px]"],
    ["arbitrary spacing", "-me-[0.25rem]"],
    ["arbitrary spacing", "space-x-[6px]"],
    ["arbitrary spacing", "space-y-[1rem]"],
  ])("its %s rule catches %s", (name, sample) => {
    expect(FORBIDDEN.find((f) => f.name === name)!.re.test(sample)).toBe(true);
  });
  it("teaches cn every non-default text size and radius in the theme", () => {
    // Tailwind's own names; tailwind-merge already knows them.
    const defaults = {
      text: ["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl", "9xl"],
      radius: ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"],
    };
    const theme = [...css.matchAll(/@theme(?: inline)? \{/g)].map((m) => {
      let depth = 0;
      for (let i = m.index! + m[0].length - 1; i < css.length; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}" && --depth === 0) return css.slice(m.index!, i);
      }
      throw new Error("unclosed @theme");
    });
    for (const kind of ["text", "radius"] as const) {
      const names = theme.flatMap((body) =>
        [...body.matchAll(new RegExp(`--${kind}-([a-z0-9]+(?:-[a-z0-9]+)*):`, "g"))].map((m) => m[1]),
      );
      expect(names.length, kind).toBeGreaterThan(0);
      const custom = [...new Set(names)].filter((n) => !defaults[kind].includes(n));
      expect(custom.filter((n) => !mergeTheme[kind].includes(n)), kind).toEqual([]);
    }
  });
  it("defines the radius tokens", () => {
    for (const [k, v] of [
      ["chip", "4px"],
      ["control", "8px"],
      ["popover", "10px"],
      ["card", "12px"],
      ["dialog", "16px"],
      ["composer", "18px"],
      ["bubble", "16px"],
      ["pip", "18px"],
    ])
      expect(css).toMatch(new RegExp(`--radius-${k}:\\s*${v}`));
  });

  describe("motion", () => {
    const MOTION = [
      ["tooltip-in", 150],
      ["tooltip-out", 100],
      ["menu-out", 130],
      ["popover-in", 180],
      ["popover-out", 130],
      ["tick-in", 300],
      ["dialog-in", 250],
      ["dialog-out", 150],
      ["drawer-in", 300],
      ["drawer-out", 200],
      ["drawer-left-in", 300],
      ["drawer-left-out", 200],
      ["pip-out", 150],
    ] as const;
    // The body of the last CSS block that starts at `open` (the custom variants reuse the media
    // query earlier in the file), braces balanced.
    const block = (open: string): string => {
      const start = css.lastIndexOf(open);
      expect(start, open).toBeGreaterThanOrEqual(0);
      let depth = 0;
      for (let i = css.indexOf("{", start); i < css.length; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}" && --depth === 0) return css.slice(css.indexOf("{", start) + 1, i);
      }
      throw new Error(`unclosed block: ${open}`);
    };
    const keyframes = (name: string): string => block(`@keyframes ${name} `);

    afterEach(cleanup);

    it("defines the motion table", () => {
      for (const [name, ms] of MOTION) expect(css).toMatch(new RegExp(`--animate-${name}:\\s*[a-z-]+ ${ms}ms`));
      expect(css).toMatch(/--ease-drawer:\s*cubic-bezier\(0\.2, 0, 0, 1\)/);
      expect(css).toMatch(/--animate-drawer-in:[^;]*var\(--ease-drawer\)/);
    });
    it("gives frequent menus an exit and no enter", () => expect(css).not.toMatch(/--animate-menu-in/));
    it("makes the new animations opacity-only under reduced motion", () => {
      for (const open of ["@media (prefers-reduced-motion: reduce)", ":root.reduce-motion {"]) {
        const reduced = block(open);
        for (const [name] of MOTION) {
          const decl = reduced.match(new RegExp(`--animate-${name}:\\s*([a-z-]+) `));
          expect(decl, `${open} overrides --animate-${name}`).not.toBeNull();
          expect(keyframes(decl![1]), `${decl![1]} under ${open}`).not.toMatch(/scale|translate|transform/);
        }
      }
    });
    it("lets a disclosure fade under reduced motion, its height snapping", () => {
      const fades = /transition-property:\s*opacity\s*!important[^}]*transition-duration:\s*160ms\s*!important/;
      expect(block("@media (prefers-reduced-motion: reduce)")).toMatch(new RegExp(`\\.collapsible\\s*\\{[^}]*${fades.source}`));
      expect(block(":root.reduce-motion .collapsible {")).toMatch(fades);
    });
    it("presses buttons to .96", () => {
      const { getByRole } = render(createElement(Button, null, "Go"));
      expect(getByRole("button").className).toContain("enabled:active:scale-[.96]");
    });
    it("transitions the scale property a press changes, never only transform", () => {
      // Tailwind 4's scale-* utilities write `scale`, which a `transform` transition never animates.
      const pressed = hits(/active:scale-/);
      expect(pressed.length).toBeGreaterThan(0);
      for (const line of pressed) expect(line, line).toMatch(/transition-\[[^\]]*\bscale\b[^\]]*\]|transition-transform/);
    });
    it("keeps the reduced-motion fades their length: the instant reset leaves them out", () => {
      for (const open of ["@media (prefers-reduced-motion: reduce)", ":root.reduce-motion"]) {
        const start = css.lastIndexOf(open.startsWith("@") ? open : `${open}\n  :not(`);
        const reset = css.slice(start, css.indexOf("animation-duration: 1ms", start));
        for (const kept of ["animate-tooltip", "animate-popover", "animate-dialog", "animate-drawer", "animate-fade", "presence-"])
          expect(reset, `${open} leaves out ${kept}`).toContain(`[class*="${kept}"]`);
      }
      // Derived: every token swapped to a fade is left out of both resets, and every left-out family is a fade.
      const swapped = [...block(":root.reduce-motion {").matchAll(/--animate-([a-z-]+):\s*fade-(?:in|out) /g)].map((m) => m[1]!);
      expect(swapped.length).toBeGreaterThan(10);
      for (const open of ["@media (prefers-reduced-motion: reduce)", ":root.reduce-motion\n  :not("]) {
        const start = css.lastIndexOf(open);
        const reset = css.slice(start, css.indexOf("animation-duration: 1ms", start));
        const kept = [...reset.matchAll(/\[class\*="([a-z-]+)"\]/g)].map((m) => m[1]!);
        for (const name of swapped)
          expect(kept.some((k) => `animate-${name}`.startsWith(k)), `${open} leaves out animate-${name}`).toBe(true);
        for (const k of kept)
          expect(
            k === "presence-" || k === "animate-fade" || swapped.some((name) => `animate-${name}`.startsWith(k)),
            `${open} leaves out ${k}, which is no fade`,
          ).toBe(true);
      }
      for (const name of ["pop-in", "pop-out", "enter", "rise"])
        expect(block(":root.reduce-motion {")).toMatch(new RegExp(`--animate-${name}:\\s*fade-(in|out) `));
    });
  });
});
