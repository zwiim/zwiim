// Where a person is in an open file. The Chat view, the Editor's code and its changes each draw the file their own way:
// going from one to another, this goes with them.

import type { Model } from "../editor/code/monaco";

/** Lines and columns are 1-based. */
export interface Place {
  line: number;
  column: number;
  /** The first line shown; 0 when it is the caret's line that is on screen. */
  top: number;
  /** The last ask to go to a line that was followed (`OpenAt.n`): it is not followed again. */
  went?: number;
  /** The Editor's text of the file, with what undo can take back; `epoch` is the undo it is of. The viewer disposes of it. */
  kept?: { model: Model; epoch: number };
}

/** The top of a file, where one opens. */
export const START: Place = { line: 1, column: 1, top: 1 };
