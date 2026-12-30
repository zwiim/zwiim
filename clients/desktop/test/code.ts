// The Editor's code, as tests see it: jsdom has no layout to type into, so typing goes through the editor.
import { act, screen } from "@testing-library/react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { beforeAll } from "vitest";
import { loadMonaco, type Monaco } from "@/panels/editor/code/monaco";

let monaco: Monaco;
// Reading all of Monaco takes seconds while the whole suite runs.
beforeAll(async () => {
  monaco = await loadMonaco();
}, 60_000);

const LF = 1;

/** The code named `name` ("Code of a.txt"). */
export function codeEditor(name: string): editor.ICodeEditor {
  const input = screen.getByRole("textbox", { name });
  const found = monaco.editor.getEditors().find((e) => e.getContainerDomNode().contains(input));
  if (!found) throw new Error(`no code named ${name}`);
  return found;
}
/** What draws it: the same one for as long as it is on screen. */
export const drawnBy = (name: string): object => codeEditor(name);

/** What the keyboard goes to in it. */
export const codeInput = (name: string) => screen.getByRole("textbox", { name });

export const codeText = (name: string) => codeEditor(name).getModel()!.getValue(LF);

/** Its lines, drawn or not. */
export const codeLines = (name: string) => codeEditor(name).getModel()!.getLinesContent();

/** The changes as they are drawn, one line each: the lines that went, where they were, among those that are there. */
export function drawnLines(name: string): string[] {
  const now = codeEditor(name);
  const both = monaco.editor.getDiffEditors().find((d) => d.getModifiedEditor() === now || d.getOriginalEditor() === now);
  if (!both) return codeLines(name);
  const [before, after] = [both.getModel()!.original.getLinesContent(), both.getModel()!.modified.getLinesContent()];
  const out: string[] = [];
  let at = 0;
  for (const c of both.getLineChanges() ?? []) {
    // One with nothing on a side ends at 0 there, and starts at the line before.
    const [came, went] = [c.modifiedEndLineNumber, c.originalEndLineNumber];
    const from = came ? c.modifiedStartLineNumber - 1 : c.modifiedStartLineNumber;
    out.push(...after.slice(at, from));
    if (went) out.push(...before.slice(c.originalStartLineNumber - 1, went));
    out.push(...after.slice(from, came || from));
    at = came || from;
  }
  return [...out, ...after.slice(at)];
}
export const drawnText = (name: string) => drawnLines(name).join("\n");

export const focusCode = (name: string) => act(() => codeEditor(name).focus());

/** Type `text` at `at` (an offset), or where the caret is. */
export function typeCode(name: string, text: string, at?: number): void {
  act(() => {
    const code = codeEditor(name);
    if (at !== undefined) code.setPosition(code.getModel()!.getPositionAt(at));
    code.trigger("keyboard", "type", { text });
  });
}

/** Monaco draws with the next frame, and shows what stands by the lines with it: this one. */
export const drawNow = (name: string) => act(() => void (codeEditor(name).render(true)));

/** Select from `anchor` to `head` (line and column, 1-based), as the mouse does. */
export function selectCode(name: string, anchor: [number, number], head: [number, number]): void {
  act(() => {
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
  const s = codeEditor(name).getSelection()!;
  return [[s.selectionStartLineNumber, s.selectionStartColumn], [s.positionLineNumber, s.positionColumn]];
}

/** Where the caret is, 1-based. */
export function caretOf(name: string): { line: number; column: number } {
  const { lineNumber, column } = codeEditor(name).getPosition()!;
  return { line: lineNumber, column };
}

export const undoCode = (name: string) => act(() => (codeEditor(name).getModel() as unknown as { undo(): void }).undo());

/** Long lines wrap in it. */
export const wraps = (name: string) => codeEditor(name).getRawOptions().wordWrap === "on";

/** The elements drawn with the look `look` (a class of `styles.css`). */
export function marked(name: string, look: string): HTMLElement[] {
  drawNow(name);
  return [...codeEditor(name).getContainerDomNode().querySelectorAll<HTMLElement>(`.${look}`)];
}
