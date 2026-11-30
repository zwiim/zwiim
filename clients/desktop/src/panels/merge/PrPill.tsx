import { useMemo } from "react";
import { Check, GitMerge, Loader2, X } from "lucide-react";
import { conflictView, hasCapability } from "@zwiim/sdk";
import { useHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { cardState, checksDone, PILL_WORD, type CardState } from "./text";

const MARK: Partial<Record<CardState, { icon: typeof Check; className: string }>> = {
  running: { icon: Loader2, className: "text-brand animate-spin" },
  auto: { icon: Loader2, className: "text-brand animate-spin" },
  ready: { icon: Check, className: "text-done" },
  failed: { icon: X, className: "text-destructive" },
  conflicts: { icon: X, className: "text-warn" },
  resolving: { icon: Loader2, className: "text-warn animate-spin" },
  merged: { icon: GitMerge, className: "text-merged" },
};

/**
 * "#101 · Ready": the pull request's state where the panel is closed (spec
 * §7.6 item 1). A click opens the panel, where the Merge card is.
 */
export function PrPill({ workspaceId, sessionId, onOpen }: { workspaceId: string; sessionId?: string | null; onOpen(): void }) {
  const entry = useHost((s) => s.prs[workspaceId]);
  const state = useHost((s) => s);
  const autoOffered = useHost((s) => hasCapability(s.connection.compat, "git.pr_auto_merge"));
  const conflicts = useMemo(() => conflictView(state, workspaceId, sessionId), [state, workspaceId, sessionId]);
  const pr = entry?.pr ?? null;
  if (!pr) return null;
  const settled = pr.state === "merged" || pr.state === "closed";
  const card = cardState(entry, pr, settled ? null : conflicts, !settled && autoOffered && !!pr.merge.auto);
  if (!card) return null;
  const word = card === "running" ? checksDone(pr) : PILL_WORD[card];
  if (!word) return null;
  const mark = MARK[card];
  return (
    <button
      type="button"
      className="hover:bg-muted text-muted-foreground ring-border animate-fade-in my-auto mr-1 inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium ring-1 ring-inset transition-colors"
      title={`Pull request #${pr.number}: open the panel`}
      aria-label={`Pull request #${pr.number}, ${card === "running" ? `checks ${word}` : word}: open the panel`}
      onClick={onOpen}
    >
      {mark && <mark.icon className={cn("size-3", mark.className)} aria-hidden strokeWidth={2.2} />}#{pr.number} · {word}
    </button>
  );
}
