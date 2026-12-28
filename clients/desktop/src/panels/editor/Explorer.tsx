import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DiffRequest, WorkspaceInfo } from "@zwiim/sdk";
import { popupOpen, useDrawer } from "@/components/ui/drawer";
import { SegmentedControl } from "@/components/ui/segmented";
import { EXPLORER_LABEL, EXPLORER_PANE } from "@/constants";
import { EXPLORER } from "@/lib/shell";
import { cn } from "@/lib/utils";
import type { OpenDoc } from "../center/tabs";
import { DiffPanel } from "../DiffPanel";
import { FilesPanel } from "../FilesPanel";
import { focusArea } from "./areas";
import { ColumnEdge } from "./ColumnEdge";
import type { Tool } from "./EditorRail";
import { ReviewList } from "./review/ReviewList";
import type { Review } from "./review/store";
import { ALL_CHANGES, TO_REVIEW } from "./review/words";
import { SearchPane } from "./SearchPane";

/** How the Explorer asks for a file: in its changes, or at a line. */
export interface OpenFrom {
  diff?: DiffRequest;
  view?: "changes";
  line?: number;
}

// The Explorer's first row is as tall as the files' bar beside it; a second one is a panel's own.
const FIRST_ROW = { "--toolbar": "2.75rem" } as React.CSSProperties;
const SECOND_ROW = { "--toolbar": "2.25rem" } as React.CSSProperties;

/**
 * The Editor's side pane: the worktree's changes, its files, or a search in them, as the rail picks. A column beside the
 * code, or in a narrow window a drawer over it. Its panes stay mounted while it is folded, so the rail's count goes on.
 */
export function Explorer({
  workspace,
  tool,
  mode,
  shown,
  width,
  maxWidth,
  onWidth,
  searchAsk,
  showing,
  reveal,
  onOpen,
  onUnviewed,
  review,
  onAddToChat,
  onMoved,
  onClose,
}: {
  workspace: WorkspaceInfo;
  tool: Tool;
  mode: "docked" | "drawer";
  shown: boolean;
  width: number;
  /** The widest its edge takes it. */
  maxWidth: number;
  onWidth(width: number): void;
  /** Each new number puts focus in the search box. */
  searchAsk: number;
  /** The file in the code area, to mark in the lists. */
  showing: OpenDoc | null;
  /** A path to show in Files; a new `n` shows it again. */
  reveal: { path: string; n: number } | null;
  onOpen(path: string, from?: OpenFrom): void;
  /** Changed files not marked viewed; null while not known. */
  onUnviewed(n: number | null): void;
  /** What is left to keep or undo; null on a Host without it, where files are marked viewed instead. */
  review: Review | null;
  onAddToChat?(path: string): void;
  onMoved(from: string, to: string): void;
  /** Close it, as a drawer. */
  onClose(): void;
}) {
  const docked = mode === "docked";
  const [visited, setVisited] = useState<ReadonlySet<Tool>>(() => new Set<Tool>(["changes", tool]));
  useEffect(() => setVisited((v) => (v.has(tool) ? v : new Set([...v, tool]))), [tool]);
  const sheet = useDrawer({ open: shown, enabled: !docked, side: "left", width, label: EXPLORER_LABEL, onClose });
  // Folded, or left without its column, with focus in it: the rail that shows it again takes the focus.
  useLayoutEffect(() => {
    if (!shown && sheet.ref.current?.contains(document.activeElement)) focusArea("rail");
  }, [shown, docked, sheet.ref]);
  // Two lists of the same files, one at a time: what is left to keep or undo, or every change. With nothing left there is
  // only the second; when something comes, it shows, unless the person is in the other list.
  const left = review?.files?.length ?? 0;
  const [all, setAll] = useState(false);
  const every = useRef<HTMLDivElement>(null);
  const some = left > 0;
  // Before it is painted: a list that hides drops the focus in it.
  useLayoutEffect(() => setAll(some && !!every.current?.contains(document.activeElement)), [some]);
  const toReview = some && !all;
  const pane = (t: Tool, children: React.ReactNode) =>
    visited.has(t) && (
      <div className={cn("absolute inset-0", tool !== t && "invisible")} aria-hidden={tool !== t || undefined}>
        {children}
      </div>
    );
  return (
    <>
      {sheet.scrim}
      <aside
        ref={sheet.ref}
        aria-label={EXPLORER_LABEL}
        {...sheet.props}
        id={EXPLORER_PANE}
        data-editor-area="explorer"
        className={cn(
          "bg-sidebar border-sidebar-border",
          docked ? (shown ? "relative shrink-0 border-r" : "hidden") : sheet.props.className,
        )}
        style={docked ? { width } : sheet.props.style}
        {...(docked && !shown ? { hidden: true } : {})}
        // Beside the code, Esc is the way back to it; a drawer's Esc closes the drawer.
        {...(docked && {
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            if (!e.currentTarget.contains(e.target as Node) || popupOpen(e.currentTarget)) return;
            e.preventDefault();
            focusArea("code");
          },
        })}
      >
        <div className={cn("absolute inset-0", docked && "animate-fade-in")} style={FIRST_ROW}>
          {pane(
            "changes",
            <div className="flex h-full flex-col">
              {some && (
                <div className="border-border flex h-11 shrink-0 items-center border-b px-2">
                  <SegmentedControl
                    stretch
                    size="sm"
                    label="Which changes"
                    value={all ? "all" : "left"}
                    onChange={(v) => setAll(v === "all")}
                    options={[
                      { value: "left", label: `${TO_REVIEW} ${left}` },
                      { value: "all", label: ALL_CHANGES },
                    ]}
                  />
                </div>
              )}
              <div className="relative min-h-0 flex-1" style={some ? SECOND_ROW : undefined}>
                {toReview && <ReviewList review={review!} showing={showing?.path ?? null} onOpen={(path) => onOpen(path, { view: "changes" })} />}
                <div ref={every} className={cn("absolute inset-0", toReview && "invisible")} aria-hidden={toReview || undefined}>
                  <DiffPanel
                    workspace={workspace}
                    place="editor"
                    active={shown && tool === "changes" && !toReview}
                    showing={showing?.path ?? null}
                    reviewing={!!review}
                    onUnviewed={onUnviewed}
                    onOpenFile={(path, diff) => onOpen(path, { diff, view: "changes" })}
                  />
                </div>
              </div>
            </div>,
          )}
          {pane(
            "files",
            <FilesPanel
              workspaceId={workspace.workspace_id}
              isGitRepo={workspace.is_git_repo}
              selected={showing?.path ?? null}
              onOpen={(path) => onOpen(path)}
              onAddToChat={onAddToChat}
              onMoved={onMoved}
              reveal={reveal}
              active={shown && tool === "files"}
            />,
          )}
          {pane(
            "search",
            <SearchPane workspaceId={workspace.workspace_id} ask={searchAsk} onOpen={(path, line) => onOpen(path, { line })} />,
          )}
        </div>
        {docked && (
          <ColumnEdge
            label="Resize Explorer"
            className="absolute top-0 -right-1 z-20 h-full"
            grows="right"
            value={width}
            min={EXPLORER.min}
            max={maxWidth}
            onChange={onWidth}
          />
        )}
      </aside>
    </>
  );
}
