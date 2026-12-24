// Moving a chat (a session with no workspace) into a worktree: `session.fork`
// with target `worktree`. The chat stays, saying where it went; a new session
// in the worktree carries its last exchange on. This is the phone's side of
// Desktop's move: where the move starts, why it cannot run now, and what to
// say when the Host refuses it.

import {
  forkRefusalText,
  isClientError,
  isSessionWorking,
  type HistoryTurn,
  type SessionSummary,
  type SessionView,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { contextLabel, contextText } from "../host/workspace";
import { COPY, notConnectedText, PLACE_GONE } from "../constants";

/** The turn a move starts from: the last one the Host offers `worktree` at (it stops offering it once the chat moved). */
export function moveTurn(history: readonly HistoryTurn[] | null | undefined): HistoryTurn | null {
  for (let i = (history?.length ?? 0) - 1; i >= 0; i--) {
    if (history![i]!.fork_targets?.includes("worktree")) return history![i]!;
  }
  return null;
}

/** A worktree as a list names it, "zwiim · fix-auth"; `PLACE_GONE` once it is gone. */
export function placeName(workspace_id: string, workspaces: readonly WorkspaceInfo[] | null): string {
  return contextText(contextLabel(workspaces, workspace_id)) ?? PLACE_GONE;
}

/**
 * Why a chat cannot move now, in words; null when it can. A chat whose
 * history is not loaded is not told it has nothing to move: the sheet says it
 * is loading.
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
  // The list is the Host's latest word (a destination that was deleted clears it); the open view is older.
  if (chat.moved_to) return `Already ${COPY.movedTo.toLowerCase()} ${placeName(chat.moved_to.workspace_id, workspaces)}.`;
  if (!online) return "Reconnect to move this chat.";
  if (isSessionWorking(chat, view)) return "Wait for the agent to finish, then move it.";
  if (view?.history && !moveTurn(view.history)) return "Send a message first, then move it.";
  return null;
}

/** What to say about a move that failed. */
export function moveError(e: unknown, hostName: string): string {
  if (isClientError(e, "fork_unavailable")) return "This chat can't move now. It may have moved already, or its agent is working.";
  if (isClientError(e, "root_workspace")) return "Pick a worktree, not a repository.";
  if (isClientError(e, "workspace_removed")) return "That worktree was archived. Pick another.";
  if (isClientError(e, "not_found")) return "That worktree or this chat is gone.";
  if (isClientError(e, "unknown_outcome")) return `Not sure the move went through. Check your sessions on ${hostName} before trying again.`;
  if (isClientError(e, "network") || isClientError(e, "timeout")) return notConnectedText(hostName);
  return forkRefusalText(e) ?? "Couldn't move this chat. Try again.";
}
