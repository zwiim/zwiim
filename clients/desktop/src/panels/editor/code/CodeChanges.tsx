import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, type KeyBinding } from "@codemirror/view";
import type { FindMatch } from "@zwiim/preview";
import { revealStep, type FileLine } from "@zwiim/sdk";
import { languageFor } from "@/lib/highlight";
import type { DiffLayout } from "@/lib/prefs";
import { wordHighlights } from "@/panels/diff/word-diff";
import { useLineColors } from "@/panels/FileChanges";
import { textChange } from "@/panels/files/FileText";
import { START, type Place } from "@/panels/files/place";
import { setColors, type LineColors } from "./colors";
import { carryIndex, carryOpened, indexOfLine, lineOfIndex, rowAt, rowsOf, type Opened, type Row } from "./rows";
import { access, goToLine, lineColumn, lineIn, lineLook, setMatches, surface, topLine, type LineLook } from "./surface";

/** Lines shown around one that was gone to in a fold. */
const AROUND = 3;
const SIGN: Record<Row["kind"], string> = { add: "+", del: "−", ctx: "", fold: "" };
const LOOK: Record<Row["kind"], LineLook> = {
  add: { text: "bg-add", number: "bg-add text-done", mark: "bg-done/25" },
  del: { text: "bg-del", number: "bg-del text-destructive", mark: "bg-destructive/25" },
  ctx: {},
  fold: { text: "bg-muted text-muted-foreground cursor-pointer hover:text-foreground", number: "bg-muted" },
};

const textOf = (rows: readonly Row[]) => rows.map((r) => r.text).join("\n");
const numberOf = (row: Row | undefined) => (row && row.kind !== "fold" && row.line.new !== null ? String(row.line.new) : "");

/** What a screen reader hears on reaching a row, before the line itself. */
function spoken(row: Row): string {
  if (row.kind === "fold") return `${row.text}. Enter shows them.`;
  if (row.kind === "del") return "Removed line";
  return `${row.kind === "add" ? "Added line" : "Line"} ${row.line.new}`;
}

/**
 * A file's changes in the Editor: a document of its rows, read with a caret. Removed lines are lines like any other, so
 * they can be walked, selected and copied; a fold is a line that Enter, Space or a click opens.
 */
export function CodeChanges({
  path,
  lines,
  label,
  testId,
  note,
  wrap,
  place,
  matches,
  current,
  goTo,
  onCaret,
}: {
  path: string;
  /** The whole comparison: kept, removed and added lines. */
  lines: readonly FileLine[];
  layout: DiffLayout;
  /** What a screen reader calls it. */
  label: string;
  testId: string;
  /** Said over the lines. */
  note?: string;
  wrap: boolean;
  place: RefObject<Place | null>;
  /** Find's matches, as offsets in the text of `lines`, folded or not. */
  matches: readonly FindMatch[];
  current: number;
  /** A line of the file (1-based) to go to; a new `n` goes there again. */
  goTo?: { line: number; n: number };
  /** The file's line and the column the caret is on, as it moves. */
  onCaret?(line: number, column: number): void;
}) {
  const [folds, setFolds] = useState<{ lines: readonly FileLine[]; opened: Opened }>({ lines, opened: {} });
  // The caret, as a line of the comparison it was last seen in.
  const spot = useRef({ lines, i: 0, column: 1 });
  // The file changed: what was open stays open.
  if (folds.lines !== lines) setFolds({ lines, opened: carryOpened(folds.lines, folds.opened, lines) });
  const { opened } = folds;
  const rows = useMemo(() => rowsOf(lines, opened), [lines, opened]);
  const drawn = useMemo(() => rows.flatMap((r) => (r.kind === "fold" ? [] : [r.line])), [rows]);
  const colors = useLineColors(drawn, languageFor(path));
  const words = useMemo(() => wordHighlights(drawn), [drawn]);

  const box = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  /** A line of the comparison to go to once its fold is open. */
  const goingTo = useRef<number | null>(null);
  const parts = useRef({ how: new Compartment(), look: new Compartment() });
  const now = useRef({ rows, lines, onCaret });
  now.current.onCaret = onCaret;

  /** Open the fold `row`: a step of it, or as far as line `i`. */
  const open = (row: Row & { kind: "fold" }, i?: number) =>
    setFolds((f) => {
      const shown = f.opened[row.at] ?? 0;
      const more = Math.max(shown + revealStep(row.count), i === undefined ? 0 : i - row.at + 1 + AROUND);
      return { ...f, opened: { ...f.opened, [row.at]: more } };
    });
  /** Show line `i` of the comparison, opening its fold; false until it is open. */
  const reach = (i: number): boolean => {
    const row = now.current.rows[rowAt(now.current.rows, i)];
    if (row?.kind !== "fold") return true;
    open(row, i);
    return false;
  };

  /** The caret is where it is in the rows: keep it as a line of the comparison, and of the file. */
  const settle = (v: EditorView) => {
    const { head } = v.state.selection.main;
    const at = v.state.doc.lineAt(head);
    const row = now.current.rows[at.number - 1];
    if (!row) return;
    const column = head - at.from + 1;
    const line = lineOfIndex(now.current.lines, row.i);
    spot.current = { lines: now.current.lines, i: row.i, column };
    place.current = { ...START, ...place.current, line, column, top: 0 };
    now.current.onCaret?.(line, column);
  };

  const how = useMemo(() => {
    const openHere = (v: EditorView) => {
      const row = now.current.rows[v.state.doc.lineAt(v.state.selection.main.head).number - 1];
      if (row?.kind !== "fold") return false;
      open(row);
      return true;
    };
    const keys: KeyBinding[] = [
      { key: "Enter", run: openHere },
      { key: "Space", run: openHere },
    ];
    return access(label, false, wrap, keys);
  }, [label, wrap]);

  const lookNow = (): Extension =>
    lineLook.of((i) => {
      const row = now.current.rows[i];
      if (!row) return {};
      return row.kind === "fold" ? LOOK.fold : { ...LOOK[row.kind], marks: words.get(row.line) };
    });
  const colorsNow = (): LineColors => (i) => {
    const row = now.current.rows[i];
    return row && row.kind !== "fold" ? (colors.get(row.line) ?? null) : null;
  };

  useLayoutEffect(() => {
    const at = place.current;
    const firstChange = rows.findIndex((r) => r.kind === "add" || r.kind === "del");
    const start = at ? rowAt(rows, indexOfLine(lines, at.line)) : Math.max(0, firstChange);
    const doc = textOf(rows);
    const v = new EditorView({
      parent: box.current!,
      state: EditorState.create({
        doc,
        extensions: [
          surface,
          parts.current.how.of(how),
          parts.current.look.of(lookNow()),
          lineColumn(
            (i) => numberOf(now.current.rows[i]),
            () => String(now.current.lines.length),
          ),
          lineColumn(
            (i) => SIGN[now.current.rows[i]?.kind ?? "ctx"],
            () => SIGN.add,
          ),
          EditorView.domEventHandlers({
            mousedown: (e, on) => {
              const line = e.target instanceof Element ? e.target.closest<HTMLElement>(".cm-line") : null;
              if (!line || e.button !== 0) return false;
              const row = now.current.rows[on.state.doc.lineAt(on.posAtDOM(line)).number - 1];
              if (row?.kind !== "fold") return false;
              e.preventDefault();
              open(row);
              return true;
            },
          }),
          // Said as the caret reaches a row of another kind or number; not when the file changes under it.
          EditorState.transactionExtender.of((tr) => {
            if (!tr.selection || !tr.isUserEvent("select")) return null;
            const from = tr.startState.doc.lineAt(tr.startState.selection.main.head).number;
            const to = tr.newDoc.lineAt(tr.newSelection.main.head).number;
            const row = now.current.rows[to - 1];
            return from === to || !row ? null : { effects: EditorView.announce.of(spoken(row)) };
          }),
          EditorView.clipboardOutputFilter.of((_, state) =>
            state.selection.ranges
              .flatMap((r) => {
                const out: string[] = [];
                for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) {
                  const line = state.doc.line(n);
                  if (now.current.rows[n - 1]?.kind !== "fold") out.push(state.sliceDoc(Math.max(r.from, line.from), Math.min(r.to, line.to)));
                }
                return out;
              })
              .join("\n"),
          ),
          EditorView.updateListener.of((u) => {
            // New rows say where the caret is themselves, once it is settled in them.
            if (u.selectionSet && !u.docChanged) settle(u.view);
          }),
        ],
      }),
    });
    view.current = v;
    const from = lineIn(v.state, start + 1);
    const anchor = Math.min(from.from + (at && rows[start]?.kind !== "fold" ? at.column - 1 : 0), from.to);
    v.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    // Scrolled away from the caret, what is on screen is where the person is.
    const scrolled = () => {
      const caret = v.lineBlockAt(v.state.selection.main.head);
      const { scrollTop, clientHeight } = v.scrollDOM;
      const seen = caret.bottom > scrollTop && caret.top < scrollTop + clientHeight;
      const top = now.current.rows[topLine(v) - 1];
      if (top) place.current = { ...START, ...place.current, top: seen ? 0 : lineOfIndex(now.current.lines, top.i) };
    };
    v.scrollDOM.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      v.scrollDOM.removeEventListener("scroll", scrolled);
      v.destroy();
      view.current = null;
    };
    // One view for as long as it is mounted; what changes has its own effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => view.current!.dispatch({ effects: parts.current.how.reconfigure(how) }), [how]);

  // The rows: what differs goes in as one change, and the caret stays on its line of the file.
  useLayoutEffect(() => {
    const v = view.current!;
    now.current = { ...now.current, rows, lines };
    const change = textChange(v.state.doc.toString(), textOf(rows));
    v.dispatch({ changes: change ? { from: change.start, to: change.end, insert: change.text } : undefined });
    const was = spot.current;
    const target = goingTo.current;
    goingTo.current = null;
    const i = target ?? carryIndex(was.lines, lines)(was.i) ?? Math.min(was.i, lines.length - 1);
    const n = rowAt(rows, i) + 1;
    if (target !== null) return goToLine(v, n);
    const line = lineIn(v.state, n);
    const anchor = Math.min(line.from + was.column - 1, line.to);
    if (v.state.selection.main.head !== anchor) v.dispatch({ selection: { anchor } });
    else settle(v);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  useLayoutEffect(() => {
    view.current!.dispatch({ effects: [parts.current.look.reconfigure(lookNow()), setColors.of(colorsNow())] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, colors, words]);

  const found = useMemo(() => {
    // Both run forward: each match's line, then where that line's row starts in the document.
    const starts: number[] = [];
    let at = 0;
    for (const r of rows) {
      starts.push(at);
      at += r.text.length + 1;
    }
    let i = 0;
    let from = 0;
    return matches.map((m) => {
      while (i + 1 < lines.length && from + lines[i]!.text.length + 1 <= m.start) from += lines[i++]!.text.length + 1;
      const n = rowAt(rows, i);
      const shown = rows[n] && rows[n]!.kind !== "fold";
      return { i, match: shown ? { start: starts[n]! + m.start - from, end: starts[n]! + m.end - from } : null };
    });
  }, [matches, lines, rows]);
  useLayoutEffect(() => {
    const v = view.current!;
    const here = found[current];
    const shown = found.flatMap((f) => (f.match ? [f.match] : []));
    v.dispatch({
      effects: [
        setMatches.of({ matches: shown, current: here?.match ? shown.indexOf(here.match) : -1 }),
        ...(here?.match ? [EditorView.scrollIntoView(here.match.start, { y: "center" })] : []),
      ],
    });
    if (here && !here.match) reach(here.i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, current]);

  useLayoutEffect(() => {
    if (!goTo || place.current?.went === goTo.n) return;
    place.current = { ...START, ...place.current, went: goTo.n };
    const i = indexOfLine(lines, goTo.line);
    if (reach(i)) goToLine(view.current!, rowAt(rows, i) + 1);
    else goingTo.current = i;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo?.n, goTo?.line]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={testId}>
      {note && <p className="text-muted-foreground shrink-0 border-b px-4 py-1.5 text-xs">{note}</p>}
      <div ref={box} className="min-h-0 min-w-0 flex-1 font-mono text-xs leading-5" />
    </div>
  );
}
