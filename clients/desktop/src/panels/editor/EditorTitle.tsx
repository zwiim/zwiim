import { ChevronDown, GitBranch, PanelBottom, PanelLeft, PanelRight, Search } from "lucide-react";
import type { WorkspaceInfo } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SegmentedControl } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import { EDITOR_LABEL, EXPLORER_LABEL } from "@/constants";
import { hint, shortcut, type ShortcutId } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { worktreeLabel } from "../Sidebar";

/** The Editor's parts that can be put away. */
export type Panel = "explorer" | "terminal" | "conversation";

const PANELS: readonly { id: Panel; label: string; icon: React.ReactNode; keys: ShortcutId }[] = [
  { id: "explorer", label: EXPLORER_LABEL, icon: <PanelLeft />, keys: "show-files" },
  { id: "terminal", label: "Terminal", icon: <PanelBottom />, keys: "toggle-terminal" },
  { id: "conversation", label: "Conversation", icon: <PanelRight />, keys: "toggle-panel" },
];

/**
 * The Editor's top row, over all of its parts: the worktree, the way to any file, which parts show, and the switch between
 * the worktree's two views.
 */
export function EditorTitle({
  workspace,
  panels,
  onPanel,
  onWorktrees,
  onGoTo,
  onChat,
}: {
  workspace: WorkspaceInfo;
  /** Whether each part shows; null when it has no place of its own at this width. */
  panels: Record<Panel, boolean | null>;
  onPanel(panel: Panel): void;
  onWorktrees(): void;
  onGoTo(): void;
  onChat(): void;
}) {
  const name = worktreeLabel(workspace);
  const repository = workspace.alias ?? workspace.name;
  return (
    <header
      className="bg-sidebar border-sidebar-border @container/title absolute inset-x-0 top-0 z-30 flex h-10 items-center gap-2 border-b px-2"
      aria-label="Worktree and panels"
      data-editor-area="title"
    >
      <Tooltip content={`Worktrees (${hint("toggle-sidebar")})`} className="min-w-0">
        <button
          type="button"
          className="hover:bg-sidebar-accent text-ui flex h-7 min-w-0 shrink items-center gap-1.5 rounded-control px-2 transition-colors"
          aria-label={`Worktrees, ${name} is open`}
          onClick={onWorktrees}
        >
          <GitBranch className="text-muted-foreground size-4 shrink-0" aria-hidden />
          <span className="truncate font-medium">{name}</span>
          {repository !== name && <span className="text-muted-foreground max-w-40 truncate @max-[960px]/title:hidden">{repository}</span>}
          <ChevronDown className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
        </button>
      </Tooltip>
      <span className="flex-1" />
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground border-border bg-muted text-ui flex h-7 w-96 min-w-28 shrink items-center gap-2 rounded-control border px-2 transition-colors"
        onClick={onGoTo}
      >
        <Search className="size-4 shrink-0" aria-hidden />
        <span className="flex-1 truncate text-left">Go to file</span>
        <span className="@max-[860px]/title:hidden" aria-hidden>
          <Kbd keys={shortcut("open-file").combo} />
        </span>
      </button>
      <span className="flex-1" />
      <div role="group" aria-label="Panels" className="flex shrink-0">
        {PANELS.map(({ id, label, icon, keys }) => {
          const shown = panels[id];
          if (shown === null) return null;
          return (
            <Tooltip key={id} // While the Explorer shows, its key goes to the files in it.
            content={`${shown ? "Hide" : "Show"} ${label.toLowerCase()}${id === "explorer" && shown ? "" : ` (${hint(keys)})`}`}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={label}
                aria-pressed={shown}
                className={cn(shown ? "text-foreground" : "text-muted-foreground opacity-70")}
                onClick={() => onPanel(id)}
              >
                {icon}
              </Button>
            </Tooltip>
          );
        })}
      </div>
      {/* Where focus goes after a switch: the choice that holds. */}
      <div className="shrink-0" data-view-switch="">
        <SegmentedControl
          size="sm"
          label="View"
          value="editor"
          onChange={(v) => v === "chat" && onChat()}
          options={[
            { value: "chat", label: "Chat", title: `Chat (${hint("toggle-editor")})` },
            { value: "editor", label: EDITOR_LABEL },
          ]}
        />
      </div>
    </header>
  );
}
