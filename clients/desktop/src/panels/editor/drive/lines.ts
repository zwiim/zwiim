// Lines selected in the Editor, and how the agent is told about them: what is asked, where, and the lines as they are now.

import type { FileLine } from "@zwiim/sdk";
import { QUOTED_CHARS } from "@/constants";

export interface Lines {
  path: string;
  /** The file's lines as it is now, 1-based, both included. */
  from: number;
  to: number;
  /** They are on disk as shown, so the agent finds the same. */
  saved: boolean;
  rows: readonly { kind: FileLine["kind"]; text: string }[];
}

const range = (from: number, to: number) => (from === to ? `${from}` : `${from}–${to}`);

/** `src/limits.ts:8–12`, as a chip and a copied reference say it. */
export const reference = (l: Pick<Lines, "path" | "from" | "to">): string => `${l.path}:${range(l.from, l.to)}`;

/** "line 8", "lines 8–12". */
export const linesName = (l: Pick<Lines, "from" | "to">): string => `${l.from === l.to ? "line" : "lines"} ${range(l.from, l.to)}`;

const SIGN: Record<FileLine["kind"], string> = { ctx: " ", add: "+", del: "-" };

/** `say`, then where the lines are and the lines themselves, as Markdown. */
export function linesText(l: Lines, say?: string): string {
  const where = `\`${l.path}\`, ${linesName(l)}${l.saved ? "" : " (typed, not saved yet)"}`;
  const asked = say ? `${say}\n\n` : "";
  const compared = l.rows.some((r) => r.kind !== "ctx");
  const code = l.rows.map((r) => (compared ? SIGN[r.kind] + r.text : r.text)).join("\n");
  if (code.length > QUOTED_CHARS) return `${asked}${where}. Too long to quote: read them in the file.`;
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const name = l.path.slice(l.path.lastIndexOf("/") + 1);
  const language = compared ? "diff" : name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return `${asked}${where}:\n\n${fence}${language}\n${code}\n${fence}`;
}
