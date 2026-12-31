// What a file's code tells of the lines selected in it, and where the bar over them and the box under them are drawn.

import type { Lines } from "./lines";

/** The lines the selection touches; `caret` when it is only a caret, on that line. */
export type Picked = Pick<Lines, "from" | "to" | "rows"> & {
  caret: boolean;
  /** Counts what the person selected: the same number is the same lines, wherever they moved or whatever became of them. */
  n: number;
};

export interface Drive {
  /** Focus belongs in the box: the person opened it, or was in it. */
  wanted: { current: boolean };
  bar: HTMLElement;
  box: HTMLElement;
  /** The box is open. */
  open: boolean;
  onPick(picked: Picked): void;
  /** The box is on the page: it can take focus. */
  onDrawn(): void;
}

let picks = 0;
/** The number of what is selected now; `anew` when the person has just selected it. */
export const pickedAs = (anew: boolean): number => (anew ? ++picks : picks);
