import { useEffect, useLayoutEffect, useState } from "react";
import type { DiffRequest, WorkspaceInfo } from "@zwiim/sdk";
import { popupOpen, useDrawer } from "@/components/ui/drawer";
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
import { SearchPane } from "./SearchPane";

/** How the Explorer asks for a file: in its changes, or at a line. */
export interface OpenFrom {
  diff?: DiffRequest;
  view?: "changes";
  line?: number;
}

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
        <div className={cn("absolute inset-0", docked && "animate-fade-in")}>
          {pane(
            "changes",
            <div className="flex h-full flex-col">
              {review && <ReviewList review={review} showing={showing?.path ?? null} onOpen={(path) => onOpen(path, { view: "changes" })} />}
              <div className="min-h-0 flex-1">
                <DiffPanel
                  workspace={workspace}
                  place="editor"
                  active={shown && tool === "changes"}
                  showing={showing?.path ?? null}
                  reviewing={!!review}
                  onUnviewed={onUnviewed}
                  onOpenFile={(path, diff) => onOpen(path, { diff, view: "changes" })}
                />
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
