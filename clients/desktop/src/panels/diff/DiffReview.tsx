// Every change in one column of file cards, with no side list: the header
// says what is compared, jumps to a file, counts what is viewed and sets
// how lines show. J and K move between cards; V marks one viewed, folds it
// and moves on.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, Columns2, Maximize2, Minimize2, Rows2 } from "lucide-react";
import type { DiffFile, DiffRequest } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { PanelToolbar } from "@/components/ui/panel-toolbar";
import { SegmentedControl } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import type { FileLineRef } from "@/lib/page-handoff";
import {
  diffHideWhitespace,
  diffLayout,
  diffWrap,
  rememberDiffHideWhitespace,
  rememberDiffLayout,
  rememberDiffWrap,
  type DiffLayout,
} from "@/lib/prefs";
import { hint, matches, shortcut } from "@/lib/shortcuts";
import { usePref } from "@/lib/use-pref";
import { DiffCard } from "./DiffCard";
import { JumpMenu } from "./JumpMenu";
import { ReviewOptions } from "./ReviewOptions";

/** "3 of 8 viewed" and its bar. */
function Progress({ viewed, total }: { viewed: number; total: number }) {
  return (
    <span className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs tabular-nums" title="Files you marked viewed">
      {viewed} of {total} viewed
      <span className="bg-muted h-1 w-14 overflow-hidden rounded-full" aria-hidden>
        <span
          className="bg-done block h-full rounded-full transition-[width] duration-300"
          style={{ width: `${total ? (100 * viewed) / total : 0}%` }}
        />
      </span>
    </span>
  );
}

/** A file starts folded once viewed, or when it was deleted or is too large to show. */
const startsFolded = (file: DiffFile, viewed: boolean) => viewed || file.change === "deleted" || file.too_large;

/** A key typed into a field is the field's. */
const typing = (target: EventTarget) =>
  target instanceof HTMLElement && !!target.closest("input, textarea, select, [contenteditable='true']");

export function DiffReview({
  workspaceId,
  files,
  request,
  revision,
  active,
  focus,
  viewed,
  onViewed,
  scope,
  wide,
  onWide,
  onClose,
  onOpenFile,
  onAsk,
}: {
  workspaceId: string;
  files: readonly DiffFile[];
  request: DiffRequest;
  revision: number;
  /** On screen: cards load only then. */
  active: boolean;
  /** A file to go to; a new `n` goes again. */
  focus: { path: string; n: number } | null;
  viewed(file: DiffFile): boolean;
  onViewed(files: readonly DiffFile[], on: boolean): void;
  /** The scope picker. */
  scope: ReactNode;
  /** The panel fills the window beside a narrow chat. */
  wide: boolean;
  /** Widen or narrow the panel; absent where it can't (a drawer). */
  onWide?(wide: boolean): void;
  onClose(): void;
  onOpenFile(path: string): void;
  onAsk?(path: string, at: FileLineRef): void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<string | null>(null);
  /** Folds the person chose, over where each card starts. */
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [whole, setWhole] = useState(false);
  const layout = usePref(diffLayout);
  const wrap = usePref(diffWrap);
  const hideWhitespace = usePref(diffHideWhitespace);
  const count = files.filter(viewed).length;
  const folded = (f: DiffFile) => folds[f.path] ?? startsFolded(f, viewed(f));

  /** Bring `path`'s card to the top of the view. */
  function goTo(path: string, unfold = false) {
    setCurrent(path);
    if (unfold) setFolds((all) => ({ ...all, [path]: false }));
    const box = scroller.current;
    const card = box?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
    if (box && card) box.scrollTop = card.offsetTop - 12;
  }
  /** The card `by` away from the current one. */
  function step(by: number) {
    if (files.length === 0) return;
    const at = files.findIndex((f) => f.path === current);
    const next = at < 0 ? (by > 0 ? 0 : files.length - 1) : Math.max(0, Math.min(files.length - 1, at + by));
    goTo(files[next]!.path);
  }
  /** Mark `file` viewed or not; viewed, it folds and the review moves on. */
  function toggleViewed(file: DiffFile) {
    const on = !viewed(file);
    onViewed([file], on);
    setFolds((all) => ({ ...all, [file.path]: on }));
    if (on) {
      const at = files.indexOf(file);
      if (at >= 0 && at < files.length - 1) goTo(files[at + 1]!.path);
      else setCurrent(file.path);
    }
  }

  const focusN = focus?.n ?? 0;
  useEffect(() => {
    if (!focus) return;
    goTo(focus.path, true);
    scroller.current?.focus({ preventScroll: true });
    // A new request goes again; the files arriving later go once they hold it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusN, files.some((f) => f.path === focus?.path)]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.defaultPrevented || typing(e.target)) return;
    if (matches(e, shortcut("review-next").combo)) step(1);
    else if (matches(e, shortcut("review-prev").combo)) step(-1);
    else if (matches(e, shortcut("review-viewed").combo)) {
      const file = files.find((f) => f.path === current) ?? files[0];
      if (!file) return;
      toggleViewed(file);
    } else return;
    e.preventDefault();
  }

  const all = (fold: boolean) => setFolds(Object.fromEntries(files.map((f) => [f.path, fold])));

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="diff-review" onKeyDown={onKeyDown}>
      <PanelToolbar label="Review">
        <Tooltip content="Back to the list">
          <Button size="icon-sm" variant="ghost" aria-label="Back to the list" onClick={onClose}>
            <ArrowLeft />
          </Button>
        </Tooltip>
        {scope}
        <JumpMenu files={files} viewed={viewed} active={current} onGo={(path) => goTo(path, true)} />
        <span className="flex-1" />
        <Progress viewed={count} total={files.length} />
        <Tooltip content={`Previous file (${hint("review-prev")})`}>
          <Button size="icon-sm" variant="ghost" aria-label="Previous file" onClick={() => step(-1)}>
            <ChevronUp />
          </Button>
        </Tooltip>
        <Tooltip content={`Next file (${hint("review-next")})`}>
          <Button size="icon-sm" variant="ghost" aria-label="Next file" onClick={() => step(1)}>
            <ChevronDown />
          </Button>
        </Tooltip>
        <SegmentedControl<DiffLayout>
          label="Layout"
          value={layout}
          options={[
            { value: "unified", label: "Unified", icon: <Rows2 /> },
            { value: "split", label: "Split", icon: <Columns2 /> },
          ]}
          onChange={rememberDiffLayout}
        />
        <ReviewOptions
          hideWhitespace={hideWhitespace}
          wrap={wrap}
          whole={whole}
          onHideWhitespace={rememberDiffHideWhitespace}
          onWrap={rememberDiffWrap}
          onWhole={setWhole}
          onExpandAll={() => all(false)}
          onCollapseAll={() => all(true)}
          onAllViewed={() => {
            onViewed(files, true);
            all(true);
          }}
        />
        {onWide && (
          <Tooltip content={wide ? "Narrow the panel" : "Widen the panel"}>
            <Button size="icon-sm" variant="ghost" aria-label={wide ? "Narrow the panel" : "Widen the panel"} onClick={() => onWide(!wide)}>
              {wide ? <Minimize2 /> : <Maximize2 />}
            </Button>
          </Tooltip>
        )}
      </PanelToolbar>
      <div
        ref={scroller}
        className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-auto px-4 pt-3 pb-20 outline-none focus-visible:ring-2 focus-visible:ring-inset"
        tabIndex={0}
        role="region"
        aria-label="Changes"
        aria-keyshortcuts="J K V"
      >
        {files.map((f) => (
          <DiffCard
            key={f.path}
            workspaceId={workspaceId}
            file={f}
            request={request}
            revision={revision}
            active={active}
            current={f.path === current}
            folded={folded(f)}
            viewed={viewed(f)}
            layout={layout}
            wrap={wrap}
            whole={whole}
            scroller={scroller}
            onFold={(fold) => setFolds((all) => ({ ...all, [f.path]: fold }))}
            onViewed={() => toggleViewed(f)}
            onOpenFile={onOpenFile}
            onAsk={onAsk}
          />
        ))}
      </div>
    </div>
  );
}
