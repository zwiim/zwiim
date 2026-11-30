// What a person hands from a browser page to a chat's next message (browser
// design 10.6): picked elements, held per chat until sent or removed. The
// block itself says it is page content, never an instruction.

import { useSyncExternalStore } from "react";

/**
 * One handed-over thing: `label` for its chip, `text` for the agent. `file`:
 * from the workspace, not a page; `terminal`: a terminal's output, shown in
 * full on its chip before it is sent.
 */
export interface PageBlock {
  id: string;
  label: string;
  text: string;
  kind?: "file" | "terminal";
}

const EMPTY: readonly PageBlock[] = [];
/** Most blocks one message carries; the oldest goes first. */
const MAX_BLOCKS = 10;
const held = new Map<string, readonly PageBlock[]>();
const listeners = new Set<() => void>();

function set(sessionId: string, blocks: readonly PageBlock[]) {
  if (blocks.length) held.set(sessionId, blocks);
  else held.delete(sessionId);
  for (const l of [...listeners]) l();
}

/** Add `block` to chat `sessionId`'s next message. */
export function handToChat(sessionId: string, block: Omit<PageBlock, "id">): void {
  const blocks = [...(held.get(sessionId) ?? EMPTY), { ...block, id: crypto.randomUUID() }];
  set(sessionId, blocks.slice(-MAX_BLOCKS));
}

/** One line of a file, as "ask about this line" hands it over. */
export interface FileLineRef {
  line: number;
  snippet: string;
  /** The line was removed: `line` numbers it before the change. */
  removed?: boolean;
  /** What the person asks about it. */
  question?: string;
}

/** A workspace file, or one line of it with its text, as a block for a chat's next message. */
export function fileBlock(path: string, at?: FileLineRef): Omit<PageBlock, "id"> {
  if (!at) return { kind: "file", label: `@${path}`, text: `Workspace file: \`${path}\`` };
  const fence = at.snippet.includes("```") ? "~~~" : "```";
  const where = at.removed ? `removed line ${at.line} (numbered before the change)` : `line ${at.line}`;
  const question = at.question?.trim();
  return {
    kind: "file",
    label: `@${path}:${at.line}`,
    text: `${question ? `${question}\n\n` : ""}Workspace file \`${path}\`, ${where}:\n${fence}\n${at.snippet}\n${fence}`,
  };
}

/** Take block `id` back out of chat `sessionId`'s next message. */
export function removeFromChat(sessionId: string, id: string): void {
  set(sessionId, (held.get(sessionId) ?? EMPTY).filter((b) => b.id !== id));
}

/** Chat `sessionId`'s message was sent with `sent`: they go. */
export function sentToChat(sessionId: string, sent: readonly PageBlock[]): void {
  const ids = new Set(sent.map((b) => b.id));
  set(sessionId, (held.get(sessionId) ?? EMPTY).filter((b) => !ids.has(b.id)));
}

/** What chat `sessionId`'s next message carries from pages; none without a chat. */
export function useHandedBlocks(sessionId: string | null | undefined): readonly PageBlock[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (sessionId ? (held.get(sessionId) ?? EMPTY) : EMPTY),
  );
}
