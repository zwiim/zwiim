// What the typed file and its changes share on the code surface: numbered lines that can carry a look, find's matches, the
// line that was gone to, and where the caret is.

import { bracketMatching } from "@codemirror/language";
import { EditorState, Facet, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  gutter,
  GutterMarker,
  highlightActiveLine,
  rectangularSelection,
  type DecorationSet,
  type KeyBinding,
} from "@codemirror/view";
import type { FindMatch } from "@zwiim/preview";
import { CODE_SCROLL, FILE_EDITOR } from "@/lib/panel-busy";
import { findMark } from "@/panels/files/looks";
import type { Place } from "@/panels/files/place";
import { codeColors } from "./colors";
import { codeKeys } from "./keys";
import { codeLook } from "./theme";

/** How the line at an index looks: classes for its text and its number. */
export interface LineLook {
  text?: string;
  /** Stretches of the text (from, to) with a look of their own. */
  marks?: readonly (readonly [number, number])[];
  mark?: string;
  number?: string;
  /** Marked as changed beside its number. */
  changed?: boolean;
}
export const lineLook = Facet.define<(i: number) => LineLook, (i: number) => LineLook>({
  combine: (all) => all[0] ?? (() => ({})),
});

class NumberMarker extends GutterMarker {
  constructor(
    readonly label: string,
    readonly look: string,
    readonly changed: boolean,
  ) {
    super();
    this.elementClass = look;
  }
  override elementClass: string;
  override eq(other: NumberMarker) {
    return this.label === other.label && this.look === other.look && this.changed === other.changed;
  }
  override toDOM() {
    const el = document.createElement("span");
    el.textContent = this.label;
    if (this.changed) el.dataset.changed = "";
    return el;
  }
}

/** A column beside the lines; `label` says what the line at an index shows. */
export function lineColumn(label: (i: number, state: EditorState) => string, widest: (state: EditorState) => string): Extension {
  return gutter({
    renderEmptyElements: true,
    lineMarker: (view, block) => {
      const i = view.state.doc.lineAt(block.from).number - 1;
      const look = view.state.facet(lineLook)(i);
      return new NumberMarker(label(i, view.state), look.number ?? "", !!look.changed);
    },
    lineMarkerChange: (u) => u.docChanged || u.startState.facet(lineLook) !== u.state.facet(lineLook),
    initialSpacer: (view) => new NumberMarker(widest(view.state), "", false),
    updateSpacer: (spacer, u) => {
      const label = widest(u.state);
      return (spacer as NumberMarker).label === label ? spacer : new NumberMarker(label, "", false);
    },
  });
}

/** Line decorations for what is on screen, from the look of each line. */
const looks = EditorView.decorations.of((view) => {
  const look = view.state.facet(lineLook);
  const out: Range<Decoration>[] = [];
  let last = 0;
  for (const { from, to } of view.visibleRanges) {
    for (let at = from; at <= to; ) {
      const line = view.state.doc.lineAt(at);
      at = line.to + 1;
      if (line.number <= last) continue;
      last = line.number;
      const { text, marks, mark } = look(line.number - 1);
      if (text) out.push(Decoration.line({ class: text }).range(line.from));
      for (const [a, b] of marks ?? []) out.push(Decoration.mark({ class: mark }).range(line.from + a, line.from + b));
    }
  }
  return Decoration.set(out, true);
});

/** Find's matches (offsets in the document), and which is the current one. */
export const setMatches = StateEffect.define<{ matches: readonly FindMatch[]; current: number }>();
const matchesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setMatches)) continue;
      const { matches, current } = e.value;
      next = Decoration.set(
        matches
          .filter((m) => m.start < m.end && m.end <= tr.state.doc.length)
          .map((m) => {
            const here = matches[current] === m;
            return Decoration.mark({
              class: findMark(here),
              attributes: { "data-match": "", ...(here && { "data-current": "" }) },
            }).range(m.start, m.end);
          }),
        true,
      );
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The line that was gone to, at this offset, marked until the caret moves on. */
export const setHere = StateEffect.define<number>();
const hereField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setHere)) return Decoration.set([Decoration.line({ class: "bg-accent", attributes: { "aria-current": "true" } }).range(e.value)]);
    }
    return tr.selection ? Decoration.none : value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** `line`, or the last when there are fewer. */
export const lineIn = (state: EditorState, line: number) => state.doc.line(Math.max(1, Math.min(line, state.doc.lines)));

/** Put the caret on `line` (1-based) and show it. */
export function goToLine(view: EditorView, line: number): void {
  const { from } = lineIn(view.state, line);
  view.dispatch({ selection: { anchor: from }, effects: [setHere.of(from), EditorView.scrollIntoView(from, { y: "center" })] });
}

/** The first line on screen in `scroller`, 1-based. */
export function topLine(view: EditorView, scroller: Element = view.scrollDOM): number {
  // A pixel in: at a line's very edge the one before would answer, and each switch of view would slip by a line.
  return view.state.doc.lineAt(view.lineBlockAtHeight(scroller.scrollTop + 1).from).number;
}

/** What every code surface has. */
export const surface: Extension = [
  // Only "\n" ends a line: a lone "\r" is a character of its line.
  EditorState.lineSeparator.of("\n"),
  // What is pasted or dropped ends its lines the same way.
  EditorView.clipboardInputFilter.of((text) => text.replace(/\r\n?/g, "\n")),
  EditorState.allowMultipleSelections.of(true),
  codeLook,
  codeColors(),
  looks,
  matchesField,
  hereField,
  drawSelection(),
  dropCursor(),
  rectangularSelection(),
  crosshairCursor(),
  bracketMatching(),
  highlightActiveLine(),
];

/**
 * What depends on whether it is typed in. `data-*` marks are where F6, Esc and the panel's busy check look: of two views
 * side by side, only the one the keyboard should land in is `main`.
 */
export function access(label: string, typed: boolean, wrap: boolean, keys?: readonly KeyBinding[], main = true): Extension {
  return [
    codeKeys(typed, keys),
    EditorState.readOnly.of(!typed),
    EditorView.contentAttributes.of({
      "aria-label": label,
      "aria-readonly": String(!typed),
      ...(typed ? { [FILE_EDITOR]: "" } : main ? { [CODE_SCROLL]: "" } : {}),
    }),
    wrap ? EditorView.lineWrapping : [],
  ];
}

/** Where `place` says, in a text of these lines. */
export function offsetOf(state: EditorState, place: Pick<Place, "line" | "column">): number {
  const line = lineIn(state, place.line);
  return Math.min(line.from + place.column - 1, line.to);
}
