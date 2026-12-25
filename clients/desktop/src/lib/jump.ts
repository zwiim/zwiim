// ⌘J: the next session that waits on the person (a question, an approval, a
// plan), this worktree's first, then the others' in the sidebar's order, then
// the chats with no workspace (those first while a chat is shown).

import type { SessionSummary, WorkspaceInfo } from "@zwiim/sdk";

export interface ChatRef {
  /** Null: a chat with no workspace. */
  workspaceId: string | null;
  sessionId: string;
}

/**
 * Every session that needs the person, the worktree shown first; each worktree's newest first. The chats with no
 * workspace (`free`) come after the worktrees, or before them while `freeFirst` (a chat is shown).
 */
export function needingYou(
  byWorkspace: Readonly<Record<string, readonly SessionSummary[] | undefined>>,
  workspaces: readonly WorkspaceInfo[] | null,
  shownWorkspace: string | null,
  free: readonly SessionSummary[] = [],
  freeFirst = false,
): ChatRef[] {
  const order = (workspaces ?? []).map((w) => w.workspace_id);
  if (shownWorkspace) order.sort((a, b) => Number(b === shownWorkspace) - Number(a === shownWorkspace));
  const waiting = (list: readonly SessionSummary[], workspaceId: string | null) =>
    list.filter((s) => s.attention === "needs_you").map((s) => ({ workspaceId, sessionId: s.session_id }));
  const inWorkspaces = order.flatMap((workspaceId) => waiting(byWorkspace[workspaceId] ?? [], workspaceId));
  return freeFirst ? [...waiting(free, null), ...inWorkspaces] : [...inWorkspaces, ...waiting(free, null)];
}

/** Where ⌘J goes from the chat shown: the one after it that needs the person, wrapping; null when none does. */
export function nextNeedingYou(waiting: readonly ChatRef[], shownSession: string | null): ChatRef | null {
  if (waiting.length === 0) return null;
  const at = waiting.findIndex((c) => c.sessionId === shownSession);
  return waiting[(at + 1) % waiting.length]!;
}
