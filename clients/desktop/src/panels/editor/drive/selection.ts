// The lines selected in each worktree's Editor, for its composer: what the person looks at goes with what they say.

import { useSyncExternalStore } from "react";
import type { Lines } from "./lines";

const selected = new Map<string, Lines>();
const listeners = new Set<() => void>();

export function setSelected(workspaceId: string, lines: Lines | null): void {
  if (!lines && !selected.has(workspaceId)) return;
  if (lines) selected.set(workspaceId, lines);
  else selected.delete(workspaceId);
  for (const l of [...listeners]) l();
}

export function useSelected(workspaceId: string | null | undefined): Lines | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (workspaceId ? (selected.get(workspaceId) ?? null) : null),
  );
}
