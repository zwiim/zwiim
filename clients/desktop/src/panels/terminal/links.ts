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
