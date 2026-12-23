// Moving a chat with no workspace into a worktree (`session.fork`, target `worktree`): where its last exchange is,
// why it cannot move now, and the move itself. The chat stays, saying where it went; a new session carries it on.

import { useCallback } from "react";
import {
  isClientError,
  isSessionWorking,
  type AgentType,
  type HistoryTurn,
  type MovedTo,
  type SessionSummary,
  type SessionView,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";

/** The turn a move starts from: the last one the Host offers `worktree` at (it stops offering it once the chat moved). */
export function moveTurn(history: readonly HistoryTurn[] | null | undefined): HistoryTurn | null {
  for (let i = (history?.length ?? 0) - 1; i >= 0; i--) {
    if (history![i]!.fork_targets?.includes("worktree")) return history![i]!;
  }
  return null;
}

/** A worktree as a list names it: its repository first. "zwiim · free-sessions" */
export function placeName(workspaceId: string, workspaces: readonly WorkspaceInfo[] | null): string {
  const all = workspaces ?? [];
  const w = all.find((x) => x.workspace_id === workspaceId);
  if (!w) return "a worktree";
  const root = all.find((r) => r.workspace_id === w.parent_workspace_id);
  const own = w.branch ?? w.name;
  return root ? `${root.alias ?? root.name} · ${own}` : own;
}

/**
 * Why a chat cannot move now, in words; null when it can. A chat whose history is not loaded is not told it
 * has nothing to move: the dialog says so once it has the history.
 */
export function moveBlocked({
  chat,
  view,
  online,
  workspaces,
}: {
  chat: SessionSummary | undefined;
  view: SessionView | undefined;
  online: boolean;
  workspaces: readonly WorkspaceInfo[] | null;
}): string | null {
  if (!chat) return "This chat is gone.";
  const moved: MovedTo | null | undefined = view?.movedTo ?? chat.moved_to;
  if (moved) return `Already moved to ${placeName(moved.workspace_id, workspaces)}.`;
  if (!online) return "Reconnect to move this chat.";
  if (isSessionWorking(chat, view)) return "Wait for the agent to finish, then move it.";
  if (view?.history && !moveTurn(view.history)) return "Send a message first, then move it.";
  return null;
}

/** `moveBlocked` for the chat `sessionId`, as the store has it. */
export function useMoveBlocked(sessionId: string | null): string | null {
  const online = useOnline();
  const chat = useHost((s) => s.freeSessions.find((x) => x.session_id === sessionId));
  const view = useHost((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const workspaces = useHost((s) => s.workspaces);
  return sessionId === null ? "Open a chat first." : moveBlocked({ chat, view, online, workspaces });
}

/** Why the Host refused a move, in words; null for any other failure. */
export function moveRefusalText(e: unknown): string | null {
  if (isClientError(e, "fork_unavailable")) return "This chat can't move now. It may have moved already, or its agent is working.";
  if (isClientError(e, "root_workspace")) return "Pick a worktree, not a repository.";
  if (isClientError(e, "not_found")) return "That worktree or this chat is gone.";
  return null;
}

/** What a move made: the new session, and the worktree it is in. */
export interface Moved {
  session_id: string;
  workspace_id: string;
}

/**
 * Moves chat `sessionId` from `turnId` into worktree `workspaceId` (as a fork does), then, when `agent` is not the
 * chat's own, gives the new session that agent before its first message. Throws what the Host refused the move with.
 */
export function useMoveChat() {
  const controller = useController();
  return useCallback(
    async (move: { sessionId: string; turnId: string; workspaceId: string; agent?: AgentType | null; from?: AgentType | null }): Promise<Moved> => {
      const moved = await controller.forkSession(move.sessionId, move.turnId, "worktree", move.workspaceId);
      // The move has happened; an agent the Host would not take leaves the new session on the chat's own, which its
      // composer shows.
      if (move.agent && move.agent !== move.from) await controller.setSessionAgent(moved.session_id, move.agent, {}).catch(() => {});
      return moved;
    },
    [controller],
  );
}

/** What to tell the person of a move that failed. */
export const moveError = (e: unknown): string => moveRefusalText(e) ?? errorMessage(e);
