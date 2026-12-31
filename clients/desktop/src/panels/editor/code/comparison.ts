// A file's changes as Monaco's diff editor takes them: the file before, the file now, and which lines of each differ. They
// are the changes the review decides on, one for one.

import type { FileLine } from "@zwiim/sdk";
import type { Range } from "@/panels/diff/word-diff";
import { stretches } from "../review/marks";
import type { LineChange } from "./monaco";
import { oneLine } from "./text";

/** One text drawn of a comparison. */
export interface Side {
  text: string;
  /** Which line of the comparison each of its lines is. */
  at: readonly number[];
}

const sideOf = (lines: readonly FileLine[], has: (l: FileLine) => boolean): Side => {
  const at = lines.flatMap((l, i) => (has(l) ? [i] : []));
  return { text: at.map((i) => oneLine(lines[i]!.text)).join("\n"), at };
};

/** Every line, in one text. */
export const wholeOf = (lines: readonly FileLine[]): Side => sideOf(lines, () => true);

export function sidesOf(lines: readonly FileLine[], words: ReadonlyMap<FileLine, readonly Range[]>): { before: Side; now: Side; changes: LineChange[] } {
  const before = sideOf(lines, (l) => l.kind !== "add");
  const now = sideOf(lines, (l) => l.kind !== "del");
  const changes = stretches(lines).map(([from, to]): LineChange => {
    const b: [number, number] = [linesBefore(before.at, from) + 1, linesBefore(before.at, to) + 1];
    const n: [number, number] = [linesBefore(now.at, from) + 1, linesBefore(now.at, to) + 1];
    const marks = (at: readonly number[], [a, z]: [number, number]) =>
      at.slice(a - 1, z - 1).flatMap((i, k) =>
        (words.get(lines[i]!) ?? []).map(([s, e]) => ({ startLineNumber: a + k, startColumn: s + 1, endLineNumber: a + k, endColumn: e + 1 })),
      );
    const none = (line: number) => ({ startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 });
    const [gone, came] = [marks(before.at, b), marks(now.at, n)];
    return { before: b, now: n, words: Array.from({ length: Math.max(gone.length, came.length) }, (_, k) => ({ before: gone[k] ?? none(b[0]), now: came[k] ?? none(n[0]) })) };
  });
  return { before, now, changes };
}

/** How many of a side's lines come before line `i` of the comparison. */
export function linesBefore(at: readonly number[], i: number): number {
  let low = 0;
  let high = at.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (at[mid]! < i) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** The line (1-based) of a side that shows line `i` of the comparison, or the next one it has; past them, its last. */
export const lineFor = (at: readonly number[], i: number): number => Math.max(1, Math.min(linesBefore(at, i) + 1, at.length));
