import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GitBranch, Maximize2, Minimize2, RefreshCw } from "lucide-react";
import { hasCapability, type GitLogEntry, type GitLogResult, type GitStatusEntry, type WorkspaceInfo } from "@zwiim/sdk";
import { ListSkeleton, NotGitRepository } from "@/panels/DiffPanel";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PanelToolbar } from "@/components/ui/panel-toolbar";
import { SegmentedControl } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import { layoutGraph } from "@/lib/git-graph";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { useReview } from "./editor/review/store";
import { CommitSheetBody } from "./git/CommitSheet";
import { DetailSheetBody } from "./git/DetailSheet";
import { GraphList, type GitRow } from "./git/GraphList";
import { GitSheet } from "./git/Sheet";

export { relativeTime, statusLabel } from "./git/status";

/** Commits asked for at first, and added by each "Show older commits". */
export const GIT_PAGE = 200;
/** What a Host without the graph lists, as before. */
const PLAIN_LIMIT = 50;
/** The uncommitted row's id in the graph layout. */
const WIP = "\0uncommitted";

type Scope = "all" | "current";
/** The history each workspace was left on, for the window's life. */
const chosenScopes = new Map<string, Scope>();

type Sheet = { kind: "commit" } | { kind: "detail"; sha: string } | null;

/**
 * Git as the host reports it: the commit graph (lanes, branch and tag pills,
 * ↑ on commits not pushed yet), every branch or the current one, with the
 * uncommitted changes as a row on top that opens the commit sheet; a commit's
 * row opens its details, whose files open in the panel's review. A Host
 * without `git.log_graph` gets the same list without lanes or pills.
 * Refetched when the host says the workspace's diff may have changed.
 */
export function GitPanel({
  workspace,
  editor = false,
  wide = false,
  onWide,
  onOpenDiff,
}: {
  workspace: WorkspaceInfo;
  /** In the Editor, which is for reviewing: what is still to review is left out of a commit unless ticked. */
  editor?: boolean;
  /** The panel is widened beside a narrow chat; rows show their author. */
  wide?: boolean;
  onWide?(wide: boolean): void;
  /** Review `path` as commit `commit` changed it, in the Diff tab. */
  onOpenDiff?(path: string, commit: string): void;
}) {
  const workspaceId = workspace.workspace_id;
  const isRepo = workspace.is_git_repo;
  const controller = useController();
  const revision = useHost((s) => s.diffRevision[workspaceId] ?? 0);
  const graphed = useHost((s) => hasCapability(s.connection.compat, "git.log_graph"));
  const [scopeState, setScopeState] = useState<{ id: string; scope: Scope } | null>(null);
  const scope: Scope = scopeState?.id === workspaceId ? scopeState.scope : (chosenScopes.get(workspaceId) ?? "all");
  const [limit, setLimit] = useState(GIT_PAGE);
  const [status, setStatus] = useState<GitStatusEntry[] | null>(null);
  const [log, setLog] = useState<GitLogResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [sheet, setSheet] = useState<Sheet>(null);
  // The commit draft lives here, so closing the sheet keeps it.
  const [message, setMessage] = useState("");
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const review = useReview(isRepo ? workspaceId : null);
  const reviewFiles = review?.files;
  /** The person keeps and undoes here: what they have not got to yet is left out. In the Chat view, someone who does not loses nothing. */
  const reviews = editor || !!review?.decisions;
  /** What was left out for being not reviewed, not by the person. */
  const leftOut = useRef<ReadonlySet<string>>(new Set());
  const toReview = useMemo(() => new Map(reviewFiles?.map((f) => [f.path, f.changes])), [reviewFiles]);
  const list = useRef<HTMLDivElement | null>(null);
  const lastDetail = useRef<GitLogEntry | undefined>(undefined);
  const loads = useRef(0);

  const refresh = useCallback(async () => {
    const load = ++loads.current;
    setLoading(true);
    setError(null);
    try {
      const [s, l] = await Promise.all([
        controller.client.request("git.status", { workspace_id: workspaceId }),
        controller.client.request(
          "git.log",
          graphed
            ? { workspace_id: workspaceId, limit, all_branches: scope === "all", with_files: false }
            : { workspace_id: workspaceId, limit: PLAIN_LIMIT },
        ),
      ]);
      if (load !== loads.current) return;
      setStatus(s);
      setLog(l);
    } catch (e) {
      if (load === loads.current) setError(errorMessage(e));
    } finally {
      if (load === loads.current) setLoading(false);
    }
  }, [controller, workspaceId, graphed, scope, limit]);

  useEffect(() => {
    setStatus(null);
    setLog(null);
    setExcluded(new Set());
    leftOut.current = new Set();
    setMessage("");
    setNotice(null);
    setSheet(null);
    setActive(-1);
    setLimit(GIT_PAGE);
  }, [workspaceId]);

  useEffect(() => {
    // A plain folder has no status or history: Git is never asked.
    if (isRepo) void refresh();
  }, [refresh, revision, isRepo]);

  const entries = useMemo(() => log?.entries ?? [], [log]);
  const changed = status?.length ?? 0;
  const graph = graphed && entries.every((e) => e.parents !== undefined);
  const rows = useMemo<GitRow[]>(
    () => [...(changed > 0 ? [{ kind: "wip" as const, files: changed }] : []), ...entries.map((entry) => ({ kind: "commit" as const, entry }))],
    [changed, entries],
  );
  const head = useMemo(() => headOf(entries, scope), [entries, scope]);
  const layout = useMemo(() => {
    if (!graph) return null;
    const commits = entries.map((e) => ({ id: e.full_hash, parents: e.parents ?? [] }));
    return layoutGraph(changed > 0 ? [{ id: WIP, parents: head ? [head] : [] }, ...commits] : commits);
  }, [graph, entries, changed, head]);
  const ahead = useMemo(() => aheadOf(entries, head), [entries, head]);

  // What an agent changed and nobody looked at is not committed by default. Once it is, it is again.
  const committing = sheet?.kind === "commit";
  useLayoutEffect(() => {
    if (!committing) return;
    const { current: before } = leftOut;
    const left = new Set(reviews ? toReview.keys() : []);
    leftOut.current = left;
    // One ticked again by hand stays so.
    setExcluded((was) => new Set([...[...was].filter((f) => !before.has(f) || left.has(f)), ...[...left].filter((f) => !before.has(f))]));
  }, [committing, reviews, toReview]);

  // Nothing left to commit: the commit sheet has no work.
  useEffect(() => {
    if (sheet?.kind === "commit" && changed === 0 && status !== null) setSheet(null);
  }, [sheet, changed, status]);

  if (!isRepo) return <NotGitRepository name={workspace.alias ?? workspace.name} />;

  const closeSheet = () => {
    setSheet(null);
    // Back to the row that opened it, leaving the panel where it is.
    list.current?.focus({ preventScroll: true });
  };
  const open = (index: number) => {
    const row = rows[index];
    if (!row) return;
    setNotice(null);
    if (row.kind === "wip") setSheet({ kind: "commit" });
    // A Host without the graph can't show one commit: its rows open nothing, as before.
    else if (graph) setSheet({ kind: "detail", sha: row.entry.full_hash });
  };
  const indexOf = (sha: string) => rows.findIndex((r) => r.kind === "commit" && r.entry.full_hash === sha);
  const detail = sheet?.kind === "detail" && graph ? entries.find((e) => e.full_hash === sheet.sha) : undefined;
  // The last commit shown stays in the sheet while it slides away.
  if (detail) lastDetail.current = detail;
  const showing = detail ?? lastDetail.current;
  const detailIndex = detail ? indexOf(detail.full_hash) : -1;
  const chooseScope = (next: Scope) => {
    chosenScopes.set(workspaceId, next);
    setScopeState({ id: workspaceId, scope: next });
    setActive(-1);
  };
  const branch = workspace.branch;
  const more = graph && entries.length >= limit;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <PanelToolbar label="Git">
        <span className="text-ui flex min-w-0 items-center gap-1.5 px-1 font-medium">
          <GitBranch className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
          <span className="truncate font-mono" title={branch ?? undefined}>
            {branch ?? "Detached HEAD"}
          </span>
        </span>
        {ahead > 0 && (
          <Tooltip content={`${ahead} ${ahead === 1 ? "commit" : "commits"} not pushed yet`}>
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums" aria-label={`${ahead} not pushed`}>
              ↑{ahead}
            </span>
          </Tooltip>
        )}
        <span className="flex-1" />
        <Tooltip content="Refresh">
          <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={() => void refresh()} disabled={loading}>
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
        </Tooltip>
        {onWide && (
          <Tooltip content={wide ? "Narrow the panel" : "Widen the panel"}>
            <Button size="icon-sm" variant="ghost" aria-label={wide ? "Narrow the panel" : "Widen the panel"} onClick={() => onWide(!wide)}>
              {wide ? <Minimize2 /> : <Maximize2 />}
            </Button>
          </Tooltip>
        )}
      </PanelToolbar>
      {graph && (
        <div className="flex h-10 shrink-0 items-center gap-2 pr-2 pl-3">
          <h3 className="text-faint text-2xs shrink-0 font-semibold tracking-wide uppercase">History</h3>
          <span className="flex-1" />
          <SegmentedControl
            label="Which history"
            size="sm"
            value={scope}
            onChange={chooseScope}
            options={[
              { value: "all", label: "All branches" },
              { value: "current", label: branch ?? "Current branch", long: true },
            ]}
          />
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 px-3 py-2 text-xs">
          <p className="text-destructive min-w-0 flex-1" role="alert" data-testid="git-error">
            {error}
          </p>
          <Button size="xs" variant="outline" onClick={() => void refresh()} disabled={loading}>
            Retry
          </Button>
        </div>
      )}
      {notice && (
        <p className="text-done px-3 py-2 text-xs" role="status" data-testid="git-notice">
          {notice}
        </p>
      )}
      {log === null && !error ? (
        <div className="px-3">
          <ListSkeleton rows={6} />
        </div>
      ) : rows.length === 0 && !error ? (
        <EmptyState icon={<GitBranch />} title="No commits yet" body="Commits made here show up as a graph." />
      ) : (
        <GraphList
          listRef={list}
          rows={rows}
          graph={layout?.rows ?? null}
          lanes={layout?.width ?? 0}
          active={active}
          onActive={setActive}
          onOpen={open}
          wide={wide}
          footer={
            more && (
              <div className="flex justify-center py-2">
                <Button size="xs" variant="ghost" disabled={loading} onClick={() => setLimit((n) => n + GIT_PAGE)}>
                  Show older commits
                </Button>
              </div>
            )
          }
        />
      )}
      <GitSheet open={sheet?.kind === "commit" && status !== null} label="Commit changes" onClose={closeSheet}>
        {status && (
          <CommitSheetBody
            workspaceId={workspaceId}
            branch={branch}
            status={status}
            message={message}
            onMessage={setMessage}
            excluded={excluded}
            toReview={toReview}
            onExcluded={setExcluded}
            onCommitted={(n) => {
              // The next one is ticked afresh.
              leftOut.current = new Set();
              setNotice(`Committed ${n} ${n === 1 ? "file" : "files"}.`);
              closeSheet();
            }}
            onSettled={() => void refresh()}
          />
        )}
      </GitSheet>
      <GitSheet open={!!detail} label="Commit details" onClose={closeSheet}>
        {showing && (
          <DetailSheetBody
            workspaceId={workspaceId}
            entry={showing}
            lane={layout?.rows[detailIndex]?.lane ?? 0}
            listed={(sha) => indexOf(sha) >= 0}
            onShow={(sha) => {
              setActive(indexOf(sha));
              setSheet({ kind: "detail", sha });
            }}
            onOpenDiff={onOpenDiff}
          />
        )}
      </GitSheet>
    </div>
  );
}

/** The checked-out commit: the row HEAD points at, else the newest of the current branch. */
function headOf(entries: readonly GitLogEntry[], scope: Scope): string | null {
  const marked = entries.find((e) => e.refs?.some((r) => r.kind === "head"));
  if (marked) return marked.full_hash;
  return scope === "current" || entries.every((e) => e.refs === undefined) ? (entries[0]?.full_hash ?? null) : null;
}

/** Commits on the checked-out branch not pushed yet, among the rows loaded. */
function aheadOf(entries: readonly GitLogEntry[], head: string | null): number {
  if (!head || entries.every((e) => e.parents === undefined)) return entries.filter((e) => e.pushed === false).length;
  const byId = new Map(entries.map((e) => [e.full_hash, e]));
  const seen = new Set<string>();
  const todo = [head];
  let count = 0;
  while (todo.length > 0) {
    const id = todo.pop()!;
    const e = byId.get(id);
    if (!e || seen.has(id) || e.pushed !== false) continue;
    seen.add(id);
    count++;
    todo.push(...(e.parents ?? []));
  }
  return count;
}
