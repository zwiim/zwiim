import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { BOM } from "@/constants";
import { languageFor } from "@/lib/highlight";
import { CODE_SCROLL, FILE_EDITOR } from "@/lib/panel-busy";
import type { FileTextProps } from "@/panels/files/FileText";
import { START, type Place } from "@/panels/files/place";
import { pickedAs, type Drive } from "../drive/attach";
import { driveOn, isPicked, linesOf, type OnCode } from "../drive/on-code";
import { languageOf } from "./coloring";
import { handFocusOn, isDrawnIn, takeFocus } from "./focus";
import { isJson, markProblems } from "./json";
import { putInMenu, type MenuItem } from "./menu";
import type { CodeEditor, Monaco } from "./monaco";
import { CODE, codeOptions, HAS_COLORS, minimap } from "./options";
import { putText, textIn } from "./put";
import { modelFor } from "./snippets";
import { indentOf, oneLine, tabOf, toDoc, toDocOffsets } from "./text";
import { useOverview } from "./use-overview";
import { WithMonaco } from "./WithMonaco";

/** How long Esc lets Tab leave the code: until another key. */
const LETS_TAB_LEAVE = "Escape";

type Props = FileTextProps & {
  /** What a screen reader calls it. */
  label: string;
  /** Long lines wrap. */
  wrap: boolean;
  /** Where the person is in the file: read when this mounts, kept up to date after. */
  place: RefObject<Place | null>;
  /** A new number starts undo afresh: what was typed was dropped. */
  epoch: number;
  /** A new `text` is the person's doing (Replace); else it came from disk. */
  mine: boolean;
  /** Asking about the selected lines. */
  drive?: Drive | null;
  /** What else its right-click menu has. */
  menu?: readonly MenuItem[];
};
const NONE: readonly MenuItem[] = [];

/**
 * A file in the Editor: `FileText`'s job, done by a code editor. With `onChange` it is typed in, with undo, several
 * carets and the file's own indent; without, it is read with a caret. It is one editor for as long as it is mounted, and
 * its text outlives it: props reach it as changes, so the caret and undo stay.
 */
export function CodeText(props: Props) {
  return <WithMonaco>{(monaco) => <Code monaco={monaco} {...props} />}</WithMonaco>;
}

function Code({ monaco, text, path, matches, current = 0, changes, bars = false, flash, onChange, onCaret, goTo, label, wrap, place, epoch, mine, drive, menu = NONE }: Props & { monaco: Monaco }) {
  const box = useRef<HTMLDivElement>(null);
  const code = useRef<editor.IStandaloneCodeEditor | null>(null);
  const onCode = useRef<OnCode | null>(null);
  const typed = !!onChange;
  const mark = text.startsWith(BOM) ? BOM : "";
  // A file with a "\r" inside a line is only read: typed in, it would lose it.
  const doc = useMemo(() => {
    const lines = toDoc(text.slice(mark.length));
    return lines.includes("\r") ? lines.split("\n").map(oneLine).join("\n") : lines;
  }, [text, mark]);
  const calls = useRef({ onChange, onCaret, drive, mark, menu });
  calls.current = { onChange, onCaret, drive, mark, menu };
  const lang = path ? languageFor(path) : null;
  // The file's own, as it was opened: typing does not change it.
  const indent = useMemo(() => indentOf(doc, lang), [lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const small = useOverview(doc);
  /** Marks that stay with their text as it changes, until they are drawn again. */
  const lineMarks = useRef<editor.IEditorDecorationsCollection | null>(null);
  const findMarks = useRef<editor.IEditorDecorationsCollection | null>(null);
  /** The text is being changed from outside, not typed. */
  const outside = useRef(false);

  const pick = (anew: boolean) => {
    const e = code.current!;
    const model = e.getModel()!;
    const n = pickedAs(anew);
    if (onCode.current?.dragging) return;
    const selection = e.getSelection()!;
    const [from, to] = linesOf(selection);
    const rows = Array.from({ length: to - from + 1 }, (_, i) => ({ kind: "ctx" as const, text: model.getLineContent(from + i) }));
    calls.current.drive?.onPick({ from, to, rows, caret: selection.isEmpty(), n });
  };

  /** `next` from outside: as one step of undo, apart from what is typed. */
  const put = (e: editor.IStandaloneCodeEditor, next: string) => {
    outside.current = true;
    const changed = putText(monaco, e, next, true);
    outside.current = false;
    if (!changed) return;
    const { lineNumber, column } = e.getPosition()!;
    calls.current.onCaret?.(lineNumber, column);
    onCode.current?.selected();
    pick(false);
  };
  const fresh = () => {
    const model = modelFor(monaco, doc, languageOf(monaco, path ?? ""), path ?? "");
    model.setEOL(monaco.editor.EndOfLineSequence.LF);
    return model;
  };

  const seen = useRef(epoch);
  useLayoutEffect(() => {
    const at = place.current;
    const kept = at?.kept && !at.kept.model.isDisposed() ? at.kept : null;
    const model = kept?.model ?? fresh();
    if (kept && kept.epoch !== epoch) model.setValue(doc);
    place.current = { ...START, ...at, kept: { model, epoch } };
    model.updateOptions({ tabSize: tabOf(indent), indentSize: tabOf(indent), insertSpaces: indent !== "\t" });
    const e = monaco.editor.create(box.current!, { model, ...codeOptions({ label, typed, wrap }), ...minimap(small) });
    code.current = e;
    isDrawnIn(box.current!, e);
    if (drive) onCode.current = driveOn(monaco, e, box.current!, drive, () => pick(false));

    if (at) {
      // The place is one in the text as it is now.
      put(e, doc);
      const position = model.validatePosition({ lineNumber: at.line, column: at.column });
      e.setPosition(position);
      calls.current.onCaret?.(position.lineNumber, position.column);
      if (at.top) e.setScrollTop(e.getTopForLineNumber(at.top), monaco.editor.ScrollType.Immediate);
      else e.revealLineInCenter(position.lineNumber, monaco.editor.ScrollType.Immediate);
    }
    e.onDidChangeModelContent((c) => {
      if (!outside.current && !c.isFlush) calls.current.onChange?.(calls.current.mark + textIn(model));
    });
    e.onDidChangeCursorSelection((s) => {
      const { positionLineNumber: line, positionColumn: column } = s.selection;
      place.current = { ...START, ...place.current, line, column };
      if (!outside.current) calls.current.onCaret?.(line, column);
      onCode.current?.selected();
      pick(isPicked(s));
    });
    e.onDidScrollChange((s) => {
      if (s.scrollTopChanged) place.current = { ...START, ...place.current, top: e.getVisibleRanges()[0]?.startLineNumber ?? 1 };
    });
    // Tab types an indent; after Esc it goes on to the next control, as it does where nothing is typed.
    e.onKeyDown((k) => {
      if (calls.current.onChange && k.browserEvent.key !== "Tab" && k.browserEvent.key !== "Shift") e.updateOptions({ tabFocusMode: k.browserEvent.key === LETS_TAB_LEAVE });
    });
    pick(false);
    takeFocus(e);
    return () => {
      handFocusOn(e);
      onCode.current?.dispose();
      onCode.current = null;
      code.current = null;
      lineMarks.current = null;
      findMarks.current = null;
      // The text is the viewer's to dispose of: what was typed can be taken back when the file is drawn again.
      e.dispose();
    };
    // One editor for as long as it is mounted; every prop has its own effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const e = code.current!;
    if (seen.current !== epoch) {
      seen.current = epoch;
      put(e, doc);
      // The same text again, with nothing to undo.
      const [selections, top] = [e.getSelections()!, e.getScrollTop()];
      outside.current = true;
      e.getModel()!.setValue(doc);
      e.setSelections(selections);
      e.setScrollTop(top, monaco.editor.ScrollType.Immediate);
      outside.current = false;
      place.current = { ...START, ...place.current, kept: { model: e.getModel()!, epoch } };
    } else put(e, doc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, epoch, mine]);

  useLayoutEffect(() => code.current!.updateOptions(codeOptions({ label, typed, wrap })), [label, typed, wrap]);
  useLayoutEffect(() => code.current!.updateOptions(minimap(small)), [small]);

  // What is only read may be the start of a longer file.
  const checked = typed && !!path && isJson(path);
  useEffect(() => {
    if (!checked) return;
    const marks = markProblems(monaco, code.current!.getModel()!, path!);
    return () => marks.dispose();
  }, [monaco, checked, path]);

  const inMenu = menu.map((item) => item.id).join();
  useLayoutEffect(() => {
    const items = calls.current.menu.map((item) => ({ ...item, run: () => calls.current.menu.find((now) => now.id === item.id)?.run() }));
    const put = putInMenu(monaco, code.current!, items);
    return () => put.dispose();
  }, [monaco, inMenu]);

  const open = !!drive?.open;
  useLayoutEffect(() => onCode.current?.setOpen(open), [open]);

  useLayoutEffect(() => {
    lineMarks.current ??= code.current!.createDecorationsCollection();
    lineMarks.current.set(looksOf(monaco, code.current!.getModel()!.getLineCount(), changes, bars, flash));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changes, bars, flash, doc, epoch]);

  const found = useMemo(() => {
    const off = mark.length;
    return toDocOffsets(text, matches ?? []).map((m) => ({ ...m, start: m.start - off, end: m.end - off }));
  }, [text, matches, mark]);
  useEffect(() => {
    const e = code.current!;
    const model = e.getModel()!;
    findMarks.current ??= e.createDecorationsCollection();
    const rangeOf = (m: { start: number; end: number }) => monaco.Range.fromPositions(model.getPositionAt(m.start), model.getPositionAt(m.end));
    findMarks.current.set(found.filter((m) => m.start < m.end).map((m) => ({ range: rangeOf(m), options: { inlineClassName: m === found[current] ? "code-match code-match-here" : "code-match" } })));
    const at = found[current];
    // Typing with find open stays where it is.
    if (at && !e.hasTextFocus()) e.revealRangeInCenter(rangeOf(at), monaco.editor.ScrollType.Immediate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, current, epoch]);

  useEffect(() => {
    if (!goTo || place.current?.went === goTo.n) return;
    place.current = { ...START, ...place.current, went: goTo.n };
    goToLine(monaco, code.current!, goTo.line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo?.n, goTo?.line]);

  return (
    <div
      ref={box}
      className={`${HAS_COLORS} min-h-0 min-w-0 flex-1`}
      data-testid="file-content"
      {...{ [CODE]: "", [typed ? FILE_EDITOR : CODE_SCROLL]: "" }}
    />
  );
}

/** Put the caret on `line` (1-based; past the end, the last) and show it, marked until the caret moves on. */
export function goToLine(monaco: Monaco, e: CodeEditor, line: number): void {
  const lineNumber = Math.max(1, Math.min(line, e.getModel()!.getLineCount()));
  e.setPosition({ lineNumber, column: 1 });
  e.revealLineInCenter(lineNumber, monaco.editor.ScrollType.Immediate);
  const here = e.createDecorationsCollection([{ range: new monaco.Range(lineNumber, 1, lineNumber, 1), options: { isWholeLine: true, className: "code-here" } }]);
  const moved = e.onDidChangeCursorPosition(() => {
    here.clear();
    moved.dispose();
  });
}

/** Changed lines get a bar beside their numbers (or a tint), removals a red rule, and lines that just changed glow once. */
function looksOf(monaco: Monaco, lines: number, changes: FileTextProps["changes"], bars: boolean, flash: FileTextProps["flash"]): editor.IModelDeltaDecoration[] {
  const { MinimapPosition, OverviewRulerLane } = monaco.editor;
  const seen = (color: string) => ({ minimap: { color: { id: color }, position: MinimapPosition.Gutter }, overviewRuler: { color: { id: color }, position: OverviewRulerLane.Left } });
  const on = (i: number, options: editor.IModelDecorationOptions) => ({ range: new monaco.Range(i + 1, 1, i + 1, 1), options: { isWholeLine: true, ...options } });
  const real = (at: Iterable<number>) => [...at].filter((i) => i < lines);
  return [
    ...real(changes?.added ?? []).map((i) =>
      on(i, { ...(bars ? { linesDecorationsClassName: "code-changed" } : { className: "code-added", lineNumberClassName: "code-added-number" }), ...seen("minimapGutter.addedBackground") }),
    ),
    ...real(changes?.removedBefore ?? []).map((i) => on(i, { className: "code-removed-above", lineNumberClassName: "code-removed-above", ...seen("minimapGutter.deletedBackground") })),
    ...real(flash ?? []).map((i) => on(i, { className: "code-flash" })),
  ];
}
