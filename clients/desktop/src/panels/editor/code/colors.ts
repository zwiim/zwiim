// The highlighter's colors on the code surface, as marks over the lines on screen.

import { StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { ThemedToken } from "@/lib/highlight";

/** The colors of the line at index `i`, whose text is `line`; null for none (yet). */
export type LineColors = (i: number, line: string) => readonly ThemedToken[] | null;

export const setColors = StateEffect.define<LineColors>();

const colorsField = StateField.define<LineColors>({
  create: () => () => null,
  update: (value, tr) => tr.effects.reduce((v, e) => (e.is(setColors) ? e.value : v), value),
});

/** One mark per look: a theme has a few dozen. */
const marks = new Map<string, Decoration>();
function markOf(token: ThemedToken): Decoration {
  const style = Object.entries(token.htmlStyle ?? {})
    .map(([k, v]) => `${k}:${v}`)
    .join(";");
  let mark = marks.get(style);
  if (!mark) marks.set(style, (mark = Decoration.mark({ class: "tok", attributes: { style } })));
  return mark;
}

/** The visible lines' marks. A line `kept` has marks on keeps them: it was typed in since the file was last colored. */
function draw(view: EditorView, kept: DecorationSet): DecorationSet {
  const colors = view.state.field(colorsField);
  const out: Range<Decoration>[] = [];
  let last = 0;
  for (const { from, to } of view.visibleRanges) {
    for (let at = from; at <= to; ) {
      const line = view.state.doc.lineAt(at);
      at = line.to + 1;
      if (line.number <= last) continue;
      last = line.number;
      const before = out.length;
      kept.between(line.from, line.to, (a, b, mark) => {
        if (a >= line.from && b <= line.to && a < b) out.push(mark.range(a, b));
      });
      if (out.length > before) continue;
      let start = line.from;
      for (const token of colors(line.number - 1, line.text) ?? []) {
        const end = start + token.content.length;
        if (token.content.trim()) out.push(markOf(token).range(start, end));
        start = end;
      }
    }
  }
  return Decoration.set(out, true);
}

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = draw(view, Decoration.none);
    }
    update(u: ViewUpdate) {
      const fresh = u.startState.field(colorsField) !== u.state.field(colorsField);
      if (fresh) this.decorations = draw(u.view, Decoration.none);
      else if (u.docChanged || u.viewportChanged) this.decorations = draw(u.view, this.decorations.map(u.changes));
    }
  },
  { decorations: (p) => p.decorations },
);

export function codeColors(): Extension {
  return [colorsField, plugin];
}
