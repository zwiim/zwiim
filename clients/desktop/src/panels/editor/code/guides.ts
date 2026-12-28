// Indent guides: a hairline for each step of indent before a line's text, so a block's lines can be seen to belong together.

import type { Extension, Range, Text } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";

/** How far a blank line looks for the lines around it. */
const LOOK_AT = 40;

const columnsOf = (text: string, tab: number): number | null => {
  let n = 0;
  for (const c of text) {
    if (c === " ") n++;
    else if (c === "\t") n += tab - (n % tab);
    else return n;
  }
  return null;
};

/** How many columns line `n` (1-based) is indented by; a blank one as far as the lines around it both are. */
export function indentAt(doc: Text, n: number, tab: number): number {
  const own = columnsOf(doc.line(n).text, tab);
  if (own !== null) return own;
  const near = (by: 1 | -1) => {
    for (let i = n + by, looked = 0; i >= 1 && i <= doc.lines && looked < LOOK_AT; i += by, looked++) {
      const at = columnsOf(doc.line(i).text, tab);
      if (at !== null) return at;
    }
    return 0;
  };
  return Math.min(near(1), near(-1));
}

/** Guides every `unit` of indent (a tab, or as many spaces), on the lines on screen. */
export function guides(unit: string, tab: number): Extension {
  const step = unit === "\t" ? tab : unit.length;
  return [
    EditorView.theme({
      ".cm-guided": { position: "relative" },
      ".cm-guided::before": {
        content: '""',
        position: "absolute",
        insetBlock: "0",
        left: "0.75rem",
        width: "calc(var(--guides) * 1ch)",
        pointerEvents: "none",
        backgroundImage: `repeating-linear-gradient(to right, var(--border) 0 1px, transparent 1px ${step}ch)`,
      },
    }),
    EditorView.decorations.of((view) => {
      const out: Range<Decoration>[] = [];
      let last = 0;
      for (const { from, to } of view.visibleRanges)
        for (let at = from; at <= to; ) {
          const line = view.state.doc.lineAt(at);
          at = line.to + 1;
          if (line.number <= last) continue;
          last = line.number;
          const columns = indentAt(view.state.doc, line.number, tab);
          if (columns >= step) out.push(Decoration.line({ class: "cm-guided", attributes: { style: `--guides: ${columns}` } }).range(line.from));
        }
      return Decoration.set(out);
    }),
  ];
}
