// Where the lines of a file are in its comparison, and the lines of the comparison in the file.

import type { FileLine } from "@zwiim/sdk";

/** Which file line numbers are of: as it is now, or as it was for one that is gone. */
export type Era = "old" | "new";
export const eraOf = (lines: readonly FileLine[]): Era => (lines.length && lines.every((l) => l.new === null) ? "old" : "new");

/** Where line `n` of the file (1-based) is in the comparison; past the end, its last line. */
export function indexOfLine(lines: readonly FileLine[], n: number): number {
  const era = eraOf(lines);
  let last = 0;
  for (let i = 0; i < lines.length; i++) {
    const at = lines[i]![era];
    if (at === null) continue;
    if (at >= n) return i;
    last = i;
  }
  return last;
}

/** The file's line (1-based) at line `i` of the comparison: for a removed one, the line that is there now. */
export function lineOfIndex(lines: readonly FileLine[], i: number): number {
  const era = eraOf(lines);
  const at = (j: number) => lines[j]?.[era] ?? null;
  for (let j = i; j < lines.length; j++) if (at(j) !== null) return at(j)!;
  for (let j = i - 1; j >= 0; j--) if (at(j) !== null) return at(j)!;
  return 1;
}

/** The file before and now have something each to show side by side: it is neither new nor deleted. */
export function hasSides(lines: readonly FileLine[]): boolean {
  return lines.some((l) => l.kind !== "add") && lines.some((l) => l.kind !== "del");
}

/** The two comparisons say the same. */
export function sameLines(a: readonly FileLine[], b: readonly FileLine[]): boolean {
  return a.length === b.length && a.every((l, i) => l.kind === b[i]!.kind && l.text === b[i]!.text && l.old === b[i]!.old && l.new === b[i]!.new);
}
