// Which files the agent is changing, read from the calls of its running turn.

import { workspaceFile, type SessionView, type ToolCall, type WorkspaceInfo } from "@zwiim/sdk";
import { parseUnifiedDiff } from "@/lib/diff";
import { readTool } from "@/lib/tools";

type Place = Pick<WorkspaceInfo, "display_path" | "name">;

/** The files in the worktree an edit call changes; none for any other call. Codex names them only in its diff. */
function filesOf(call: ToolCall, workspace: Place): string[] {
  if (call.kind !== "edit" && call.kind !== "delete" && call.kind !== "move") return [];
  const { path } = readTool({ title: call.title, kind: call.kind, input: call.input });
  const named = path ? [path] : ((typeof call.content === "string" && parseUnifiedDiff(call.content)) || []).map((f) => f.path);
  return named.flatMap((p) => workspaceFile(p, workspace) ?? []);
}

/** Every file the turn under way has changed so far. */
export function editedFiles(view: SessionView | undefined, workspace: Place): string[] {
  return [...new Set(Object.values(view?.live.toolCalls ?? {}).flatMap((call) => filesOf(call, workspace)))];
}
