// Where a person is in an open file. The Chat view, the Editor's code and its changes each draw the file their own way:
// going from one to another, this goes with them.

/** Lines and columns are 1-based. */
export interface Place {
  line: number;
  column: number;
  /** The first line shown; 0 when it is the caret's line that is on screen. */
  top: number;
  /** The last ask to go to a line that was followed (`OpenAt.n`): it is not followed again. */
  went?: number;
  /** What undo can take back, and the text it was left on. */
  undo?: { doc: string; state: unknown };
}

/** The top of a file, where one opens. */
export const START: Place = { line: 1, column: 1, top: 1 };
