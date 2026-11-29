import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "@/components/ui/button";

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
  { name: "arbitrary radius", re: /\brounded(-[a-z]+)?-\[[0-9.]+px\]/ },
  { name: "arbitrary spacing", re: /\b(p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y)-\[[0-9.]+px\]/ },
  { name: "transition-all", re: /\btransition-all\b|transition:\s*all\b/ },
];

describe("design lint", () => {
  it("finds source files to lint", () => expect(files.length).toBeGreaterThan(20));
  it.each(FORBIDDEN)("src has no $name", ({ re }) => expect(hits(re)).toEqual([]));
  it("defines the radius tokens", () => {
    for (const [k, v] of [
      ["chip", "4px"],
      ["control", "8px"],
      ["popover", "10px"],
      ["card", "12px"],
      ["dialog", "16px"],
      ["composer", "18px"],
      ["bubble", "16px"],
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
      ["dialog-in", 250],
      ["dialog-out", 150],
      ["drawer-in", 300],
      ["drawer-out", 200],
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
    it("presses buttons to .96", () => {
      const { getByRole } = render(createElement(Button, null, "Go"));
      expect(getByRole("button").className).toContain("enabled:active:scale-[.96]");
    });
  });
});
