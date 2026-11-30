// The Diff tab's list: one 28px row per changed file, its viewed mark, and
// what a row can do on hover. Choosing a row opens the review at that file.

import { Check, FileText, Undo2 } from "lucide-react";
import type { DiffFile } from "@zwiim/sdk";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { LETTER, splitPath, totals } from "./scope";

/** A file's added and removed lines, or why it has none. */
export function Counts({ file }: { file: DiffFile }) {
  if (file.too_large) return <span className="text-faint shrink-0 text-xs">too large</span>;
  if (file.binary) return <span className="text-faint shrink-0 text-xs">binary</span>;
  return (
    <span className="flex shrink-0 gap-1 font-mono text-xs">
      {file.additions !== null && <span className="text-done">+{file.additions}</span>}
      {file.deletions !== null && <span className="text-destructive">−{file.deletions}</span>}
    </span>
  );
}

/** "8 files +12 −3" and how many of them are viewed. */
export function DiffSummary({ files, viewed }: { files: readonly DiffFile[]; viewed: number }) {
  const sum = totals(files);
  return (
    <div className="text-muted-foreground flex h-7 shrink-0 items-center gap-2 px-3 text-xs" data-testid="diff-summary">
      <span>
        {files.length} {files.length === 1 ? "file" : "files"}
      </span>
      <span className="text-done font-mono">+{sum.additions}</span>
      <span className="text-destructive font-mono">−{sum.deletions}</span>
      <span className="text-faint ml-auto tabular-nums">
        {viewed} of {files.length} viewed
      </span>
    </div>
  );
}

/** Arrow keys move between the rows; each row is one stop. */
function moveRows(e: React.KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  const i = rows.indexOf(document.activeElement as HTMLElement);
  if (i < 0 || rows.length === 0) return;
  e.preventDefault();
  const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : i + (e.key === "ArrowDown" ? 1 : -1);
  rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
}

export function DiffList({
  files,
  viewed,
  uncommitted,
  onReview,
  onToggleViewed,
  onOpenFile,
  onDiscard,
}: {
  files: readonly DiffFile[];
  viewed(file: DiffFile): boolean;
  /** Files with uncommitted changes, which Discard can throw away. */
  uncommitted: ReadonlyMap<string, "new" | "changed">;
  onReview(path: string): void;
  onToggleViewed(file: DiffFile): void;
  onOpenFile(path: string): void;
  /** The row's paths with uncommitted changes: a rename's new path, and its old one too. */
  onDiscard?(paths: string[], kind: "new" | "changed"): void;
}) {
  return (
    <div role="list" aria-label="Changed files" onKeyDown={moveRows}>
      {files.map((f, i) => {
        const [dir, name] = splitPath(f.path);
        const done = viewed(f);
        const kind = onDiscard ? uncommitted.get(f.path) : undefined;
        // A rename is undone at both ends: the new path goes, the old one comes back.
        const paths = [f.path, ...(f.old_path && uncommitted.has(f.old_path) ? [f.old_path] : [])];
        const { letter, label, className } = LETTER[f.change];
        return (
          <div
            key={f.path}
            role="listitem"
            className="group hover:bg-muted flex h-7 items-center gap-1 pr-1 transition-colors"
          >
            <button
              type="button"
              data-row
              tabIndex={i === 0 ? 0 : -1}
              className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center gap-2 pl-3 text-left text-ui outline-none focus-visible:ring-2 focus-visible:ring-inset"
              title={f.old_path ? `${f.old_path} → ${f.path}` : f.path}
              aria-label={`${f.path}, ${label.toLowerCase()}${done ? ", viewed" : ""}. Review`}
              onClick={() => onReview(f.path)}
            >
              <span className={cn("w-3 shrink-0 text-center font-mono text-2xs font-semibold", className)}>{letter}</span>
              <span className={cn("max-w-[60%] shrink-0 truncate", f.change === "deleted" && "line-through", done && "opacity-55")}>
                {name}
              </span>
              <span className={cn("text-faint min-w-0 flex-1 truncate text-xs", done && "opacity-55")}>
                {dir.replace(/\/$/, "")}
                {f.old_path && " · renamed"}
              </span>
              <span className="group-hover:hidden">
                <Counts file={f} />
              </span>
            </button>
            <span className="hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex">
              {f.change !== "deleted" && (
                <Tooltip content="Open file">
                  <button
                    type="button"
                    className="text-muted-foreground hover:bg-accent hover:text-foreground grid size-6 place-items-center rounded-control transition-colors"
                    aria-label={`Open ${f.path}`}
                    tabIndex={-1}
                    onClick={() => onOpenFile(f.path)}
                  >
                    <FileText className="size-3.5" />
                  </button>
                </Tooltip>
              )}
              {kind && (
                <Tooltip content="Discard changes…">
                  <button
                    type="button"
                    className="text-muted-foreground hover:bg-accent hover:text-destructive grid size-6 place-items-center rounded-control transition-colors"
                    aria-label={`Discard changes to ${f.path}`}
                    tabIndex={-1}
                    onClick={() => onDiscard?.(paths, kind)}
                  >
                    <Undo2 className="size-3.5" />
                  </button>
                </Tooltip>
              )}
            </span>
            <Tooltip content={done ? "Viewed" : "Mark as viewed"}>
              <button
                type="button"
                className={cn(
                  "grid size-4 shrink-0 place-items-center rounded-full transition-colors",
                  done ? "bg-done text-done-foreground" : "border-border text-transparent hover:text-faint border",
                )}
                aria-label={`Viewed ${f.path}`}
                aria-pressed={done}
                tabIndex={-1}
                onClick={() => onToggleViewed(f)}
              >
                <Check className="size-2.5" strokeWidth={3} />
              </button>
            </Tooltip>
          </div>
        );
      })}
    </div>
  );
}
