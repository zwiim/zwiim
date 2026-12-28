// What the Editor's code surface works out before it draws: guides for a file's indent, and which lines its overview shows.
import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { indentAt } from "@/panels/editor/code/guides";
import { firstDrawn } from "@/panels/editor/code/overview";

const doc = (...lines: string[]) => Text.of(lines);

describe("indent guides", () => {
  it("count the columns before the text, in spaces and in tabs", () => {
    expect(indentAt(doc("    a"), 1, 4)).toBe(4);
    expect(indentAt(doc("a"), 1, 4)).toBe(0);
    expect(indentAt(doc("\t\ta"), 1, 4)).toBe(8);
    // A tab goes to the next stop, whatever comes before it.
    expect(indentAt(doc("  \ta"), 1, 4)).toBe(4);
  });

  it("go on through a blank line as far as both sides of it are indented", () => {
    const block = doc("if (a) {", "  b();", "", "    c();", "}", "");
    expect(indentAt(block, 3, 2)).toBe(2);
    // Nothing comes after it.
    expect(indentAt(block, 6, 2)).toBe(0);
  });
});

describe("the overview", () => {
  it("draws a short file from its top, and moves through a tall one with the scroll", () => {
    expect(firstDrawn(80, 200, 1)).toBe(0);
    expect(firstDrawn(1000, 200, 0)).toBe(0);
    expect(firstDrawn(1000, 200, 0.5)).toBe(400);
    expect(firstDrawn(1000, 200, 1)).toBe(800);
  });
});
