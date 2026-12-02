// One file of the review: a compact row with its letter, path, counts and
// share of added and removed lines, its viewed mark, and Open file. Choosing
// the row opens the file's changes under it, and choosing it again closes them.

import { Check, ChevronRight, FileText } from "lucide-react";
import type { DiffFile } from "@zwiim/sdk";
import { Tooltip } from "@/components/ui/tooltip";
import { hint } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { Counts } from "./DiffList";
import { LETTER, splitPath } from "./scope";

/** Five squares, shaded by the share of added and removed lines. */
function Blocks({ file }: { file: DiffFile }) {
  const a = file.additions ?? 0;
  const d = file.deletions ?? 0;
  const total = a + d || 1;
  const na = Math.round((5 * a) / total);
  const nd = Math.min(5 - na, Math.round((5 * d) / total));
  return (
    <span className="flex shrink-0 gap-px" aria-hidden>
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} className={cn("size-1.5 rounded-xs", i < na ? "bg-done" : i < na + nd ? "bg-destructive" : "bg-muted")} />
      ))}
    </span>
  );
}

/** The path, or for a rename the old name → the new path. */
function RowPath({ file }: { file: DiffFile }) {
  const [dir, name] = splitPath(file.path);
  if (file.old_path) {
    const [oldDir, oldName] = splitPath(file.old_path);
    return (
      <span className="min-w-0 truncate font-mono text-xs" title={`${file.old_path} → ${file.path}`}>
        <span className="text-faint">{oldDir === dir ? oldName : file.old_path} → </span>
        {oldDir === dir ? name : file.path}
      </span>
    );
  }
  return (
    <span className="min-w-0 truncate font-mono text-xs" title={file.path}>
      <span className="text-faint">{dir}</span>
      {name}
    </span>
  );
}

const iconButton =
  "text-muted-foreground hover:bg-accent hover:text-foreground grid size-6 shrink-0 place-items-center rounded-control transition-colors";

/**
 * The row is one button (Enter or a click opens or closes the file's changes); the
 * arrows move between rows, so only the current one is a Tab stop. Viewed and
 * Open file are for the pointer; V marks the current row viewed.
 */
export function ReviewRow({
  file,
  current,
  viewed,
  open,
  changesId,
  onFocus,
  onOpen,
  onViewed,
  onOpenFile,
}: {
  file: DiffFile;
  /** The row the review is at: it takes Tab. */
  current: boolean;
  viewed: boolean;
  /** Its changes show under it. */
  open: boolean;
  /** The id of what shows its changes. */
  changesId: string;
  onFocus(): void;
  /** Open or close its changes. */
  onOpen(): void;
  onViewed(): void;
  onOpenFile(): void;
}) {
  const gone = file.change === "deleted";
  const { letter, label, className } = LETTER[file.change];
  return (
    <div
      className={cn("group flex h-7 items-center gap-1 rounded-control pr-1 transition-colors", current ? "bg-brand-soft" : "hover:bg-muted")}
      aria-current={current || undefined}
      data-path={file.path}
      data-testid="review-row"
    >
      <button
        type="button"
        data-row
        tabIndex={current ? 0 : -1}
        className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center gap-2 rounded-control pl-2 text-left text-ui outline-none focus-visible:ring-2 focus-visible:ring-inset"
        aria-label={`${file.path}, ${label.toLowerCase()}${viewed ? ", viewed" : ""}`}
        aria-expanded={open}
        aria-controls={open ? changesId : undefined}
        onFocus={onFocus}
        onClick={onOpen}
      >
        <ChevronRight className={cn("text-muted-foreground -mr-1 size-3.5 shrink-0 transition-[rotate] duration-150", open && "rotate-90")} aria-hidden />
        <span className={cn("w-3 shrink-0 text-center font-mono text-2xs font-semibold", className)}>{letter}</span>
        <span className={cn("flex min-w-0 items-center gap-2", viewed && "opacity-55")}>
          <RowPath file={file} />
          <Counts file={file} />
          {!file.binary && !file.too_large && <Blocks file={file} />}
        </span>
      </button>
      <Tooltip content="Mark as viewed (V)">
        <button
          type="button"
          tabIndex={-1}
          className={cn(
            "flex h-6 shrink-0 items-center gap-1.5 rounded-control border px-2 text-xs transition-colors",
            viewed ? "border-done/35 bg-done/10 text-done" : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
          aria-pressed={viewed}
          aria-label={`Viewed ${file.path}`}
          onClick={onViewed}
        >
          <span
            className={cn(
              "grid size-3 place-items-center rounded-xs border",
              viewed ? "bg-done border-done text-done-foreground" : "border-faint text-transparent",
            )}
          >
            <Check className="size-2.5" strokeWidth={3} />
          </span>
          Viewed
        </button>
      </Tooltip>
      {!gone && (
        <Tooltip content={`Open file (${hint("review-open")})`}>
          <button
            type="button"
            tabIndex={-1}
            className={iconButton}
            aria-label={`Open ${file.path}`}
            aria-keyshortcuts="O"
            onClick={onOpenFile}
          >
            <FileText className="size-3.5" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}
