// Which files the person marked viewed, per workspace and scope. Client
// only, kept for the window's life: a file whose changes move on is not
// viewed any more.

import { useCallback, useRef, useSyncExternalStore } from "react";
import type { DiffFile, DiffScope } from "@zwiim/sdk";
import { signature } from "./scope";

/** Marks are compared with what the files' changes say now at most this often, while the worktree changes. */
export const RECHECK_EVERY_MS = 1000;

interface Mark {
  signature: string;
  /** The worktree's revision the mark is known to hold at. */
  revision: number;
  /** The file's change as it was when marked; null when it has no lines to compare. Absent until it is read. */
  patch?: string | null;
}

/** workspace → `scope\0path` → its mark. */
const marks = new Map<string, Map<string, Mark>>();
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
  /** Take the mark off each of `files` whose change is not the one that was marked, or cannot be told to be. */
  recheck(files: readonly DiffFile[]): Promise<void>;
}

/**
 * The viewed marks of `workspaceId`'s files in `scope` (a commit's scope names the commit). `revision` moves when the
 * worktree's files may have changed; `read` gives a file's change as it is now. The counts in the list are not enough: one
 * line rewritten for another counts the same.
 */
export function useViewed(
  workspaceId: string,
  scope: DiffScope | `commit:${string}`,
  revision: number,
  read: (path: string) => Promise<string | null>,
): Viewed {
  const v = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  const latest = useRef({ revision, read });
  latest.current = { revision, read };
  const has = useCallback(
    (file: DiffFile) => marks.get(workspaceId)?.get(keyOf(scope, file.path))?.signature === signature(file),
    // `v` re-creates it when a mark moves, so readers re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspaceId, scope, v],
  );
  const set = useCallback(
    (files: readonly DiffFile[], on: boolean) => {
      const own = marks.get(workspaceId) ?? new Map<string, Mark>();
      const at = latest.current;
      for (const f of files) {
        const key = keyOf(scope, f.path);
        if (!on) {
          own.delete(key);
          continue;
        }
        const mark: Mark = { signature: signature(f), revision: at.revision };
        own.set(key, mark);
        at.read(f.path).then(
          (patch) => {
            mark.patch = patch;
            // The worktree changed while it was read: this may not be what the person saw.
            if (latest.current.revision === mark.revision || own.get(key) !== mark) return;
            own.delete(key);
            changed();
          },
          // Not read: it holds until the worktree changes, and is not vouched for after.
          () => (mark.patch = null),
        );
      }
      marks.set(workspaceId, own);
      changed();
    },
    [workspaceId, scope],
  );
  const recheck = useCallback(
    async (files: readonly DiffFile[]) => {
      const own = marks.get(workspaceId);
      if (!own) return;
      let moved = false;
      for (const f of files) {
        const key = keyOf(scope, f.path);
        const mark = own.get(key);
        const at = latest.current;
        // Not read yet: that read settles it.
        if (!mark || mark.patch === undefined || mark.revision === at.revision) continue;
        const now = mark.patch === null ? null : await at.read(f.path).catch(() => null);
        if (own.get(key) !== mark) continue;
        if (now !== null && now === mark.patch) mark.revision = at.revision;
        else {
          own.delete(key);
          moved = true;
        }
      }
      if (moved) changed();
    },
    [workspaceId, scope],
  );
  return { has, set, recheck };
}
