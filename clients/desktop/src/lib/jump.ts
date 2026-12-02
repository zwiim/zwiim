// ⌘J: the next session that waits on the person (a question, an approval, a
// plan), this worktree's first, then the others' in the sidebar's order.

import type { SessionSummary, WorkspaceInfo } from "@zwiim/sdk";

export interface ChatRef {
  workspaceId: string;
  sessionId: string;
}

/** Every session that needs the person, the worktree shown first; each worktree's newest first. */
export function needingYou(
  byWorkspace: Readonly<Record<string, readonly SessionSummary[] | undefined>>,
  workspaces: readonly WorkspaceInfo[] | null,
  shownWorkspace: string | null,
): ChatRef[] {
  const order = (workspaces ?? []).map((w) => w.workspace_id);
  if (shownWorkspace) order.sort((a, b) => Number(b === shownWorkspace) - Number(a === shownWorkspace));
  return order.flatMap((workspaceId) =>
    (byWorkspace[workspaceId] ?? [])
      .filter((s) => s.attention === "needs_you")
      .map((s) => ({ workspaceId, sessionId: s.session_id })),
  );
}

/** Where ⌘J goes from the chat shown: the one after it that needs the person, wrapping; null when none does. */
export function nextNeedingYou(waiting: readonly ChatRef[], shownSession: string | null): ChatRef | null {
  if (waiting.length === 0) return null;
  const at = waiting.findIndex((c) => c.sessionId === shownSession);
  return waiting[(at + 1) % waiting.length]!;
}
