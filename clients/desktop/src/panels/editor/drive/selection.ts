// The lines selected in each worktree's Editor, for its composer: what the person looks at goes with what they say.

import { useSyncExternalStore } from "react";
import type { Lines } from "./lines";

const selected = new Map<string, Lines>();
/** The lines last sent, or taken out of the message, by worktree: they are not offered again while they stay selected. */
const letGo = new Map<string, string>();
/** The worktrees whose Editor has a box open under its lines. */
const asking = new Set<string>();
const listeners = new Set<() => void>();
const keys = new WeakMap<Lines, string>();
/** The same for the same lines, wherever they moved to in the file. */
function key(l: Lines): string {
  let made = keys.get(l);
  if (made === undefined) keys.set(l, (made = JSON.stringify([l.path, l.rows])));
  return made;
}
const tell = () => {
  for (const l of [...listeners]) l();
};

export function setSelected(workspaceId: string, lines: Lines | null): void {
  if (!lines || letGo.get(workspaceId) !== key(lines)) letGo.delete(workspaceId);
  if (!lines && !selected.has(workspaceId)) return;
  if (lines) selected.set(workspaceId, lines);
  else selected.delete(workspaceId);
  tell();
}

/** `lines` went with a message, or were taken out of it. */
export function letLinesGo(workspaceId: string, lines: Lines): void {
  letGo.set(workspaceId, key(lines));
  tell();
}

export function useSelected(workspaceId: string | null | undefined): Lines | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => {
      const lines = workspaceId ? selected.get(workspaceId) : undefined;
      return lines && letGo.get(workspaceId!) !== key(lines) ? lines : null;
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
