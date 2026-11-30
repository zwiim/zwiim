// The Merge card's words and states: pure, shared by the card and its pill.

import type { ConflictView, MergeMethod, PrEntry, PrState } from "@zwiim/sdk";
import { errorMessage } from "@/lib/host-context";

/** What a merge does, as GitHub's own button says it. */
export const METHOD_LABELS: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

/**
 * Why the Host can't see pull requests, in words for the user.
 * `signInOffered`: the caller shows Sign in to GitHub under a `gh_unauthenticated` line.
 */
export function prErrorText(code: string, message: string, signInOffered = false): string {
  switch (code) {
    case "gh_unauthenticated":
      return signInOffered
        ? "GitHub CLI on this Mac isn't signed in, so Zwiim can't follow this branch's pull request."
        : "GitHub CLI on the Host isn't signed in. Run gh auth login there to follow pull requests.";
    case "gh_unavailable":
      return "GitHub CLI isn't installed on the Host. Install gh there to follow pull requests.";
    default:
      return message;
  }
}

/** A refused merge in words: what changed, or why GitHub won't merge it now. */
export function mergeErrorText(e: unknown, signInOffered = false): string {
  const code = e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : null;
  const details = e && typeof e === "object" && "details" in e ? (e as { details?: Record<string, unknown> }).details : undefined;
  switch (code) {
    case "pr_changed":
      return "The pull request changed since you looked. Check it again before merging.";
    case "not_mergeable":
      return typeof details?.reason === "string" ? details.reason : "GitHub won't merge it right now.";
    case "auto_merge_disabled":
      return "Auto-merge is off for this repository on GitHub.";
    case "gh_unauthenticated":
      return signInOffered ? "GitHub CLI on the Host isn't signed in." : prErrorText(code, "", false);
    case "gh_unavailable":
      return prErrorText(code, "", signInOffered);
    case "github_unreachable":
      return "The Host couldn't reach GitHub. Try again.";
    default:
      return errorMessage(e);
  }
}

export function isGhUnauthenticated(e: unknown): boolean {
  return !!e && typeof e === "object" && "code" in e && (e as { code: unknown }).code === "gh_unauthenticated";
}

/** A refused Continue in words: what holds the worktree, or what GitHub says. */
export function continueErrorText(e: unknown, number: number, signInOffered = false): string {
  const code = e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : null;
  switch (code) {
    case "workspace_busy":
      return "An agent is still working here. Wait for it or stop it, then Continue.";
    case "workspace_dirty":
      return "Uncommitted changes here. Commit or discard them first.";
    case "head_not_merged":
      return `This branch has commits #${number} didn't merge. Continue would leave them behind.`;
    case "pr_not_merged":
      return `#${number} isn't merged on GitHub yet.`;
    default:
      return mergeErrorText(e, signInOffered);
  }
}

/** `2 passed · 1 running · 1 failed`, or `No checks`. */
export function checksLine(pr: PrState): string {
  const { passed, failed, pending, skipped } = pr.checks;
  const parts = [
    failed > 0 && `${failed} failed`,
    pending > 0 && `${pending} running`,
    passed > 0 && `${passed} passed`,
    skipped > 0 && `${skipped} skipped`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "No checks";
}

/**
 * Where the card stands (spec §7.6): checks `running`, `ready` to merge, a
 * check `failed`, `auto`-merge on, `conflicts`, `resolving` them, `merged`,
 * or `signin` when GitHub CLI isn't signed in. Also `closed`, `draft`,
 * `waiting` (GitHub holds it for a review or a stale base) and `unavailable`
 * (the Host can't follow pull requests for another reason).
 */
export type CardState =
  | "running"
  | "ready"
  | "failed"
  | "auto"
  | "conflicts"
  | "resolving"
  | "merged"
  | "signin"
  | "closed"
  | "draft"
  | "waiting"
  | "unavailable";

export function cardState(entry: PrEntry | undefined, pr: PrState | null, conflicts: ConflictView | null, autoOn: boolean): CardState | null {
  if (!pr) {
    if (conflicts?.resolve?.state === "resolving") return "resolving";
    if (conflicts) return "conflicts";
    if (!entry?.error) return null;
    return entry.error.code === "gh_unauthenticated" ? "signin" : "unavailable";
  }
  if (pr.state === "merged") return "merged";
  if (pr.state === "closed") return "closed";
  if (conflicts?.resolve?.state === "resolving") return "resolving";
  if (conflicts?.line) return "conflicts";
  if (pr.state === "draft") return "draft";
  if (autoOn) return "auto";
  if (pr.checks.failed > 0) return "failed";
  if (pr.merge.allowed) return "ready";
  // Conflicts on GitHub or a stale base: its reason matters more than the checks.
  if (pr.merge.status === "dirty" || pr.merge.status === "behind") return "waiting";
  if (pr.checks.pending > 0) return "running";
  return "waiting";
}

/** The pill's word for a state, shown where the panel is closed. */
export const PILL_WORD: Record<CardState, string | null> = {
  running: null,
  ready: "Ready",
  failed: "Failed",
  auto: "Auto",
  conflicts: "Conflicts",
  resolving: "Fixing",
  merged: "Merged",
  closed: "Closed",
  draft: "Draft",
  waiting: "Waiting",
  signin: null,
  unavailable: null,
};

/** `3/5`: checks done of all. */
export function checksDone(pr: PrState): string {
  const { passed, failed, pending, skipped } = pr.checks;
  const all = passed + failed + pending + skipped;
  return `${all - pending}/${all}`;
}
