// The bar over the selected lines and the box under them, as parts of the code surface: they scroll with the lines and
// stay at them when the text changes. What is in each is drawn by React into the elements given here.

import { EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, showTooltip, WidgetType } from "@codemirror/view";
import type { Lines } from "./lines";

/** The lines the selection touches; `caret` when it is only a caret, on that line. */
export type Picked = Pick<Lines, "from" | "to" | "rows"> & { caret: boolean };

export interface Drive {
  bar: HTMLElement;
  box: HTMLElement;
  /** The box is open. */
  open: boolean;
  onPick(picked: Picked): void;
  /** The box is on the page: it can take focus. */
  onDrawn(): void;
}

/** The first and last line (1-based) of the selection. One that ends before a line's first letter does not have that line. */
export function pickedLines(state: EditorState): [from: number, to: number] {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(to);
  return [first, last.from === to && last.number > first ? last.number - 1 : last.number];
}

/** Room kept under the selected lines when the box opens there. */
export const BOX_ROOM = 160;

export const setBox = StateEffect.define<boolean>();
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
  override toDOM() {
    // On the page once CodeMirror has put it there.
    queueMicrotask(this.drawn);
    return this.el;
  }
  /** Its keys and presses are its own. */
  override ignoreEvent() {
    return true;
  }
}

export function driving({ bar, box, onDrawn }: Pick<Drive, "bar" | "box" | "onDrawn">): Extension {
  box.contentEditable = "false";
  const widget = Decoration.widget({ widget: new Box(box, onDrawn), block: true, side: 1 });
  const create = () => ({ dom: bar });
  return [
    shownField,
    EditorView.decorations.compute([shownField, "selection", "doc"], (state) =>
      state.field(shownField).open ? Decoration.set([widget.range(state.doc.line(pickedLines(state)[1]).to)]) : Decoration.none,
    ),
    showTooltip.compute([shownField, "selection"], (state) => {
      const { open, dragging } = state.field(shownField);
      const { main } = state.selection;
      if (open || dragging || main.empty) return null;
      // Where the selecting ended, which is where the person looks.
      const [first, last] = pickedLines(state);
      const above = main.head === main.from;
      return { pos: state.doc.line(above ? first : last).from, above, create };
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
