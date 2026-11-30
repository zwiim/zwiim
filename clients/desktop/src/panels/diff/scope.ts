// What the Diff tab compares, and how each choice reads.

import type { DiffFile, DiffScope, WorkspaceDiff, WorkspaceInfo } from "@zwiim/sdk";

export interface ScopeChoice {
  value: DiffScope;
  /** In the picker. */
  title: string;
  detail: string;
}

const short = (sha: string | null | undefined) => (sha ?? "").slice(0, 7);

/** A worktree's branch against its base; a root has no branch of its own, so its own uncommitted changes. */
export function defaultScope(workspace: WorkspaceInfo): DiffScope {
  return workspace.parent_workspace_id === null ? "uncommitted" : "base";
}

/** The scopes a workspace offers, in the picker's order; `diff` fills in what it knows. A commit opened from the Git tab is a choice only while it shows. */
export function scopeChoices(workspace: WorkspaceInfo, diff: WorkspaceDiff | null, scope: DiffScope): ScopeChoice[] {
  const base = `${workspace.base_branch ?? "base"}@${short(scope === "base" ? diff?.base_commit : null) || short(workspace.base_commit)}`;
  const last = scope === "last_commit" && diff?.commit ? `${short(diff.commit.sha)} · ${diff.commit.subject}` : "The newest commit, against the one before";
  return [
    ...(workspace.parent_workspace_id === null
      ? []
      : [{ value: "base" as const, title: "All changes on this branch", detail: `Committed and not committed, vs ${base}` }]),
    { value: "uncommitted", title: "Uncommitted only", detail: "What is not in a commit yet, vs HEAD" },
    { value: "last_commit", title: "Last commit", detail: last },
    ...(scope === "commit"
      ? [
          {
            value: "commit" as const,
            title: "A commit from the Git tab",
            detail: diff?.commit ? `${short(diff.commit.sha)} · ${diff.commit.subject}` : "Against its first parent",
          },
        ]
      : []),
  ];
}

/** The picker's button: what is compared, and against what. */
export function scopeLabel(workspace: WorkspaceInfo, diff: WorkspaceDiff | null, scope: DiffScope): { label: string; detail: string } {
  if (scope === "uncommitted") return { label: "Uncommitted", detail: "vs HEAD" };
  if (scope === "last_commit") return { label: "Last commit", detail: short(diff?.commit?.sha) };
  if (scope === "commit") return { label: "Commit", detail: short(diff?.commit?.sha) };
  return {
    label: "Branch changes",
    detail: `vs ${workspace.base_branch ?? "base"}@${short(diff?.base_commit ?? workspace.base_commit)}`,
  };
}

/** What a Host without scopes compares a workspace against. */
export function againstLabel(workspace: WorkspaceInfo, baseCommit: string | null | undefined): string {
  return workspace.parent_workspace_id === null
    ? "Uncommitted changes against HEAD"
    : `Against ${workspace.base_branch ?? "base"}@${short(baseCommit ?? workspace.base_commit)}`;
}

/** A change's letter and its color: added and deleted carry one, as in the Git tab; a rename is the brand's. */
export const LETTER: Record<DiffFile["change"], { letter: string; label: string; className: string }> = {
  added: { letter: "A", label: "Added", className: "text-done" },
  modified: { letter: "M", label: "Modified", className: "text-foreground" },
  deleted: { letter: "D", label: "Deleted", className: "text-destructive" },
  renamed: { letter: "R", label: "Renamed", className: "text-brand" },
};

/** `dir/` and `name` of a path. */
export function splitPath(path: string): [string, string] {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? ["", path] : [path.slice(0, slash + 1), path.slice(slash + 1)];
}

/** What a file's changes come to, as a viewed mark remembers them: a file that changes again is not viewed. */
export function signature(file: DiffFile): string {
  return [file.change, file.old_path ?? "", file.additions ?? "-", file.deletions ?? "-", file.binary, file.too_large].join(":");
}

/** Added and removed lines in all of `files` that have counts. */
export function totals(files: readonly DiffFile[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const f of files) {
    additions += f.additions ?? 0;
    deletions += f.deletions ?? 0;
  }
  return { additions, deletions };
}
