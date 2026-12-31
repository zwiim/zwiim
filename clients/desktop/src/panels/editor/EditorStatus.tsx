import { GitBranch } from "lucide-react";
import { hint } from "@/lib/shortcuts";

/**
 * The Editor's last row, over the window's width: the branch, and what the open file says of itself (where the caret is, its
 * indent and language, whether it is saved), which the file draws into `slot`.
 */
export function EditorStatus({ branch, onGit, slot }: { branch: string | null; onGit?(): void; slot(el: HTMLElement | null): void }) {
  return (
    <footer aria-label="Status" className="bg-sidebar border-sidebar-border text-muted-foreground absolute inset-x-0 bottom-0 z-30 flex h-6 items-center gap-3 border-t px-1.5 text-xs">
      {branch &&
        (onGit ? (
          <button
            type="button"
            className="hover:bg-sidebar-accent hover:text-foreground flex h-5 min-w-0 items-center gap-1.5 rounded-chip px-1.5 transition-colors"
            aria-label={`Git, on ${branch}`}
            title={`Git (${hint("show-git")})`}
            onClick={onGit}
          >
            <GitBranch className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{branch}</span>
          </button>
        ) : (
          <span className="truncate px-1.5">{branch}</span>
        ))}
      <span className="flex-1" />
      <div ref={slot} className="shrink-0 px-1.5" />
    </footer>
  );
}
