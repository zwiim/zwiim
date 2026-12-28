// The Diff tab's list: one 28px row per changed file, a round button to pick
// it for the review, and Discard on hover. Choosing a row opens the file; a deleted
// one, gone from disk, opens the review at it instead.

import { useState } from "react";
import { Check, Undo2 } from "lucide-react";
import type { DiffFile } from "@zwiim/sdk";
import { fileIcon } from "@/components/FileIcon";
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
export function DiffSummary({ files, viewed }: { files: readonly DiffFile[]; viewed: number | null }) {
  const sum = totals(files);
  return (
    <div className="text-muted-foreground flex h-7 shrink-0 items-center gap-2 px-3 text-xs" data-testid="diff-summary">
      <span>
        {files.length} {files.length === 1 ? "file" : "files"}
      </span>
      <span className="text-done font-mono">+{sum.additions}</span>
      <span className="text-destructive font-mono">−{sum.deletions}</span>
      {viewed !== null && (
        <span className="text-faint ml-auto tabular-nums">
          {viewed} of {files.length} viewed
        </span>
      )}
    </div>
  );
}

/** Arrow keys move between the rows; each row is one stop. */
export function moveRows(e: React.KeyboardEvent<HTMLElement>, onSpace?: (row: HTMLElement) => void) {
  // Space on a row picks it, never opens it (a button acts on Space's keyup, which this keydown cancels).
  if (onSpace && e.key === " " && e.target instanceof HTMLElement && e.target.matches("[data-row]")) {
    e.preventDefault();
    return onSpace(e.target);
  }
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
  selected,
  onSelect,
  onReview,
  onOpenFile,
  onDiscard,
  onViewed,
  plain = false,
  detail,
  showing = null,
}: {
  files: readonly DiffFile[];
  /** Viewed (marked in the review): the row dims. */
  viewed(file: DiffFile): boolean;
  /** Files with uncommitted changes, which Discard can throw away. */
  uncommitted: ReadonlyMap<string, "new" | "changed">;
  /** The paths picked for Review selected. */
  selected: ReadonlySet<string>;
  onSelect(path: string, on: boolean): void;
  /** Open the review at a deleted file, which has no file to open. */
  onReview(path: string): void;
  onOpenFile(path: string): void;
  /** The row's paths with uncommitted changes: a rename's new path, and its old one too. */
  onDiscard?(paths: string[], kind: "new" | "changed"): void;
  /** The Editor's list: a row's round button marks it viewed instead of picking it, and a deleted file opens too. */
  onViewed?(file: DiffFile, on: boolean): void;
  /** Rows only open their file, a deleted one too: they are kept or undone elsewhere. They look like the Files list's: its icon first, the letter last. */
  plain?: boolean;
  /** Said of a file at the row's end, in place of its counts. */
  detail?(file: DiffFile): string;
  /** The file open beside the list. */
  showing?: string | null;
}) {
  const toggle = (f: DiffFile) => (plain ? undefined : onViewed ? onViewed(f, !viewed(f)) : onSelect(f.path, !selected.has(f.path)));
  // The row Tab comes back to: the last one focused, while it is listed.
  const [stop, setStop] = useState<string | null>(null);
  return (
    <div
      role="list"
      aria-label="Changed files"
      aria-keyshortcuts={plain ? undefined : "Space"}
      onKeyDown={(e) =>
        moveRows(e, (row) => {
          const path = row.closest<HTMLElement>("[data-path]")?.dataset.path;
          const file = files.find((f) => f.path === path);
          if (file) toggle(file);
        })
      }
      // WebKit fires a button's click on Space's keyup, whatever its keydown did.
      onKeyUp={(e) => e.key === " " && e.target instanceof HTMLElement && e.target.matches("[data-row]") && e.preventDefault()}
    >
      {files.map((f, i) => {
        const [dir, name] = splitPath(f.path);
        const done = viewed(f);
        const kind = onDiscard ? uncommitted.get(f.path) : undefined;
        // A rename is undone at both ends: the new path goes, the old one comes back.
        const paths = [f.path, ...(f.old_path && uncommitted.has(f.old_path) ? [f.old_path] : [])];
        const { letter, label, className } = LETTER[f.change];
        const mark = <span className={cn("w-3 shrink-0 text-center font-mono text-2xs font-semibold", className)}>{letter}</span>;
        const { icon: Icon } = fileIcon(name);
        const gone = f.change === "deleted" && !onViewed && !plain;
        const picked = onViewed ? done : selected.has(f.path);
        const pick = onViewed
          ? { name: `Viewed: ${f.path}`, tip: done ? "Viewed (Space)" : "Mark viewed (Space)" }
          : { name: `Select ${f.path}`, tip: picked ? "Selected for review" : "Select for review (Space)" };
        return (
          <div
            key={f.path}
            role="listitem"
            data-path={f.path}
            className={cn("group hover:bg-muted flex h-7 items-center gap-1 transition-colors", plain ? "pr-3" : "pr-1", showing === f.path && "bg-accent")}
          >
            <button
              type="button"
              data-row
              tabIndex={(stop && files.some((g) => g.path === stop) ? f.path === stop : i === 0) ? 0 : -1}
              onFocus={() => setStop(f.path)}
              className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center gap-2 pl-3 text-left text-ui outline-none focus-visible:ring-2 focus-visible:ring-inset"
              title={f.old_path ? `${f.old_path} → ${f.path}` : f.path}
              aria-label={`${f.path}, ${label.toLowerCase()}${done ? ", viewed" : ""}${picked && !onViewed ? ", selected" : ""}${detail ? `, ${detail(f)}` : ""}. ${gone ? "Review" : "Open"}`}
              aria-current={showing === f.path || undefined}
              onClick={() => (gone ? onReview(f.path) : onOpenFile(f.path))}
            >
              {plain ? <Icon className="size-4 shrink-0" aria-hidden /> : mark}
              <span className={cn("max-w-[60%] shrink-0 truncate", f.change === "deleted" && "line-through", done && "opacity-55")}>
                {name}
              </span>
              <span className={cn("text-faint min-w-0 flex-1 truncate text-xs", done && "opacity-55")}>
                {dir.replace(/\/$/, "")}
                {f.old_path && " · renamed"}
              </span>
              {/* On hover, Discard takes the counts' place. */}
              <span className={cn("shrink-0 whitespace-nowrap", kind && "group-hover:hidden")}>
                {detail ? <span className="text-muted-foreground text-xs tabular-nums">{detail(f)}</span> : <Counts file={f} />}
              </span>
              {plain && mark}
            </button>
            {kind && (
              <span className="hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex">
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
              </span>
            )}
            {!plain && <Tooltip content={pick.tip}>
              {/* A 24px target around the 16px circle, so a near miss never opens the file. */}
              <button
                type="button"
                className="group/pick grid size-6 shrink-0 place-items-center"
                aria-label={pick.name}
                aria-pressed={picked}
                tabIndex={-1}
                onClick={() => toggle(f)}
              >
                <span
                  className={cn(
                    "grid size-4 place-items-center rounded-full transition-colors",
                    picked ? "bg-done text-done-foreground" : "border-border group-hover/pick:text-faint border text-transparent",
                  )}
                >
                  <Check className="size-2.5" strokeWidth={3} />
                </span>
              </button>
            </Tooltip>}
          </div>
        );
      })}
    </div>
  );
}
