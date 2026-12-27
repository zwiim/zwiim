import { EditorView } from "@codemirror/view";

/** Focus `el`. Code gets it through its editor: focused as any element, the browser puts a caret of its own in place of what is selected. */
export function focusOn(el: HTMLElement | null | undefined): void {
  const view = el?.classList.contains("cm-content") ? EditorView.findFromDOM(el) : null;
  if (view) view.focus();
  else el?.focus();
}

let handed = false;
/** Code with focus goes away: the code drawn in its place, in this same draw, takes it (`takeFocus`). */
export function handFocusOn(view: EditorView): void {
  if (!view.hasFocus) return;
  handed = true;
  queueMicrotask(() => (handed = false));
}
export function takeFocus(view: EditorView): void {
  if (!handed) return;
  handed = false;
  view.focus();
}
