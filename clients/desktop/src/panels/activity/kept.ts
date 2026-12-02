import { createContext, useCallback, useContext, useState } from "react";

/**
 * What is open in a session's history (a turn's fold, a row, a sub-agent),
 * kept above the transcript's rows so a row scrolled out of view and back
 * opens as it was left. Keyed by turn id and place within the turn (a new
 * turn's by the message it answers, until the history has it); gone on reload.
 */
export type KeptState = Map<string, unknown>;
export const KeptStateContext = createContext<KeptState | null>(null);

/** Moves what is kept under the key prefix `from` to `to`. */
export function moveKept(kept: KeptState, from: string, to: string) {
  for (const [key, value] of [...kept]) {
    if (!key.startsWith(from)) continue;
    kept.delete(key);
    kept.set(to + key.slice(from.length), value);
  }
}

/**
 * `useState`, kept under `key` in the session's map when there is one: what
 * a history row holds outlives the row. Without a key, plain state.
 */
export function useKeptState<T>(key: string | undefined, initial: T): [T, (next: (prev: T) => T) => void] {
  const kept = useContext(KeptStateContext);
  const [value, setValue] = useState<T>(() =>
    key !== undefined && kept?.has(key) ? (kept.get(key) as T) : initial,
  );
  const set = useCallback(
    (next: (prev: T) => T) =>
      setValue((prev) => {
        const v = next(prev);
        if (key !== undefined) kept?.set(key, v);
        return v;
      }),
    [key, kept],
  );
  return [value, set];
}
