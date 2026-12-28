// The row over each change to review, as part of the code surface: it stands before the change's first line and scrolls with
// it. What is in each is drawn by React into the elements given here.

import type { EditorState, Extension } from "@codemirror/state";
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
  /** Whether the row over the caret's change has scrolled off the top while the change is still on screen. */
  onPast(past: boolean): void;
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

/** How tall the row over a change is (rem): both sides alike, side by side. */
const ROOM = 2.125;
/** In px, for what is measured. */
export const ROW = ROOM * 16;

/** The row over a change has scrolled off the top while the change itself is still read: `top` and `bottom` are the change's lines'. */
export const rowIsPast = ({ top, bottom }: { top: number; bottom: number }, scrolled: number, line: number): boolean =>
  top - ROW / 2 < scrolled && bottom - line > scrolled;

class Over extends WidgetType {
  constructor(
    readonly el: HTMLElement | null,
    /** The side has no line of this change and none before it: the other side's lines make the room, and the row lies in it. */
    readonly lying: boolean,
  ) {
    super();
  }
  override eq(other: Over) {
    return this.el === other.el && this.lying === other.lying;
  }
  override toDOM() {
    const el = this.el ?? document.createElement("div");
    el.contentEditable = "false";
    el.className = "bg-card sticky left-(--numbers) z-5 w-[calc(100cqw-var(--numbers)-var(--overview,0px))] font-sans";
    el.style.height = `${ROOM}rem`;
    el.style.marginTop = this.lying ? `-${ROOM}rem` : "";
    return el;
  }
  override get estimatedHeight() {
    return this.lying ? 0 : ROW;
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

/**
 * The rows over the changes of `lines`; `els` null leaves only their room, for the side without them. Each hangs from the line
 * before its change, which both sides have, so the sides stay level.
 */
export function marking(lines: readonly FileLine[], els: readonly HTMLElement[] | null, rowsOf: (state: EditorState) => readonly Row[]): Extension {
  const all = stretches(lines);
  const over = EditorView.decorations.compute(["doc"], (state) => {
    const rows = rowsOf(state);
    let n = 0;
    return Decoration.set(
      all.map(([from, to], k) => {
        while (n < rows.length && rows[n]!.i < from) n++;
        const el = els?.[k] ?? null;
        if (n > 0) return Decoration.widget({ widget: new Over(el, false), block: true, side: 1 }).range(state.doc.line(Math.min(n, state.doc.lines)).to);
        // The file opens with this change.
        const own = !!rows[0] && rows[0].i < to;
        return Decoration.widget({ widget: new Over(el, !own), block: true, side: -1 }).range(0);
      }),
      true,
    );
  });
  return [numbers, over];
}
