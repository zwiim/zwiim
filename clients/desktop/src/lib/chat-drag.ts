// A chat dragged from the sidebar's list onto the Workspaces option of its switch, to move it into a worktree.
// WebKit shows a drag's data only at the drop, so the chat is held here while the drag lasts; the drag itself
// carries its id under a type of its own, so dropping a chat on a composer or a field pastes nothing.

import { useSyncExternalStore, type DragEvent } from "react";

/** The drag's data type: private to Zwiim, so no text field takes it as text. */
export const CHAT_DRAG_TYPE = "application/x-zwiim-chat";

let dragged: string | null = null;
const listeners = new Set<() => void>();

function hold(id: string | null): void {
  dragged = id;
  for (const listener of listeners) listener();
}

/** Props that make a chat row a drag source for chat `sessionId`. */
export function chatDragProps(sessionId: string) {
  return {
    draggable: true,
    onDragStart(e: DragEvent<HTMLElement>) {
      e.dataTransfer.setData(CHAT_DRAG_TYPE, sessionId);
      e.dataTransfer.effectAllowed = "move";
      hold(sessionId);
    },
    onDragEnd() {
      hold(null);
    },
  };
}

/** The chat being dragged now, if any. */
export function draggedChat(): string | null {
  return dragged;
}

/** The chat being dragged now, redrawn as it starts and ends. */
export function useDraggedChat(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => dragged,
  );
}
