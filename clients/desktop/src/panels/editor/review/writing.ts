// What the agent is writing into the file on screen, drawn over it as it comes: from the text it sends as it writes, or,
// for any agent, from the diff its call carries before it is done. Nothing is made up: an agent that sends neither has none.

import { useEffect, useMemo, useRef, useState } from "react";
import { workspaceFile, type FileLine, type SessionView, type ToolCall, type WorkspaceInfo, type Writing } from "@zwiim/sdk";
import { parseUnifiedDiff } from "@/lib/diff";
import { useHost } from "@/lib/host-context";
import { proposalFor, proposalLines } from "../drive/proposal";

type Place = Pick<WorkspaceInfo, "display_path" | "name">;

/** How long what was written stays drawn while the file is read again. */
const LANDS_WITHIN_MS = 2_000;

const read = new WeakMap<ToolCall, Writing | null>();
/** The change a running edit call carries as a diff of one file. */
function carried(call: ToolCall, workspace: Place): Writing | null {
  if (read.has(call)) return read.get(call)!;
  const over = call.status === "completed" || call.status === "failed";
  const files = !over && call.kind === "edit" && typeof call.content === "string" ? parseUnifiedDiff(call.content) : null;
  const [file] = files ?? [];
  const path = files?.length === 1 && file?.path ? workspaceFile(file.path, workspace) : null;
  const side = (kind: "add" | "del") => file!.lines.filter((l) => l.kind === kind).map((l) => l.text).join("\n");
  // With hunks the lines are not next to each other: what they replace is not one stretch.
  const plain = file && !file.lines.some((l) => l.kind === "hunk" || l.kind === "ctx");
  const out = path && plain ? { tool_call_id: call.tool_call_id, path, old_text: side("del") || null, text: side("add"), done: false } : null;
  read.set(call, out);
  return out;
}

/** What the agent of `view` is writing now, and where; null when it is not, or does not say. */
export function writingOf(view: SessionView | undefined, workspace: Place): Writing | null {
  if (!view) return null;
  if (view.writing) return view.writing;
  if (view.agentStatus !== "prompting" || view.pendingRequest) return null;
  const last = Object.values(view.live.toolCalls).at(-1);
  return last ? carried(last, workspace) : null;
}

/** `file` with the agent's text so far in it. A whole file is written over from the top: what is not reached yet stays. */
export function writtenLines(file: string | null, w: Pick<Writing, "path" | "old_text" | "text">): FileLine[] {
  let { text } = w;
  if (w.old_text === null && file) {
    const rest = file.replace(/\r\n/g, "\n").split("\n").slice(text.split("\n").length);
    text = [text, ...rest].join("\n");
  }
  const diffs = [{ path: w.path, old_text: w.old_text, new_text: text }];
  return proposalLines(file, proposalFor(file, diffs as Parameters<typeof proposalFor>[1]));
}

/** The line (1-based) of the file the agent is at. */
export const writingAt = (lines: readonly FileLine[]): number | null => [...lines].reverse().find((l) => l.kind === "add")?.new ?? null;

/**
 * What the session's agent is writing into `path`, over `file` as it was when it began; null when nothing is, or it is not
 * to show (`on`), nor over a file of more than `most` characters. It stays until the file on disk (`etag`) has it, so the change to review takes its place.
 */
export function useWriting(sessionId: string | null, workspaceId: string, path: string, file: { content: string; etag: string } | null | undefined, on: boolean, most: number): { lines: FileLine[]; done: boolean } | null {
  const writing = useHost((s) => {
    const workspace = on && sessionId ? s.workspaces?.find((w) => w.workspace_id === workspaceId) : null;
    const now = workspace ? writingOf(s.sessions[sessionId!], workspace) : null;
    return now?.path === path ? now : null;
  });
  // The file as the edit found it: what is on disk may have the text already.
  const over = useRef<{ id: string; file: typeof file } | null>(null);
  if (writing && file !== undefined && over.current?.id !== writing.tool_call_id) over.current = { id: writing.tool_call_id, file };
  if (!writing) over.current = null;
  const found = over.current?.file;
  const [late, setLate] = useState<string | null>(null);
  const done = writing?.done ? writing.tool_call_id : null;
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setLate(done), LANDS_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [done]);
  const landed = !!done && (late === done || file?.etag !== found?.etag);
  return useMemo(() => {
    if (!writing || landed || found === undefined || (found?.content.length ?? 0) > most) return null;
    return { lines: writtenLines(found?.content ?? null, writing), done: writing.done };
  }, [writing, landed, found, most]);
}
