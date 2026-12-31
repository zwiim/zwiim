// The row over each change to review: it stands before the change's first line and scrolls with it. What is in each is drawn
// by React into the elements given here.

import type { RefObject } from "react";
import type { FileLine } from "@zwiim/sdk";

/** The changes to review in a comparison: one for each stretch of lines that differ, in order. */
export interface Marks {
  /** One element for each. */
  els: readonly HTMLElement[];
  /** The caret is on change `k`, or past it and before the next. */
  onAt(k: number): void;
  /** Whether the row over the caret's change has scrolled off the top while the change is still on screen. */
  onPast(past: boolean): void;
  handle: RefObject<Handle | null>;
  /** The change whose row is open, and how much taller that makes it. */
  room: { k: number; height: number } | null;
}
export interface Handle {
  /** Put the caret on change `k` and show it. */
  go(k: number): void;
  /** Select the lines of change `k`. */
  pick(k: number): void;
}

/** Each stretch of removed and added lines: its first line of the comparison, and the one after its last. */
export function stretches(lines: readonly FileLine[]): [from: number, to: number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.kind === "ctx") continue;
    const from = i;
    while (i < lines.length && lines[i]!.kind !== "ctx") i++;
    out.push([from, i]);
  }
  return out;
}

/** The change line `i` of the comparison is in, or the last before it; the first when there is none. */
export const changeAt = (all: readonly [number, number][], i: number): number => Math.max(0, all.filter(([from]) => from <= i).length - 1);

/** How tall the row over a change is, in px: both sides alike, side by side. */
export const ROW = 34;

/** How tall what stands over change `k` is: its row, and under it why it was made while that is open. */
export const overHeight = (room: Marks["room"], k: number): number => ROW + (room?.k === k ? room.height : 0);

/**
 * The row over a change has scrolled off the top while the change itself is still read: `top` and `bottom` are the change's
 * lines', `over` how tall what stands over them is, with the row at its top.
 */
export const rowIsPast = ({ top, bottom, over = ROW }: { top: number; bottom: number; over?: number }, scrolled: number, line: number): boolean =>
  top - over + ROW / 2 < scrolled && bottom - line > scrolled;
