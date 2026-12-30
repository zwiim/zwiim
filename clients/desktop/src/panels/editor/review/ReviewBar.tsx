import { useRef, useState } from "react";
import { ChevronDown, ChevronUp, Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import type { ReviewTarget } from "@zwiim/sdk";
import { useController, useOnline } from "@/lib/host-context";
import { hint } from "@/lib/shortcuts";
import { cn, plural } from "@/lib/utils";
import { decide, putBack, type Review, type Undone } from "./store";
import { UndoDialog } from "./UndoDialog";
import { ALL_CHANGES, changeName, NOT_CONNECTED, NOTHING_LEFT, PUT_BACK, SAVE_FIRST, TELL_WHY, TO_REVIEW, YOURS } from "./words";

/** Where the person is in the review, and the decisions on more than one change. Under the code. */
export function ReviewBar({
  workspaceId,
  review,
  path,
  changes,
  at,
  seen,
  unsaved,
  working,
  showAll,
  onShowAll,
  onStep,
  onFile,
  onTellWhy,
}: {
  workspaceId: string;
  review: Review;
  /** The file on screen. */
  path: string;
  /** How many of its changes are drawn; 0 when it can only be decided on whole. */
  changes: number;
  at: number;
  /** The file as it was read, which a decision on all of it is about; null until it is. */
  seen: ReviewTarget["seen"] | null;
  unsaved: boolean;
  /** An agent works in the worktree. */
  working: boolean;
  /** Every change since the base is drawn, not only what is left to review. */
  showAll: boolean;
  onShowAll(all: boolean): void;
  /** To the change before or after, into the next file at the ends. */
  onStep(by: 1 | -1): void;
  onFile(path: string): void;
  /** Start a message about what was undone; null without a session. */
  onTellWhy: ((undone: Undone) => void) | null;
}) {
  const controller = useController();
  const online = useOnline();
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  /** The undo that waits for a yes, about what was on screen then. */
  const [asking, setAsking] = useState<{ what: "file" | "all"; target: ReviewTarget; files: number } | null>(null);
  const files = review.files ?? [];
  const { said, busy } = review;
  const n = files.findIndex((f) => f.path === path);
  const file = files[n];

  const cannot = online ? null : NOT_CONNECTED;
  const whole: ReviewTarget | null = seen ? { file: path, seen } : null;
  const all: ReviewTarget = { list_id: review.listId };
  const count = plural(files.length, "file", "files");
  const undoFile = (target: ReviewTarget) => void decide(controller, workspaceId, "undo", target, "the file", { label: path, text: `I undid all your changes in \`${path}\`.` });
  /** Without a `run` there is nothing to do yet. */
  const button = (label: string, why: string | null, run: (() => void) | null, variant: "ghost" | "secondary" = "ghost") => {
    const el = (
      <Button size="xs" variant={variant} className="shrink-0 aria-disabled:opacity-50" aria-disabled={!!why || busy || !run || undefined} onClick={() => !why && !busy && run?.()}>
        {label}
      </Button>
    );
    return why ? <Tooltip content={why}>{el}</Tooltip> : el;
  };
  const next = files.length ? files[(n + 1) % files.length]! : null;
  return (
    <div role="group" aria-label="Review" data-testid="review-bar" className={cn("@container/review z-20 flex shrink-0 flex-wrap items-center gap-x-1 gap-y-0.5 border-t px-2 py-0.5 text-xs", files.length ? "min-h-9" : "min-h-7")}>
      {file && changes > 0 && !showAll && (
        <>
          <Tooltip content={`Previous change (${hint("change-prev")})`}>
            <Button size="icon-sm" variant="ghost" aria-label="Previous change" onClick={() => onStep(-1)}>
              <ChevronUp />
            </Button>
          </Tooltip>
          <span className="px-0.5 whitespace-nowrap tabular-nums">{changeName(at, changes)}</span>
          <Tooltip content={`Next change (${hint("change-next")})`}>
            <Button size="icon-sm" variant="ghost" aria-label="Next change" onClick={() => onStep(1)}>
              <ChevronDown />
            </Button>
          </Tooltip>
        </>
      )}
      <p role="status" data-testid="review-said" className={cn("min-w-0 flex-1 truncate px-1", said && "basis-24", said?.error ? "text-destructive" : "text-muted-foreground")} title={said?.text}>
        {[said?.text, !files.length && `${NOTHING_LEFT}.`].filter(Boolean).join(" ")}
      </p>
      {said?.putBack && button(PUT_BACK, cannot ?? (unsaved ? SAVE_FIRST : null), () => void putBack(controller, workspaceId))}
      {said?.undone && onTellWhy && button(TELL_WHY, null, () => onTellWhy(said.undone!))}
      {file && (
        <>
          {button("Undo file", cannot ?? (unsaved ? SAVE_FIRST : null), whole && (() => (file.yours ? setAsking({ what: "file", target: whole, files: 1 }) : undoFile(whole))))}
          {button("Keep file", cannot, whole && (() => void decide(controller, workspaceId, "keep", whole, "the file")), "secondary")}
        </>
      )}
      {next && next.path !== path && (
        <Button size="xs" variant={file ? "ghost" : "secondary"} className="shrink-0 tabular-nums" title={next.path} onClick={() => onFile(next.path)}>
          {file ? `File ${n + 1} of ${files.length}` : `${files.length} to review`}
          <span className="sr-only">, next file</span> <ChevronDown className="-rotate-90" />
        </Button>
      )}
      {files.length > 0 && (
        <div className="relative ml-auto flex shrink-0">
          <Button ref={more} size="icon-sm" variant="ghost" aria-label="More review actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            <Ellipsis />
          </Button>
          <Menu open={menu} anchor={more} onClose={() => setMenu(false)} side="top" align="end" className="w-max" label="More review actions">
            {file && (
              <>
                <MenuItem checked={!showAll} onSelect={() => onShowAll(false)}>
                  {TO_REVIEW}
                </MenuItem>
                <MenuItem checked={showAll} onSelect={() => onShowAll(true)}>
                  {ALL_CHANGES}
                </MenuItem>
              </>
            )}
            <MenuItem disabled={!!cannot || busy} onSelect={() => void decide(controller, workspaceId, "keep", all, count)}>
              Keep all
            </MenuItem>
            <MenuItem disabled={!!cannot || busy || working || unsaved} title={working ? "Wait until the agent is done" : unsaved ? SAVE_FIRST : undefined} onSelect={() => setAsking({ what: "all", target: all, files: files.length })}>
              <span>Undo all{working && <span className="text-muted-foreground">, once the agent is done</span>}</span>
            </MenuItem>
          </Menu>
        </div>
      )}
      {asking?.what === "file" && <UndoDialog title="Undo this file?" body={`${YOURS} They go too.`} onUndo={() => undoFile(asking.target)} onClose={() => setAsking(null)} />}
      {asking?.what === "all" && (
        <UndoDialog
          title={`Undo ${plural(asking.files, "file", "files")}?`}
          body={`They go back to how you last kept them.${files.some((f) => f.yours) ? " Some hold your own edits, which would go too." : ""} You can put them back right after.`}
          onUndo={() => void decide(controller, workspaceId, "undo", asking.target, plural(asking.files, "file", "files"))}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}
