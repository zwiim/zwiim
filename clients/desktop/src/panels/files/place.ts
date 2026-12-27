// Where a person is in an open file. The Chat view, the Editor's code and its changes each draw the file their own way:
// going from one to another, this goes with them.

/** Lines and columns are 1-based. */
export interface Place {
  line: number;
  column: number;
  /** The first line shown. */
  top: number;
  /** What undo can take back, and the text it was left on. */
  undo?: { doc: string; state: unknown };
}
