// Every changed file as one compact row: the header says what is compared,
// jumps to a file, counts what is viewed and sets how a file's changes show.
// ↑ ↓ (and J K) move between rows, Enter (or a click) opens a file's changes
// under its row or closes them, and V marks one viewed and moves on.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, Columns2, Rows2 } from "lucide-react";
import type { DiffFile } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { PanelToolbar } from "@/components/ui/panel-toolbar";
import { SegmentedControl } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import { diffHideWhitespace, diffLayout, rememberDiffHideWhitespace, rememberDiffLayout, type DiffLayout } from "@/lib/prefs";
import { hint, matches, shortcut } from "@/lib/shortcuts";
import { usePref } from "@/lib/use-pref";
import { JumpMenu } from "./JumpMenu";
import { ReviewOptions } from "./ReviewOptions";
import { ReviewRow } from "./ReviewRow";

/** The header's width from which its Unified/Split switch shows (`@xl`, 36rem). */
const SPLIT_ROOM = 576;

/** "3 of 8 viewed" and its bar, as the header has room: the text from 672px, the bar from 768px. */
function Progress({ viewed, total }: { viewed: number; total: number }) {
  return (
    <span className="text-muted-foreground hidden shrink-0 items-center gap-2 text-xs tabular-nums @2xl:flex" title="Files you marked viewed">
      {viewed} of {total} viewed
      <span className="bg-muted hidden h-1 w-14 overflow-hidden rounded-full @3xl:block" aria-hidden>
        <span
          className="bg-done block h-full rounded-full transition-[width] duration-300"
          style={{ width: `${total ? (100 * viewed) / total : 0}%` }}
        />
      </span>
    </span>
  );
}

/** A key typed into a field is the field's. */
const typing = (target: EventTarget) =>
  target instanceof HTMLElement && !!target.closest("input, textarea, select, [contenteditable='true']");

export function DiffReview({
  files,
  focus,
  viewed,
  onViewed,
  scope,
  onClose,
  onOpenFile,
  changes,
}: {
  files: readonly DiffFile[];
  /** A file to go to; a new `n` goes again. */
  focus: { path: string; n: number } | null;
  viewed(file: DiffFile): boolean;
  onViewed(files: readonly DiffFile[], on: boolean): void;
  /** The scope picker. */
  scope: ReactNode;
  onClose(): void;
  onOpenFile(path: string): void;
  /** A file's changes, shown under its row. */
  changes(file: DiffFile): ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<string | null>(null);
  /** The rows whose changes show. */
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const id = useId();
  const layout = usePref(diffLayout);
  const hideWhitespace = usePref(diffHideWhitespace);
  const count = files.filter(viewed).length;
  // Before any is chosen, or once the chosen one has left the list, the first row is the one Tab reaches.
  const at = current !== null && files.some((f) => f.path === current) ? current : (files[0]?.path ?? null);
  const shown = files.filter((f) => open.has(f.path)).length;

  /** Select `path`'s row: it scrolls into view and, with `focus`, takes focus. */
  function goTo(path: string, focus = true) {
    setCurrent(path);
    const row = list.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
    if (focus) row?.querySelector<HTMLElement>("[data-row]")?.focus({ preventScroll: true });
  }
  /** The row `by` away from the current one. */
  function step(by: number) {
    if (files.length === 0) return;
    const i = files.findIndex((f) => f.path === current);
    const next = i < 0 ? (by > 0 ? 0 : files.length - 1) : Math.max(0, Math.min(files.length - 1, i + by));
    goTo(files[next]!.path);
  }
  /** Open `path`'s changes under its row, or close them. */
  function toggleOpen(path: string) {
    setCurrent(path);
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }
  /** Mark `file` viewed or not; viewed, the review moves on. */
  function toggleViewed(file: DiffFile) {
    const on = !viewed(file);
    onViewed([file], on);
    if (on) {
      const i = files.indexOf(file);
      if (i >= 0 && i < files.length - 1) goTo(files[i + 1]!.path);
      else setCurrent(file.path);
    }
  }

  const focusN = focus?.n ?? 0;
  useEffect(() => {
    // A file the review does not list (left out of Review selected) is not gone to.
    if (!focus || !files.some((f) => f.path === focus.path)) return;
    goTo(focus.path);
    // A new request goes again; the files arriving later go once they hold it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusN, files.some((f) => f.path === focus?.path)]);

  // Narrower than the header's Split switch needs (576px, `@xl`): the ⋯ menu carries Split instead. Measured, not
  // CSS-hidden, because a hidden menu item would still take the menu's keyboard focus.
  const box = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(true);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const measure = () => setNarrow(node.getBoundingClientRect().width < SPLIT_ROOM);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.defaultPrevented || typing(e.target)) return;
    if (e.key === "ArrowDown" || matches(e, shortcut("review-next").combo)) step(1);
    else if (e.key === "ArrowUp" || matches(e, shortcut("review-prev").combo)) step(-1);
    else if (e.key === "Home" && files[0]) goTo(files[0].path);
    else if (e.key === "End" && files.length) goTo(files[files.length - 1]!.path);
    else if (e.key === "Enter" && e.target instanceof HTMLElement && e.target.matches("[data-row]")) {
      if (at) toggleOpen(at);
    }
    else if (matches(e, shortcut("review-open").combo)) {
      const file = files.find((f) => f.path === at);
      if (!file || file.change === "deleted") return;
      onOpenFile(file.path);
    } else if (matches(e, shortcut("review-viewed").combo)) {
      const file = files.find((f) => f.path === at);
      if (!file) return;
      toggleViewed(file);
    } else return;
    e.preventDefault();
  }

  return (
    // A container, so the header drops what it has no room for in a narrow panel instead of drawing over itself.
    <div ref={box} className="@container flex h-full min-h-0 flex-col" data-testid="diff-review">
      <PanelToolbar label="Review">
        <Tooltip content="Back to the list">
          <Button size="icon-sm" variant="ghost" aria-label="Back to the list" onClick={onClose}>
            <ArrowLeft />
          </Button>
        </Tooltip>
        {scope}
        <JumpMenu files={files} viewed={viewed} active={current} onGo={(path) => goTo(path)} />
        <span className="flex-1" />
        <Progress viewed={count} total={files.length} />
        <Tooltip content={`Previous file (${hint("review-prev")})`} className="hidden @3xl:inline-flex">
          <Button size="icon-sm" variant="ghost" aria-label="Previous file" onClick={() => step(-1)}>
            <ChevronUp />
          </Button>
        </Tooltip>
        <Tooltip content={`Next file (${hint("review-next")})`} className="hidden @3xl:inline-flex">
          <Button size="icon-sm" variant="ghost" aria-label="Next file" onClick={() => step(1)}>
            <ChevronDown />
          </Button>
        </Tooltip>
        {/* How a file's changes show once opened. */}
        <span className="hidden @xl:flex">
          <SegmentedControl<DiffLayout>
            label="Layout"
            value={layout}
            options={[
              { value: "unified", label: "Unified", icon: <Rows2 /> },
              { value: "split", label: "Split", icon: <Columns2 /> },
            ]}
            onChange={rememberDiffLayout}
          />
        </span>
        <ReviewOptions
          hideWhitespace={hideWhitespace}
          split={layout === "split"}
          onSplit={(on) => rememberDiffLayout(on ? "split" : "unified")}
          narrow={narrow}
          onHideWhitespace={rememberDiffHideWhitespace}
          onAllViewed={() => onViewed(files, true)}
        />
      </PanelToolbar>
      {/* Its own stacking context (isolate), so nothing in the list can paint over a menu dropped from the header. */}
      <div ref={list} className="isolate min-h-0 flex-1 overflow-auto px-2 pt-2 pb-20" onKeyDown={onKeyDown}>
        {/* Capped, so in a wide panel Viewed and Open file stay near the file they act on. */}
        <div role="list" aria-label="Changes" aria-keyshortcuts="ArrowUp ArrowDown J K V O Enter" className="max-w-4xl">
          {files.map((f, i) => (
            // The row and its changes are one item of the list.
            <div key={f.path} role="listitem">
              <ReviewRow
                file={f}
                current={f.path === at}
                viewed={viewed(f)}
                open={open.has(f.path)}
                changesId={`${id}-${i}`}
                onFocus={() => setCurrent(f.path)}
                onOpen={() => toggleOpen(f.path)}
                onViewed={() => toggleViewed(f)}
                onOpenFile={() => onOpenFile(f.path)}
              />
              {open.has(f.path) && <div id={`${id}-${i}`}>{changes(f)}</div>}
            </div>
          ))}
        </div>
        {files.length > 0 && shown === 0 && <p className="text-faint px-2 pt-3 text-xs">Choose a file to see its changes.</p>}
      </div>
    </div>
  );
}
