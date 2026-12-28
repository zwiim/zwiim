import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { history, historyField, isolateHistory } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { languageFor, useHighlighted } from "@/lib/highlight";
import { cn } from "@/lib/utils";
import { COLOR_SETTLE_MS, lineColorer, useSettled, type FileTextProps } from "@/panels/files/FileText";
import { CHANGE_BAR, LINE_FLASH, REMOVAL_RULE } from "@/panels/files/looks";
import { START, type Place } from "@/panels/files/place";
import { driving, isDragging, pickedLines, pickNumber, setBox, type Drive } from "../drive/attach";
import { handFocusOn, takeFocus } from "./focus";
import { setColors } from "./colors";
import { guides } from "./guides";
import { overview } from "./overview";
import { useOverview } from "./use-overview";
import { access, goToLine, lineColumn, lineLook, offsetOf, setMatches, surface, topLine, type LineLook } from "./surface";
import { changesBetween, indentOf, toDoc, toDocOffsets } from "./text";

const withHistory = { history: historyField };
const NONE: Extension = [];

/**
 * A file in the Editor: `FileText`'s job, done by a code editor. With `onChange` it is typed in, with undo, several
 * carets and the file's own indent; without, it is read with a caret. It is one view for as long as it is mounted:
 * props reach it as changes, so the caret and undo stay.
 */
export function CodeText({
  text,
  path,
  matches,
  current = 0,
  changes,
  bars = false,
  flash,
  onChange,
  onCaret,
  goTo,
  label,
  wrap,
  place,
  epoch,
  mine,
  drive,
}: FileTextProps & {
  /** What a screen reader calls it. */
  label: string;
  /** Long lines wrap. */
  wrap: boolean;
  /** Where the person is in the file: read when this mounts, kept up to date after. */
  place: RefObject<Place | null>;
  /** A new number starts undo afresh: what was typed was dropped. */
  epoch: number;
  /** A new `text` is the person's doing (Replace), so undo takes it back; else it came from disk. */
  mine: boolean;
  /** Asking about the selected lines. */
  drive?: Drive | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const calls = useRef({ onChange, onCaret, drive });
  calls.current = { onChange, onCaret, drive };
  const typed = !!onChange;
  const doc = useMemo(() => toDoc(text), [text]);
  const lang = path ? languageFor(path) : null;
  // The file's own, as it was opened: typing does not change it.
  const indent = useMemo(() => indentOf(doc, lang), [lang]); // eslint-disable-line react-hooks/exhaustive-deps

  const how = useMemo(() => access(label, typed, wrap), [label, typed, wrap]);
  const look = useMemo(() => lineLook.of(looksOf(changes, bars, flash)), [changes, bars, flash]);
  const small = useOverview(doc) ? overview : NONE;
  const parts = useRef({ how: new Compartment(), look: new Compartment(), small: new Compartment() });
  const latest = useRef({ how, look, small });
  latest.current = { how, look, small };

  const pick = (state: EditorState, u?: ViewUpdate) => {
    const n = pickNumber(u);
    if (isDragging(state)) return;
    const [from, to] = pickedLines(state);
    const rows = Array.from({ length: to - from + 1 }, (_, i) => ({ kind: "ctx" as const, text: state.doc.line(from + i).text }));
    calls.current.drive?.onPick({ from, to, rows, caret: state.selection.main.empty, n });
  };

  const make = (start: string, undo?: Place["undo"]): EditorState => {
    const extensions: Extension = [
      surface,
      drive ? driving(drive) : [],
      history(),
      indentUnit.of(indent),
      EditorState.tabSize.of(indent === "\t" ? 4 : indent.length),
      lineColumn(
        (i) => String(i + 1),
        (s) => String(s.doc.lines),
      ),
      parts.current.how.of(latest.current.how),
      parts.current.look.of(latest.current.look),
      guides(indent, indent === "\t" ? 4 : indent.length),
      parts.current.small.of(latest.current.small),
      EditorView.updateListener.of((u) => {
        const { head } = u.state.selection.main;
        const line = u.state.doc.lineAt(head);
        if (u.docChanged || u.selectionSet) {
          const column = head - line.from + 1;
          place.current = { ...START, ...place.current, line: line.number, column };
          calls.current.onCaret?.(line.number, column);
        }
        if (u.docChanged || u.selectionSet || (isDragging(u.startState) && !isDragging(u.state))) pick(u.state, u);
        if (u.docChanged && !u.transactions.every((t) => t.annotation(Transaction.remote))) calls.current.onChange?.(u.state.doc.toString());
      }),
    ];
    return undo ? EditorState.fromJSON(undo.state, { extensions }, withHistory) : EditorState.create({ doc: start, extensions });
  };

  /** Make `next` the text by what differs, so the caret, undo and scroll stay. */
  const put = (v: EditorView, next: string, undoable: boolean) => {
    const specs = changesBetween(v.state.doc, next);
    if (!specs.length) return;
    const changes = v.state.changes(specs);
    v.dispatch({
      changes,
      // Lines put in right at the caret go before it: it stays on its line.
      selection: v.state.selection.map(changes, 1),
      // A Replace is one step of undo, however soon after another.
      annotations: [Transaction.addToHistory.of(undoable), Transaction.remote.of(true), ...(undoable ? [isolateHistory.of("full")] : [])],
    });
  };

  const seen = useRef(epoch);
  useLayoutEffect(() => {
    const at = place.current;
    const v = new EditorView({ state: make(doc, at?.undo), parent: box.current! });
    view.current = v;
    put(v, doc, false);
    if (at) {
      const anchor = offsetOf(v.state, at);
      const show = at.top
        ? EditorView.scrollIntoView(offsetOf(v.state, { line: at.top, column: 1 }), { y: "start", yMargin: 0 })
        : EditorView.scrollIntoView(anchor, { y: "center" });
      v.dispatch({ selection: { anchor }, effects: at.top === 1 ? [] : show });
    }
    const scrolled = () => {
      place.current = { ...START, ...place.current, top: topLine(v) };
    };
    pick(v.state);
    takeFocus(v);
    v.scrollDOM.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      v.scrollDOM.removeEventListener("scroll", scrolled);
      handFocusOn(v);
      const undo = { doc: v.state.doc.toString(), state: v.state.toJSON(withHistory) };
      place.current = { ...START, ...place.current, undo };
      v.destroy();
      view.current = null;
    };
    // One view for as long as it is mounted; every prop has its own effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const v = view.current!;
    if (seen.current !== epoch) {
      seen.current = epoch;
      put(v, doc, false);
      const { selection } = v.state;
      v.setState(make(doc));
      v.dispatch({ selection });
    } else put(v, doc, mine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, epoch]);

  useLayoutEffect(() => view.current!.dispatch({ effects: parts.current.how.reconfigure(how) }), [how]);
  useLayoutEffect(() => view.current!.dispatch({ effects: parts.current.look.reconfigure(look) }), [look]);
  useLayoutEffect(() => view.current!.dispatch({ effects: parts.current.small.reconfigure(small) }), [small]);

  const open = !!drive?.open;
  useLayoutEffect(() => {
    const v = view.current!;
    const { to } = v.state.selection.main;
    v.dispatch({ effects: [setBox.of(open), ...(open ? [EditorView.scrollIntoView(to)] : [])] });
  }, [open, epoch]);

  // Colored once typing settles, the whole file at once.
  const settled = useSettled(doc, COLOR_SETTLE_MS);
  const [tokens] = useHighlighted(
    useMemo(() => [settled], [settled]),
    lang,
  );
  useLayoutEffect(() => view.current!.dispatch({ effects: setColors.of(lineColorer(tokens)) }), [tokens, epoch]);

  const marks = useMemo(() => toDocOffsets(text, matches ?? []), [text, matches]);
  useEffect(() => {
    const v = view.current!;
    const at = marks[current];
    v.dispatch({
      effects: [
        setMatches.of({ matches: marks, current }),
        // Typing with find open stays where it is.
        ...(at && !v.hasFocus && at.end <= v.state.doc.length ? [EditorView.scrollIntoView(at.start, { y: "center" })] : []),
      ],
    });
  }, [marks, current, epoch]);

  useEffect(() => {
    if (!goTo || place.current?.went === goTo.n) return;
    place.current = { ...START, ...place.current, went: goTo.n };
    goToLine(view.current!, goTo.line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo?.n, goTo?.line]);

  return <div ref={box} className="min-h-0 min-w-0 flex-1 font-mono text-code" data-testid="file-content" />;
}

/** Changed lines get a bar beside their numbers (or a tint), removals a red rule, and lines that just changed glow once. */
function looksOf(changes: FileTextProps["changes"], bars: boolean, flash: FileTextProps["flash"]): (i: number) => LineLook {
  return (i) => {
    const added = !!changes?.added.has(i);
    const removed = changes?.removedBefore.has(i) && REMOVAL_RULE;
    return {
      text: cn(!bars && added && "bg-add", removed, flash?.has(i) && LINE_FLASH),
      number: cn(added && (bars ? CHANGE_BAR : "bg-add text-done"), removed),
      changed: bars && added,
    };
  };
}
