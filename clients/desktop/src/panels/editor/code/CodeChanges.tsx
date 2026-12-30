import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { MergeView } from "@codemirror/merge";
import { Compartment, EditorState, Facet, type Extension } from "@codemirror/state";
import { EditorView, type KeyBinding, type ViewUpdate } from "@codemirror/view";
import type { FindMatch } from "@zwiim/preview";
import { revealStep, type FileLine } from "@zwiim/sdk";
import { basename } from "@/lib/diff";
import { languageFor } from "@/lib/highlight";
import type { DiffLayout } from "@/lib/prefs";
import { wordHighlights } from "@/panels/diff/word-diff";
import { useLineColors } from "@/panels/FileChanges";
import { WORD_ADDED, WORD_REMOVED } from "@/panels/files/looks";
import { START, type Place } from "@/panels/files/place";
import { driving, isDragging, pickedLines, pickNumber, setBox, setGap, type Drive } from "../drive/attach";
import { handFocusOn, takeFocus } from "./focus";
import { setColors, type LineColors } from "./colors";
import { guides } from "./guides";
import { overview } from "./overview";
import { carryIndex, carryOpened, eraOf, hasSides, indexOfLine, lineOfIndex, rowAt, rowsOf, sides, textOf, type Era, type Opened, type Row } from "./rows";
import { changeAt, marking, overHeight, rowIsPast, stretches, type Marks, type Side } from "../review/marks";
import { access, goToLine, lineColumn, lineIn, lineLook, setMatches, surface, topLine, type LineLook } from "./surface";
import { changesBetween, indentOf, tabOf } from "./text";
import { useOverview } from "./use-overview";

/** Lines shown around one that was gone to in a fold. */
const AROUND = 3;
const SIGN: Record<Row["kind"], string> = { add: "+", del: "−", ctx: "", fold: "↕" };
const LOOK: Record<Row["kind"], LineLook> = {
  add: { text: "bg-add", number: "bg-add text-done", mark: WORD_ADDED },
  del: { text: "bg-del", number: "bg-del text-destructive", mark: WORD_REMOVED },
  ctx: {},
  fold: { text: "bg-muted text-muted-foreground mx-1.5 rounded-control cursor-pointer font-sans hover:text-foreground", number: "text-faint" },
};

const NONE: Extension = [];

/** A place in a line of the comparison. */
interface Spot {
  i: number;
  column: number;
}
/** What was selected on a side, as lines of the comparison it was selected in. */
interface Chosen {
  side: number;
  lines: readonly FileLine[];
  anchor: Spot;
  head: Spot;
}

/** The rows a view draws, one for each of its lines. */
const viewRows = Facet.define<readonly Row[], readonly Row[]>({ combine: (all) => all[0] ?? [] });
const rowOn = (state: EditorState, offset: number): Row | undefined => state.facet(viewRows)[state.doc.lineAt(offset).number - 1];

const numberOf = (row: Row | undefined, era: Era) => (row && row.kind !== "fold" ? String(row.line[era] ?? "") : "");

/** What a screen reader hears on reaching a row, before the line itself. */
function spoken(row: Row, era: Era): string {
  if (row.kind === "fold") return `${row.text}. Enter shows them.`;
  if (row.kind === "del") return "Removed line";
  return `${row.kind === "add" ? "Added line" : "Line"} ${row.line[era]}`;
}

/** What is copied: the selected lines, without the folds between them. */
const copied = EditorView.clipboardOutputFilter.of((_, state) =>
  state.selection.ranges
    .flatMap((r) => {
      const out: string[] = [];
      // With nothing selected at all, it is the caret's whole line.
      const whole = state.selection.ranges.every((x) => x.empty);
      for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) {
        const line = state.doc.line(n);
        const from = whole ? line.from : Math.max(r.from, line.from);
        const to = whole ? line.to : Math.min(r.to, line.to);
        if (state.facet(viewRows)[n - 1]?.kind !== "fold") out.push(state.sliceDoc(from, to));
      }
      return out;
    })
    .join("\n"),
);

/** Said as the caret reaches another row; not when the file changes under it. */
const announced = (era: Era) =>
  EditorState.transactionExtender.of((tr) => {
    if (!tr.selection || !tr.isUserEvent("select")) return null;
    const from = tr.startState.doc.lineAt(tr.startState.selection.main.head).number;
    const to = tr.newDoc.lineAt(tr.newSelection.main.head).number;
    const row = tr.startState.facet(viewRows)[to - 1];
    return from === to || !row ? null : { effects: EditorView.announce.of(spoken(row, era)) };
  });

/**
 * A file's changes in the Editor: a document of its rows, read with a caret, or two of them side by side. Removed lines
 * are lines like any other, so they can be walked, selected and copied; a fold is a line that Enter, Space or a click
 * opens.
 */
export function CodeChanges({
  path,
  lines,
  layout,
  label,
  testId,
  note,
  wrap,
  place,
  matches,
  current,
  goTo,
  onCaret,
  drive,
  marks = null,
}: {
  path: string;
  /** The whole comparison: kept, removed and added lines. */
  lines: readonly FileLine[];
  /** Side by side where the file has two sides; else one column. */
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
  /** Asking about the selected lines. */
  drive?: Drive | null;
  /** Each change has a row over it, to decide on it. */
  marks?: Marks | null;
}) {
  const [folds, setFolds] = useState<{ lines: readonly FileLine[]; opened: Opened }>({ lines, opened: {} });
  // The file changed: what was open stays open.
  if (folds.lines !== lines) setFolds({ lines, opened: carryOpened(folds.lines, folds.opened, lines) });
  const { opened } = folds;
  const rows = useMemo(() => rowsOf(lines, opened), [lines, opened]);
  const split = layout === "split" && hasSides(lines);
  const drawn = useMemo(() => rows.flatMap((r) => (r.kind === "fold" ? [] : [r.line])), [rows]);
  const colors = useLineColors(drawn, languageFor(path));
  const words = useMemo(() => wordHighlights(drawn), [drawn]);

  const box = useRef<HTMLDivElement>(null);
  /** One view, or the file before and then the file now. */
  const views = useRef<EditorView[]>([]);
  const whole = useMemo(() => lines.map((l) => l.text).join("\n"), [lines]);
  const indent = useMemo(() => indentOf(whole, languageFor(path)), [whole, path]);
  const small = useOverview(whole) && !split ? overview : NONE;
  const parts = useRef({ small: new Compartment(), marks: new Compartment(), how: new Compartment(), rows: new Compartment(), look: new Compartment() });
  const now = useRef({ rows, lines, onCaret, drive, marks });
  now.current.onCaret = onCaret;
  now.current.drive = drive;
  now.current.marks = marks;
  /** The side the selection was made in: the bar and the box are there. */
  const side = useRef(-1);
  /** The caret, as a line of the comparison it was last seen in. */
  const spot = useRef<{ lines: readonly FileLine[]; i: number; column: number } | null>(null);
  /** A line of the comparison to go to once its fold is open. */
  const goingTo = useRef<number | null>(null);

  /** Open the fold `row`: a step of it, or as far as line `i`. */
  const open = (row: Row & { kind: "fold" }, i?: number) =>
    setFolds((f) => {
      const shown = f.opened[row.at] ?? 0;
      const more = Math.max(shown + revealStep(row.count), i === undefined ? 0 : i - row.at + 1 + AROUND);
      return { ...f, opened: { ...f.opened, [row.at]: more } };
    });
  /** Put the caret on line `i` of the comparison and show it, opening its fold first. */
  const goToIndex = (i: number) => {
    const row = now.current.rows[rowAt(now.current.rows, i)];
    if (row?.kind === "fold") {
      goingTo.current = i;
      return open(row, i);
    }
    for (const v of views.current) goToLine(v, rowAt(v.state.facet(viewRows), i) + 1);
  };

  const sayAt = (i: number) => {
    now.current.marks?.onAt(changeAt(stretches(now.current.lines), i));
    sayWhetherPast();
  };
  /** What scrolls: the view's own box, or the one around both sides. */
  const scrolls = useRef<HTMLElement | null>(null);
  const sayWhetherPast = () => {
    const { marks: m, lines: all } = now.current;
    const el = scrolls.current;
    if (!m || !el || !views.current.length) return;
    const changes = stretches(all);
    const k = changeAt(changes, spot.current?.i ?? 0);
    const at = changes[k];
    const over = overHeight(m.room, k);
    if (!at) return m.onPast(false);
    // Side by side, a side may have none of the change's lines: it is as tall as on the side that has them.
    const spans = views.current.flatMap((v) => {
      const own = v.state.facet(viewRows);
      const first = own.findIndex((r) => r.i >= at[0]);
      if (first < 0 || own[first]!.i >= at[1]) return [];
      const last = rowAt(own, at[1] - 1);
      const block = (n: number) => v.lineBlockAt(lineIn(v.state, n + 1).from);
      // The file's first line is measured with the row over it.
      return [{ top: block(first).top + (first === 0 ? over : 0), bottom: block(last).bottom }];
    });
    if (!spans.length) return m.onPast(false);
    const change = { top: Math.min(...spans.map((x) => x.top)), bottom: Math.max(...spans.map((x) => x.bottom)), over };
    m.onPast(rowIsPast(change, el.scrollTop, views.current[0]!.defaultLineHeight));
  };
  /** The caret is where it is in `v`: keep it as a line of the comparison, and of the file. */
  const settle = (v: EditorView) => {
    const { head } = v.state.selection.main;
    const row = rowOn(v.state, head);
    if (!row) return;
    const column = head - v.state.doc.lineAt(head).from + 1;
    const line = lineOfIndex(now.current.lines, row.i);
    spot.current = { lines: now.current.lines, i: row.i, column };
    place.current = { ...START, ...place.current, line, column, top: 0 };
    now.current.onCaret?.(line, column);
    sayAt(row.i);
  };
  /** Say which lines of the comparison are selected in `v`: a fold has all of its lines. */
  const pick = (v: EditorView, u?: ViewUpdate) => {
    const number = pickNumber(u);
    const own = v.state.facet(viewRows);
    const [a, b] = pickedLines(v.state).map((n) => own[n - 1]);
    if (!a || !b || !now.current.drive || isDragging(v.state)) return;
    const last = b.kind === "fold" ? b.i + b.count - 1 : b.i;
    const all = now.current.lines;
    const hidden = views.current.length < 2 ? null : v === views.current[0] ? "add" : "del";
    const from = lineOfIndex(all, a.i);
    now.current.drive.onPick({
      from,
      to: Math.max(from, lineOfIndex(all, last)),
      rows: all.slice(a.i, last + 1).filter((l) => l.kind !== hidden),
      caret: v.state.selection.main.empty,
      n: number,
    });
  };
  /** Put each view's caret on line `i` of the comparison. */
  const caretOn = (i: number, column: number) => {
    for (const v of views.current) {
      const rowsNow = v.state.facet(viewRows);
      const n = rowAt(rowsNow, i);
      const line = lineIn(v.state, n + 1);
      const anchor = rowsNow[n]?.kind === "fold" ? line.from : Math.min(line.from + column - 1, line.to);
      // Already there, what is selected stays.
      if (v.state.selection.main.head !== anchor) v.dispatch({ selection: { anchor } });
    }
    const line = lineOfIndex(now.current.lines, i);
    spot.current = { lines: now.current.lines, i, column };
    place.current = { ...START, ...place.current, line, column };
    now.current.onCaret?.(line, column);
    sayAt(i);
  };
  /** Where the caret goes in the comparison as it is now. */
  const spotNow = (): { i: number; column: number } => {
    const was = spot.current;
    if (was) return { i: carryIndex(was.lines, lines)(was.i) ?? Math.max(0, Math.min(was.i, lines.length - 1)), column: was.column };
    const at = place.current;
    if (at) return { i: indexOfLine(lines, at.line), column: at.column };
    return { i: Math.max(0, lines.findIndex((l) => l.kind !== "ctx")), column: 1 };
  };

  const how = useMemo(() => {
    const openHere = (v: EditorView) => {
      const row = rowOn(v.state, v.state.selection.main.head);
      if (row?.kind !== "fold") return false;
      open(row);
      return true;
    };
    const keys: KeyBinding[] = [
      { key: "Enter", run: openHere },
      { key: "Space", run: openHere },
    ];
    const name = basename(path);
    return split
      ? [access(`${name} before`, false, wrap, keys, false), access(`${name} now`, false, wrap, keys)]
      : [access(label, false, wrap, keys)];
  }, [split, path, label, wrap]);

  /** What the lines look like: their tints and changed words. */
  const look: Extension = useMemo(() => {
    const of = (own: readonly Row[], i: number): LineLook => {
      const row = own[i];
      if (!row) return {};
      return row.kind === "fold" ? LOOK.fold : { ...LOOK[row.kind], marks: words.get(row.line) };
    };
    return lineLook.compute([viewRows], (state) => (i) => of(state.facet(viewRows), i));
  }, [words]);

  /** The rows over the changes: side by side, the buttons are on the side of the file now. */
  const marked = (n: number): Extension => {
    const { marks: m, lines: all } = now.current;
    const which: Side = !split ? "both" : n === 0 ? "before" : "now";
    return m ? marking(all, m, which, (state) => state.facet(viewRows)) : [];
  };
  const extensions = (own: readonly Row[], n: number, era: Era): Extension => [
    surface,
    drive ? driving(drive) : [],
    parts.current.how.of(how[n]!),
    parts.current.rows.of(viewRows.of(own)),
    parts.current.marks.of(marked(n)),
    parts.current.look.of(look),
    lineColumn(
      (i, state) => numberOf(state.facet(viewRows)[i], era),
      () => String(now.current.lines.length),
    ),
    lineColumn(
      (i, state) => SIGN[state.facet(viewRows)[i]?.kind ?? "ctx"],
      () => SIGN.add,
    ),
    guides(indent, tabOf(indent)),
    EditorState.tabSize.of(tabOf(indent)),
    parts.current.small.of(small),
    copied,
    announced(era),
    EditorView.domEventHandlers({
      mousedown: (e, on) => {
        const line = e.target instanceof Element ? e.target.closest<HTMLElement>(".cm-line") : null;
        const row = line && e.button === 0 ? rowOn(on.state, on.posAtDOM(line)) : undefined;
        if (row?.kind !== "fold") return false;
        e.preventDefault();
        open(row);
        return true;
      },
    }),
    EditorView.updateListener.of((u) => {
      if (u.geometryChanged) sayWhetherPast();
      // Only what the person does: new rows, and going somewhere, say where the caret is themselves.
      if (u.transactions.some((t) => t.selection && t.isUserEvent("select"))) {
        settle(u.view);
        side.current = views.current.indexOf(u.view);
        // One side has the selection.
        for (const other of views.current)
          if (other !== u.view && !other.state.selection.main.empty) other.dispatch({ selection: { anchor: other.state.selection.main.head } });
      }
      if ((u.selectionSet || u.docChanged || (isDragging(u.startState) && !isDragging(u.state))) && u.view === (views.current[side.current] ?? views.current.at(-1))) pick(u.view, u);
    }),
  ];

  // One column is one view for as long as it is shown; the two sides are made again for new rows, where the person was.
  const kept = useRef<{ split: boolean; scroll: number; focus: number; chosen: Chosen | null } | null>(null);
  useLayoutEffect(() => {
    now.current = { ...now.current, rows, lines };
    const drawnLines = lines;
    let scroller: HTMLElement;
    let end: () => void;
    if (split) {
      const { before, now: after, changes } = sides(rows);
      const merge = new MergeView({
        parent: box.current!,
        a: { doc: textOf(before), extensions: extensions(before, 0, "old") },
        b: { doc: textOf(after), extensions: extensions(after, 1, "new") },
        highlightChanges: false,
        gutter: false,
        diffConfig: { override: () => changes },
      });
      views.current = [merge.a, merge.b];
      scroller = merge.dom;
      end = () => merge.destroy();
    } else {
      const v = new EditorView({ parent: box.current!, state: EditorState.create({ doc: textOf(rows), extensions: extensions(rows, 0, eraOf(lines)) }) });
      views.current = [v];
      scroller = v.scrollDOM;
      end = () => v.destroy();
    }
    scrolls.current = scroller;
    const last = views.current[views.current.length - 1]!;
    const { i, column } = spotNow();
    caretOn(i, column);
    // What was selected on one side is selected there again.
    const chosen = kept.current?.split === split ? kept.current.chosen : null;
    const again = chosen && views.current[chosen.side];
    if (again) {
      const carry = carryIndex(chosen.lines, lines);
      const at = ({ i, column }: Spot) => {
        const own = again.state.facet(viewRows);
        const line = lineIn(again.state, rowAt(own, carry(i) ?? Math.min(i, lines.length - 1)) + 1);
        return Math.min(line.from + column - 1, line.to);
      };
      side.current = chosen.side;
      again.dispatch({ selection: { anchor: at(chosen.anchor), head: at(chosen.head) } });
    }
    pick(again || last);
    takeFocus(last);
    // The caret's line is what is on screen.
    if (place.current) place.current = { ...place.current, top: 0 };
    // Another layout has other heights: it opens on the caret.
    if (kept.current?.split === split) scroller.scrollTop = kept.current.scroll;
    else last.dispatch({ effects: EditorView.scrollIntoView(last.state.selection.main.head, { y: "center" }) });
    if (kept.current && kept.current.focus >= 0) (views.current[kept.current.focus] ?? last).focus();
    // Scrolled away from the caret, what is on screen is where the person is.
    const scrolled = () => {
      sayWhetherPast();
      const caret = last.lineBlockAt(last.state.selection.main.head);
      const seen = caret.bottom > scroller.scrollTop && caret.top < scroller.scrollTop + scroller.clientHeight;
      const top = last.state.facet(viewRows)[topLine(last, scroller) - 1];
      if (top) place.current = { ...START, ...place.current, top: seen ? 0 : lineOfIndex(now.current.lines, top.i) };
    };
    scroller.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", scrolled);
      const { drive: held } = now.current;
      if (held?.box.contains(document.activeElement)) held.wanted.current = true;
      if (!views.current.some((v) => v.hasFocus && v !== views.current.at(-1))) handFocusOn(views.current.at(-1)!);
      const n = views.current.findIndex((v) => !v.state.selection.main.empty);
      const from = views.current[n];
      const spotOf = (offset: number): Spot => ({ i: rowOn(from!.state, offset)?.i ?? 0, column: offset - from!.state.doc.lineAt(offset).from + 1 });
      const chosen = from
        ? { side: n, lines: drawnLines, anchor: spotOf(from.state.selection.main.anchor), head: spotOf(from.state.selection.main.head) }
        : null;
      kept.current = { chosen, split, scroll: scroller.scrollTop, focus: views.current.findIndex((v) => v.hasFocus) };
      end();
      views.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [split, split ? rows : eraOf(lines)]);

  useLayoutEffect(() => {
    views.current.forEach((v, n) => v.dispatch({ effects: parts.current.how.reconfigure(how[n]!) }));
  }, [how]);

  useLayoutEffect(() => {
    for (const v of views.current) v.dispatch({ effects: parts.current.small.reconfigure(small) });
  }, [small]);

  const boxOpen = !!drive?.open;
  useLayoutEffect(() => {
    const at = views.current[side.current] ?? views.current.at(-1);
    for (const v of views.current)
      v.dispatch({
        effects:
          boxOpen && v === at
            ? [setBox.of(true), EditorView.scrollIntoView(v.state.selection.main.to)]
            : setBox.of(false),
      });
    const other = views.current.find((v) => v !== at);
    if (!boxOpen || !at || !other) return;
    // The other side makes as much room at the same line.
    const row = at.state.facet(viewRows)[pickedLines(at.state)[1] - 1];
    const line = row ? rowAt(other.state.facet(viewRows), row.i) + 1 : 1;
    const { box: el } = now.current.drive!;
    const level = () => {
      const { height } = el.getBoundingClientRect();
      if (other.dom.isConnected) other.dispatch({ effects: setGap.of(height ? { line, height } : null) });
    };
    level();
    const sized = new ResizeObserver(level);
    sized.observe(el);
    return () => {
      sized.disconnect();
      if (other.dom.isConnected) other.dispatch({ effects: setGap.of(null) });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxOpen, split, split ? rows : null]);

  // New rows in one column: what differs goes in as one change, and the caret stays on its line of the file.
  useLayoutEffect(() => {
    const [v] = views.current;
    if (!split && v && v.state.facet(viewRows) !== rows) {
      now.current = { ...now.current, rows, lines };
      v.dispatch({
        changes: changesBetween(v.state.doc.toString(), textOf(rows)),
        effects: [parts.current.rows.reconfigure(viewRows.of(rows)), parts.current.marks.reconfigure(marked(0))],
      });
      const { i, column } = spotNow();
      caretOn(i, column);
    }
    const target = goingTo.current;
    goingTo.current = null;
    if (target !== null) goToIndex(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, split]);

  const markEls = marks?.els;
  const room = marks?.room;
  useLayoutEffect(() => {
    views.current.forEach((v, n) => v.dispatch({ effects: parts.current.marks.reconfigure(marked(n)) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markEls, room]);
  useLayoutEffect(() => {
    if (!marks) return;
    const { handle } = marks;
    handle.current = {
      go: (k) => {
        const at = stretches(now.current.lines)[k];
        if (!at) return;
        caretOn(at[0], 1);
        goToIndex(at[0]);
      },
      pick: (k) => {
        const at = stretches(now.current.lines)[k];
        const v = views.current.at(-1);
        if (!at || !v) return;
        const own = v.state.facet(viewRows);
        const [from, to] = [lineIn(v.state, rowAt(own, at[0]) + 1), lineIn(v.state, rowAt(own, at[1] - 1) + 1)];
        v.dispatch({ selection: { anchor: from.from, head: to.to }, userEvent: "select" });
      },
    };
    return () => void (handle.current = null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks?.handle]);

  useLayoutEffect(() => {
    const own: (own: readonly Row[]) => LineColors = (r) => (i) => {
      const row = r[i];
      return row && row.kind !== "fold" ? (colors.get(row.line) ?? null) : null;
    };
    for (const v of views.current) v.dispatch({ effects: [parts.current.look.reconfigure(look), setColors.of(own(v.state.facet(viewRows)))] });
  }, [rows, split, colors, look]);

  // Each match as its line of the comparison and where it is in that line: both run forward.
  const found = useMemo(() => {
    let i = 0;
    let from = 0;
    return matches.map((m) => {
      while (i + 1 < lines.length && from + lines[i]!.text.length + 1 <= m.start) from += lines[i++]!.text.length + 1;
      return { i, start: m.start - from, end: m.end - from };
    });
  }, [matches, lines]);
  /** The match last shown: opening a fold by hand does not go back to it. */
  const shownMatch = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    const here = found[current];
    const fresh = shownMatch.current !== here;
    const row = here && rows[rowAt(rows, here.i)];
    if (row?.kind !== "fold") shownMatch.current = here;
    else if (fresh) open(row, here!.i);
    for (const v of views.current) {
      const own = v.state.facet(viewRows);
      const shown = found.flatMap((f) => {
        const n = rowAt(own, f.i);
        if (own[n]?.kind === "fold" || own[n]?.i !== f.i) return [];
        const { from } = v.state.doc.line(n + 1);
        return [{ f, match: { start: from + f.start, end: from + f.end } }];
      });
      const at = shown.findIndex((x) => x.f === here);
      v.dispatch({
        effects: [
          setMatches.of({ matches: shown.map((x) => x.match), current: at }),
          ...(at >= 0 && fresh ? [EditorView.scrollIntoView(shown[at]!.match.start, { y: "center" })] : []),
        ],
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, current, rows, split]);

  useLayoutEffect(() => {
    if (!goTo || place.current?.went === goTo.n) return;
    place.current = { ...START, ...place.current, went: goTo.n };
    const i = indexOfLine(lines, goTo.line);
    caretOn(i, 1);
    goToIndex(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo?.n, goTo?.line]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={testId}>
      {note && <p className="text-muted-foreground shrink-0 border-b px-4 py-1.5 text-xs">{note}</p>}
      <div
        ref={box}
        className="min-h-0 min-w-0 flex-1 font-mono text-code [&>.cm-mergeView]:h-full [&>.cm-mergeView]:overflow-auto"
      />
    </div>
  );
}
