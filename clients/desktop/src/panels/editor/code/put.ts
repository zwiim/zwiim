import type { editor } from "monaco-editor/editor/editor.api.js";
import type { CodeEditor, Model, Monaco } from "./monaco";
import { changesBetween, movedBy } from "./text";

/** A model's text, its lines ending in "\n" whatever the system's own ending is. */
export const textIn = (model: Model): string => model.getValue(1);

/**
 * Make `next` the text of `on` by what differs, so its carets and the lines on screen stay. `undoable`: as one step of undo.
 * Where something can be undone it must be: what was typed before would be taken back at places that have moved. False when
 * nothing differs.
 */
export function putText(monaco: Monaco, on: CodeEditor, next: string, undoable: boolean): boolean {
  const model = on.getModel()!;
  const edits = changesBetween(textIn(model), next);
  if (!edits.length) return false;
  const selections = on.getSelections()!.map((s) => [s.getSelectionStart(), s.getPosition()].map((p) => movedBy(edits, model.getOffsetAt(p))));
  const first = on.getVisibleRanges()[0]?.startLineNumber ?? 1;
  const above = on.getScrollTop() - on.getTopForLineNumber(first);
  const top = movedBy(edits, model.getOffsetAt({ lineNumber: first, column: 1 }));
  const at = (offset: number) => model.getPositionAt(offset);
  const changes: editor.IIdentifiedSingleEditOperation[] = edits.map(({ from, to, insert }) => ({ range: monaco.Range.fromPositions(at(from), at(to)), text: insert }));
  if (undoable) {
    model.pushStackElement();
    model.pushEditOperations(on.getSelections(), changes, () => null);
    model.pushStackElement();
  } else model.applyEdits(changes);
  on.setSelections(selections.map(([a, b]) => monaco.Selection.fromPositions(at(a!), at(b!))));
  on.setScrollTop(on.getTopForLineNumber(at(top).lineNumber) + above, monaco.editor.ScrollType.Immediate);
  return true;
}
