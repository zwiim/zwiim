import { workspaceFile, type WorkspaceInfo } from "@zwiim/sdk";

/** A `path:line` (or `path:line:col`) in a terminal line, its start and end as string offsets. */
export interface FileMention {
  path: string;
  line: number;
  start: number;
  end: number;
}

// A path with a file extension, then `:line` and an optional `:col`: `src/a.rs:67:5`, `./b.ts:3`, `/abs/c.py:10`.
const FILE_LINE = /(?:^|(?<=[\s'"`(\[<]))((?:\.{0,2}\/|~\/)?[\w@+-][\w.@+-]*(?:\/[\w.@+-]+)*\.[A-Za-z][A-Za-z0-9]*):(\d+)(?::\d+)?/g;

/**
 * The `path:line` mentions in `text` that name a file inside `workspace`
 * (relative to it, or absolute under its folder). One that leaves it (`..`,
 * another folder) is no link.
 */
export function fileMentions(text: string, workspace: Pick<WorkspaceInfo, "display_path" | "name">): FileMention[] {
  const found: FileMention[] = [];
  for (const m of text.matchAll(FILE_LINE)) {
    const path = workspaceFile(m[1]!, workspace);
    if (!path) continue;
    found.push({ path, line: Number(m[2]), start: m.index!, end: m.index! + m[0].length });
  }
  return found;
}

/** The cells of a buffer line, as much as the link needs of xterm's `IBufferLine`. */
export interface CellLine {
  length: number;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
}

/**
 * The cell each character of `translateToString(true)` sits in. A wide
 * character takes two cells (the second one empty) and a surrogate pair two
 * characters, so offsets in the text are not columns.
 */
export function cellsOf(line: CellLine): number[] {
  const cells: number[] = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    const chars = cell.getChars() || " ";
    for (let k = 0; k < chars.length; k++) cells.push(x);
  }
  return cells;
}

/** A mention's range on buffer line `y` (1-based columns, end inclusive), in cells. */
export function linkRange(line: CellLine, m: { start: number; end: number }, y: number) {
  const cells = cellsOf(line);
  const first = cells[m.start] ?? m.start;
  const last = cells[m.end - 1] ?? m.end - 1;
  const width = line.getCell(last)?.getWidth() || 1;
  return { start: { x: first + 1, y }, end: { x: last + width, y } };
}
