import { EditorView } from "@codemirror/view";
import type { CodeEditor } from "./monaco";

/** Each code editor by the element it is drawn in. */
const drawnIn = new WeakMap<Element, CodeEditor>();
export function isDrawnIn(el: Element, editor: CodeEditor): void {
  drawnIn.set(el, editor);
}
export const editorOf = (el: Element): CodeEditor | null => drawnIn.get(el) ?? null;

/** Focus `el`. Code gets it through its editor, which has an input of its own to type in. */
export function focusOn(el: HTMLElement | null | undefined): void {
  const editor = el && editorOf(el);
  if (editor) return editor.focus();
  const view = el?.classList.contains("cm-content") ? EditorView.findFromDOM(el) : null;
  if (view) view.focus();
  else el?.focus();
}

/** What code can be focused by, whichever way it is drawn. */
type Code = CodeEditor | EditorView;
const hasFocus = (code: Code) => ("hasTextFocus" in code ? code.hasTextFocus() : code.hasFocus);

let handed = false;
/** Code with focus goes away: the code drawn in its place, in this same draw, takes it (`takeFocus`). */
export function handFocusOn(code: Code): void {
  if (!hasFocus(code)) return;
  handed = true;
  queueMicrotask(() => (handed = false));
}
export function takeFocus(code: Code): void {
  if (!handed) return;
  handed = false;
  code.focus();
}
