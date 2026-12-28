// A file's text as the code surface holds it: lines end in "\n" only. The viewer puts Windows line endings back when it saves.

import type { ChangeSpec, Text } from "@codemirror/state";
import type { FindMatch } from "@zwiim/preview";
import { textChange } from "@/panels/files/FileText";
import { diffRuns } from "@/panels/files/line-diff";

/** `raw` with "\r\n" as "\n"; a lone "\r" stays in its line. */
export function toDoc(raw: string): string {
  return raw.replace(/\r\n/g, "\n");
}

/** Matches found in `raw`, in order, as offsets into `toDoc(raw)`. */
export function toDocOffsets(raw: string, matches: readonly FindMatch[]): readonly FindMatch[] {
  if (!matches.length || !raw.includes("\r\n")) return matches;
  let gone = 0;
  let next = raw.indexOf("\r\n");
  const at = (offset: number) => {
    while (next !== -1 && next < offset) {
      gone++;
      next = raw.indexOf("\r\n", next + 2);
    }
    return offset - gone;
  };
  return matches.map((m) => ({ ...m, start: at(m.start), end: at(m.end) }));
}

/** Languages whose files are indented with tabs. */
const TABBED = new Set(["go", "makefile"]);
/** How far into a file its indent is looked for. */
const LOOK_AT = 500;

/** One step of indent, as `doc` does it: a tab, or as many spaces as its indents most often grow by. */
export function indentOf(doc: string, lang: string | null): string {
  let tabs = 0;
  let spaced = 0;
  const steps = new Map<number, number>();
  let before = 0;
  for (const line of doc.split("\n", LOOK_AT)) {
    if (!line.trim()) continue;
    if (line.startsWith("\t")) {
      tabs++;
      continue;
    }
    const width = line.length - line.trimStart().length;
    if (width) spaced++;
    const step = width - before;
    if (step > 1 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1);
    before = width;
  }
  if (tabs > spaced) return "\t";
  const [most] = [...steps].sort((a, b) => b[1] - a[1]);
  if (most) return " ".repeat(most[0]);
  return lang && TABBED.has(lang) ? "\t" : "  ";
}

/** How many columns a tab takes in a file indented by `unit`. */
export const tabOf = (unit: string): number => (unit === "\t" ? 4 : unit.length);

/**
 * What turns `doc` into `next`, one change for each stretch of lines that differs. As one change from the first
 * difference to the last, everything between would count as replaced: the caret and undo would lose their place in it.
 */
export function changesBetween(doc: Text, next: string): ChangeSpec[] {
  if (doc.toString() === next) return [];
  const a = doc.toJSON();
  const b = next.split("\n");
  const startOf = (line: number) => (line < a.length ? doc.line(line + 1).from : doc.length + 1);
  return diffRuns(a, b).flatMap((run) => {
    const put = b.slice(run.b[0], run.b[1]);
    let from = startOf(run.a[0]);
    let to = startOf(run.a[1]);
    let insert = put.map((l) => `${l}\n`).join("");
    if (run.a[1] === a.length) {
      // The last line has no newline after it: the one before it goes, or stays, with the run.
      to = doc.length;
      insert = put.join("\n");
      if (run.a[0] > 0) {
        from -= 1;
        if (put.length) insert = `\n${insert}`;
      }
    }
    const change = textChange(doc.sliceString(from, to), insert);
    return change ? [{ from: from + change.start, to: from + change.end, insert: change.text }] : [];
  });
}
