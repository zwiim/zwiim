// Which files the person marked viewed, per workspace and scope. Client
// only, kept for the window's life: a file whose changes move on is not
// viewed any more.

import { useCallback, useSyncExternalStore } from "react";
import type { DiffFile, DiffScope } from "@zwiim/sdk";
import { signature } from "./scope";

/** workspace → `scope\0path` → the file's signature when it was marked. */
const marks = new Map<string, Map<string, string>>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version++;
  for (const l of [...listeners]) l();
}

const keyOf = (scope: string, path: string) => `${scope}\0${path}`;

export interface Viewed {
  has(file: DiffFile): boolean;
  set(files: readonly DiffFile[], on: boolean): void;
}

/** The viewed marks of `workspaceId`'s files in `scope` (a commit's scope names the commit). */
export function useViewed(workspaceId: string, scope: DiffScope | `commit:${string}`): Viewed {
  const v = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  const has = useCallback(
    (file: DiffFile) => marks.get(workspaceId)?.get(keyOf(scope, file.path)) === signature(file),
    // `v` re-creates it when a mark moves, so readers re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspaceId, scope, v],
  );
  const set = useCallback(
    (files: readonly DiffFile[], on: boolean) => {
      const own = marks.get(workspaceId) ?? new Map<string, string>();
      for (const f of files) {
        if (on) own.set(keyOf(scope, f.path), signature(f));
        else own.delete(keyOf(scope, f.path));
      }
      marks.set(workspaceId, own);
      changed();
    },
    [workspaceId, scope],
  );
  return { has, set };
}
