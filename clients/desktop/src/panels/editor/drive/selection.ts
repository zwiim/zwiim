// The lines selected in each worktree's Editor, for its composer: what the person looks at goes with what they say.

import { useSyncExternalStore } from "react";
import type { Lines } from "./lines";

const selected = new Map<string, { lines: Lines; n: number }>();
/** What was last sent, or taken out of the message, by worktree (`Picked.n`): it is not offered again while it stays selected. */
const letGo = new Map<string, number>();
/** The worktrees whose Editor has a box open under its lines. */
const asking = new Set<string>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of [...listeners]) l();
};

/** `n`: which selecting of the person's it is (`Picked.n`). */
export function setSelected(workspaceId: string, lines: Lines | null, n = 0): void {
  if (!lines && !selected.has(workspaceId)) return;
  if (lines) selected.set(workspaceId, { lines, n });
  else selected.delete(workspaceId);
  tell();
}

/** The lines selected went with a message, or were taken out of it. */
export function letLinesGo(workspaceId: string, n = selected.get(workspaceId)?.n): void {
  if (n === undefined) return;
  letGo.set(workspaceId, n);
  tell();
}

export function useSelected(workspaceId: string | null | undefined): Lines | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => {
      const now = workspaceId ? selected.get(workspaceId) : undefined;
      return now && letGo.get(workspaceId!) !== now.n ? now.lines : null;
    },
  );
}

/** A box is open under the lines: what is on screen stays there. */
export const isAsking = (workspaceId: string): boolean => asking.has(workspaceId);
export function setAsking(workspaceId: string, on: boolean): void {
  if (on) asking.add(workspaceId);
  else asking.delete(workspaceId);
  tell();
}
export function useIsAsking(workspaceId: string | null | undefined): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => !!workspaceId && asking.has(workspaceId),
  );
}
