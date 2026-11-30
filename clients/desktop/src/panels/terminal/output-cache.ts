import type { HostController } from "@zwiim/sdk";

/** What a terminal view prints when its process ends. */
export const EXITED = "\r\n\x1b[2m[process exited]\x1b[0m\r\n";

/** The most of one terminal's output this window keeps, in characters (the Host keeps about as much). */
const LIMIT = 1_000_000;

interface Kept {
  chunks: string[];
  size: number;
}

const caches = new WeakMap<HostController, Map<string, Kept>>();

function keep(kept: Kept, data: string) {
  kept.chunks.push(data);
  kept.size += data.length;
  // Whole chunks go from the front, so an escape sequence is never cut in half.
  while (kept.size > LIMIT && kept.chunks.length > 1) kept.size -= kept.chunks.shift()!.length;
}

/**
 * Every streamed terminal's output, kept by this window. The Host forgets a
 * terminal's output once its process ends, so a view opened on an ended
 * terminal (another tab, the center tab) draws it from here.
 */
function cacheOf(controller: HostController): Map<string, Kept> {
  let cache = caches.get(controller);
  if (cache) return cache;
  const made = new Map<string, Kept>();
  caches.set(controller, made);
  controller.onTerminalOutput((id, out) => {
    if (out.kind === "reset") {
      const kept = { chunks: [], size: 0 };
      keep(kept, out.data);
      made.set(id, kept);
    } else if (out.kind === "append" || out.kind === "exit") {
      const kept = made.get(id) ?? { chunks: [], size: 0 };
      keep(kept, out.kind === "append" ? out.data : EXITED);
      made.set(id, kept);
    }
  });
  cache = made;
  return cache;
}

/** Start keeping `controller`'s terminal output (idempotent). */
export function keepTerminalOutput(controller: HostController): void {
  cacheOf(controller);
}

/** What this window kept of a terminal's output; empty when it kept none. */
export function keptOutput(controller: HostController, terminalId: string): string {
  return caches.get(controller)?.get(terminalId)?.chunks.join("") ?? "";
}

export function forgetOutput(controller: HostController, terminalId: string): void {
  caches.get(controller)?.delete(terminalId);
}
