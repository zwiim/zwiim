// Word-level highlights: in a removed line and the added line paired with
// it, the stretches that differ. Pure, so the review and its tests agree.

import type { FileLine } from "@zwiim/sdk";

/** `[start, end)` in UTF-16 units of a line's text. */
export type Range = [number, number];

/** Lines longer than this, or pairs with more tokens than this between them, are not compared. */
const MAX_LINE = 1000;
const MAX_CELLS = 40_000;
/** A pair that differs in more than this share of its text is a rewrite: nothing is marked. */
const MOST = 0.7;

const tokens = (s: string) => s.match(/\w+|\s+|[^\w\s]/g) ?? [];

/**
 * What differs between `a` and `b`, word by word, as ranges in each; null
 * when they are too long to compare or differ almost everywhere.
 */
export function wordRanges(a: string, b: string): { old: Range[]; new: Range[] } | null {
  if (a.length > MAX_LINE || b.length > MAX_LINE) return null;
  const x = tokens(a);
  const y = tokens(b);
  if (x.length * y.length > MAX_CELLS) return null;
  // Longest common subsequence of the tokens, from the end.
  const w = y.length + 1;
  const lcs = new Uint16Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
  const keptX = new Array<boolean>(x.length).fill(false);
  const keptY = new Array<boolean>(y.length).fill(false);
  for (let i = 0, j = 0; i < x.length && j < y.length; ) {
    if (x[i] === y[j]) {
      keptX[i++] = true;
      keptY[j++] = true;
    } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) i++;
    else j++;
  }
  const ranges = (parts: string[], kept: boolean[]): Range[] => {
    const out: Range[] = [];
    let at = 0;
    parts.forEach((p, i) => {
      if (!kept[i]) {
        const last = out[out.length - 1];
        if (last && last[1] === at) last[1] = at + p.length;
        else out.push([at, at + p.length]);
      }
      at += p.length;
    });
    return out;
  };
  const old = ranges(x, keptX);
  const next = ranges(y, keptY);
  const share = (r: Range[], len: number) => (len ? r.reduce((n, [s, e]) => n + e - s, 0) / len : 0);
  if (share(old, a.length) > MOST || share(next, b.length) > MOST) return null;
  if (old.length === 0 && next.length === 0) return null;
  return { old, new: next };
}

/**
 * Each changed line's word ranges: a run of removed lines pairs, line by
 * line, with the run of added lines right after it.
 */
export function wordHighlights(lines: readonly FileLine[]): Map<FileLine, Range[]> {
  const out = new Map<FileLine, Range[]>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.kind === "ctx") {
      i++;
      continue;
    }
    const dels: FileLine[] = [];
    const adds: FileLine[] = [];
    while (i < lines.length && lines[i]!.kind === "del") dels.push(lines[i++]!);
    while (i < lines.length && lines[i]!.kind === "add") adds.push(lines[i++]!);
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      const r = wordRanges(dels[k]!.text, adds[k]!.text);
      if (!r) continue;
      if (r.old.length) out.set(dels[k]!, r.old);
      if (r.new.length) out.set(adds[k]!, r.new);
    }
  }
  return out;
}
