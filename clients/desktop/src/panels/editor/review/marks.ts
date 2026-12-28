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
  /** The change whose row is open, and how much taller that makes it. */
  room: { k: number; height: number } | null;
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

/** How tall the row over a change is, in px: both sides alike, side by side. */
export const ROW = 34;

/** How tall what stands over change `k` is: its row, and under it why it was made while that is open. */
export const overHeight = (room: Marks["room"], k: number): number => ROW + (room?.k === k ? room.height : 0);

/**
 * The row over a change has scrolled off the top while the change itself is still read: `top` and `bottom` are the change's
 * lines', `over` how tall what stands over them is, with the row at its top.
 */
export const rowIsPast = ({ top, bottom, over = ROW }: { top: number; bottom: number; over?: number }, scrolled: number, line: number): boolean =>
  top - over + ROW / 2 < scrolled && bottom - line > scrolled;

class Over extends WidgetType {
  constructor(
    readonly el: HTMLElement | null,
    readonly height: number,
  ) {
    super();
  }
  override eq(other: Over) {
    return this.el === other.el && this.height === other.height;
  }
  override toDOM() {
    const el = this.el ?? document.createElement("div");
    el.contentEditable = "false";
    el.className = "bg-card sticky left-(--numbers) z-5 w-(--shown,100%) font-sans";
    el.toggleAttribute("data-room", !this.el);
    el.style.height = `${this.height}px`;
    return el;
  }
  /** Opened or closed it stays the same element: what is drawn in it, and the focus, stay. */
  override updateDOM(dom: HTMLElement) {
    if (this.el ? dom !== this.el : !dom.hasAttribute("data-room")) return false;
    dom.style.height = `${this.height}px`;
    return true;
  }
  override get estimatedHeight() {
    return this.height;
  }
  /** Its keys and presses are its own. */
  override ignoreEvent() {
    return true;
  }
}

/** They start after the line numbers, however wide those are once laid out, and end where the code that shows does. */
const measure = {
  key: "numbers",
  read: (view: EditorView) => {
    const numbers = view.dom.querySelector<HTMLElement>(".cm-gutters")?.offsetWidth ?? 0;
    return { numbers, shown: view.scrollDOM.clientWidth - numbers };
  },
  write: ({ numbers, shown }: { numbers: number; shown: number }, view: EditorView) => {
    view.contentDOM.style.setProperty("--numbers", `${numbers}px`);
    if (shown > 0) view.contentDOM.style.setProperty("--shown", `${shown}px`);
  },
};
const numbers = EditorView.updateListener.of((u) => {
  if (u.geometryChanged) u.view.requestMeasure(measure);
});

/** Which of a comparison's lines a view draws: all in one column, or one side of it. */
export type Side = "both" | "before" | "now";

/** A line at the top of the view is gone to with the row that stands there clear of it. */
const clear = EditorView.scrollMargins.of(() => ({ top: ROW }));

/**
 * The rows over the changes of `lines`. Each hangs from the line before its change, which both sides have, so the sides stay
 * level; the one with the buttons is on the side of the file now. A change that opens the file has no line before it: there a
 * side with none of its lines has no row either (the merge view measures a line with what stands on it, and makes the room
 * itself), and the buttons are where the lines are.
 */
export function marking(lines: readonly FileLine[], { els, room }: Pick<Marks, "els" | "room">, side: Side, rowsOf: (state: EditorState) => readonly Row[]): Extension {
  const all = stretches(lines);
  const has = (kind: "add" | "del", [from, to]: readonly [number, number]) => lines.slice(from, to).some((l) => l.kind === kind);
  const over = EditorView.decorations.compute(["doc"], (state) => {
    const rows = rowsOf(state);
    let n = 0;
    return Decoration.set(
      all.flatMap((change, k) => {
        while (n < rows.length && rows[n]!.i < change[0]) n++;
        const el = els[k] ?? null;
        const height = overHeight(room, k);
        if (n > 0) return Decoration.widget({ widget: new Over(side === "before" ? null : el, height), block: true, side: 1 }).range(state.doc.line(Math.min(n, state.doc.lines)).to);
        if (side !== "both" && !has(side === "before" ? "del" : "add", change)) return [];
        return Decoration.widget({ widget: new Over(side === "before" && has("add", change) ? null : el, height), block: true, side: -1 }).range(0);
      }),
      true,
    );
  });
  return [numbers, over, clear];
}
