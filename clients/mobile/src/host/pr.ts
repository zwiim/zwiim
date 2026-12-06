// A worktree's pull request as the Host follows it on GitHub (DESIGN.md,
// Session strip → PR strip): what the strip, the branch chip's badge and the
// PR sheet say about it, and a refused merge in words. The phone never asks
// GitHub; the Host's feed keeps `HostState.prs` current, and Merge goes to the
// Host pinned to the head shown here, or Auto-merge leaves the merge to GitHub
// once its requirements are met. Once merged, Continue moves the worktree to a
// new branch from the PR's base.

import {
  hasCapability,
  isClientError,
  resolveRefusalText,
  type Compatibility,
  type ConflictView,
  type MergeMethod,
  type PrEntry,
  type PrState,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { SIGN_IN_HERE } from "./github";
import { COPY } from "../constants";

export type PrTone = "done" | "err" | "work" | "mut";

/** What a merge does, as GitHub's own button says it. */
export const METHOD_LABELS: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

export interface PrLook {
  /** `Checks running`, `Merged`… (the strip puts `#12` before it). */
  status: string;
  tone: PrTone;
  /** `1 failed · 1 running · 2 passed`, or `No checks`. */
  checks: string;
  /** Merged or closed: nothing left to do here. */
  settled: boolean;
  /** GitHub would merge it now (and the phone can ask). */
  canMerge: boolean;
  /** Why Merge is off, in words; null when it is on or settled. */
  reason: string | null;
  /** What Merge does, `Squash and merge`; null when the repository allows none. */
  method: string | null;
}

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

export function prLook(pr: PrState, connected: boolean): PrLook {
  const settled = pr.state === "merged" || pr.state === "closed";
  const { failed, pending, passed } = pr.checks;
  const [status, tone]: [string, PrTone] =
    pr.state === "merged"
      ? ["Merged", "done"]
      : pr.state === "closed"
        ? ["Closed", "mut"]
        : pr.state === "draft"
          ? ["Draft", "mut"]
          : failed > 0
            ? ["Checks failed", "err"]
            : pending > 0
              ? ["Checks running", "work"]
              : passed > 0
                ? ["Checks passed", "done"]
                : ["Open", "mut"];
  const canMerge = !settled && connected && pr.merge.allowed;
  const reason = settled || canMerge ? null : !connected ? "Not connected to the Host" : pr.merge.reason;
  return {
    status,
    tone,
    checks: checksLine(pr),
    settled,
    canMerge,
    reason,
    method: pr.merge.method ? METHOD_LABELS[pr.merge.method] : null,
  };
}

export interface PrAutoLook {
  /** GitHub merges it by itself once its requirements are met. */
  on: boolean;
  /** Auto-merge can be turned on: Merge is off while GitHub waits on checks or review. */
  offered: boolean;
  /** What GitHub waits for: `Merges when checks pass`. */
  line: string;
}

/** Auto-merge on an open PR, on a Host that serves it (`git.pr_auto_merge`). */
export function prAuto(pr: PrState, compat: Compatibility | null): PrAutoLook {
  const served = pr.state !== "merged" && pr.state !== "closed" && hasCapability(compat, "git.pr_auto_merge");
  return {
    on: served && !!pr.merge.auto,
    offered: served && !pr.merge.allowed && !pr.merge.auto && !!pr.merge.auto_available,
    line: pr.checks.pending > 0 ? "Merges when checks pass" : "Merges when GitHub's requirements are met",
  };
}

export interface PrHeader {
  /** The pill in the session header: `PR #14 · Checks running`, or `⚠ Conflicts`; null when there's nothing to show. */
  pill: { text: string; tone: PrTone; breathing: boolean } | null;
  /** The side button's tool for the PR panel: `PR #14`, `Branch` (conflicts only), `PR` (an error only), or none. */
  tool: string | null;
}

/** What the session header and side button say of the worktree's PR, or of its conflicts when it has none. */
export function prHeader(pr: PrState | null, conflicts: ConflictView | null, hasError: boolean, connected: boolean): PrHeader {
  if (pr) {
    const look = prLook(pr, connected);
    return {
      pill: { text: `PR #${pr.number} · ${look.status}`, tone: look.tone, breathing: look.tone === "work" },
      tool: `PR #${pr.number}`,
    };
  }
  if (conflicts) return { pill: { text: "⚠ Conflicts", tone: "err", breathing: false }, tool: "Branch" };
  return { pill: null, tool: hasError ? "PR" : null };
}

export interface PrPanelActions {
  /** Merge #n, the one green button. */
  merge: boolean;
  /** Auto-merge: on (Cancel), offered (turn it on), or neither. */
  auto: "on" | "offered" | null;
  /** Ask the agent to fix the failing checks. */
  fix: boolean;
  /** The conflicts' resolve buttons stand where Merge was. */
  resolve: boolean;
}

/** Which actions the PR panel offers; `canAsk`: this session can be asked to fix things. */
export function prPanelActions(
  pr: PrState,
  connected: boolean,
  compat: Compatibility | null,
  conflicts: ConflictView | null,
  canAsk: boolean,
): PrPanelActions {
  const look = prLook(pr, connected);
  const none: PrPanelActions = { merge: false, auto: null, fix: false, resolve: false };
  if (look.settled) return none;
  if (conflicts?.resolve) return { ...none, resolve: true };
  const auto = prAuto(pr, compat);
  return {
    merge: !auto.on && !auto.offered && look.canMerge,
    auto: auto.on ? "on" : auto.offered ? "offered" : null,
    fix: canAsk && pr.checks.failed > 0,
    resolve: false,
  };
}

/** What Ask the agent to fix it puts in the composer: `Fix the failing lint and test checks.` */
export function fixPrompt(pr: PrState): string {
  const names = [...new Set(pr.checks.items.filter((c) => c.state === "failed").map((c) => c.name))];
  if (!names.length) return "Fix the failing checks.";
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `Fix the failing ${list} ${names.length === 1 ? "check" : "checks"}.`;
}

/** A prompt put into the composer: alone, or after what the user already wrote. */
export function withPrompt(draft: string, prompt: string): string {
  return draft.trim() ? `${draft.trimEnd()}\n\n${prompt}` : prompt;
}

/** Under Merge #n: what it does. */
export function mergeNote(pr: PrState): string {
  return `${pr.merge.method ? METHOD_LABELS[pr.merge.method] : COPY.merge} into ${pr.base}. The branch stays.`;
}

/** What a screen reader says for the strip: the counts only while open. */
export function prLabel(number: number, look: PrLook): string {
  const label = `Pull request #${number}, ${look.status}`;
  return look.settled ? label : `${label}. ${look.checks}`;
}

/** The branch chip's badge: `#12` in the PR's tone; null without a PR. */
export function prBadge(entry: PrEntry | undefined): { text: string; tone: PrTone } | null {
  const pr = entry?.pr;
  if (!pr) return null;
  return { text: `#${pr.number}`, tone: prLook(pr, true).tone };
}

/**
 * Why the Host can't see pull requests, in words for the user. `signInOffered`:
 * the Host signs its GitHub CLI in itself (`github.auth`), from the Host tab.
 */
export function prErrorText(code: string, message: string, hostName: string, signInOffered = false): string {
  if (code === "gh_unauthenticated") {
    return signInOffered
      ? `GitHub CLI on ${hostName} isn't signed in. ${SIGN_IN_HERE} to follow pull requests.`
      : `GitHub CLI on ${hostName} isn't signed in. Run gh auth login there to follow pull requests.`;
  }
  if (code === "gh_unavailable") return `GitHub CLI isn't installed on ${hostName}. Install gh there to follow pull requests.`;
  return message;
}

/** A refused or failed merge, in words, with the next step. */
export function mergeError(e: unknown, hostName: string, signInOffered = false): string {
  if (isClientError(e, "pr_changed")) return "The pull request changed since you looked. Check it again before merging.";
  if (isClientError(e, "not_mergeable")) {
    const reason = (e as { details?: Record<string, unknown> }).details?.reason;
    return typeof reason === "string" ? reason : "GitHub won't merge it right now.";
  }
  if (isClientError(e, "auto_merge_disabled")) return "Auto-merge is off for this repository on GitHub.";
  if (isClientError(e, "gh_unauthenticated") || isClientError(e, "gh_unavailable")) {
    return prErrorText((e as { code: string }).code, "", hostName, signInOffered);
  }
  if (isClientError(e, "github_unreachable")) return `${hostName} couldn't reach GitHub. Try again.`;
  if (isClientError(e, "unknown_outcome")) return `Not sure that went through. Check the PR on ${hostName} before trying again.`;
  if (isClientError(e, "network") || isClientError(e, "timeout")) return `Not connected to ${hostName}. Try again when it's back.`;
  return "Couldn't merge the pull request. Try again.";
}

/** Archive is for a merged PR in a worktree still on disk; every Host removes worktrees. */
export const offersArchive = (pr: PrState, workspace: WorkspaceInfo | undefined): boolean =>
  pr.state === "merged" && workspace?.kind === "worktree" && !workspace.removed;

/** Continue is for a merged PR in a worktree still on disk, on a Host that serves it. */
export function offersContinue(pr: PrState, workspace: WorkspaceInfo | undefined, compat: Compatibility | null): boolean {
  return offersArchive(pr, workspace) && hasCapability(compat, "workspace.continue");
}

/** What Continue does, above its button. */
export const continueLine = (pr: PrState) =>
  `Start a new branch from ${pr.base}, where #${pr.number} landed. Sessions stay; each agent is told on its next turn. The old branch stays.`;

/** A refused or failed Continue: what holds the worktree, or what GitHub says. */
export function continueError(e: unknown, number: number, hostName: string, signInOffered = false): string {
  if (isClientError(e, "workspace_busy")) return "An agent is still working here. Wait for it or stop it, then Continue.";
  if (isClientError(e, "workspace_dirty")) return "Uncommitted changes here. Commit or discard them first.";
  if (isClientError(e, "head_not_merged")) return `This branch has commits #${number} didn't merge. Continue would leave them behind.`;
  if (isClientError(e, "pr_not_merged")) return `#${number} isn't merged on GitHub yet.`;
  if (isClientError(e, "unknown_outcome")) return `Not sure that went through. Check the branch on ${hostName} before trying again.`;
  if (
    isClientError(e, "gh_unauthenticated") ||
    isClientError(e, "gh_unavailable") ||
    isClientError(e, "github_unreachable") ||
    isClientError(e, "network") ||
    isClientError(e, "timeout")
  ) {
    return mergeError(e, hostName, signInOffered);
  }
  return "Couldn't continue. Try again.";
}

/** A refused or failed conflict resolve, in words. */
export function resolveError(e: unknown, hostName: string): string {
  const refusal = resolveRefusalText(e);
  if (refusal) return refusal;
  if (isClientError(e, "network") || isClientError(e, "timeout")) return `Not connected to ${hostName}. Try again when it's back.`;
  return "Couldn't resolve conflicts. Try again.";
}

/** Cancel on the resolving turn failed, in words. */
export function stopResolveError(e: unknown, hostName: string): string {
  if (isClientError(e, "network") || isClientError(e, "timeout")) return `Not connected to ${hostName}. Try again when it's back.`;
  return "Couldn't stop resolving. Try again.";
}

/** The head commit as people read it: `abc1234`. */
export const shortSha = (sha: string) => sha.slice(0, 7);
