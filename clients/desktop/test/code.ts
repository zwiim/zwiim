// The Editor's code surface, as tests see it: jsdom has no layout to type into, so typing goes through the view.
import { act, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";

/** The code named `name` ("Code of a.txt"). */
export function codeView(name: string): EditorView {
  const view = EditorView.findFromDOM(screen.getByRole("textbox", { name }));
  if (!view) throw new Error(`no code view named ${name}`);
  return view;
}

export const codeText = (name: string) => codeView(name).state.doc.toString();

/** Its lines, drawn or not. */
export const codeLines = (name: string) => codeView(name).state.doc.toJSON();

/** Type `text` at `at` (an offset), or where the caret is. */
export function typeCode(name: string, text: string, at?: number): void {
  act(() => {
    const view = codeView(name);
    if (at !== undefined) view.dispatch({ selection: { anchor: at } });
    view.dispatch(view.state.replaceSelection(text), { userEvent: "input.type" });
  });
}

/** Put the caret on `line` (1-based), `column` letters in. */
export function caretTo(name: string, line: number, column = 1): void {
  act(() => {
    const view = codeView(name);
    view.dispatch({ selection: { anchor: view.state.doc.line(line).from + column - 1 }, userEvent: "select" });
  });
}

/** Where the caret is, 1-based. */
export function caretOf(name: string): { line: number; column: number } {
  const { doc, selection } = codeView(name).state;
  const line = doc.lineAt(selection.main.head);
  return { line: line.number, column: selection.main.head - line.from + 1 };
}
