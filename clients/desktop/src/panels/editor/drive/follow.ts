// Which files the agent is changing, read from the calls of its running turn, and going along with it.

import { workspaceFile, type SessionView, type ToolCall, type WorkspaceInfo } from "@zwiim/sdk";
import { useEffect, useRef } from "react";
import { FOLLOW_SETTLE_MS } from "@/constants";
import { parseUnifiedDiff } from "@/lib/diff";
import { readTool } from "@/lib/tools";

type Place = Pick<WorkspaceInfo, "display_path" | "name">;

const read = new WeakMap<ToolCall, string[]>();
/** The files an edit call names, as it names them; none for any other call. Read once: it is asked with every word streamed. */
function namedIn(call: ToolCall): string[] {
  let named = read.get(call);
  if (!named) read.set(call, (named = names(call)));
  return named;
}
/** Codex names them only in its diff. */
function names(call: ToolCall): string[] {
  if (call.kind !== "edit" && call.kind !== "delete" && call.kind !== "move") return [];
  const { path } = readTool({ title: call.title, kind: call.kind, input: call.input });
  if (path) return [path];
  return ((typeof call.content === "string" && parseUnifiedDiff(call.content)) || []).flatMap((f) => f.path ?? []);
}

/** The files in the worktree `call` changes. */
const filesOf = (call: ToolCall, workspace: Place): string[] => namedIn(call).flatMap((p) => workspaceFile(p, workspace) ?? []);

/** Every file the turn under way has changed so far. */
export function editedFiles(view: SessionView | undefined, workspace: Place): string[] {
  return [...new Set(Object.values(view?.live.toolCalls ?? {}).flatMap((call) => filesOf(call, workspace)))];
}

/** The file the agent went to last; null when it is not working, or has changed none yet. */
export function editedFile(view: SessionView | undefined, workspace: Place): string | null {
  if (view?.agentStatus !== "prompting") return null;
  const calls = Object.values(view.live.toolCalls);
  for (let i = calls.length - 1; i >= 0; i--) {
    const [path] = filesOf(calls[i]!, workspace);
    if (path) return path;
  }
  return null;
}

/** Go to `path` as it changes, while `on`, and never sooner than `FOLLOW_SETTLE_MS` after the last. */
export function useFollow(on: boolean, path: string | null, go: (path: string) => void): void {
  const last = useRef(-Infinity);
  const latest = useRef(go);
  latest.current = go;
  useEffect(() => {
    if (!on || !path) return;
    const run = () => {
      last.current = Date.now();
      latest.current(path);
    };
    const wait = last.current + FOLLOW_SETTLE_MS - Date.now();
    if (wait <= 0) return run();
    const timer = setTimeout(run, wait);
    return () => clearTimeout(timer);
  }, [on, path]);
}
