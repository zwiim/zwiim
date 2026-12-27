// A file's text as the code surface holds it: lines end in "\n" only. The viewer puts Windows line endings back when it saves.

import type { FindMatch } from "@zwiim/preview";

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
