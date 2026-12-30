// Two versions of a file, line by line: what Compare shows between your edits
// and the agent's, and which lines an agent's update changed. The longest
// common run of lines is kept; past `LCS_CELLS` the middle is one change.

import type { FileLine } from "@zwiim/sdk";

/** The most cells the line table may hold (lines before × lines after, past the shared ends). */
export const LCS_CELLS = 4_000_000;

function lines(text: string): string[] {
  if (text === "") return [];
  const out = text.split(/\r?\n/);
  if (out[out.length - 1] === "") out.pop();
  return out;
}

/** A stretch of lines that differs: `[from, to)` before, and what is there after. */
export interface Run {
  a: [number, number];
  b: [number, number];
}

/** How `a` becomes `b`, line by line: each step keeps a line, takes one out or puts one in. */
function stepsBetween(a: readonly string[], b: readonly string[]): { head: number; tail: number; steps: ("ctx" | "del" | "add")[] } {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);

  // Each step of the middle: kept, removed from `before`, added in `after`.
  const steps: ("ctx" | "del" | "add")[] = [];
  if (midA.length * midB.length > LCS_CELLS || midA.length === 0 || midB.length === 0) {
    steps.push(...midA.map(() => "del" as const), ...midB.map(() => "add" as const));
  } else {
    const n = midA.length;
    const m = midB.length;
    // Longest common run from each pair of positions to the end.
    const table = new Uint32Array((n + 1) * (m + 1));
    const at = (i: number, j: number) => i * (m + 1) + j;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[at(i, j)] = midA[i] === midB[j] ? table[at(i + 1, j + 1)]! + 1 : Math.max(table[at(i + 1, j)]!, table[at(i, j + 1)]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        steps.push("ctx");
        i++;
        j++;
      } else if (table[at(i + 1, j)]! >= table[at(i, j + 1)]!) {
        steps.push("del");
        i++;
      } else {
        steps.push("add");
        j++;
      }
    }
    while (i++ < n) steps.push("del");
    while (j++ < m) steps.push("add");
  }
  return { head, tail, steps };
}

/** The stretches in which `a` and `b` differ, in order; the lines between them are kept. */
export function diffRuns(a: readonly string[], b: readonly string[]): Run[] {
  const { head, steps } = stepsBetween(a, b);
  const out: Run[] = [];
  let i = head;
  let j = head;
  let run: Run | null = null;
  for (const s of steps) {
    if (s === "ctx") {
      run = null;
      i++;
      j++;
      continue;
    }
    if (!run) out.push((run = { a: [i, i], b: [j, j] }));
    if (s === "del") run.a[1] = ++i;
    else run.b[1] = ++j;
  }
  return out;
}

/** Every line of `after`, and those of `before` it no longer has, each marked as kept, added or removed. */
export function lineDiff(before: string, after: string): FileLine[] {
  const a = lines(before);
  const b = lines(after);
  const { head, tail, steps } = stepsBetween(a, b);
  const out: FileLine[] = [];
  let oldNo = 1;
  let newNo = 1;
  for (let k = 0; k < head; k++) out.push({ kind: "ctx", text: b[k]!, old: oldNo++, new: newNo++ });
  let ia = head;
  let ib = head;
  for (const s of steps) {
    if (s === "ctx") {
      out.push({ kind: "ctx", text: b[ib++]!, old: oldNo++, new: newNo++ });
      ia++;
    } else if (s === "del") out.push({ kind: "del", text: a[ia++]!, old: oldNo++, new: null });
    else out.push({ kind: "add", text: b[ib++]!, old: null, new: newNo++ });
  }
  for (let k = b.length - tail; k < b.length; k++) out.push({ kind: "ctx", text: b[k]!, old: oldNo++, new: newNo++ });
  return out;
}

/** The lines of `after` (by index) that are new or changed since `before`. */
export function changedLines(before: string, after: string): Set<number> {
  const out = new Set<number>();
  for (const l of lineDiff(before, after)) if (l.kind === "add") out.add(l.new! - 1);
  return out;
}
