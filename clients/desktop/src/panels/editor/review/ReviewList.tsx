import type { DiffFile, ReviewFile } from "@zwiim/sdk";
import { plural } from "@/lib/utils";
import { DiffList } from "../../diff/DiffList";
import type { Review } from "./store";

const NONE: ReadonlySet<string> = new Set();
const NO_KINDS: ReadonlyMap<string, "new" | "changed"> = new Map();

const detail = (f: DiffFile) => {
  const { changes, yours } = f as ReviewFile;
  return `${changes ? plural(changes, "change", "changes") : "whole file"}${yours ? " + yours" : ""}`;
};

/** The files with something left to keep or undo, as rows like the worktree's changes. */
export function ReviewList({ review, showing, onOpen }: { review: Review; showing: string | null; onOpen(path: string): void }) {
  return (
    <section className="h-full overflow-auto py-1" data-testid="review-list">
      <DiffList
        plain
        files={review.files ?? []}
        viewed={() => false}
        uncommitted={NO_KINDS}
        selected={NONE}
        onSelect={() => {}}
        onReview={onOpen}
        onOpenFile={onOpen}
        detail={detail}
        showing={showing}
      />
      {review.truncated && <p className="text-muted-foreground px-3 pt-2 text-xs">More files changed than can be listed.</p>}
    </section>
  );
}
