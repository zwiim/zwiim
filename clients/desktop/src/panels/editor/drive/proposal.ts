// An edit the agent asks leave to make, as the file it would leave behind.

import { workspaceFile, type AgentRequest, type FileLine, type ToolDiff, type WorkspaceInfo } from "@zwiim/sdk";
import { lineDiff } from "@/panels/files/line-diff";

export type Proposal =
  /** Its place in the file is known: the file as it would be. */
  | { kind: "placed"; text: string }
  /** It is not, so its lines show by themselves. */
  | { kind: "apart"; diffs: readonly ToolDiff[] };

/** The Host ends a text it cut short with this. */
const CUT = "\n…";
const lf = (text: string) => text.replace(/\r\n/g, "\n");

/** The files of the worktree a request would change, in order; none when it asks for something else. */
export function proposedFiles(request: AgentRequest | null | undefined, workspace: Pick<WorkspaceInfo, "display_path" | "name">): string[] {
  if (request?.kind !== "permission") return [];
  return [...new Set((request.tool?.diffs ?? []).flatMap((d) => fileOf(d, workspace) ?? []))];
}

/** The file of the worktree `diff` is for; the Host sends "<path>" for one outside it. */
export const fileOf = (diff: ToolDiff, workspace: Pick<WorkspaceInfo, "display_path" | "name">): string | null =>
  diff.path?.startsWith("<") ? null : workspaceFile(diff.path, workspace);

/** What `diffs` make of `file` (null: there is none yet), or that they cannot be placed for certain. */
export function proposalFor(file: string | null, diffs: readonly ToolDiff[]): Proposal {
  const apart: Proposal = { kind: "apart", diffs };
  let text = file === null ? null : lf(file);
  for (const { old_text, new_text } of diffs) {
    if (new_text === null || new_text.endsWith(CUT) || old_text?.endsWith(CUT)) return apart;
    const next = lf(new_text);
    if (!old_text) {
      // Words to put in with no place named, in a file that has some.
      if (old_text === "" && text) return apart;
      text = next;
      continue;
    }
    const old = lf(old_text);
    const at = text?.indexOf(old) ?? -1;
    if (text === null || at < 0 || text.indexOf(old, at + 1) >= 0) return apart;
    text = text.slice(0, at) + next + text.slice(at + old.length);
  }
  return text === null ? apart : { kind: "placed", text };
}

/** The lines to show for it, over the file as it is. Lines shown apart have no numbers: they are not known. */
export function proposalLines(file: string | null, proposal: Proposal): FileLine[] {
  if (proposal.kind === "placed") return lineDiff(file ?? "", proposal.text);
  return proposal.diffs.flatMap((d) => lineDiff(d.old_text ?? "", d.new_text ?? "").map((l) => ({ ...l, old: null, new: null })));
}

/** What else a request would do that no file of the worktree shows: edits outside it, and a command. */
export function besides(request: AgentRequest | null | undefined, workspace: Pick<WorkspaceInfo, "display_path" | "name">): number {
  if (request?.kind !== "permission" || !request.tool) return 0;
  return request.tool.diffs.filter((d) => !fileOf(d, workspace)).length + (request.tool.command ? 1 : 0);
}
