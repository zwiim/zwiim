// Driving the agent from the code: what it is told about selected lines.
import { describe, expect, it } from "vitest";
import { QUOTED_CHARS } from "@/constants";
import { rebase } from "@/panels/editor/drive/merge";
import { linesText, reference, type Lines } from "@/panels/editor/drive/lines";

const row = (kind: "ctx" | "add" | "del") => (text: string) => ({ kind, text });
const ctx = row("ctx");
const lines = (more: Partial<Lines> = {}): Lines => ({ path: "a.ts", from: 8, to: 9, saved: true, rows: [ctx("x"), ctx("y")], ...more });

describe("selected lines, as the agent gets them", () => {
  it("names one line or a range", () => {
    expect(reference({ path: "src/limits.ts", from: 8, to: 8 })).toBe("src/limits.ts:8");
    expect(reference({ path: "src/limits.ts", from: 8, to: 12 })).toBe("src/limits.ts:8–12");
  });

  it("puts what is asked first, then where, then the lines", () => {
    expect(linesText(lines(), "Why?")).toBe("Why?\n\n`a.ts`, lines 8–9:\n\n```ts\nx\ny\n```");
    expect(linesText(lines({ to: 8, rows: [ctx("x")] }))).toBe("`a.ts`, line 8:\n\n```ts\nx\n```");
  });

  it("fences lines that hold a fence with a longer one", () => {
    expect(linesText(lines({ path: "a.md", rows: [ctx("```"), ctx("````")] }))).toBe("`a.md`, lines 8–9:\n\n`````md\n```\n````\n`````");
  });

  it("marks removed and added lines when there are any", () => {
    expect(linesText(lines({ rows: [row("del")("old"), row("add")("new"), ctx("kept")] }))).toBe(
      "`a.ts`, lines 8–9:\n\n```diff\n-old\n+new\n kept\n```",
    );
  });

  it("says when the lines are not saved", () => {
    expect(linesText(lines({ saved: false }))).toContain("`a.ts`, lines 8–9 (typed, not saved yet):");
  });

  it("sends only the range when there is too much to quote", () => {
    expect(linesText(lines({ from: 1, to: 5000, rows: [ctx("x".repeat(QUOTED_CHARS + 1))] }), "Why?")).toBe(
      "Why?\n\n`a.ts`, lines 1–5000. Too long to quote: read them in the file.",
    );
  });
});

describe("a change moved onto a newer text", () => {
  it.each<[string, string, string, string, string | null]>([
    ["changed elsewhere", "a\nb\nc\nd\n", "a\nB\nc\nd\n", "a\nb\nc\nD\n", "a\nB\nc\nD\n"],
    ["lines put in above", "a\nb\n", "a\nB\n", "x\ny\na\nb\n", "x\ny\na\nB\n"],
    ["the same line", "a\nb\n", "a\nB\n", "a\nX\n", null],
    ["lines put in at one place", "a\n", "a\nx\n", "a\ny\n", null],
    ["the very same change", "a\nb\n", "a\nB\n", "a\nB\n", "a\nB\n"],
    ["nothing changed since", "a\nb", "A\nb", "a\nb", "A\nb"],
    ["the last newline", "a\nb", "a\nb\n", "A\nx\nb", "A\nx\nb\n"],
    ["Windows line endings", "a\r\nb\r\nc\r\n", "A\r\nb\r\nc\r\n", "a\r\nb\r\nC\r\n", "A\r\nb\r\nC\r\n"],
    ["an emptied file", "", "a\n", "", "a\n"],
  ])("%s", (_, base, mine, theirs, out) => expect(rebase(base, mine, theirs)).toBe(out));
});
