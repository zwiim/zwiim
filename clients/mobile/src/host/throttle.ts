// A store's changes, told at most once per interval. A streaming session
// changes the host store many times a second, and each change re-renders,
// synchronously, every screen that reads it: taps wait behind those renders.
// A change after a quiet spell is told at once; a burst is told once more,
// with its last state, when the interval ends.

/** What a store offers its readers. */
export interface StoreSource<T> {
  getState(): T;
  subscribe(listener: () => void): () => void;
}

export function throttledStore<T>(source: StoreSource<T>, intervalMs: number): StoreSource<T> {
  const listeners = new Set<() => void>();
  let snapshot = source.getState();
  let notifiedAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let off: (() => void) | null = null;

  const notify = () => {
    timer = null;
    notifiedAt = Date.now();
    snapshot = source.getState();
    for (const l of [...listeners]) l();
  };
  const changed = () => {
    if (timer !== null) return;
    const wait = notifiedAt + intervalMs - Date.now();
    if (wait <= 0) notify();
    else timer = setTimeout(notify, wait);
  };

  return {
    getState: () => (listeners.size ? snapshot : source.getState()),
    subscribe(listener) {
      if (!listeners.size) {
        snapshot = source.getState();
        off = source.subscribe(changed);
      }
      listeners.add(listener);
      return () => {
        if (!listeners.delete(listener) || listeners.size) return;
        off?.();
        off = null;
        if (timer !== null) clearTimeout(timer);
        timer = null;
      };
    },
  };
}
