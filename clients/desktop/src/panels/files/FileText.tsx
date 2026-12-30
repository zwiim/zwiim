import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { previewKind, type FindMatch } from "@zwiim/preview";
import { isTauri } from "@/lib/bridge";
import { basename } from "@/lib/diff";
import { languageFor, TokenLine, useHighlighted, type ColoredLines, type ThemedToken } from "@/lib/highlight";
import { CODE_SCROLL, FILE_EDITOR } from "@/lib/panel-busy";
import { cn } from "@/lib/utils";
import { CHANGE_BAR, findMark, LINE_FLASH, REMOVAL_RULE } from "./looks";
import { START, type Place } from "./place";

/**
 * The one line ending `text` can be typed in with: "\n", or "\r\n" when every
 * line has it. Null for mixed endings or a lone "\r", which a textarea would rewrite.
 */
export function lineEnding(text: string): "\n" | "\r\n" | null {
  if (/\r(?!\n)/.test(text)) return null;
  if (!text.includes("\r\n")) return "\n";
  return /(^|[^\r])\n/.test(text) ? null : "\r\n";
}

/**
 * Whether `path` opens as text that can be typed into, read as `content`:
 * not an image, table, document or rendered page, with one kind of line
 * ending and no bytes the Host could not decode. A read-only file shows as
 * read-only once open.
 */
export function typesInPlace(path: string, content: string): boolean {
  const kind = previewKind(path.slice(path.lastIndexOf("/") + 1));
  const text = kind === "text" || (kind === "html" && !isTauri());
  return text && !content.includes("\uFFFD") && lineEnding(content) !== null;
}

/** Lines changed against a base, by index in the text shown: added or changed, and where lines were removed. */
export interface LineChanges {
  added: ReadonlySet<number>;
  /** A removal sits before this line; the line count for one at the end. */
  removedBefore: ReadonlySet<number>;
}

/** The lines of `text`, without a final newline's empty line. */
function splitLines(text: string): string[] {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  return body.split(/\r?\n/);
}

/**
 * `changes`, made for the text `from`, carried over to the text `to`: lines
 * kept before and after an edit keep their marks, and the lines in between
 * were typed, so they are changed.
 */
export function carryChanges(changes: LineChanges, from: string, to: string): LineChanges {
  if (from === to) return changes;
  const a = splitLines(from);
  const b = splitLines(to);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const shift = b.length - a.length;
  const added = new Set<number>();
  const removedBefore = new Set<number>();
  for (const i of changes.added) {
    if (i < head) added.add(i);
    else if (i >= a.length - tail) added.add(i + shift);
  }
  for (const i of changes.removedBefore) {
    if (i <= head) removedBefore.add(i);
    else if (i >= a.length - tail) removedBefore.add(i + shift);
  }
  for (let i = head; i < b.length - tail; i++) added.add(i);
  // Lines taken out with nothing typed in their place.
  if (head === b.length - tail && a.length > b.length) removedBefore.add(head);
  return { added, removedBefore };
}

export interface FileTextProps {
  text: string;
  /** The file's path, which names its language. */
  path?: string;
  matches?: FindMatch[];
  current?: number;
  changes?: LineChanges;
  /** Changed lines get a bar beside their numbers rather than a tint. */
  bars?: boolean;
  /** Lines (by index) that just changed; bumping the set's identity flashes them again. */
  flash?: ReadonlySet<number>;
  onChange?(text: string): void;
  /** Where the caret is, 1-based, as it moves. */
  onCaret?(line: number, column: number): void;
  /** A line (1-based) to mark and scroll to; a new `n` goes there again. */
  goTo?: { line: number; n: number };
  onDoubleClick?(): void;
  /** Where the person is in the file, shared with the Editor's code: opened there, and kept up to date. */
  place?: RefObject<Place | null>;
}

/** The height of a line, in pixels (`leading-5`). */
const LINE = 20;
/** Lines drawn each as its own before and after those on screen; the rest are one plain text, as tall. */
const NEAR = 200;
/** How far it is scrolled before other lines are drawn. */
const STEP = 100;
/** The most lines a screen shows, before it is measured. */
const SCREEN = 100;
/** The most lines kept for a click to be the start of a selection that a ⇧-click far away ends. */
const CLICK_KEEPS = 2_000;

/**
 * Text in numbered lines, colored by its language, with find's `matches`
 * marked and the `current` one scrolled to; `changes` tint changed lines (or,
 * with `bars`, mark them beside their numbers) and mark removed ones. With
 * `onChange` it is typed in: a textarea with clear text lies over the lines,
 * so colors and marks still show beneath the caret. `flash` lines glow once.
 */
export function FileText({
  text,
  path,
  matches = [],
  current = 0,
  changes,
  bars = false,
  flash,
  onChange,
  onCaret,
  goTo,
  onDoubleClick,
  place,
}: FileTextProps) {
  const box = useRef<HTMLDivElement>(null);
  const typing = !!onChange;
  const lines = useMemo(() => {
    const out: { start: number; text: string }[] = [];
    const body = text.endsWith("\n") ? text.slice(0, -1) : text;
    const re = /\r?\n/g;
    let start = 0;
    for (let m = re.exec(body); m; m = re.exec(body)) {
      out.push({ start, text: body.slice(start, m.index) });
      start = m.index + m[0].length;
    }
    out.push({ start, text: body.slice(start) });
    return out;
  }, [text]);
  // Each line's matches, in order: lines and matches both run forward.
  const marks = useMemo(() => {
    const out = new Map<number, number[]>();
    let line = 0;
    matches.forEach((m, i) => {
      while (line + 1 < lines.length && lines[line + 1]!.start <= m.start) line++;
      out.set(line, [...(out.get(line) ?? []), i]);
    });
    return out;
  }, [matches, lines]);
  // Colored once typing settles, the whole file at once: meanwhile a line an
  // edit only moved keeps its colors, and one it changed draws plain.
  const colored = useSettled(text, COLOR_SETTLE_MS);
  const [tokens] = useHighlighted(
    useMemo(() => [splitLines(colored).join("\n")], [colored]),
    path ? languageFor(path) : null,
  );
  const colorsOf = useMemo(() => lineColorer(tokens), [tokens]);
  // Every line as an element is what makes a long file slow to open: only those near the screen are.
  const [near, setNear] = useState<{ top: number; keep: readonly [number, number] | null }>(() => ({
    top: goTo && goTo.line <= lines.length && place?.current?.went !== goTo.n ? goTo.line - 1 : (place?.current?.top || place?.current?.line) ?? 0,
    keep: null,
  }));
  const screen = Math.max(SCREEN, Math.ceil((box.current?.clientHeight ?? 0) / LINE));
  const first = Math.max(0, Math.min(near.top - NEAR, lines.length - screen - NEAR, near.keep?.[0] ?? near.top));
  const last = Math.min(lines.length, Math.max(near.top + screen + NEAR, near.keep?.[1] ?? 0));
  /** Draw the lines from `top`. The rows that a selection is in stay: it would go with them. */
  const drawFrom = (top: number) => {
    const chosen = getSelection();
    const ends = [chosen?.anchorNode, chosen?.focusNode].filter((n) => !!n && !!box.current?.contains(n));
    if (typing || !ends.length) return setNear({ top, keep: null });
    const far = ends.some((n) => (n instanceof Element ? n : n!.parentElement)?.closest(`[${FAR}]`));
    // It ends in a text that stands for many lines, which other rows would cut: they come once it is over.
    if (far && !chosen!.isCollapsed) return;
    const many = Math.max(last, top + screen) - Math.min(first, top) > CLICK_KEEPS;
    setNear({ top, keep: chosen!.isCollapsed && many ? null : [first, last] });
  };
  /** What to show once its line is drawn. */
  const wanted = useRef<string | null>(null);
  const show = (selector: string, line: number) => {
    const el = box.current;
    if (!el || line >= lines.length) return;
    const drawn = line >= first && line < last;
    wanted.current = drawn ? null : selector;
    if (drawn) el.querySelector(selector)?.scrollIntoView?.({ block: "center", inline: "nearest" });
    setNear({ top: line, keep: null });
  };
  useLayoutEffect(() => {
    const selector = wanted.current;
    wanted.current = null;
    if (selector) box.current?.querySelector(selector)?.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [first, last]);
  useEffect(() => {
    const line = [...marks].find(([, at]) => at.includes(current))?.[0];
    if (line !== undefined) show("[data-current]", line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches, current]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !place?.current) return;
    const { top, line } = place.current;
    el.scrollTop = top ? (top - 1) * LINE : Math.max(0, line * LINE - el.clientHeight / 2);
  }, [place]);
  useEffect(() => {
    if (!goTo || (place && place.current?.went === goTo.n)) return;
    if (place) place.current = { ...START, ...place.current, went: goTo.n };
    show('[data-line][aria-current="true"]', goTo.line - 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo?.n, goTo?.line]);
  // Set through the element, not as a child, so the text is in the page once.
  const area = useRef<HTMLTextAreaElement>(null);
  const typed = useMemo(() => (onChange ? text.replace(/\r\n/g, "\n") : ""), [onChange, text]);
  const filled = useRef(false);
  // A textarea that comes back (editing again) is filled afresh.
  useLayoutEffect(() => {
    if (!typing) filled.current = false;
  }, [typing]);
  const caret = () => {
    const el = area.current;
    if (!el || !onCaret) return;
    const before = el.value.slice(0, el.selectionStart);
    const line = before.split("\n").length;
    const column = before.length - before.lastIndexOf("\n");
    if (place) place.current = { ...START, ...place.current, line, column };
    onCaret(line, column);
  };
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || el.value === typed) return;
    // The first fill is the file as read: nothing to undo back to.
    if (!filled.current) {
      el.value = typed;
      filled.current = true;
      if (place?.current) {
        const { line, column } = place.current;
        const at = typed.split("\n").slice(0, line - 1).reduce((n, l) => n + l.length + 1, column - 1);
        el.setSelectionRange(at, at);
      }
      return;
    }
    replaceOutside(el, typed);
  }, [typed]);
  // A removal draws as a red rule at the top of the line after it, which never moves a line.
  const removed = (i: number) => changes?.removedBefore.has(i) && REMOVAL_RULE;
  const tint = !bars;
  const flashKey = useFlashKey(flash);
  return (
    <div
      ref={box}
      className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset"
      data-testid="file-content"
      // Read, it scrolls with the arrow keys once focused; typed in, the textarea has the focus.
      {...{ [CODE_SCROLL]: "" }}
      role="group"
      aria-label={path ? `Lines of ${basename(path)}` : "Lines"}
      tabIndex={onChange ? undefined : 0}
      onDoubleClick={onDoubleClick}
      onScroll={(e) => {
        const at = Math.floor(e.currentTarget.scrollTop / LINE);
        if (place) place.current = { ...START, ...place.current, top: at + 1 };
        if (Math.abs(at - near.top) >= STEP) drawFrom(at);
      }}
    >
      <div className="flex min-w-max font-mono text-xs leading-5">
        <div className="text-muted-foreground border-r text-right select-none" aria-hidden>
          <Far from={0} to={first} line={(i) => String(i + 1)} className="px-2" />
          {lines.slice(first, last).map((_, n) => first + n).map((i) => (
            <div
              key={i}
              className={cn(
                "px-2",
                tint && changes?.added.has(i) && "bg-add text-done",
                bars && changes?.added.has(i) && CHANGE_BAR,
                removed(i),
              )}
              data-changed={bars && changes?.added.has(i) ? "" : undefined}
            >
              {i + 1}
            </div>
          ))}
          <Far from={last} to={lines.length} line={(i) => String(i + 1)} className="px-2" />
          {changes?.removedBefore.has(lines.length) && <div className={cn("h-0", removed(lines.length))} />}
        </div>
        <div className="grid flex-1">
          {/* One more line under the text, for the caret after a final newline. */}
          <div className={cn("col-start-1 row-start-1 whitespace-pre", onChange && "pb-5")}>
            <Far from={0} to={first} line={(i) => lines[i]!.text} className="px-3" />
            {lines.slice(first, last).map((line, n) => {
              const i = first + n;
              const colors = marks.has(i) ? null : colorsOf(i, line.text);
              return (
                <FileLine
                  key={flash?.has(i) ? `${i}:${flashKey}` : i}
                  text={line.text}
                  colors={colors}
                  here={goTo?.line === i + 1}
                  className={cn(
                    "px-3",
                    tint && changes?.added.has(i) && "bg-add",
                    removed(i),
                    flash?.has(i) && LINE_FLASH,
                  )}
                >
                  {marks.has(i) ? <Marked line={line} matches={matches} at={marks.get(i)!} current={current} /> : null}
                </FileLine>
              );
            })}
            <Far from={last} to={lines.length} line={(i) => lines[i]!.text} className="px-3" />
          </div>
          {onChange && (
            <textarea
              className="caret-foreground col-start-1 row-start-1 resize-none overflow-hidden bg-transparent px-3 font-mono text-xs leading-5 whitespace-pre text-transparent outline-none"
              ref={area}
              // Focus here is editing: an agent's page does not pull the panel away (spec 7.4.4).
              {...{ [FILE_EDITOR]: "" }}
              aria-label="File text"
              wrap="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => {
                onChange(e.target.value);
                caret();
              }}
              onSelect={caret}
              onKeyDown={(e) => {
                // Tab types a tab, as in an editor, rather than leaving the file.
                if (e.key !== "Tab" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
                e.preventDefault();
                document.execCommand("insertText", false, "\t");
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** Marks a text that stands for many lines. */
const FAR = "data-far";

/** Lines away from the screen, as one text of their height: found, selected and copied like the rest. */
function Far({ from, to, line, className }: { from: number; to: number; line(i: number): string; className: string }) {
  if (from >= to) return null;
  const text = Array.from({ length: to - from }, (_, n) => line(from + n)).join("\n");
  return (
    <div className={cn(className, "whitespace-pre")} style={{ height: (to - from) * LINE }} {...{ [FAR]: "" }}>
      {text}
    </div>
  );
}

/** A number that moves each time a new `flash` set arrives, so its lines remount and glow again. */
function useFlashKey(flash: ReadonlySet<number> | undefined): number {
  const seen = useRef<{ set: ReadonlySet<number> | undefined; n: number }>({ set: undefined, n: 0 });
  if (seen.current.set !== flash) seen.current = { set: flash, n: seen.current.n + 1 };
  return seen.current.n;
}

/** How long typing pauses before the file is colored again. */
export const COLOR_SETTLE_MS = 300;

/** `value` once it has stayed the same for `ms`; the first value at once. */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Each line's colors from a coloring of the file: the line at its index,
 * else (it moved since) a colored line with the same text; null for one
 * typed since.
 */
export function lineColorer(tokens: ColoredLines | null): (i: number, line: string) => readonly ThemedToken[] | null {
  const textOf = (t: readonly ThemedToken[]) => t.map((x) => x.content).join("");
  let byText: Map<string, readonly ThemedToken[]> | null = null;
  return (i, line) => {
    const at = tokens?.[i];
    if (!tokens) return null;
    if (at && textOf(at) === line) return at;
    if (!byText) {
      byText = new Map();
      for (const t of tokens) if (t && !byText.has(textOf(t))) byText.set(textOf(t), t);
    }
    return byText.get(line) ?? null;
  };
}

/** One line of a file; redrawn only when its text, colors or look change. Matches draw as `children`. */
const FileLine = memo(function FileLine({
  text,
  colors,
  here,
  className,
  children,
}: {
  text: string;
  colors: readonly ThemedToken[] | null;
  /** The line that was gone to. */
  here: boolean;
  className: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn(className, here && "bg-accent")} aria-current={here || undefined} data-line>
      {children ?? (colors && text ? <TokenLine tokens={colors} /> : text || " ")}
    </div>
  );
});

/** The one span `before` and `after` differ in: where it starts and ends in `before`, and what replaces it. */
export function textChange(before: string, after: string): { start: number; end: number; text: string } | null {
  if (before === after) return null;
  let start = 0;
  const most = Math.min(before.length, after.length);
  while (start < most && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < most - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) };
}

/**
 * Put `next` in the textarea after a change made outside it (replace, or the
 * file changing on disk): only the span that differs is replaced, so the
 * caret stays where it was. Through the editing commands where the textarea
 * can take focus, so ⌘Z undoes it as it does typing.
 */
function replaceOutside(el: HTMLTextAreaElement, next: string) {
  const before = el.value;
  const change = textChange(before, next);
  if (!change) return;
  const { selectionStart: from, selectionEnd: to } = el;
  const delta = change.text.length - (change.end - change.start);
  const shift = (at: number) => (at <= change.start ? at : at >= change.end ? at + delta : change.start + change.text.length);
  const back = document.activeElement;
  el.focus({ preventScroll: true });
  let done = false;
  // Only into this textarea: a hidden tab cannot take focus, and the command would type elsewhere.
  if (document.activeElement === el) {
    el.setSelectionRange(change.start, change.end);
    done = document.execCommand?.(change.text ? "insertText" : "delete", false, change.text) && el.value === next;
  }
  if (!done) {
    if (el.value !== before) el.value = before;
    el.setRangeText(change.text, change.start, change.end);
  }
  el.setSelectionRange(shift(from), shift(to));
  if (back instanceof HTMLElement && back !== el) back.focus({ preventScroll: true });
}

/** One line split around its matches (`at`, indexes into `matches`). */
function Marked({ line, matches, at, current }: { line: { start: number; text: string }; matches: FindMatch[]; at: number[]; current: number }) {
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const i of at) {
    const m = matches[i]!;
    const start = m.start - line.start;
    const end = Math.min(m.end - line.start, line.text.length);
    parts.push(line.text.slice(from, start));
    parts.push(
      <mark key={i} className={cn("text-foreground", findMark(i === current))} data-current={i === current || undefined}>
        {line.text.slice(start, end)}
      </mark>,
    );
    from = end;
  }
  parts.push(line.text.slice(from));
  return <>{parts}</>;
}
