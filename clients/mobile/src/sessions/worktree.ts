// The sessions of one worktree (DESIGN.md, Screen 5, session strip): a
// worktree is where work runs, a session one task in it, and a worktree may
// have many. The strip over a session shows its worktree's sessions in the
// order they were started (Desktop's tabs), switches between them, and `+`
// starts another there. A session belongs to the worktree it started in for
// good; choosing another worktree shows that one's sessions and never moves
// one. Files keeps its own selection throughout.

import type { HostState } from "@zwiim/sdk";
import { contextLabel } from "../host/workspace";
import { requestTitle, toItem, workspaceNames, type SessionItem } from "./model";

export interface WorktreeSessions {
  workspace_id: string;
  /** "⎇ fix-auth", or a plain folder's name. */
  label: string;
  /** Removed: its sessions stay readable, and nothing new starts there. */
  removed: boolean;
  /** Oldest first, as they were started. */
  sessions: SessionItem[];
}

/** A worktree's sessions; null when the host doesn't list the worktree. */
export function worktreeSessions(
  state: Pick<HostState, "workspaces" | "sessionsByWorkspace" | "sessions">,
  workspace_id: string,
  seenAt: (request_id: string) => number | null = () => null,
): WorktreeSessions | null {
  const w = state.workspaces?.find((x) => x.workspace_id === workspace_id);
  if (!w) return null;
  const names = workspaceNames(state.workspaces);
  const sessions = (state.sessionsByWorkspace[workspace_id] ?? [])
    .map((s) => toItem(s, state.sessions[s.session_id], names, seenAt))
    .sort((a, b) => a.createdAt - b.createdAt || a.session_id.localeCompare(b.session_id));
  const label = contextLabel(state.workspaces, workspace_id)!;
  return {
    workspace_id,
    label: label.worktree === null ? label.workspace : `⎇ ${label.worktree}`,
    removed: w.removed,
    sessions,
  };
}

/**
 * The session to show on switching to a worktree: the one last on screen
 * there while the host still lists it, else the newest; null when it has none.
 */
export function sessionToOpen(sessions: readonly Pick<SessionItem, "session_id">[], remembered: string | null): string | null {
  if (remembered && sessions.some((s) => s.session_id === remembered)) return remembered;
  return sessions.at(-1)?.session_id ?? null;
}

/** "1 session", "3 sessions". */
export function sessionCount(n: number): string {
  return `${n} ${n === 1 ? "session" : "sessions"}`;
}

const NO_SESSIONS = "No sessions";

/** Who works in a worktree, under its name in the session drawer. */
export function sharedBy(n: number): string {
  return n === 0 ? NO_SESSIONS : `shared by ${sessionCount(n)}`;
}

/**
 * A worktree row's one line on the Workspaces tab, first that applies: the
 * request waiting longest, what the most recently active agent is doing,
 * else its sessions, changed files and PR (or branch conflicts).
 */
export function worktreeStatus(
  sessions: readonly SessionItem[],
  changed: number | null,
  pr: number | null,
  conflicts: boolean,
): { text: string; tone: "need" | "work" | "mut" } {
  const waiting = sessions
    .filter((s) => s.state === "needs_you" && s.request)
    .sort((a, b) => (a.waitingSince ?? 0) - (b.waitingSince ?? 0))[0];
  if (waiting?.request) return { text: requestTitle(waiting.request), tone: "need" };
  const working = sessions.filter((s) => s.state === "working").sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (working) return { text: working.activity ?? "working", tone: "work" };
  const n = sessions.length;
  const parts = [
    n === 0 ? NO_SESSIONS : sessionCount(n),
    changed ? `${changed} changed` : null,
    pr !== null ? `PR #${pr}` : conflicts ? "Conflicts" : null,
  ];
  return { text: parts.filter(Boolean).join(" · "), tone: "mut" };
}

/** Dots per worktree row on the Workspaces tab. */
const WORKTREE_DOTS = 4;

/** The sessions a worktree row shows as dots: waiting on you, then working, then the newest. */
export function worktreeDots(sessions: readonly SessionItem[]): SessionItem[] {
  const rank = (s: SessionItem) => (s.state === "needs_you" ? 0 : s.state === "working" ? 1 : 2);
  return [...sessions].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt).slice(0, WORKTREE_DOTS);
}
