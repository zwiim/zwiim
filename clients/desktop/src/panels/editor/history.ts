// Where the person has been in the Editor's code area, for back and forward.

import { useEffect, useState } from "react";

/** How many places each worktree remembers. */
const MOST = 50;

interface Trail {
  keys: string[];
  /** The place shown, in `keys`. */
  at: number;
}

const START: Trail = { keys: [], at: -1 };

/**
 * Back and forward over the tabs shown in `scope` (a worktree), as a browser's: going somewhere new drops what was ahead.
 * Tabs closed since are passed over.
 */
export function useDocHistory(scope: string | null, active: string | null, exists: (key: string) => boolean, go: (key: string) => void) {
  const [trails, setTrails] = useState<Readonly<Record<string, Trail>>>({});
  const trail = (scope && trails[scope]) || START;
  useEffect(() => {
    if (!scope || !active) return;
    setTrails((all) => {
      const { keys, at } = all[scope] ?? START;
      if (keys[at] === active) return all;
      const next = [...keys.slice(0, at + 1), active].slice(-MOST);
      return { ...all, [scope]: { keys: next, at: next.length - 1 } };
    });
  }, [scope, active]);
  const step = (by: 1 | -1): number => {
    for (let i = trail.at + by; i >= 0 && i < trail.keys.length; i += by) {
      const key = trail.keys[i]!;
      if (key !== active && exists(key)) return i;
    }
    return -1;
  };
  const move = (i: number) => {
    if (!scope || i < 0) return;
    setTrails((all) => ({ ...all, [scope]: { ...trail, at: i } }));
    go(trail.keys[i]!);
  };
  const back = step(-1);
  const forward = step(1);
  return { canBack: back >= 0, canForward: forward >= 0, back: () => move(back), forward: () => move(forward) };
}
