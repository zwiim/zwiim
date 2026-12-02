import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { GitLogEntry } from "@zwiim/sdk";
import type { GraphRow } from "@/lib/git-graph";
import { cn } from "@/lib/utils";
import { LaneBand, RefPill, ROW } from "./lanes";

/** One row of the Git tab: the uncommitted changes, or a commit. */
export type GitRow = { kind: "wip"; files: number } | { kind: "commit"; entry: GitLogEntry };

/** Rows drawn past each edge of the view, so a quick scroll never shows a gap. */
const OVERSCAN = 12;
/** What a list with no measured height draws (before layout, and in tests). */
const UNMEASURED = 40;

/** "now", "12m", "5h", "3d", "4w", "2y": a commit's age in a few characters. */
export function shortAge(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const m = Math.floor(Math.max(0, now - then) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  if (d < 365) return `${Math.floor(d / 7)}w`;
  return `${Math.floor(d / 365)}y`;
}

/**
 * The commits as a list a window at a time, each row with its band of the
 * graph (none without `graph`), its refs, subject, ↑ when not pushed, the
 * author when wide, short hash and age. One tab stop: the arrows, Home and
 * End move the active row, Enter or a click opens it.
 */
export function GraphList({
  rows,
  graph,
  lanes,
  active,
  onActive,
  onOpen,
  wide,
  footer,
  listRef,
}: {
  rows: GitRow[];
  /** Each row's band, or null for a plain list. */
  graph: GraphRow[] | null;
  lanes: number;
  active: number;
  onActive(index: number): void;
  onOpen(index: number): void;
  wide: boolean;
  footer?: ReactNode;
  listRef?: React.Ref<HTMLDivElement>;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement | null>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    setHeight(node.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setHeight(node.clientHeight));
    watch.observe(node);
    return () => watch.disconnect();
  }, []);

  // The active row stays in view as the arrows move it.
  useEffect(() => {
    const node = box.current;
    if (!node || active < 0) return;
    const top = active * ROW;
    if (top < node.scrollTop) node.scrollTop = top;
    else if (height > 0 && top + ROW > node.scrollTop + height) node.scrollTop = top + ROW - height;
  }, [active, height]);

  const shown = height > 0 ? Math.ceil(height / ROW) : UNMEASURED;
  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN);
  const last = Math.min(rows.length, Math.floor(scroll / ROW) + shown + OVERSCAN);
  const rowId = (i: number) => `${id}-row-${i}`;

  const move = (e: React.KeyboardEvent) => {
    // Keys on the footer's button are the button's: Enter loads more, it opens no commit.
    if (e.target !== e.currentTarget) return;
    const page = Math.max(1, Math.floor((height || ROW * 10) / ROW) - 1);
    const to: Record<string, number> = {
      ArrowDown: active + 1,
      ArrowUp: active - 1,
      PageDown: active + page,
      PageUp: active - page,
      Home: 0,
      End: rows.length - 1,
    };
    if (e.key === "Enter" || e.key === " ") {
      if (active < 0) return;
      e.preventDefault();
      onOpen(active);
      return;
    }
    if (!(e.key in to) || rows.length === 0) return;
    e.preventDefault();
    onActive(Math.max(0, Math.min(rows.length - 1, to[e.key]!)));
  };

  return (
    <div
      ref={(node) => {
        box.current = node;
        if (typeof listRef === "function") listRef(node);
        else if (listRef) (listRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }}
      role="listbox"
      aria-label="Commits"
      // Always on screen, not a popup: Esc still closes the drawer around it.
      data-standing=""
      aria-activedescendant={active >= 0 && active < rows.length ? rowId(active) : undefined}
      tabIndex={0}
      className="group/list relative min-h-0 flex-1 overflow-auto pb-2 outline-none"
      onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
      onKeyDown={move}
      // Focus picks the first row in view, never the top one: a click on the
      // footer's "Show older commits" focuses the list too, and the active row
      // is kept in view, which would jump back to the newest commits.
      onFocus={(e) => {
        if (active >= 0 || rows.length === 0) return;
        onActive(Math.min(rows.length - 1, Math.ceil(e.currentTarget.scrollTop / ROW)));
      }}
      data-testid="git-log"
    >
      <div className="relative" style={{ height: rows.length * ROW }}>
        {rows.slice(first, last).map((row, k) => {
          const i = first + k;
          return (
            <Row
              key={row.kind === "wip" ? "wip" : row.entry.full_hash}
              id={rowId(i)}
              row={row}
              band={graph?.[i] ?? null}
              lanes={lanes}
              top={i * ROW}
              active={i === active}
              wide={wide}
              onClick={() => {
                onActive(i);
                onOpen(i);
              }}
            />
          );
        })}
      </div>
      {footer}
    </div>
  );
}

function Row({
  id,
  row,
  band,
  lanes,
  top,
  active,
  wide,
  onClick,
}: {
  id: string;
  row: GitRow;
  band: GraphRow | null;
  lanes: number;
  top: number;
  active: boolean;
  wide: boolean;
  onClick(): void;
}) {
  const wip = row.kind === "wip";
  const entry = row.kind === "commit" ? row.entry : null;
  const subject = entry ? (entry.message.trim().split("\n")[0] ?? "") : "Uncommitted changes";
  const files = row.kind === "wip" ? row.files : 0;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-label={
        wip
          ? `Uncommitted changes, ${files} ${files === 1 ? "file" : "files"}`
          : `${subject}, ${entry!.author}, ${entry!.hash}${entry!.pushed === false ? ", not pushed" : ""}`
      }
      className={cn(
        "text-ui absolute inset-x-0 flex items-center gap-1.5 pr-3 whitespace-nowrap transition-colors duration-100",
        band ? "" : "pl-3",
        active ? "bg-accent group-focus-visible/list:ring-ring group-focus-visible/list:ring-2 group-focus-visible/list:ring-inset" : "hover:bg-muted",
      )}
      style={{ top, height: ROW }}
      onClick={onClick}
    >
      {band && <LaneBand row={band} width={lanes} merge={(entry?.parents?.length ?? 0) > 1} wip={wip} />}
      {entry?.refs?.map((r) => (
        <RefPill key={`${r.kind}:${r.name}`} gitRef={r} lane={band?.lane ?? 0} />
      ))}
      {/* The subject keeps a few words: many refs give way first, each down to its icon (its name is in its title). */}
      <span className={cn("min-w-20 flex-1 truncate", wip && "text-muted-foreground italic")} title={entry?.message.trim()}>
        {subject}
        {wip && ` · ${files} ${files === 1 ? "file" : "files"}`}
      </span>
      {entry?.pushed === false && (
        <span className="text-brand shrink-0 text-xs" title="Not pushed yet" aria-hidden>
          ↑
        </span>
      )}
      {entry && wide && <span className="text-muted-foreground shrink-0 truncate text-xs">{entry.author}</span>}
      {entry && <span className="text-faint shrink-0 font-mono text-2xs">{entry.hash}</span>}
      {entry && (
        <span
          className="text-muted-foreground w-7 shrink-0 text-right text-xs tabular-nums"
          title={new Date(entry.date).toLocaleString()}
        >
          {shortAge(entry.date)}
        </span>
      )}
    </div>
  );
}
