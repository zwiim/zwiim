import type { HostController } from "@zwiim/sdk";

/** What a terminal view prints when its process ends. */
export const EXITED = "\r\n\x1b[2m[process exited]\x1b[0m\r\n";

/** The most of a terminal on screen this window keeps, in characters (the Host keeps about as much). */
const SHOWN_LIMIT = 1_000_000;
/** The most of one off screen: its tail, ample for an excerpt (80 lines, 8 KB) even with escape codes. */
export const TAIL_LIMIT = 64_000;

interface Kept {
  chunks: string[];
  size: number;
}

interface Cache {
  kept: Map<string, Kept>;
  /** Terminals a view shows, with how many views. */
  shown: Map<string, number>;
}

const caches = new WeakMap<HostController, Cache>();

function trim(kept: Kept, limit: number) {
  // Whole chunks go from the front, so an escape sequence is never cut in half; the last one stays.
  while (kept.size > limit && kept.chunks.length > 1) kept.size -= kept.chunks.shift()!.length;
}

/**
 * Every streamed terminal's output, kept by this window. The Host forgets a
 * terminal's output once its process ends, so a view opened on an ended
 * terminal (another tab, the center tab) draws it from here. A terminal the
 * store no longer has is forgotten here too.
 */
function cacheOf(controller: HostController): Cache {
  const found = caches.get(controller);
  if (found) return found;
  const cache: Cache = { kept: new Map(), shown: new Map() };
  caches.set(controller, cache);
  const limit = (id: string) => (cache.shown.has(id) ? SHOWN_LIMIT : TAIL_LIMIT);
  controller.onTerminalOutput((id, out) => {
    if (out.kind === "resync") return;
    const kept = out.kind === "reset" ? { chunks: [], size: 0 } : (cache.kept.get(id) ?? { chunks: [], size: 0 });
    const data = out.kind === "exit" ? EXITED : out.data;
    kept.chunks.push(data);
    kept.size += data.length;
    trim(kept, limit(id));
    cache.kept.set(id, kept);
  });
  controller.store.subscribe(() => {
    const terminals = controller.store.getState().terminals;
    for (const id of [...cache.kept.keys()]) if (!terminals[id]) cache.kept.delete(id);
  });
  return cache;
}

/** Start keeping `controller`'s terminal output (idempotent). */
export function keepTerminalOutput(controller: HostController): void {
  cacheOf(controller);
}

/** A view shows `terminalId`: keep all of it until it is closed (the returned call), then its tail. */
export function showOutput(controller: HostController, terminalId: string): () => void {
  const cache = cacheOf(controller);
  cache.shown.set(terminalId, (cache.shown.get(terminalId) ?? 0) + 1);
  return () => {
    const n = (cache.shown.get(terminalId) ?? 1) - 1;
    if (n > 0) return void cache.shown.set(terminalId, n);
    cache.shown.delete(terminalId);
    const kept = cache.kept.get(terminalId);
    if (kept) trim(kept, TAIL_LIMIT);
  };
}

/** What this window kept of a terminal's output; empty when it kept none. */
export function keptOutput(controller: HostController, terminalId: string): string {
  return caches.get(controller)?.kept.get(terminalId)?.chunks.join("") ?? "";
}

export function forgetOutput(controller: HostController, terminalId: string): void {
  caches.get(controller)?.kept.delete(terminalId);
}
