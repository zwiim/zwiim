// Every change in one column of file cards, with no side list: the header
// says what is compared, jumps to a file and counts what is viewed.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Maximize2, Minimize2 } from "lucide-react";
import type { DiffFile, DiffRequest } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { PanelToolbar } from "@/components/ui/panel-toolbar";
import { Tooltip } from "@/components/ui/tooltip";
import { diffLayout } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { DiffCard } from "./DiffCard";
import { JumpMenu } from "./JumpMenu";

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

export function DiffReview({
  workspaceId,
  files,
  request,
  revision,
  active,
  focus,
  viewed,
  scope,
  wide,
  onWide,
  onClose,
  onOpenFile,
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
  /** The scope picker. */
  scope: ReactNode;
  /** The panel fills the window beside a narrow chat. */
  wide: boolean;
  /** Widen or narrow the panel; absent where it can't (a drawer). */
  onWide?(wide: boolean): void;
  onClose(): void;
  onOpenFile(path: string): void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const layout = usePref(diffLayout);
  const count = files.filter(viewed).length;

  /** Bring `path`'s card to the top of the view. */
  function goTo(path: string) {
    setCurrent(path);
    const box = scroller.current;
    const card = box?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
    if (box && card) box.scrollTop = card.offsetTop - 12;
  }

  const focusN = focus?.n ?? 0;
  useEffect(() => {
    if (!focus) return;
    goTo(focus.path);
    scroller.current?.focus({ preventScroll: true });
    // A new request goes again; the files arriving later go once they hold it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusN, files.some((f) => f.path === focus?.path)]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="diff-review">
      <PanelToolbar label="Review">
        <Tooltip content="Back to the list">
          <Button size="icon-sm" variant="ghost" aria-label="Back to the list" onClick={onClose}>
            <ArrowLeft />
          </Button>
        </Tooltip>
        {scope}
        <JumpMenu files={files} viewed={viewed} active={current} onGo={goTo} />
        <span className="flex-1" />
        <Progress viewed={count} total={files.length} />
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
            layout={layout}
            scroller={scroller}
            onOpenFile={onOpenFile}
          />
        ))}
      </div>
    </div>
  );
}
