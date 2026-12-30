// The bar over the selected lines and the box under them, on the code: they scroll with the lines and stay at them when the
// text changes. What is in each is drawn by React into the elements given here.

import type { editor, Selection } from "monaco-editor/editor/editor.api.js";
import type { CodeEditor, Monaco } from "../code/monaco";
import { putBetween, type Between } from "../code/zones";
import type { Drive } from "./attach";

/** Room left under the box when it opens. */
const UNDER = 8;

/** The first and last line of a selection. One that ends before a line's first letter does not have that line. */
export const linesOf = (s: Selection): [from: number, to: number] => [
  s.startLineNumber,
  s.endColumn === 1 && s.endLineNumber > s.startLineNumber ? s.endLineNumber - 1 : s.endLineNumber,
];

/** The person selected this, rather than typed it or had it moved for them. */
export const isPicked = (e: editor.ICursorSelectionChangedEvent) => (e.source === "mouse" || e.source === "keyboard") && e.oldModelVersionId === e.modelVersionId;

export interface OnCode {
  /** The box is open under the selected lines. */
  setOpen(open: boolean): void;
  /** What is selected is another. */
  selected(): void;
  /** The mouse is still selecting: what is selected is not settled. */
  readonly dragging: boolean;
  dispose(): void;
}

/** `settled`: the mouse is done selecting. */
export function driveOn(monaco: Monaco, on: CodeEditor, host: HTMLElement, { bar, box, onDrawn }: Pick<Drive, "bar" | "box" | "onDrawn">, settled: () => void): OnCode {
  const { ABOVE, BELOW } = monaco.editor.ContentWidgetPositionPreference;
  let dragging = false;
  let open = false;
  let under: Between | null = null;
  let shown = false;
  box.style.padding = "0.375rem 0";
  // It starts past the line numbers already.
  box.style.setProperty("--numbers", "0px");

  const widget: editor.IContentWidget = {
    getId: () => "zwiim.bar",
    getDomNode: () => bar,
    getPosition() {
      const s = on.getSelection();
      if (!s) return null;
      const last = linesOf(s)[1];
      // Where the selecting ended, which is where the person looks, however far along a long line.
      const head = s.getPosition();
      const position = head.lineNumber > last ? { lineNumber: last, column: on.getModel()!.getLineMaxColumn(last) } : head;
      return { position, preference: head.equals(s.getStartPosition()) ? [ABOVE, BELOW] : [BELOW, ABOVE] };
    },
  };
  /** Scroll until all of the box shows. */
  const reveal = () => {
    if (!under) return;
    const last = linesOf(on.getSelection()!)[1];
    const bottom = on.getBottomForLineNumber(last) + under.height + UNDER;
    const height = on.getLayoutInfo().height;
    if (bottom - on.getScrollTop() > height) on.setScrollTop(bottom - height);
  };
  const draw = () => {
    const s = on.getSelection();
    const wants = !!s && !s.isEmpty() && !open && !dragging;
    if (wants && !shown) on.addContentWidget(widget);
    else if (wants) on.layoutContentWidget(widget);
    else if (shown) on.removeContentWidget(widget);
    shown = wants;
    if (open && s) {
      const [, last] = linesOf(s);
      if (under) return under.move(last);
      under = putBetween(on, { afterLine: last, el: box, onTall: reveal });
      on.revealLine(last);
      // What is in it is on the page once this draw is done.
      queueMicrotask(onDrawn);
    } else if (under) {
      under.remove();
      under = null;
    }
  };

  const press = (e: MouseEvent) => {
    if (e.button !== 0 || box.contains(e.target as Node) || bar.contains(e.target as Node)) return;
    dragging = true;
    draw();
    const end = () => {
      window.removeEventListener("mouseup", end, true);
      dragging = false;
      if (!on.getModel()) return;
      draw();
      settled();
    };
    window.addEventListener("mouseup", end, true);
  };
  host.addEventListener("mousedown", press, true);

  // The composer shows the lines too, and grows for them: the last one selected stays in view over it.
  let height = on.getLayoutInfo().height;
  const layout = on.onDidLayoutChange((info) => {
    const was = height;
    height = info.height;
    const s = on.getSelection();
    if (height >= was || !s || s.isEmpty()) return;
    const top = on.getTopForLineNumber(s.positionLineNumber) - on.getScrollTop();
    // Only one that was in view: someone who scrolled away stays there.
    if (top < was && top >= 0) on.revealLine(s.positionLineNumber);
  });

  return {
    setOpen(next) {
      open = next;
      draw();
    },
    selected: draw,
    get dragging() {
      return dragging;
    },
    dispose() {
      host.removeEventListener("mousedown", press, true);
      layout.dispose();
      under?.remove();
      if (shown) on.removeContentWidget(widget);
      // Where it stood is this editor's: the next one that shows it places it anew.
      bar.removeAttribute("style");
    },
  };
}
