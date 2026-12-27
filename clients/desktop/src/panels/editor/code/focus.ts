import { EditorView } from "@codemirror/view";

/** Focus `el`. Code gets it through its editor: focused as any element, the browser puts a caret of its own in place of what is selected. */
export function focusOn(el: HTMLElement | null | undefined): void {
  const view = el?.classList.contains("cm-content") ? EditorView.findFromDOM(el) : null;
  if (view) view.focus();
  else el?.focus();
}
