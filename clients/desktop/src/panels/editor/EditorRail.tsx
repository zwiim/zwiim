import type { ReactNode } from "react";
import { FileDiff, Files, FolderGit2, Globe, Keyboard, Search, Settings, SquareTerminal } from "lucide-react";
import { CHANGES_LABEL, EXPLORER_LABEL, EXPLORER_PANE } from "@/constants";
import { EDITOR_RAIL } from "@/lib/shell";
import { hint, shortcut, type ShortcutId } from "@/lib/shortcuts";
import { cn, plural } from "@/lib/utils";

/** What the Explorer shows. */
export type Tool = "changes" | "files" | "search";

const TOOLS: readonly { id: Tool; label: string; icon: ReactNode; keys: ShortcutId }[] = [
  { id: "changes", label: CHANGES_LABEL, icon: <FileDiff />, keys: "show-review" },
  { id: "files", label: "Files", icon: <Files />, keys: "show-files" },
  { id: "search", label: "Search", icon: <Search />, keys: "search-files" },
];

/** An icon over its name: nothing on the rail has to be learned. */
const railButton = (on = false) =>
  cn(
    "text-2xs focus-visible:ring-ring/50 relative flex h-12 w-15 shrink-0 flex-col items-center justify-center gap-1 rounded-control transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset [&_svg]:size-5",
    on
      ? "bg-sidebar-accent text-foreground font-medium before:bg-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full"
      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
  );

/**
 * The Editor's named rail: the worktrees, what the Explorer shows, and what opens elsewhere. The shown tool pressed again
 * folds the Explorer.
 */
export function EditorRail({
  tool,
  explorerShown,
  search,
  unviewed: notViewed,
  toReview = null,
  browserDot = false,
  terminalShown = false,
  onTool,
  onWorktrees,
  onBrowser,
  onTerminal,
  onShortcuts,
  onSettings,
}: {
  tool: Tool;
  explorerShown: boolean;
  /** The Host can search in files. */
  search: boolean;
  /** Changed files not marked viewed; null while not known. */
  unviewed: number | null;
  /** Files left to keep or undo, counted instead where the Host has a review. */
  toReview?: number | null;
  /** An agent opened a page not looked at yet. */
  browserDot?: boolean;
  terminalShown?: boolean;
  /** `press` folds the Explorer when `t` already shows; `arrow` only passes over the tools, and never opens a drawer. */
  onTool(t: Tool, how: "press" | "arrow"): void;
  onWorktrees(): void;
  /** Absent: this Host has no browser. */
  onBrowser?(): void;
  onTerminal?(): void;
  onShortcuts(): void;
  onSettings(): void;
}) {
  const tools = TOOLS.filter((t) => t.id !== "search" || search);
  const unviewed = toReview ?? notViewed;
  const left = unviewed ? `${plural(unviewed, "file", "files")} ${toReview === null ? "not viewed" : "to review"}` : null;
  return (
    <nav
      className="bg-sidebar border-sidebar-border flex shrink-0 flex-col items-center gap-1 overflow-y-auto border-r py-1.5 [scrollbar-width:none]"
      style={{ width: EDITOR_RAIL }}
      aria-label="Tools"
      data-editor-area="rail"
    >
      <button type="button" className={railButton()} title={`Worktrees (${hint("toggle-sidebar")})`} onClick={onWorktrees}>
        <FolderGit2 aria-hidden />
        Worktrees
      </button>
      <span className="bg-sidebar-border h-px w-10 shrink-0" aria-hidden />
      <div
        role="tablist"
        aria-label={EXPLORER_LABEL}
        aria-orientation="vertical"
        className="flex shrink-0 flex-col gap-1"
        onKeyDown={(e) => {
          const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
          const at = tabs.indexOf(document.activeElement as HTMLElement);
          const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
          if (at < 0 || to === undefined) return;
          e.preventDefault();
          const next = (to + tabs.length) % tabs.length;
          tabs[next]!.focus();
          onTool(tools[next]!.id, "arrow");
        }}
      >
        {tools.map((t) => {
          const selected = explorerShown && tool === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={EXPLORER_PANE}
              aria-label={t.id === "changes" && left ? `${t.label}, ${left}` : undefined}
              tabIndex={tool === t.id ? 0 : -1}
              title={`${t.label} (${hint(t.keys)})`}
              className={railButton(selected)}
              onClick={(e) => {
                // WebKit does not focus a pressed button, and a drawer gives focus back to what opened it.
                e.currentTarget.focus();
                onTool(t.id, "press");
              }}
            >
              <span aria-hidden>{t.icon}</span>
              {t.label}
              {t.id === "changes" && !!unviewed && (
                <span
                  className="bg-foreground text-background text-2xs absolute top-0.5 right-1.5 grid h-4 min-w-4 place-items-center rounded-full px-1 font-semibold tabular-nums"
                  aria-hidden
                >
                  {unviewed}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {(onBrowser || onTerminal) && <span className="bg-sidebar-border h-px w-10 shrink-0" aria-hidden />}
      {onBrowser && (
        <button type="button" className={railButton()} title={`Browser (${hint("show-browser")})`} onClick={onBrowser}>
          <Globe aria-hidden />
          Browser
          {browserDot && (
            <span className="bg-brand ring-sidebar absolute top-1.5 right-4 size-2 rounded-full ring-2">
              <span className="sr-only">, an agent opened a page</span>
            </span>
          )}
        </button>
      )}
      {onTerminal && (
        <button
          type="button"
          className={railButton(terminalShown)}
          aria-pressed={terminalShown}
          title={`Terminal (${hint("toggle-terminal")})`}
          onClick={onTerminal}
        >
          <SquareTerminal aria-hidden />
          Terminal
        </button>
      )}
      <span className="flex-1" />
      <button
        type="button"
        className={railButton()}
        title={`${shortcut("shortcut-sheet").label} (${hint("shortcut-sheet")})`}
        aria-label={shortcut("shortcut-sheet").label}
        onClick={onShortcuts}
      >
        <Keyboard aria-hidden />
        Keys
      </button>
      <button type="button" className={railButton()} title={`Settings (${hint("settings")})`} onClick={onSettings}>
        <Settings aria-hidden />
        Settings
      </button>
    </nav>
  );
}
