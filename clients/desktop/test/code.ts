// The Editor's code, as tests see it: jsdom has no layout to type into, so typing goes through the editor.
import { act, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { beforeAll } from "vitest";
import { editorOf } from "@/panels/editor/code/focus";
import { loadMonaco, type Monaco } from "@/panels/editor/code/monaco";

let monaco: Monaco;
// Reading all of Monaco takes seconds while the whole suite runs.
beforeAll(async () => {
  monaco = await loadMonaco();
}, 60_000);

const LF = 1;

/** The code named `name` ("Code of a.txt"). */
export function codeEditor(name: string): editor.ICodeEditor {
  const host = screen.getByRole("textbox", { name }).closest("[data-code]");
  const found = host && editorOf(host);
  if (!found) throw new Error(`no code named ${name}`);
  return found;
}
/** The changes, until they are drawn by Monaco too. */
export function codeView(name: string): EditorView {
  const view = EditorView.findFromDOM(screen.getByRole("textbox", { name }));
  if (!view) throw new Error(`no code view named ${name}`);
  return view;
}
const old = (name: string) => EditorView.findFromDOM(screen.getByRole("textbox", { name }));

/** What draws it: the same one for as long as it is on screen. */
export const drawnBy = (name: string): object => old(name) ?? codeEditor(name);

/** What the keyboard goes to in it. */
export const codeInput = (name: string) => screen.getByRole("textbox", { name });

export const codeText = (name: string) => old(name)?.state.doc.toString() ?? codeEditor(name).getModel()!.getValue(LF);

/** Its lines, drawn or not. */
export const codeLines = (name: string) => old(name)?.state.doc.toJSON() ?? codeEditor(name).getModel()!.getLinesContent();

export const focusCode = (name: string) => act(() => (old(name) ?? codeEditor(name)).focus());

/** Type `text` at `at` (an offset), or where the caret is. */
export function typeCode(name: string, text: string, at?: number): void {
  act(() => {
    const code = codeEditor(name);
    if (at !== undefined) code.setPosition(code.getModel()!.getPositionAt(at));
    code.trigger("keyboard", "type", { text });
  });
}

/** Monaco draws with the next frame, and shows what stands by the lines with it: this one. */
export const drawNow = (name: string) => act(() => void (old(name) ?? codeEditor(name).render(true)));

/** Select from `anchor` to `head` (line and column, 1-based), as the mouse does. */
export function selectCode(name: string, anchor: [number, number], head: [number, number]): void {
  act(() => {
    const view = old(name);
    if (view) {
      const at = ([line, column]: [number, number]) => view.state.doc.line(line).from + column - 1;
      return view.dispatch({ selection: { anchor: at(anchor), head: at(head) }, userEvent: "select" });
    }
    const code = codeEditor(name);
    code.setSelection(new monaco.Selection(...anchor, ...head), "mouse");
  });
  drawNow(name);
}

/** Select from line `from` to the end of line `to`. */
export const selectLines = (name: string, from: number, to: number) => selectCode(name, [from, 1], [to, codeLines(name)[to - 1]!.length + 1]);

/** Put the caret on `line` (1-based), `column` letters in. */
export const caretTo = (name: string, line: number, column = 1) => selectCode(name, [line, column], [line, column]);

/** What is selected: where it starts and ends, line and column. */
export function selectedIn(name: string): [[number, number], [number, number]] {
  const view = old(name);
  if (view) {
    const { doc, selection } = view.state;
    const at = (o: number): [number, number] => [doc.lineAt(o).number, o - doc.lineAt(o).from + 1];
    return [at(selection.main.anchor), at(selection.main.head)];
  }
  const s = codeEditor(name).getSelection()!;
  return [[s.selectionStartLineNumber, s.selectionStartColumn], [s.positionLineNumber, s.positionColumn]];
}

/** Where the caret is, 1-based. */
export function caretOf(name: string): { line: number; column: number } {
  const view = old(name);
  if (view) {
    const { doc, selection } = view.state;
    const line = doc.lineAt(selection.main.head);
    return { line: line.number, column: selection.main.head - line.from + 1 };
  }
  const { lineNumber, column } = codeEditor(name).getPosition()!;
  return { line: lineNumber, column };
}

export const undoCode = (name: string) => act(() => (codeEditor(name).getModel() as unknown as { undo(): void }).undo());

/** Long lines wrap in it. */
export const wraps = (name: string) => old(name)?.contentDOM.classList.contains("cm-lineWrapping") ?? codeEditor(name).getRawOptions().wordWrap === "on";

/** The elements drawn with the look `look` (a class of `styles.css`). */
export function marked(name: string, look: string): HTMLElement[] {
  drawNow(name);
  return [...codeEditor(name).getContainerDomNode().querySelectorAll<HTMLElement>(`.${look}`)];
}
