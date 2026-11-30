// A whole file with its changes marked, as the diff tab shows it: unchanged
// stretches folded behind bars, in one column or old beside new.

import { Fragment, useMemo, type ReactNode } from "react";
import { ChevronsUpDown } from "lucide-react";
import { fileSegments, revealStep, type FileLine, type FileSegment } from "@zwiim/sdk";
import { languageFor, TokenLine, useHighlighted, type ThemedToken } from "@/lib/highlight";
import type { DiffLayout } from "@/lib/prefs";
import { splitRows } from "@/lib/split";
import { cn } from "@/lib/utils";
import { wordHighlights, type Range } from "./diff/word-diff";

// Line tints are theme tokens (`--add-bg`/`--del-bg`), tuned for light and dark.
const TINT: Record<FileLine["kind"], string> = {
  add: "bg-add",
  del: "bg-del",
  ctx: "",
};
const SIGN: Record<FileLine["kind"], string> = { add: "+", del: "-", ctx: "" };
const SIGN_COLOR: Record<FileLine["kind"], string> = {
  add: "text-done",
  del: "text-destructive",
  ctx: "",
};
const WORD: Record<FileLine["kind"], string> = { add: "bg-done/25", del: "bg-destructive/25", ctx: "" };

/** What a line shows beyond its text: word marks, and the review's "+" and what opens under it. */
interface LineExtras {
  colors: Map<FileLine, ThemedToken[]>;
  words: Map<FileLine, Range[]> | null;
  wrap: boolean;
  onAsk?(line: FileLine): void;
}

/** `segments` cut to show at most `limit` lines; how many lines were left out. */
function capped(segments: FileSegment[], limit: number): { shown: FileSegment[]; left: number } {
  const shown: FileSegment[] = [];
  let room = limit;
  let left = 0;
  for (const s of segments) {
    if (s.kind === "fold") {
      if (room > 0) shown.push(s);
      continue;
    }
    const n = s.to - s.from;
    if (room >= n) shown.push(s);
    else {
      if (room > 0) shown.push({ ...s, to: s.from + room });
      left += n - Math.max(0, room);
    }
    room -= Math.min(room, n);
  }
  return { shown, left };
}

export function FileChanges({
  path,
  lines,
  layout,
  opened,
  onReveal,
  wrap = true,
  whole = false,
  words = false,
  limit = Infinity,
  onMore,
  onAsk,
  below,
}: {
  /** The file's path, which names its language. */
  path?: string;
  lines: readonly FileLine[];
  layout: DiffLayout;
  /** Lines revealed per fold, keyed by the fold's first line. */
  opened: Readonly<Record<number, number>>;
  onReveal(at: number, more: number): void;
  /** Long lines wrap; otherwise they run on, and the box scrolls sideways. */
  wrap?: boolean;
  /** Every line, nothing folded. */
  whole?: boolean;
  /** Mark the words that changed between a removed line and the added one in its place. */
  words?: boolean;
  /** Draw at most this many lines; `onMore` shows the rest. */
  limit?: number;
  onMore?(): void;
  /** A line's "+": ask about it. */
  onAsk?(line: FileLine): void;
  /** What shows under a line, such as the question being asked about it. */
  below?(line: FileLine): ReactNode;
}) {
  const all = whole ? (lines.length ? [{ kind: "lines" as const, from: 0, to: lines.length }] : []) : fileSegments(lines, opened);
  const { shown: segments, left } = capped(all, limit);
  const colors = useLineColors(lines, path ? languageFor(path) : null);
  const marks = useMemo(() => (words ? wordHighlights(lines) : null), [words, lines]);
  const extras: LineExtras = { colors, words: marks, wrap, onAsk };
  const columns = layout === "split" ? 6 : 4;
  const under = (l: FileLine | null, key: string) => {
    const node = l && below?.(l);
    return node ? (
      <tr key={key}>
        <td colSpan={columns} className="p-0">
          {node}
        </td>
      </tr>
    ) : null;
  };
  return (
    <table
      className={cn("border-collapse font-mono text-xs leading-5", wrap ? "w-full table-fixed" : "w-max min-w-full")}
      data-testid="file-changes"
    >
      <colgroup>
        {layout === "split" ? (
          <>
            <col className="w-11" />
            <col className="w-5" />
            <col />
            <col className="w-11" />
            <col className="w-5" />
            <col />
          </>
        ) : (
          <>
            <col className="w-11" />
            <col className="w-11" />
            <col className="w-5" />
            <col />
          </>
        )}
      </colgroup>
      <tbody>
        {segments.map((s) =>
          s.kind === "fold" ? (
            <tr key={`fold-${s.at}`}>
              <td colSpan={columns} className="p-0">
                <button
                  className="bg-muted text-muted-foreground hover:bg-accent hover:text-foreground flex w-full items-center gap-2 px-3 py-1 text-left transition-colors"
                  onClick={() => onReveal(s.at, revealStep(s.count))}
                  data-testid="fold"
                >
                  <ChevronsUpDown className="size-3.5" />
                  <span className="tabular-nums">
                    {s.count} unmodified {s.count === 1 ? "line" : "lines"}
                  </span>
                </button>
              </td>
            </tr>
          ) : layout === "split" ? (
            <Fragment key={`lines-${s.from}`}>
              {splitRows(lines.slice(s.from, s.to)).map((r, i) => (
                <Fragment key={i}>
                  <tr className="group/line align-top">
                    <SplitHalf line={r.left} side="old" extras={extras} />
                    <SplitHalf line={r.right} side="new" extras={extras} />
                  </tr>
                  {under(r.right ?? r.left, `below-${s.from}-${i}`)}
                </Fragment>
              ))}
            </Fragment>
          ) : (
            <Fragment key={`lines-${s.from}`}>
              {lines.slice(s.from, s.to).map((l, i) => (
                <Fragment key={s.from + i}>
                  <tr className={cn("group/line align-top", TINT[l.kind])} data-kind={l.kind}>
                    <Gutter n={l.old} kind={l.kind} ask={onAsk && (() => onAsk(l))} />
                    <Gutter n={l.new} kind={l.kind} />
                    <td className={cn("text-center select-none", SIGN_COLOR[l.kind])}>{SIGN[l.kind]}</td>
                    <Text line={l} extras={extras} />
                  </tr>
                  {under(l, `below-${s.from + i}`)}
                </Fragment>
              ))}
            </Fragment>
          ),
        )}
        {left > 0 && (
          <tr>
            <td colSpan={columns} className="p-0">
              <button
                className="bg-muted text-brand hover:bg-accent flex w-full items-center gap-2 px-3 py-1 text-left font-sans transition-colors"
                onClick={onMore}
              >
                Show {left.toLocaleString()} more {left === 1 ? "line" : "lines"}
              </button>
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** The "+" on a hovered line: ask the agent about it. */
function AskButton({ onAsk }: { onAsk(): void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className="bg-brand text-brand-foreground absolute top-px left-1 hidden size-4.5 place-items-center rounded-sm font-sans text-sm leading-none shadow-sm group-hover/line:grid active:scale-95"
      aria-label="Ask about this line"
      title="Ask the agent about this line"
      onClick={onAsk}
    >
      +
    </button>
  );
}

function Gutter({ n, kind, ask }: { n: number | null; kind: FileLine["kind"]; ask?: () => void }) {
  return (
    <td className={cn("text-muted-foreground relative pr-2 text-right tabular-nums select-none", TINT[kind])}>
      {n ?? ""}
      {ask && <AskButton onAsk={ask} />}
    </td>
  );
}

/**
 * Each line's syntax colors. The old file (all but added lines) and the new
 * (all but removed) are colored apart, so a construct opened on one side
 * never runs on into the other.
 */
function useLineColors(lines: readonly FileLine[], lang: string | null): Map<FileLine, ThemedToken[]> {
  const [oldLines, newLines] = useMemo(
    () => [lines.filter((l) => l.kind !== "add"), lines.filter((l) => l.kind !== "del")],
    [lines],
  );
  const texts = useMemo(
    () => [oldLines.map((l) => l.text).join("\n"), newLines.map((l) => l.text).join("\n")],
    [oldLines, newLines],
  );
  const [oldTokens, newTokens] = useHighlighted(texts, lang);
  return useMemo(() => {
    const colors = new Map<FileLine, ThemedToken[]>();
    newLines.forEach((l, i) => newTokens?.[i] && colors.set(l, newTokens[i]!));
    oldLines.forEach((l, i) => l.kind === "del" && oldTokens?.[i] && colors.set(l, oldTokens[i]!));
    return colors;
  }, [oldLines, newLines, oldTokens, newTokens]);
}

/** A line's text, colored, with its changed words marked. */
function LineText({ line, extras }: { line: FileLine; extras: LineExtras }) {
  const tokens = extras.colors.get(line);
  const ranges = extras.words?.get(line);
  if (!line.text) return " ";
  if (!ranges) return tokens ? <TokenLine tokens={tokens} /> : line.text;
  const pieces: { content: string; style?: unknown }[] = tokens ?? [{ content: line.text }];
  const out: ReactNode[] = [];
  let at = 0;
  for (const p of pieces) {
    const end = at + p.content.length;
    const cuts = [at, ...ranges.flat().filter((c) => c > at && c < end), end];
    for (let k = 0; k < cuts.length - 1; k++) {
      const [from, to] = [cuts[k]!, cuts[k + 1]!];
      const marked = ranges.some(([a, b]) => from >= a && to <= b);
      out.push(
        <span
          key={`${from}`}
          className={cn("tok", marked && cn("rounded-xs", WORD[line.kind]))}
          style={p.style as React.CSSProperties | undefined}
        >
          {p.content.slice(from - at, to - at)}
        </span>,
      );
    }
    at = end;
  }
  return out;
}

const textClass = (wrap: boolean) => (wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre");

function Text({ line, extras }: { line: FileLine; extras: LineExtras }) {
  return (
    <td className={cn("pr-4", textClass(extras.wrap))}>
      <LineText line={line} extras={extras} />
    </td>
  );
}

/** One side of a split row; a side with no line is a faint blank. */
function SplitHalf({ line, side, extras }: { line: FileLine | null; side: "old" | "new"; extras: LineExtras }) {
  const edge = side === "new" && "border-l";
  if (!line) return <td colSpan={3} className={cn("bg-muted", edge)} />;
  // An unchanged line shows on both sides; it is asked about from the new one.
  const ask = extras.onAsk && (side === "new" || line.kind === "del") ? () => extras.onAsk!(line) : undefined;
  return (
    <>
      <td className={cn("text-muted-foreground relative pr-2 text-right tabular-nums select-none", TINT[line.kind], edge)}>
        {side === "old" ? line.old : line.new}
        {ask && <AskButton onAsk={ask} />}
      </td>
      <td className={cn("text-center select-none", TINT[line.kind], SIGN_COLOR[line.kind])}>{SIGN[line.kind]}</td>
      <td className={cn("pr-4", textClass(extras.wrap), TINT[line.kind])}>
        <LineText line={line} extras={extras} />
      </td>
    </>
  );
}
