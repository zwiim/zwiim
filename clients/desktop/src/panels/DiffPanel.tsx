import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import {
  hasCapability,
  type DiffFile,
  type DiffRequest,
  type DiffScope,
  type FileLine,
  type GitStatusEntry,
  type WorkspaceDiff,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PanelToolbar } from "@/components/ui/panel-toolbar";
import { Dialog } from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { diffHideWhitespace } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { DiffList, DiffSummary } from "./diff/DiffList";
import { DiffReview } from "./diff/DiffReview";
import { RowChanges } from "./diff/RowChanges";
import { ScopePicker } from "./diff/ScopePicker";
import { againstLabel, defaultScope, scopeChoices, scopeLabel } from "./diff/scope";
import { RECHECK_EVERY_MS, useViewed } from "./diff/viewed";
import type { LineChanges } from "./FilesPanel";

/**
 * Each path with uncommitted changes, and whether discarding them deletes it
 * (`new`: no commit has it) or takes it back to HEAD (`changed`). A staged
 * rename's two paths are each their own.
 */
export function uncommittedPaths(status: GitStatusEntry[]): Map<string, "new" | "changed"> {
  const out = new Map<string, "new" | "changed">();
  for (const { status: code, file } of status) {
    const [from, to] = file.split(" -> ");
    if (to !== undefined) {
      out.set(from!, "changed");
      out.set(to, "new");
    } else out.set(file, code === "??" || code.startsWith("A") ? "new" : "changed");
  }
  return out;
}

/** How many files changed; `truncated` when the Host listed only some. */
export interface DiffCount {
  count: number;
  truncated: boolean;
}

/** While the Diff tab is hidden, its count is refreshed at most this often. */
export const HIDDEN_DIFF_EVERY_MS = 3000;

/** The scope each workspace was left on, for the window's life. A commit from the Git tab is never kept. */
const chosenScopes = new Map<string, DiffScope>();

/** A file to open in the review; with `commit`, as that commit changed it. */
export interface DiffFocus {
  path: string;
  n: number;
  commit?: string;
}

/**
 * A workspace's changed files, as the host computes them for the chosen
 * scope: a worktree's branch against its base by default, the root's
 * uncommitted changes against HEAD. Refetched when the host says this
 * workspace's diff may have changed. Choosing a file opens it; Review all,
 * or Review selected for the files ticked, opens the review: each file as a
 * row, in this panel, never over the conversation; a row opens that file's
 * changes under it. A file with uncommitted changes can have them discarded,
 * after a confirm. Hidden, it only keeps the tab's count fresh: the diff at
 * most every few seconds, and not which files are uncommitted until it shows.
 */
export function DiffPanel({
  workspace,
  onCount,
  active = true,
  review = false,
  onReview,
  focus = null,
  onOpenFile,
  onMissing,
  place = "panel",
  showing = null,
  onUnviewed,
  reviewing = false,
  paused = false,
}: {
  workspace: WorkspaceInfo;
  /** How many files changed, once known; null while loading or with no Git. */
  onCount?(count: DiffCount | null): void;
  /** Whether its tab is the one showing. */
  active?: boolean;
  /** The review shows, not the list. */
  review?: boolean;
  onReview?(on: boolean): void;
  /** A file to review (a link in the chat, or a commit's file in the Git tab); a new `n` asks again. */
  focus?: DiffFocus | null;
  /** Open a file, its changes compared as `diff` asks. */
  onOpenFile?(path: string, diff: DiffRequest): void;
  /** `focus` named a file with no changes here. */
  onMissing?(path: string): void;
  /** In the Editor's Explorer files are read in the code area: the list marks them viewed, and has no review of its own. */
  place?: "panel" | "editor";
  /** The file open beside the list, to mark in it. */
  showing?: string | null;
  /** How many files are not marked viewed, once known; null while loading or with no Git. */
  onUnviewed?(n: number | null): void;
  /** Files are kept or undone instead of marked viewed. */
  reviewing?: boolean;
  /** Out of view behind another list of the same changes: nothing is asked of the Host. */
  paused?: boolean;
}) {
  const controller = useController();
  const workspaceId = workspace.workspace_id;
  const revision = useHost((s) => s.diffRevision[workspaceId] ?? 0);
  const canScope = useHost((s) => hasCapability(s.connection.compat, "git.diff_scopes"));
  /** One commit's diff (`scope: "commit"`) needs a Host with the Git graph. */
  const canCommit = useHost((s) => hasCapability(s.connection.compat, "git.log_graph"));
  const [scopeState, setScopeState] = useState<{ id: string; scope: DiffScope; commit?: string } | null>(null);
  const mine = scopeState?.id === workspaceId ? scopeState : null;
  const commit = mine?.scope === "commit" ? mine.commit : undefined;
  const scope: DiffScope = commit ? "commit" : mine && mine.scope !== "commit" ? mine.scope : (chosenScopes.get(workspaceId) ?? defaultScope(workspace));
  const hideWhitespace = usePref(diffHideWhitespace);
  const request = useMemo<DiffRequest>(
    () =>
      canScope
        ? { scope, renames: true, ...(commit ? { commit } : {}), ...(hideWhitespace ? { ignore_whitespace: true } : {}) }
        : {},
    [canScope, scope, commit, hideWhitespace],
  );
  const readPatch = useCallback(
    async (path: string) => (await controller.loadDiff(workspaceId, path, request)).patch ?? null,
    [controller, workspaceId, request],
  );
  const viewed = useViewed(workspaceId, commit ? `commit:${commit}` : scope, revision, readPatch);
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null);
  const files: readonly DiffFile[] = diff?.files ?? [];
  const count = diff && workspace.is_git_repo ? diff.files.length : null;
  const truncated = !!diff?.truncated;
  useEffect(() => {
    onCount?.(count === null ? null : { count, truncated });
  }, [onCount, count, truncated]);
  const unviewed = count === null ? null : files.filter((f) => !viewed.has(f)).length;
  useEffect(() => onUnviewed?.(unviewed), [onUnviewed, unviewed]);
  // A mark stands for the lines that were read: each new list is a reason to look at them again. A commit's never change.
  const { recheck } = viewed;
  const checkedAt = useRef(0);
  useEffect(() => {
    if (!diff || commit || paused) return;
    const timer = setTimeout(
      () => {
        checkedAt.current = Date.now();
        void recheck(diff.files);
      },
      Math.max(0, checkedAt.current + RECHECK_EVERY_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [diff, commit, paused, recheck]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const canDiscard =
    useHost((s) => hasCapability(s.connection.compat, "git.discard")) && scope !== "last_commit" && scope !== "commit";
  const [uncommitted, setUncommitted] = useState<Map<string, "new" | "changed">>(new Map());
  const [discarding, setDiscarding] = useState<{ paths: string[]; kind: "new" | "changed" } | null>(null);
  /** Where the review goes: a row chosen here, or `focus` from outside. */
  const [jump, setJump] = useState<{ path: string; n: number } | null>(null);
  /** The files ticked in the list, for Review selected. */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  /** What the review shows: the files ticked when it opened, or every file (null). */
  const [only, setOnly] = useState<ReadonlySet<string> | null>(null);
  /** The review mounts once first opened, then stays, keeping its scroll. */
  const [reviewed, setReviewed] = useState(review);
  useEffect(() => {
    if (review) setReviewed(true);
  }, [review]);
  /** Bumped per load; answers to older loads are dropped. */
  const loads = useRef(0);
  /** The request the diff on screen answers. */
  const diffFor = useRef<DiffRequest | null>(null);

  /** `full`: also which files are uncommitted, for Discard; a hidden panel skips it. */
  const refresh = useCallback(async (full = true) => {
    const load = ++loads.current;
    setError(null);
    setLoading(true);
    // Which files have uncommitted changes, for Discard; without it, none offer it.
    const status = !full
      ? null
      : canDiscard
        ? controller.client
            .request("git.status", { workspace_id: workspaceId, show_all_untracked: true })
            .then(uncommittedPaths, () => new Map<string, "new" | "changed">())
        : Promise.resolve(new Map<string, "new" | "changed">());
    try {
      const [next, paths] = await Promise.all([controller.loadDiff(workspaceId, undefined, request), status]);
      if (load === loads.current) {
        setDiff(next);
        diffFor.current = request;
        if (paths) setUncommitted(paths);
      }
    } catch (e) {
      if (load === loads.current) setError(errorMessage(e));
    } finally {
      if (load === loads.current) setLoading(false);
    }
  }, [controller, workspaceId, canDiscard, request]);

  useEffect(() => {
    setDiff(null);
    setUncommitted(new Map());
    setPicked(new Set());
    setOnly(null);
  }, [workspaceId, scope, commit]);

  const isRepo = workspace.is_git_repo;
  const hiddenAt = useRef(0);
  useEffect(() => {
    // A plain folder has no diff: Git is never asked.
    if (!isRepo || paused) return;
    if (active) {
      void refresh();
      return;
    }
    // Hidden: a burst of changes costs one diff per interval, never starved by the next change.
    const wait = Math.max(0, hiddenAt.current + HIDDEN_DIFF_EVERY_MS - Date.now());
    const timer = setTimeout(() => {
      hiddenAt.current = Date.now();
      void refresh(false);
    }, wait);
    return () => clearTimeout(timer);
  }, [refresh, revision, isRepo, active, paused]);

  // A file asked for from outside: reviewed here, or handed back once the list shows it has no changes.
  const focusN = focus?.n ?? 0;
  const checked = useRef(0);
  // A commit from an older Host's Git tab is never asked for: the file shows in the scope on screen.
  const focusCommit = canCommit ? focus?.commit : undefined;
  useEffect(() => {
    if (!focus) return;
    // A commit's file shows that commit; anything else leaves a commit for the scope chosen before.
    if (focusCommit) setScopeState({ id: workspaceId, scope: "commit", commit: focusCommit });
    else if (scope === "commit") setScopeState(null);
    setOnly(null);
    setJump((j) => ({ path: focus.path, n: (j?.n ?? 0) + 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusN]);
  useEffect(() => {
    // Checked once, against the first list that arrives: a file committed away later is not handed back.
    if (!focus || !diff || checked.current === focusN) return;
    // Wait for the list of what the focus asked to compare.
    if (diffFor.current !== request || (focusCommit ? commit !== focusCommit : scope === "commit")) return;
    checked.current = focusN;
    if (!diff.files.some((f) => f.path === focus.path)) onMissing?.(focus.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusN, diff, request]);

  if (!isRepo) return <NotGitRepository name={workspace.alias ?? workspace.name} />;

  const chooseScope = (next: DiffScope) => {
    if (next === "commit") return;
    chosenScopes.set(workspaceId, next);
    setScopeState({ id: workspaceId, scope: next });
  };
  const { label, detail } = scopeLabel(workspace, diff, scope);
  const picker = canScope ? (
    <ScopePicker
      scope={scope}
      label={label}
      detail={detail}
      choices={scopeChoices(workspace, diff, scope)}
      tight={place === "editor"}
      onChange={chooseScope}
    />
  ) : (
    <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{againstLabel(workspace, diff?.base_commit)}</span>
  );
  // Its change bars compare as the list does.
  const openFile = (path: string) => onOpenFile?.(path, request);
  // Ticks on files no longer changed count for nothing.
  const chosen = files.filter((f) => picked.has(f.path));
  const reviewedFiles = only && files.some((f) => only.has(f.path)) ? files.filter((f) => only.has(f.path)) : files;
  const refreshButton = (
    <Tooltip content="Refresh">
      <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={() => void refresh()} disabled={loading}>
        <RefreshCw className={cn(loading && "animate-spin")} />
      </Button>
    </Tooltip>
  );

  return (
    <div className="relative h-full min-h-0">
      <div className={cn("absolute inset-0 flex flex-col", review && "invisible")} aria-hidden={review} inert={review}>
        <PanelToolbar label="Changes">
          {picker}
          <span className="flex-1" />
          {chosen.length > 0 && (
            <Button
              size="xs"
              variant="secondary"
              title="Review the files you ticked"
              onClick={() => {
                setOnly(new Set(chosen.map((f) => f.path)));
                onReview?.(true);
              }}
            >
              Review selected ({chosen.length})
            </Button>
          )}
          {place === "panel" && (
            <Button
              size="xs"
              variant="secondary"
              title="Review every change in one place"
              disabled={files.length === 0}
              onClick={() => {
                setOnly(null);
                onReview?.(true);
              }}
            >
              Review all
            </Button>
          )}
          {refreshButton}
        </PanelToolbar>
        {error && (
          <div className="flex items-center gap-2 px-3 py-2 text-xs">
            <p className="text-destructive min-w-0 flex-1" role="alert" data-testid="diff-error">
              {error}
            </p>
            <Button size="xs" variant="outline" onClick={() => void refresh()} disabled={loading}>
              Retry
            </Button>
          </div>
        )}
        {files.length > 0 && <DiffSummary files={files} viewed={reviewing ? null : files.filter(viewed.has).length} />}
        <section className="min-h-0 flex-1 overflow-auto pb-1" data-testid="diff-files">
          {diff === null && !error && <ListSkeleton rows={5} />}
          {diff?.files.length === 0 && (
            <EmptyState title="No changes yet" body="When the agent edits files here, they show up in this list." />
          )}
          <DiffList
            files={files}
            viewed={reviewing ? () => false : viewed.has}
            uncommitted={uncommitted}
            selected={picked}
            onSelect={(path, on) =>
              setPicked((p) => {
                const next = new Set(p);
                if (on) next.add(path);
                else next.delete(path);
                return next;
              })
            }
            onReview={(path) => {
              setOnly(null);
              setJump((j) => ({ path, n: (j?.n ?? 0) + 1 }));
              onReview?.(true);
            }}
            onOpenFile={openFile}
            onDiscard={canDiscard ? (paths, kind) => setDiscarding({ paths, kind }) : undefined}
            onViewed={place === "editor" && !reviewing ? (file, on) => viewed.set([file], on) : undefined}
            plain={reviewing}
            showing={showing}
          />
          {diff?.truncated && <p className="text-muted-foreground p-2 text-xs">More files changed than can be listed.</p>}
        </section>
      </div>
      {reviewed && (
        <div className={cn("absolute inset-0", !review && "invisible")} aria-hidden={!review} inert={!review}>
          <DiffReview
            files={reviewedFiles}
            focus={jump}
            viewed={viewed.has}
            onViewed={viewed.set}
            scope={picker}
            onClose={() => onReview?.(false)}
            onOpenFile={openFile}
            changes={(file) => <RowChanges workspaceId={workspaceId} file={file} request={request} live={active && review} />}
          />
        </div>
      )}
      {discarding && (
        <DiscardDialog
          paths={discarding.paths}
          kind={discarding.kind}
          onDiscard={async () => {
            // A rename's new path first (it goes), then its old one (it comes back).
            for (const file of discarding.paths) await controller.client.request("git.discard", { workspace_id: workspaceId, file });
            void refresh();
          }}
          onClose={() => setDiscarding(null)}
        />
      )}
    </div>
  );
}

/** Asks before one file's uncommitted changes go; a refusal reads under the buttons. */
function DiscardDialog({
  paths,
  kind,
  onDiscard,
  onClose,
}: {
  /** The file, and for a rename the path it had. */
  paths: string[];
  kind: "new" | "changed";
  onDiscard(): Promise<void>;
  onClose(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  const name = base(paths[0]!);
  const before = paths[1];

  async function discard() {
    setBusy(true);
    setError(null);
    try {
      await onDiscard();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <Dialog className="max-w-md" aria-label="Discard changes?" dismissible={!busy} onClose={onClose}>
      <div className="flex flex-col gap-2 px-5 pt-5">
        <h2 className="text-xl font-semibold tracking-tight">Discard changes?</h2>
        <p className="text-muted-foreground text-sm leading-relaxed">
          {before ? (
            <>
              <span className="text-foreground font-mono">{name}</span> goes back to{" "}
              <span className="text-foreground font-mono">{base(before)}</span> as in its last commit. Its uncommitted
              changes are lost.
            </>
          ) : kind === "new" ? (
            <>
              <span className="text-foreground font-mono">{name}</span> is not in any commit, so it will be deleted.
            </>
          ) : (
            <>
              <span className="text-foreground font-mono">{name}</span> goes back to its last commit. Its uncommitted
              changes are lost; committed ones stay.
            </>
          )}{" "}
          This can't be undone.
        </p>
      </div>
      <div className="flex flex-col gap-2 p-5">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => void discard()}>
            {busy && <Loader2 className="animate-spin" />}
            Discard
          </Button>
        </div>
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** Git panels for a plain folder: nothing is wrong, there is just no Git. */
export function NotGitRepository({ name }: { name: string }) {
  return (
    <div className="flex flex-col gap-1 p-4 text-xs" data-testid="not-git-repository">
      <p className="font-medium">Not a Git repository</p>
      <p className="text-muted-foreground">
        {name} is a plain folder, so there are no changes or history to show. Files, terminals and sessions work as
        usual.
      </p>
    </div>
  );
}

/**
 * Where `lines` differ from the base, by line of the file as it is now: added
 * or changed lines, and removals with nothing in their place.
 */
export function lineChanges(lines: readonly FileLine[]): LineChanges {
  const added = new Set<number>();
  const removedBefore = new Set<number>();
  let at = 0;
  let removal: number | null = null;
  for (const l of lines) {
    if (l.kind === "del") removal ??= at;
    else {
      // Removed lines followed by added ones were changed, not removed.
      if (l.kind === "add") added.add(at);
      else if (removal !== null) removedBefore.add(removal);
      removal = null;
      at++;
    }
  }
  if (removal !== null) removedBefore.add(removal);
  return { added, removedBefore };
}

const SKELETON_WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-2/5", "w-3/5"];

/** Placeholder rows for a list that is still loading, so the layout holds when it arrives. */
export function ListSkeleton({
  rows,
  className,
  style,
}: {
  rows: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div className={cn("flex flex-col", className)} style={style} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-7 items-center gap-2 px-2">
          <span className="animate-shimmer bg-muted size-3.5 shrink-0 rounded-sm" />
          <span
            className={cn("animate-shimmer bg-muted h-3 rounded-sm", SKELETON_WIDTHS[i % SKELETON_WIDTHS.length])}
          />
        </div>
      ))}
    </div>
  );
}

export interface PatchLine {
  text: string;
  kind: "add" | "del" | "context" | "hunk" | "meta";
  /** Line number in the old file; null where the line is not in it. */
  old: number | null;
  /** Line number in the new file; null where the line is not in it. */
  new: number | null;
}

/** A unified diff, line by line, with old/new line numbers from its hunks. */
export function numberPatch(text: string): PatchLine[] {
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  return text.split("\n").map((line): PatchLine => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      return { text: line, kind: "hunk", old: null, new: null };
    }
    if (line.startsWith("diff --git ")) inHunk = false;
    if (!inHunk || line.startsWith("\\")) return { text: line, kind: "meta", old: null, new: null };
    if (line.startsWith("+")) return { text: line, kind: "add", old: null, new: newNo++ };
    if (line.startsWith("-")) return { text: line, kind: "del", old: oldNo++, new: null };
    return { text: line, kind: "context", old: oldNo++, new: newNo++ };
  });
}
