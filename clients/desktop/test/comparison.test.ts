// A comparison as the diff editor takes it: its changes are the ones the review decides on, one for one.
import type { FileLine } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import { lineFor, sidesOf } from "@/panels/editor/code/comparison";
import { stretches } from "@/panels/editor/review/marks";
import { wordHighlights } from "@/panels/diff/word-diff";
import { diff } from "./diff-lines";

const of = (lines: FileLine[]) => sidesOf(lines, wordHighlights(lines));
const spans = (lines: FileLine[]) => of(lines).changes.map(({ before, now }) => [before, now]);

describe("a comparison's two sides", () => {
  it("are the file before and the file now, each line knowing its place in the comparison", () => {
    const { before, now } = of(diff(" a", "-b", "+c", "+d", " e"));
    expect([before.text, before.at]).toEqual(["a\nb\ne", [0, 1, 4]]);
    expect([now.text, now.at]).toEqual(["a\nc\nd\ne", [0, 2, 3, 4]]);
  });

  it.each([
    ["a line for another", diff(" a", "-b", "+c", " d"), [[[2, 3], [2, 3]]]],
    ["lines that only came", diff(" a", "+b", "+c", " d"), [[[2, 2], [2, 4]]]],
    ["lines that only went", diff(" a", "-b", " d"), [[[2, 3], [2, 2]]]],
    ["the first line gone", diff("-a", " b"), [[[1, 2], [1, 1]]]],
    ["the last line come", diff(" a", "+b"), [[[2, 2], [2, 3]]]],
    ["two changes one kept line apart", diff("-a", " k", "+b"), [[[1, 2], [1, 1]], [[3, 3], [2, 3]]]],
  ])("say where %s is", (_, lines, want) => expect(spans(lines)).toEqual(want));

  it("mark the words that differ", () => {
    const [change] = of(diff("-const a = one;", "+const a = two;")).changes;
    expect(change!.words).toEqual([
      { before: { startLineNumber: 1, startColumn: 11, endLineNumber: 1, endColumn: 14 }, now: { startLineNumber: 1, startColumn: 11, endLineNumber: 1, endColumn: 14 } },
    ]);
  });

  it("have as many changes as the review, in its order, whatever the comparison", () => {
    // The same ones each time: a small generator, not chance.
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 40; round++) {
      const lines = diff(...Array.from({ length: 1 + next(30) }, (_, i) => `${" -+  "[next(5)]}line ${i}`));
      const { before, now, changes } = of(lines);
      const parts = stretches(lines);
      expect(changes).toHaveLength(parts.length);
      changes.forEach((c, k) => {
        const [from, to] = parts[k]!;
        const drawn = [...before.at.slice(c.before[0] - 1, c.before[1] - 1), ...now.at.slice(c.now[0] - 1, c.now[1] - 1)].sort((a, b) => a - b);
        expect(drawn).toEqual(Array.from({ length: to - from }, (_, i) => from + i));
      });
    }
  });

  it("find the line for one they do not have: the next, or their last", () => {
    const { now } = of(diff(" a", "-b", " c", "-d"));
    expect([0, 1, 2, 3].map((i) => lineFor(now.at, i))).toEqual([1, 2, 2, 2]);
  });
});
