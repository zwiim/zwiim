// The row over each change to review, with its buttons, as part of the code surface: it scrolls with the lines, and side
// by side both sides make the same room. What is in each is drawn by React into the elements given here.

import { type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import type { RefObject } from "react";
import type { FileLine } from "@zwiim/sdk";
import type { Row } from "../code/rows";

/** The changes to review in a comparison: one for each stretch of lines that differ, in order. */
export interface Marks {
  /** One element for each. */
  els: readonly HTMLElement[];
  /** The caret is on change `k`, or past it and before the next. */
  onAt(k: number): void;
  handle: RefObject<Handle | null>;
}
export interface Handle {
  /** Put the caret on change `k` and show it. */
  go(k: number): void;
  /** Select the lines of change `k`. */
  pick(k: number): void;
}

/** Each stretch of removed and added lines: its first line of the comparison, and the one after its last. */
export function stretches(lines: readonly FileLine[]): [from: number, to: number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.kind === "ctx") continue;
    const from = i;
    while (i < lines.length && lines[i]!.kind !== "ctx") i++;
    out.push([from, i]);
  }
  return out;
}

/** The change line `i` of the comparison is in, or the last before it; the first when there is none. */
export const changeAt = (all: readonly [number, number][], i: number): number => Math.max(0, all.filter(([from]) => from <= i).length - 1);

/** The height of the row, set for both sides alike (rem). */
const ROW = 2;

class Above extends WidgetType {
  constructor(readonly el: HTMLElement | null) {
    super();
  }
  override eq(other: Above) {
    return this.el === other.el;
  }
  override toDOM() {
    const el = this.el ?? document.createElement("div");
    el.contentEditable = "false";
    el.style.height = `${ROW}rem`;
    return el;
  }
  override get estimatedHeight() {
    return ROW * 16;
  }
  /** Its keys and presses are its own. */
  override ignoreEvent() {
    return true;
  }
}

/** The rows start after the line numbers, however wide those are once laid out. */
const measure = {
  key: "numbers",
  read: (view: EditorView) => view.dom.querySelector<HTMLElement>(".cm-gutters")?.offsetWidth ?? 0,
  write: (width: number, view: EditorView) => view.contentDOM.style.setProperty("--numbers", `${width}px`),
};
const numbers = EditorView.updateListener.of((u) => {
  if (u.geometryChanged) u.view.requestMeasure(measure);
});

/** Rows over the changes of `lines`; `els` null leaves only their room, for the side without the buttons. */
export function marking(lines: readonly FileLine[], els: readonly HTMLElement[] | null, rowsOf: (state: EditorState) => readonly Row[]): Extension {
  const all = stretches(lines);
  const above = EditorView.decorations.compute(["doc"], (state) => {
    const rows = rowsOf(state);
    let n = 0;
    return Decoration.set(
      all.map(([from], k) => {
        while (n < rows.length && rows[n]!.i < from) n++;
        const past = n >= rows.length;
        const line = state.doc.line(Math.min(n + 1, state.doc.lines));
        return Decoration.widget({ widget: new Above(els?.[k] ?? null), block: true, side: past ? 1 : -1 }).range(past ? line.to : line.from);
      }),
      true,
    );
  });
  return [numbers, above];
}
