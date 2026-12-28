// The buttons of each change to review, as part of the code surface: they hang under its last line at the right edge, scroll
// with the lines and take no line's room. What is in each is drawn by React into the elements given here.

import { Prec, type EditorState, type Extension } from "@codemirror/state";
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
  /** Whether the caret's change goes on past the bottom of what is on screen, and its buttons with it. */
  onSpill(spills: boolean): void;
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

/** The room they take where they would hide too much: long lines wrap, so a covered end could not be scrolled clear, or a
 *  side has half the width. Both sides alike (rem). */
const ROOM = 2;
/** Everywhere else a line can be scrolled clear of them, as every line ends with this much space (rem). */
const CLEAR = 13;
const clear = [
  Prec.high(EditorView.theme({ ".cm-line": { paddingRight: `${CLEAR}rem` } })),
  // The caret, or a match gone to, stops short of them.
  EditorView.scrollMargins.of(() => ({ right: CLEAR * 16 })),
];

class Under extends WidgetType {
  constructor(
    readonly el: HTMLElement | null,
    readonly room: number,
  ) {
    super();
  }
  override eq(other: Under) {
    return this.el === other.el && this.room === other.room;
  }
  override toDOM() {
    const el = this.el ?? document.createElement("div");
    el.contentEditable = "false";
    el.className = "sticky left-(--numbers) z-5 flex w-[min(100%,calc(100cqw-var(--numbers)))] items-start justify-end pr-4 font-sans";
    el.style.height = `${this.room}rem`;
    return el;
  }
  override get estimatedHeight() {
    return this.room * 16;
  }
  /** Its keys and presses are its own. */
  override ignoreEvent() {
    return true;
  }
}

/** They start after the line numbers, however wide those are once laid out. */
const measure = {
  key: "numbers",
  read: (view: EditorView) => view.dom.querySelector<HTMLElement>(".cm-gutters")?.offsetWidth ?? 0,
  write: (width: number, view: EditorView) => view.contentDOM.style.setProperty("--numbers", `${width}px`),
};
const numbers = EditorView.updateListener.of((u) => {
  if (u.geometryChanged) u.view.requestMeasure(measure);
});

/** The buttons under the changes of `lines`; `els` null leaves only their room, for the side without them. `roomy`: they take room of their own. */
export function marking(lines: readonly FileLine[], els: readonly HTMLElement[] | null, roomy: boolean, rowsOf: (state: EditorState) => readonly Row[]): Extension {
  const all = stretches(lines);
  const room = roomy ? ROOM : 0;
  const under = EditorView.decorations.compute(["doc"], (state) => {
    const rows = rowsOf(state);
    let n = 0;
    return Decoration.set(
      all.map(([, to], k) => {
        // The last row of the change, or on the side it has none on, the one before where it would be.
        while (n < rows.length && rows[n]!.i < to) n++;
        const line = state.doc.line(Math.min(Math.max(n, 1), state.doc.lines));
        return n === 0
          ? // Side by side, a side with nothing over it: the other side's lines already make the room.
            Decoration.widget({ widget: new Under(els?.[k] ?? null, 0), block: true, side: -1 }).range(line.from)
          : Decoration.widget({ widget: new Under(els?.[k] ?? null, room), block: true, side: 1 }).range(line.to);
      }),
      true,
    );
  });
  return [numbers, under, roomy ? [] : clear];
}
