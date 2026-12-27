// A file's changes as the lines of a document: kept, removed and added lines, and one line for each fold. The caret walks
// all of them, and each knows which line of the comparison it is (`i`), whatever is folded.

import { Change } from "@codemirror/merge";
import { fileSegments, type FileLine } from "@zwiim/sdk";

export type Row =
  | { kind: FileLine["kind"]; text: string; i: number; line: FileLine }
  /** `count` lines from `i`; `at` is the fold's key in `opened`. */
  | { kind: "fold"; text: string; i: number; at: number; count: number };

/** How many lines of each fold are open, by where it starts. */
export type Opened = Readonly<Record<number, number>>;

export function rowsOf(lines: readonly FileLine[], opened: Opened): Row[] {
  const out: Row[] = [];
  let next = 0;
  for (const s of fileSegments(lines, opened)) {
    if (s.kind === "fold") {
      out.push({ kind: "fold", text: `${s.count} unmodified ${s.count === 1 ? "line" : "lines"}`, i: next, at: s.at, count: s.count });
      next += s.count;
      continue;
    }
    for (next = s.from; next < s.to; next++) {
      const line = lines[next]!;
      out.push({ kind: line.kind, text: line.text, i: next, line });
    }
  }
  return out;
}

/** The row that shows line `i` of the comparison, or the fold over it; the last one before it where neither does. */
export function rowAt(rows: readonly Row[], i: number): number {
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (rows[mid]!.i <= i) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Where line `n` of the file (1-based) is in the comparison; past the end, its last line. */
export function indexOfLine(lines: readonly FileLine[], n: number): number {
  let last = 0;
  for (let i = 0; i < lines.length; i++) {
    const at = lines[i]!.new;
    if (at === null) continue;
    if (at >= n) return i;
    last = i;
  }
  return last;
}

/** The file's line (1-based) at line `i` of the comparison: for a removed one, the line that is there now. */
export function lineOfIndex(lines: readonly FileLine[], i: number): number {
  for (let j = i; j < lines.length; j++) if (lines[j]!.new !== null) return lines[j]!.new!;
  for (let j = Math.min(i, lines.length) - 1; j >= 0; j--) if (lines[j]!.new !== null) return lines[j]!.new!;
  return 1;
}

/**
 * Where a line of the comparison `from` went in `to`: lines kept before and after what differs keep their place. Null
 * for one in between.
 */
export function carryIndex(from: readonly FileLine[], to: readonly FileLine[]): (i: number) => number | null {
  const same = (a: FileLine, b: FileLine) => a.kind === b.kind && a.text === b.text;
  const most = Math.min(from.length, to.length);
  let head = 0;
  while (head < most && same(from[head]!, to[head]!)) head++;
  let tail = 0;
  while (tail < most - head && same(from[from.length - 1 - tail]!, to[to.length - 1 - tail]!)) tail++;
  return (i) => (i < head ? i : i >= from.length - tail ? i + to.length - from.length : null);
}

/** What is open in `to`, for the lines of `from` that were on screen to stay there. */
export function carryOpened(from: readonly FileLine[], opened: Opened, to: readonly FileLine[]): Opened {
  const shown = new Set(rowsOf(from, opened).flatMap((r) => (r.kind === "fold" ? [] : [r.i])));
  const before = carryIndex(to, from);
  const out: Record<number, number> = {};
  for (const s of fileSegments(to, {})) {
    if (s.kind !== "fold") continue;
    let n = 0;
    while (n < s.count && shown.has(before(s.at + n) ?? -1)) n++;
    if (n) out[s.at] = n;
  }
  return out;
}

/** The file before and now have something each to show side by side: it is neither new nor deleted. */
export function hasSides(lines: readonly FileLine[]): boolean {
  return lines.some((l) => l.kind !== "add") && lines.some((l) => l.kind !== "del");
}

export const textOf = (rows: readonly Row[]) => rows.map((r) => r.text).join("\n");

/** `rows` as two documents, folds in both, and the stretches that differ between them (whole lines, as offsets in each). */
export function sides(rows: readonly Row[]): { before: Row[]; now: Row[]; changes: Change[] } {
  const before = rows.filter((r) => r.kind !== "add");
  const now = rows.filter((r) => r.kind !== "del");
  const ends = [textOf(before).length, textOf(now).length] as const;
  const changes: Change[] = [];
  let a = 0;
  let b = 0;
  for (let i = 0; i < rows.length; ) {
    const from = [a, b] as const;
    for (; i < rows.length && (rows[i]!.kind === "add" || rows[i]!.kind === "del"); i++) {
      if (rows[i]!.kind === "del") a += rows[i]!.text.length + 1;
      else b += rows[i]!.text.length + 1;
    }
    // The last line has no newline after it.
    if (a > from[0] || b > from[1])
      changes.push(new Change(Math.min(from[0], ends[0]), Math.min(a, ends[0]), Math.min(from[1], ends[1]), Math.min(b, ends[1])));
    if (i >= rows.length) break;
    a += rows[i]!.text.length + 1;
    b += rows[i]!.text.length + 1;
    i++;
  }
  return { before, now, changes };
}
