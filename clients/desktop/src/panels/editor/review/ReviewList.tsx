import type { ReviewFile } from "@zwiim/sdk";
import { basename } from "@/lib/diff";
import { cn, plural } from "@/lib/utils";
import { moveRows } from "../../diff/DiffList";
import type { Review } from "./store";
import { TO_REVIEW } from "./words";

const detail = (f: ReviewFile) =>
  [f.change === "added" ? "new" : f.change === "deleted" ? "deleted" : null, f.changes ? plural(f.changes, "change", "changes") : "whole file", f.yours && "with your edits"]
    .filter(Boolean)
    .join(", ");

/** The files with something left to keep or undo, over the worktree's changes. */
export function ReviewList({ review, showing, onOpen }: { review: Review; showing: string | null; onOpen(path: string): void }) {
  const files = review.files ?? [];
  if (!files.length) return null;
  return (
    <section aria-labelledby="to-review" className="flex max-h-1/2 shrink-0 flex-col border-b" data-testid="review-list">
      <h3 id="to-review" className="flex h-8 shrink-0 items-center gap-1.5 px-3 text-xs font-medium">
        {TO_REVIEW} <span className="text-muted-foreground tabular-nums">{files.length}</span>
      </h3>
      <ul className="min-h-0 overflow-auto px-1.5 pb-1.5" onKeyDown={moveRows}>
        {files.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              data-row
              title={f.path}
              aria-current={showing === f.path || undefined}
              className={cn(
                "rounded-control focus-visible:ring-ring/50 flex h-7 w-full items-center gap-2 px-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset",
                showing === f.path ? "bg-sidebar-accent" : "hover:bg-sidebar-accent",
              )}
              onClick={() => onOpen(f.path)}
            >
              <span className={cn("min-w-0 flex-1 truncate font-mono", f.change === "deleted" && "line-through")}>{basename(f.path)}</span>
              <span className="text-muted-foreground shrink-0 tabular-nums">{detail(f)}</span>
            </button>
          </li>
        ))}
      </ul>
      {review.truncated && <p className="text-muted-foreground px-3 pb-2 text-xs">More files changed than can be listed.</p>}
    </section>
  );
}
