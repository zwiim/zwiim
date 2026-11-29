import { describe, expect, it } from "vitest";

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
});
