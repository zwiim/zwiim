import type { MergeMethod, PrState } from "@zwiim/sdk";
import { relativeTime } from "../git/status";
import { ChecksBar, StatusLine } from "./parts";
import { checksDone, METHOD_LABELS, type CardState } from "./text";

/** The card's status line for `card`: what holds the merge, and the checks bar with their count. */
export function CardStatus({
  card,
  pr,
  method,
  checks,
  live,
  failed,
}: {
  card: CardState;
  pr: PrState;
  method: MergeMethod | null;
  /** The checks show (the bar and count). */
  checks: boolean;
  /** A merged PR's worktree is still here, so Continue and Archive show. */
  live: boolean;
  /** The failed checks' names. */
  failed: string[];
}) {
  const bar = checks && (
    <>
      <ChecksBar pr={pr} />
      <span className="tabular-nums">{checksDone(pr)}</span>
    </>
  );
  switch (card) {
    case "merged":
      return (
        <StatusLine
          first={
            <>
              <span className="text-merged font-medium">Merged</span> into {pr.base}
              {pr.merged_at && ` · ${relativeTime(pr.merged_at)}`}
            </>
          }
          second={live ? "Keep working here on a fresh branch, or put this worktree away." : undefined}
        />
      );
    case "closed":
      return <StatusLine first="Closed" />;
    case "conflicts":
    case "resolving":
      return null;
    case "auto":
      return (
        <StatusLine
          first={
            <span data-testid="pr-reason" title={method ? METHOD_LABELS[pr.merge.auto?.method ?? method] : undefined}>
              <b className="text-foreground font-medium">Auto-merge on</b> ·{" "}
              {pr.checks.pending > 0 ? "Merges when checks pass" : "Merges when GitHub's requirements are met"}
            </span>
          }
          second={bar}
        />
      );
    case "failed":
      return (
        <StatusLine
          first={
            <b className="text-destructive font-medium">
              {failed.length === 1 ? `${failed[0]} failed` : `${pr.checks.failed} checks failed`}
            </b>
          }
          second={bar}
        />
      );
    case "ready":
      return <StatusLine first={<b className="text-foreground font-medium">Ready to merge</b>} second={bar} />;
    case "running":
      return <StatusLine first={<b className="text-foreground font-medium">Checks running</b>} second={bar} />;
    default:
      // Waiting on review or a stale base, or a draft: GitHub's own reason.
      return (
        <StatusLine
          first={
            <span data-testid="pr-reason">
              {card === "draft" ? "Draft. " : ""}
              {pr.merge.reason ?? "GitHub won't merge it yet"}
            </span>
          }
          second={bar}
        />
      );
  }
}
