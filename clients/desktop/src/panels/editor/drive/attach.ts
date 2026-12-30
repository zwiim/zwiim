// The bar over the selected lines and the box under them, as parts of the code surface: they scroll with the lines and
// stay at them when the text changes. What is in each is drawn by React into the elements given here.

import { EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, showTooltip, tooltips, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { Lines } from "./lines";

/** The lines the selection touches; `caret` when it is only a caret, on that line. */
export type Picked = Pick<Lines, "from" | "to" | "rows"> & {
  caret: boolean;
  /** Counts what the person selected: the same number is the same lines, wherever they moved or whatever became of them. */
  n: number;
};

export interface Drive {
  /** Focus belongs in the box: the person opened it, or was in it. */
  wanted: { current: boolean };
  bar: HTMLElement;
  box: HTMLElement;
  /** The box is open. */
  open: boolean;
  onPick(picked: Picked): void;
  /** The box is on the page: it can take focus. */
  onDrawn(): void;
}

let picks = 0;
/** The number of what is selected now; `anew` when the person has just selected it. */
export const pickedAs = (anew: boolean): number => (anew ? ++picks : picks);
/** The number of what is selected after `u`. */
export function pickNumber(u?: ViewUpdate): number {
  if (u?.transactions.some((t) => t.selection && t.isUserEvent("select"))) picks++;
  return picks;
}

/** The first and last line (1-based) of the selection. One that ends before a line's first letter does not have that line. */
export function pickedLines(state: EditorState): [from: number, to: number] {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(to);
  return [first, last.from === to && last.number > first ? last.number - 1 : last.number];
}

/** Room left under the box when it opens. */
const UNDER = 8;

export const setBox = StateEffect.define<boolean>();
/** As much room under a line (1-based) as the box takes beside it, so two sides stay level; null for none. */
export const setGap = StateEffect.define<{ line: number; height: number } | null>();
const setDragging = StateEffect.define<boolean>();

const shownField = StateField.define<{ open: boolean; dragging: boolean }>({
  create: () => ({ open: false, dragging: false }),
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setBox)) value = { ...value, open: e.value };
      if (e.is(setDragging)) value = { ...value, dragging: e.value };
    }
    return value;
  },
});

/** The mouse is still selecting: what is selected is not settled. */
export const isDragging = (state: EditorState): boolean => state.field(shownField, false)?.dragging ?? false;

/** Scroll the lines until all of `el`, under one of them, shows. */
function reveal(view: EditorView, el: HTMLElement): void {
  if (!el.isConnected) return;
  // Two sides scroll as one.
  const scroller = view.dom.closest(".cm-mergeView") ?? view.scrollDOM;
  const over = el.getBoundingClientRect().bottom + UNDER - scroller.getBoundingClientRect().bottom;
  if (over > 0) scroller.scrollTop += over;
}

class Gap extends WidgetType {
  constructor(readonly height: number) {
    super();
  }
  override eq(other: Gap) {
    return this.height === other.height;
  }
  override toDOM() {
    const el = document.createElement("div");
    el.style.height = `${this.height}px`;
    return el;
  }
}
const gapField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (!e.is(setGap)) continue;
      if (!e.value) return Decoration.none;
      const { line, height } = e.value;
      const at = tr.newDoc.line(Math.min(line, tr.newDoc.lines)).to;
      return Decoration.set([Decoration.widget({ widget: new Gap(height), block: true, side: 1 }).range(at)]);
    }
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

class Box extends WidgetType {
  constructor(
    readonly el: HTMLElement,
    readonly drawn: () => void,
  ) {
    super();
  }
  override eq(other: Box) {
    return this.el === other.el;
  }
  override toDOM(view: EditorView) {
    // It starts after the line numbers, however wide they are, and stays there as long lines scroll.
    const numbers = view.dom.querySelector<HTMLElement>(".cm-gutters")?.offsetWidth ?? 0;
    this.el.style.setProperty("--numbers", `${numbers}px`);
    // On the page once CodeMirror has put it there.
    queueMicrotask(this.drawn);
    requestAnimationFrame(() => reveal(view, this.el));
    return this.el;
  }
  /** Its keys and presses are its own. */
  override ignoreEvent() {
    return true;
  }
}

/** How tall each view's lines were on screen. */
const heights = new WeakMap<EditorView, number>();

export function driving({ bar, box, onDrawn }: Pick<Drive, "bar" | "box" | "onDrawn">): Extension {
  box.contentEditable = "false";
  // Inside it, not margins of what it holds: the lines under it are placed by its height.
  box.style.padding = "0.375rem 0";
  const widget = Decoration.widget({ widget: new Box(box, onDrawn), block: true, side: 1 });
  const create = () => ({ dom: bar });
  return [
    shownField,
    gapField,
    // Within the lines on screen: with no room on its side, the bar goes to the other.
    tooltips({ tooltipSpace: (view) => view.scrollDOM.getBoundingClientRect() }),
    EditorView.decorations.compute([shownField, "selection", "doc"], (state) =>
      state.field(shownField).open ? Decoration.set([widget.range(state.doc.line(pickedLines(state)[1]).to)]) : Decoration.none,
    ),
    showTooltip.compute([shownField, "selection"], (state) => {
      const { open, dragging } = state.field(shownField);
      const { main } = state.selection;
      if (open || dragging || main.empty) return null;
      // Where the selecting ended, which is where the person looks, however far along a long line.
      const above = main.head === main.from;
      return { pos: Math.min(main.head, state.doc.line(pickedLines(state)[1]).to), above, create };
    }),
    // The composer shows the lines too, and grows for them: the last one selected stays in view over it.
    EditorView.updateListener.of((u) => {
      const was = heights.get(u.view);
      const height = u.view.scrollDOM.clientHeight;
      heights.set(u.view, height);
      const { main } = u.state.selection;
      if (!u.geometryChanged || was === undefined || height >= was || main.empty) return;
      const head = u.view.lineBlockAt(main.head);
      const bottom = u.view.scrollDOM.scrollTop + was;
      // Only one that was in view: someone who scrolled away stays there.
      if (head.top < bottom && head.bottom > bottom - was)
        queueMicrotask(() => u.view.dom.isConnected && u.view.dispatch({ effects: EditorView.scrollIntoView(main.head) }));
    }),
    // Not under the mouse while it still selects.
    EditorView.domEventHandlers({
      mousedown: (e, view) => {
        if (e.button !== 0) return false;
        view.dispatch({ effects: setDragging.of(true) });
        const end = () => {
          window.removeEventListener("mouseup", end, true);
          // The view may have gone meanwhile.
          if (view.dom.isConnected) view.dispatch({ effects: setDragging.of(false) });
        };
        window.addEventListener("mouseup", end, true);
        return false;
      },
    }),
  ];
}
