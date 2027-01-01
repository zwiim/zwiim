import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { editor, IDisposable } from "monaco-editor/editor/editor.api.js";
import type { FindMatch } from "@zwiim/preview";
import type { FileLine } from "@zwiim/sdk";
import { basename } from "@/lib/diff";
import { languageFor } from "@/lib/highlight";
import { CODE_SCROLL } from "@/lib/panel-busy";
import type { DiffLayout } from "@/lib/prefs";
import { wordHighlights } from "@/panels/diff/word-diff";
import { START, type Place } from "@/panels/files/place";
import { pickedAs, type Drive } from "../drive/attach";
import { driveOn, isPicked, linesOf, type OnCode } from "../drive/on-code";
import { changeAt, overHeight, rowIsPast, stretches, type Marks } from "../review/marks";
import { goToLine } from "./CodeText";
import { languageOf } from "./coloring";
import { lineFor, linesBefore, sidesOf, wholeOf, type Side } from "./comparison";
import { handFocusOn, isDrawnIn, takeFocus } from "./focus";
import { compareAs, type Monaco } from "./monaco";
import { CODE, codeOptions, HAS_COLORS, minimap } from "./options";
import { putText } from "./put";
import { eraOf, hasSides, indexOfLine, lineOfIndex } from "./rows";
import { indentOf, tabOf } from "./text";
import { useOverview } from "./use-overview";
import { WithMonaco } from "./WithMonaco";
import { putBetween, type Between } from "./zones";

/** Unchanged lines: how many stay beside a change, how few are never hidden, and how many more a press shows. */
const FOLDS = { enabled: true, contextLineCount: 3, minimumLineCount: 4, revealLineCount: 20 };
/** Room for this many digits, so that two columns of them stand apart. */
const NUMBERS = 4;
/** Above what else is between the same two lines: the lines a change removed, which it stands over. */
const OVER = -1;

/** One text on screen: all there is, or the file before or now. */
interface Pane {
  on: editor.IStandaloneCodeEditor;
  /** Which line of the comparison each of its lines is. */
  at: readonly number[];
  drive: OnCode | null;
  found: editor.IEditorDecorationsCollection;
}

type Props = {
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
  /** Find's matches, as offsets in the text of `lines`, hidden or not. */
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
};

/**
 * A file's changes in the Editor: the file now, read with a caret, with the lines that went above those that came; or the
 * file before beside it. A file that is new or gone has one side only, and is that. It is the same editor as the lines
 * change, so the caret, what is selected and what is unfolded stay.
 */
export function CodeChanges({ testId, note, ...props }: Props) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={testId}>
      {note && <p className="text-muted-foreground shrink-0 border-b px-4 py-1.5 text-xs">{note}</p>}
      <WithMonaco>{(monaco) => <Changes monaco={monaco} {...props} />}</WithMonaco>
    </div>
  );
}

function Changes({ monaco, path, lines, layout, label, wrap, place, matches, current, goTo, onCaret, drive, marks = null }: Omit<Props, "testId" | "note"> & { monaco: Monaco }) {
  const shape = !hasSides(lines) ? "one" : layout === "split" ? "split" : "unified";
  const sides = useMemo(() => {
    if (!hasSides(lines)) return { texts: [wholeOf(lines)], changes: [] };
    const { before, now, changes } = sidesOf(lines, wordHighlights([...lines]));
    return { texts: [before, now], changes };
  }, [lines]);
  const whole = useMemo(() => lines.map((l) => l.text).join("\n"), [lines]);
  const small = useOverview(whole) && shape !== "split";
  /** The diff editor forgets them with every change of its options that leaves them out. */
  const labels = { originalAriaLabel: `${basename(path)} before`, modifiedAriaLabel: shape === "split" ? `${basename(path)} now` : label };

  const box = useRef<HTMLDivElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  /** The file before and the file now, or the one text; the last is the one to land in. */
  const panes = useRef<Pane[]>([]);
  const diff = useRef<editor.IStandaloneDiffEditor | null>(null);
  const now = useRef({ lines, onCaret, drive, marks });
  now.current = { lines, onCaret, drive, marks };
  /** The caret is being put somewhere, not moved by the person. */
  const quiet = useRef(false);
  const quietly = (run: () => void) => {
    const was = quiet.current;
    quiet.current = true;
    run();
    quiet.current = was;
  };
  /** The caret, as a line of the comparison. */
  const spot = useRef<{ i: number; column: number } | null>(null);
  /** The pane the selection was made in: the bar and the box are there. */
  const chosen = useRef<Pane | null>(null);
  /** The change asked about, whose removed lines no selection has. */
  const asked = useRef<readonly [number, number] | null>(null);
  /** The changes are drawn for the lines as they are: until then nothing has its height yet. */
  const drawn = useRef(false);
  /** A line to show once they are. */
  const toShow = useRef<number | null>(null);
  const rows = useRef<Between[]>([]);

  const last = () => panes.current.at(-1)!;
  /** The panes the person sees. */
  const seen = () => (shape === "unified" ? [last()] : panes.current);
  /** The pane that shows line `i` of the comparison itself, if one does. */
  const paneOf = (i: number) => seen().find((p) => p.at[lineFor(p.at, i) - 1] === i);

  const show = (pane: Pane, line: number) => {
    pane.on.revealLineInCenter(line, monaco.editor.ScrollType.Immediate);
    toShow.current = drawn.current ? null : line;
  };
  /** Of the change the caret is at, or has passed. */
  const sayWhetherPast = () => {
    const { marks: m, lines: all } = now.current;
    if (!m || !panes.current.length) return;
    const changes = stretches(all);
    const k = changeAt(changes, spot.current?.i ?? 0);
    const change = changes[k];
    if (!change) return m.onPast(false);
    const { on, at } = last();
    const over = overHeight(m.room, k);
    const above = linesBefore(at, change[0]);
    const top = (above ? on.getBottomForLineNumber(above) : 0) + over;
    const bottoms = seen().flatMap((p) => {
      const end = linesBefore(p.at, change[1]);
      return end > linesBefore(p.at, change[0]) ? [p.on.getBottomForLineNumber(end)] : [];
    });
    // Nothing of it is in the file now: it goes on to the next line there is.
    const next = above < at.length ? on.getTopForLineNumber(above + 1) : on.getContentHeight();
    m.onPast(rowIsPast({ top, bottom: Math.max(top, ...(bottoms.length ? bottoms : [next])), over }, on.getScrollTop(), on.getOption(monaco.editor.EditorOption.lineHeight)));
  };
  /** The caret is on line `i` of the comparison. */
  const settle = (i: number, column: number, top: number | undefined) => {
    const line = lineOfIndex(now.current.lines, i);
    spot.current = { i, column };
    place.current = { ...START, ...place.current, line, column, ...(top !== undefined && { top }) };
    now.current.onCaret?.(line, column);
    now.current.marks?.onAt(changeAt(stretches(now.current.lines), i));
    sayWhetherPast();
  };
  /** Put each pane's caret on line `i` of the comparison, which opens what hides it. */
  const caretOn = (i: number, column: number) => {
    quietly(() => {
      for (const { on, at } of seen()) {
        const lineNumber = lineFor(at, i);
        const position = on.getModel()!.validatePosition({ lineNumber, column: at[lineNumber - 1] === i ? column : 1 });
        if (!on.getPosition()!.equals(position)) on.setPosition(position);
      }
    });
    settle(i, column, undefined);
  };
  /** Say which lines of the comparison are selected. */
  const pick = (anew: boolean) => {
    const n = pickedAs(anew);
    const pane = chosen.current ?? last();
    const { drive: to, lines: all } = now.current;
    if (!to || pane.drive?.dragging || !all.length) return;
    const selection = pane.on.getSelection()!;
    const [a, b] = linesOf(selection).map((l) => pane.at[l - 1] ?? 0) as [number, number];
    const [start, end] = asked.current ?? [a, b + 1];
    const other = asked.current || shape !== "split" ? null : pane === last() ? "del" : "add";
    const from = lineOfIndex(all, start);
    to.onPick({
      from,
      to: Math.max(from, lineOfIndex(all, end - 1)),
      rows: all.slice(start, end).filter((l) => l.kind !== other),
      caret: selection.isEmpty() && !asked.current,
      n,
    });
  };
  /** What a screen reader hears on reaching a line, before the line itself. */
  const say = (i: number) => {
    const { lines: all } = now.current;
    const line = all[i];
    if (!line || !said.current) return;
    let gone = 0;
    if (shape === "unified") while (all[i - 1 - gone]?.kind === "del") gone++;
    const what = line.kind === "del" ? "Removed line" : `${line.kind === "add" ? "Added line" : "Line"} ${line[eraOf(all)]}`;
    said.current.textContent = gone ? `${what}, after ${gone} removed ${gone === 1 ? "line" : "lines"}` : what;
  };

  const numbers = (side: Side, era: "old" | "new") => (n: number) => String(lines[side.at[n - 1] ?? -1]?.[era] ?? "");
  const eras = shape === "one" ? [eraOf(lines)] : (["old", "new"] as const);

  // One editor for each shape: another has other heights, and opens on the caret.
  useLayoutEffect(() => {
    const host = box.current!;
    const language = languageOf(monaco, path);
    const indent = indentOf(whole, languageFor(path));
    const models = sides.texts.map(({ text }) => {
      const model = monaco.editor.createModel(text, language);
      model.setEOL(monaco.editor.EndOfLineSequence.LF);
      model.updateOptions({ tabSize: tabOf(indent), indentSize: tabOf(indent), insertSpaces: indent !== "\t" });
      return model;
    });
    const options = { ...codeOptions({ label, typed: false, wrap }), ...minimap(small), stickyScroll: { enabled: false }, lineNumbersMinChars: NUMBERS };
    let editors: editor.IStandaloneCodeEditor[];
    if (shape === "one") {
      editors = [monaco.editor.create(host, { ...options, model: models[0] })];
      drawn.current = true;
    } else {
      compareAs(models[1]!, sides.changes);
      const d = monaco.editor.createDiffEditor(host, {
        ...options,
        renderSideBySide: shape === "split",
        useInlineViewWhenSpaceIsLimited: false,
        hideUnchangedRegions: FOLDS,
        ...labels,
        renderMarginRevertIcon: false,
        renderGutterMenu: false,
        experimental: { showEmptyDecorations: false },
      });
      diff.current = d;
      drawn.current = false;
      d.setModel({ original: models[0]!, modified: models[1]! });
      editors = [d.getOriginalEditor(), d.getModifiedEditor()];
      // In one column the file before is only what the removed lines are drawn from.
      editors[0]!.getContainerDomNode().inert = shape === "unified";
    }
    panes.current = editors.map((on, k) => ({ on, at: sides.texts[k]!.at, drive: null, found: on.createDecorationsCollection() }));
    chosen.current = null;
    asked.current = null;
    const here: IDisposable[] = [];
    for (const pane of panes.current) {
      const { on } = pane;
      if (now.current.drive) pane.drive = driveOn(monaco, on, on.getContainerDomNode(), now.current.drive, () => pick(false));
      here.push(
        on.onDidChangeCursorSelection((e) => {
          if (quiet.current) return;
          asked.current = null;
          const { positionLineNumber: line, positionColumn: column } = e.selection;
          const i = pane.at[line - 1] ?? 0;
          if (spot.current?.i !== i) say(i);
          chosen.current = pane;
          // One side has the selection.
          quietly(() => {
            for (const other of panes.current) {
              if (other === pane) continue;
              if (!other.on.getSelection()!.isEmpty()) other.on.setPosition(other.on.getPosition()!);
              other.drive?.selected();
            }
          });
          settle(i, column, 0);
          pane.drive?.selected();
          pick(isPicked(e));
        }),
      );
    }
    const main = last();
    isDrawnIn(host, main.on);
    here.push(
      main.on.onDidLayoutChange(sayWhetherPast),
      // Scrolled away from the caret, what is on screen is where the person is.
      main.on.onDidScrollChange(() => {
        sayWhetherPast();
        const shown = main.on.getVisibleRanges();
        const caret = main.on.getPosition()!.lineNumber;
        const inView = shown.some((r) => r.startLineNumber <= caret && caret <= r.endLineNumber);
        const top = main.at[(shown[0]?.startLineNumber ?? 1) - 1];
        if (top !== undefined) place.current = { ...START, ...place.current, top: inView ? 0 : lineOfIndex(now.current.lines, top) };
      }),
    );
    const updated = diff.current?.onDidUpdateDiff(() => {
      drawn.current = true;
      const line = toShow.current;
      toShow.current = null;
      if (line !== null) {
        // What hides unchanged lines is only there now: the caret's opens for a caret that comes to it.
        quietly(() => {
          for (const { on } of seen()) {
            const position = on.getPosition()!;
            on.setPosition({ lineNumber: position.lineNumber > 1 ? position.lineNumber - 1 : 2, column: 1 });
            on.setPosition(position);
          }
        });
        main.on.revealLineInCenter(line, monaco.editor.ScrollType.Immediate);
      }
      sayWhetherPast();
    });

    const at = place.current;
    const i = spot.current?.i ?? (at ? indexOfLine(lines, at.line) : Math.max(0, lines.findIndex((l) => l.kind !== "ctx")));
    caretOn(Math.min(i, Math.max(0, lines.length - 1)), spot.current?.column ?? at?.column ?? 1);
    // The caret's line is what is on screen.
    if (place.current) place.current = { ...place.current, top: 0 };
    show(main, main.on.getPosition()!.lineNumber);
    pick(false);
    takeFocus(main.on);
    return () => {
      const { drive: held } = now.current;
      if (held?.box.contains(document.activeElement)) held.wanted.current = true;
      const focused = panes.current.find((p) => p.on.hasTextFocus());
      if (focused) handFocusOn(focused.on);
      for (const row of rows.current.splice(0)) row.remove();
      for (const pane of panes.current) pane.drive?.dispose();
      updated?.dispose();
      for (const h of here) h.dispose();
      if (diff.current) diff.current.dispose();
      else main.on.dispose();
      diff.current = null;
      panes.current = [];
      for (const model of models) model.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape, monaco]);

  // Other lines: what differs goes in, and the caret and what is unfolded stay with the lines they are on.
  const put = useRef(sides);
  useLayoutEffect(() => {
    if (put.current !== sides) {
      put.current = sides;
      asked.current = null;
      const pane = chosen.current ?? last();
      // The caret is at lines that went from the end of the file: none of it stands for them.
      const ended = !!spot.current && linesBefore(last().at, spot.current.i) >= last().at.length;
      quietly(() => {
        let changed = false;
        panes.current.forEach((pane, k) => {
          const side = sides.texts[k]!;
          changed = putText(monaco, pane.on, side.text, false) || changed;
          pane.at = side.at;
        });
        if (diff.current) {
          drawn.current &&= !changed;
          compareAs(diff.current.getModel()!.modified, sides.changes);
        }
      });
      const { lineNumber, column } = pane.on.getPosition()!;
      const end = stretches(lines).at(-1);
      if (ended && end && linesBefore(last().at, end[0]) >= last().at.length) settle(end[0], 1, undefined);
      else settle(pane.at[lineNumber - 1] ?? 0, column, undefined);
      pane.drive?.selected();
      pick(false);
    }
    panes.current.forEach(({ on }, k) => on.updateOptions({ lineNumbers: numbers(sides.texts[k]!, eras[k]!) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sides, shape]);

  useLayoutEffect(() => {
    const e = diff.current ?? last().on;
    e.updateOptions({ wordWrap: wrap ? "on" : "off", ...(diff.current && { diffWordWrap: wrap ? "on" : "off", ...labels }), ...minimap(small) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wrap, small, shape]);

  // The only side of a file that is new or gone: all of it came, or went.
  const tint = useRef<editor.IEditorDecorationsCollection | null>(null);
  useLayoutEffect(() => {
    tint.current = null;
    if (shape !== "one") return;
    tint.current = last().on.createDecorationsCollection(
      lines.flatMap((l, i) =>
        l.kind === "ctx"
          ? []
          : [
              {
                range: new monaco.Range(i + 1, 1, i + 1, 1),
                options: { isWholeLine: true, className: l.kind === "add" ? "code-added" : "code-removed", lineNumberClassName: l.kind === "add" ? "code-added-number" : "code-removed-number" },
              },
            ],
      ),
    );
    return () => tint.current?.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, shape]);

  const boxOpen = !!drive?.open;
  useLayoutEffect(() => {
    const at = chosen.current ?? last();
    for (const p of panes.current) if (p !== at) p.drive?.setOpen(false);
    at.drive?.setOpen(boxOpen);
  }, [boxOpen, shape]);

  // A row over each change, on the side of the file now; the other side makes the same room by itself.
  const els = marks?.els;
  const room = marks?.room;
  const drawnRows = useRef<readonly HTMLElement[]>([]);
  useLayoutEffect(() => {
    const { on, at } = last();
    const changes = stretches(lines);
    const wanted = (els ?? []).slice(0, changes.length);
    // The same element stays where it is on the page, with what is focused in it.
    while (rows.current.length > wanted.length || rows.current.some((_, k) => drawnRows.current[k] !== wanted[k])) rows.current.pop()!.remove();
    wanted.forEach((el, k) => {
      const afterLine = linesBefore(at, changes[k]![0]);
      const height = overHeight(room ?? null, k);
      el.className = "bg-card font-sans";
      el.style.height = `${height}px`;
      const row = rows.current[k];
      if (!row) return void rows.current.push(putBetween(on, { afterLine, el, height, ordinal: OVER }));
      row.move(afterLine);
      row.resize(height);
    });
    drawnRows.current = wanted;
    sayWhetherPast();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [els, room, lines, shape]);

  useLayoutEffect(() => {
    if (!marks) return;
    const { handle } = marks;
    handle.current = {
      go(k) {
        const change = stretches(now.current.lines)[k];
        if (!change) return;
        // Where its first line that is there now is; with none, the line after it.
        const { at } = last();
        const i = at[lineFor(at, change[0]) - 1] ?? change[0];
        caretOn(i, 1);
        settle(change[0], 1, undefined);
        quietly(() => goToLine(monaco, last().on, lineFor(at, change[0])));
        show(last(), lineFor(at, change[0]));
        sayWhetherPast();
      },
      pick(k) {
        const change = stretches(now.current.lines)[k];
        if (!change) return;
        const { on, at } = last();
        const [first, after] = [linesBefore(at, change[0]) + 1, linesBefore(at, change[1]) + 1];
        const end = Math.max(first, after - 1);
        quietly(() =>
          first < after
            ? on.setSelection(new monaco.Selection(first, 1, end, on.getModel()!.getLineMaxColumn(end)))
            : on.setPosition({ lineNumber: Math.min(first, at.length), column: 1 }),
        );
        chosen.current = last();
        settle(change[0], 1, undefined);
        asked.current = change;
        last().drive?.selected();
        pick(true);
      },
    };
    return () => void (handle.current = null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks?.handle, shape]);

  // Each match as its line of the comparison and where it is in that line: both run forward.
  const found = useMemo(() => {
    let i = 0;
    let from = 0;
    return matches.map((m) => {
      while (i + 1 < lines.length && from + lines[i]!.text.length + 1 <= m.start) from += lines[i++]!.text.length + 1;
      return { i, start: m.start - from, end: m.end - from };
    });
  }, [matches, lines]);
  /** The match last shown: unfolding by hand does not go back to it. */
  const shownMatch = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    const here = found[current];
    for (const { at, found: marked } of panes.current)
      marked.set(
        found.flatMap((f) => {
          const line = lineFor(at, f.i);
          if (at[line - 1] !== f.i || f.start >= f.end) return [];
          return [{ range: new monaco.Range(line, f.start + 1, line, f.end + 1), options: { inlineClassName: f === here ? "code-match code-match-here" : "code-match" } }];
        }),
      );
    if (!here || shownMatch.current === here) return;
    shownMatch.current = here;
    caretOn(here.i, here.start + 1);
    const pane = paneOf(here.i) ?? last();
    show(pane, lineFor(pane.at, here.i));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, current, shape]);

  useLayoutEffect(() => {
    if (!goTo || place.current?.went === goTo.n) return;
    place.current = { ...START, ...place.current, went: goTo.n };
    const i = indexOfLine(lines, goTo.line);
    caretOn(i, 1);
    const line = lineFor(last().at, i);
    quietly(() => goToLine(monaco, last().on, line));
    show(last(), line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo?.n, goTo?.line, shape]);

  return (
    <>
      <p ref={said} className="sr-only" role="status" />
      {/* Its rulers stay under the row that stands at its top. */}
      <div ref={box} className={`${HAS_COLORS} isolate min-h-0 min-w-0 flex-1`} {...{ [CODE]: "", [CODE_SCROLL]: "" }} />
    </>
  );
}
