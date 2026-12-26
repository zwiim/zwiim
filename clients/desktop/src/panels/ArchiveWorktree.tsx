import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, ArrowUp, GitPullRequest, Loader2 } from "lucide-react";
import {
  busyDetails,
  dirtyDetails,
  hasCapability,
  type GitStatusEntry,
  type PrState,
  type WorkspaceInfo,
  type WorktreeRemoved,
} from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { KEEP_FOLDER_REVISION, RESTORE_LABEL } from "@/constants";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { cn, plural } from "@/lib/utils";
import { statusLabel } from "./git/status";
import { busyMessage } from "./removal-copy";
import { worktreeLabel } from "./Sidebar";

/** How many uncommitted files the dialog names before "and N more". */
const SHOWN_FILES = 8;

/** How many commits the unpushed count reads; past it the dialog says "100+". */
const LOG_LIMIT = 100;

/** The red button: plain Archive, or the uncommitted changes it throws away (v29). */
export function archiveLabel(changes: number): string {
  return changes > 0 ? `Discard ${plural(changes, "change", "changes")} and archive` : "Archive";
}

/** Whether the Host can archive a worktree and keep its folder (`keep_checkout`). */
export function useKeepFolder(): boolean {
  return useHost((s) => (s.connection.compat?.hostRevision ?? 0) >= KEEP_FOLDER_REVISION);
}

/**
 * A "Delete the folder" switch, asked only when `asked`: as the Host's `git.archive_deletes_checkout` says (on when
 * unset), read once per dialog, then the person's choice. Not `ready` until either: nothing is deleted on a guess. A
 * setting that can't be read starts it off, which loses nothing.
 */
export function useDeleteFolders(asked: boolean): { on: boolean; ready: boolean; choose(on: boolean): void } {
  const controller = useController();
  const gitSettings = useHost((s) => hasCapability(s.connection.compat, "settings.git"));
  const [on, setOn] = useState(true);
  const [settled, setSettled] = useState(false);
  const chose = useRef(false);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    const settle = (value: boolean) => {
      if (!live) return;
      if (!chose.current) setOn(value);
      setSettled(true);
    };
    if (!gitSettings) settle(false);
    else
      controller.client.request("settings.get", {}).then(
        (s) => settle(s.values["git.archive_deletes_checkout"] !== false),
        () => settle(false),
      );
    return () => {
      live = false;
    };
  }, [controller, asked, gitSettings]);
  function choose(value: boolean) {
    chose.current = true;
    setOn(value);
    setSettled(true);
  }
  return { on, ready: !asked || settled, choose };
}

/** What becomes of the worktree's pull request: archiving never touches it. */
export function prLine(pr: PrState): string {
  if (pr.state === "merged") return `Pull request #${pr.number} is merged.`;
  if (pr.state === "closed") return `Pull request #${pr.number} is closed.`;
  return `Pull request #${pr.number} stays open on GitHub.`;
}

/**
 * Archive a worktree, naming what would be lost first (spec §8): its uncommitted files, its commits not
 * pushed (with Push), its pull request, and whether the branch goes too. The Host decides: it refuses while
 * work runs (`workspace_busy`, never forced past) and for changes it wasn't told to discard
 * (`workspace_dirty`), and deletes the branch only where no commit would be lost. Focus starts on Cancel.
 */
export function ArchiveWorktree({
  workspace,
  onClose,
  onRemoved,
}: {
  workspace: WorkspaceInfo;
  onClose(): void;
  onRemoved(removed: WorktreeRemoved): void;
}) {
  const controller = useController();
  const online = useOnline();
  const id = workspace.workspace_id;
  const options = useHost((s) => hasCapability(s.connection.compat, "workspace.worktree_options"));
  const gitSettings = useHost((s) => hasCapability(s.connection.compat, "settings.git"));
  const keepable = useKeepFolder();
  const pr = useHost((s) => s.prs[id]?.pr ?? null);
  const branch = worktreeLabel(workspace);
  // Null until known; a failed read leaves the Host's own refusal to say.
  const [files, setFiles] = useState<GitStatusEntry[] | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [unpushed, setUnpushed] = useState<number | null>(null);
  const [reads, setReads] = useState(0);
  // Changes the Host found that the list didn't show (made since it was read).
  const [refused, setRefused] = useState<number | null>(null);
  // Off unless the branch is merged: then nothing on it is lost. A pull request that arrives merged
  // turns it on once, unless the person already chose.
  const [deleteBranch, setDeleteBranch] = useState(() => pr?.state === "merged");
  const [chose, setChose] = useState(false);
  const merged = pr?.state === "merged";
  useEffect(() => {
    if (merged && !chose) setDeleteBranch(true);
  }, [merged, chose]);
  const [settingDeletes, setSettingDeletes] = useState(false);
  const folderSwitch = useDeleteFolders(keepable);
  const deleteFolder = folderSwitch.on;
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // Every read starts from nothing known, so nothing is discarded on a stale list.
    setFiles(null);
    setStatusFailed(false);
    controller.client.request("git.status", { workspace_id: id }).then(
      (list) => live && setFiles(list),
      () => live && setStatusFailed(true),
    );
    controller.client.request("git.log", { workspace_id: id, limit: LOG_LIMIT, with_files: false }).then(
      (log) => live && setUnpushed(log.entries.filter((e) => e.pushed === false).length),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [controller, id, reads]);

  // A Host from before the switch deletes the branch as its setting says.
  useEffect(() => {
    if (options || !gitSettings) return;
    let live = true;
    controller.client.request("settings.get", {}).then(
      (s) => live && setSettingDeletes(s.values["git.delete_branch_on_remove"] === true),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [controller, options, gitSettings]);

  // Keeping the folder loses nothing: no changes to discard, and the branch stays checked out there.
  const keeping = keepable && !deleteFolder;

  // The list read is what can be discarded; the Host's own count shows only while no list could be read.
  const changes = keeping ? 0 : files !== null ? files.length : (refused ?? 0);

  async function push() {
    setPushing(true);
    setPushError(null);
    try {
      await controller.client.request("git.push", { workspace_id: id });
      setReads((n) => n + 1);
    } catch (e) {
      setPushError(errorMessage(e));
    } finally {
      setPushing(false);
    }
  }

  async function archive() {
    setPending(true);
    setError(null);
    setBusy(null);
    try {
      // Only the changes listed above are discarded, and the Host refuses any others; never forced unlisted.
      const discard = !keeping && files !== null && files.length > 0;
      const removed = await controller.removeWorktree(
        id,
        keeping
          ? { keep_checkout: true }
          : {
              force: discard,
              ...(discard && options ? { discard: files.map((f) => f.file) } : {}),
              ...(options ? { delete_branch: deleteBranch } : {}),
              ...(keepable ? { keep_checkout: false } : {}),
            },
      );
      onRemoved(removed);
      onClose();
    } catch (e) {
      const isBusy = busyDetails(e);
      const dirty = dirtyDetails(e);
      if (isBusy) setBusy(busyMessage(isBusy));
      else if (dirty) {
        setRefused(dirty.changes);
        setReads((n) => n + 1);
      } else setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }

  const loading = !keeping && files === null && !statusFailed;
  // The Host found changes no list could show: they can't be discarded unseen.
  const unlisted = !keeping && files === null && refused !== null;

  return (
    <Dialog className="max-w-md" role="alertdialog" dismissible={!pending} onClose={onClose}>
      <DialogHeader
        title={`Archive ${branch}?`}
        description={
          keeping
            ? "It's hidden and stays on this Mac. Its sessions stay readable."
            : "Its folder is removed from this Mac. Its sessions stay readable."
        }
      />
      <div className="flex flex-col gap-2 p-4 text-ui" aria-live="polite">
        {loading && (
          <p className="text-muted-foreground flex items-center gap-2 text-xs">
            <Loader2 className="size-3.5 animate-spin" /> Checking what would be lost…
          </p>
        )}
        {!keeping && statusFailed && refused === null && (
          <p className="text-muted-foreground text-xs">Couldn’t check for uncommitted changes; the Host still will.</p>
        )}
        {!keeping && statusFailed && refused !== null && (
          <p className="text-destructive text-xs" role="alert">
            Couldn’t list the uncommitted changes, so they can’t be discarded here. Commit or discard them first.
          </p>
        )}
        {changes > 0 && (
          <Item tone="bad" icon={<AlertTriangle />}>
            <b className="font-medium">
              {plural(changes, "change is", "changes are")} not committed and will be lost.
            </b>
            {files && files.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5 font-mono text-2xs" aria-label="Uncommitted files">
                {files.slice(0, SHOWN_FILES).map((f) => {
                  const s = statusLabel(f.status);
                  return (
                    <li key={f.file} className="flex min-w-0 gap-1.5">
                      <span className={cn("w-3 shrink-0 font-semibold", s.className)} title={s.label}>
                        {s.letter}
                      </span>
                      <span className="text-foreground truncate">{f.file}</span>
                    </li>
                  );
                })}
                {files.length > SHOWN_FILES && (
                  <li className="text-muted-foreground font-sans">and {files.length - SHOWN_FILES} more</li>
                )}
              </ul>
            )}
          </Item>
        )}
        {unpushed !== null && unpushed > 0 && (
          <Item
            tone="warn"
            icon={<ArrowUp />}
            action={
              options && (
                <Button size="xs" variant="outline" disabled={pushing || pending || !online} onClick={() => void push()}>
                  {pushing && <Loader2 className="animate-spin" />}
                  Push
                </Button>
              )
            }
          >
            <b className="font-medium">
              {unpushed >= LOG_LIMIT
                ? `${LOG_LIMIT}+ commits are`
                : plural(unpushed, "commit is", "commits are")}{" "}
              not pushed.
            </b>{" "}
            Push first to keep {unpushed === 1 ? "it" : "them"} on origin.
            {pushError && (
              <span className="text-destructive mt-1 block" role="alert">
                {pushError}
              </span>
            )}
          </Item>
        )}
        {pr && (
          <Item icon={<GitPullRequest />}>
            {prLine(pr)}
          </Item>
        )}
        {keepable && (
          <div className="flex items-center gap-3 pt-1">
            <div className="min-w-0 flex-1">
              <div>Delete the folder</div>
              <div className="text-muted-foreground text-xs">
                Off keeps it on this Mac, hidden, with every file in it, until you delete it.
              </div>
            </div>
            <Switch
              checked={deleteFolder}
              onChange={folderSwitch.choose}
              label="Delete the folder"
              disabled={pending}
            />
          </div>
        )}
        {keeping ? (
          <p className="text-muted-foreground text-xs">
            Branch <span className="font-mono">{branch}</span> stays with the folder.
          </p>
        ) : options ? (
          <div className="flex items-center gap-3 pt-1">
            <div className="min-w-0 flex-1">
              <div>Also delete the branch</div>
              <div className="text-muted-foreground text-xs">
                Only on this Mac; origin and GitHub keep it. It stays while it has commits not pushed or merged.
              </div>
            </div>
            <Switch
              checked={deleteBranch}
              onChange={(on) => {
                setChose(true);
                setDeleteBranch(on);
              }}
              label="Also delete the branch"
              disabled={pending}
            />
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">
            {settingDeletes ? (
              <>
                Branch <span className="font-mono">{branch}</span> is deleted if its pull request merged or every commit
                is pushed, and kept otherwise.
              </>
            ) : (
              <>
                Branch <span className="font-mono">{branch}</span> will be kept.
              </>
            )}
          </p>
        )}
        {busy && (
          <p className="text-destructive text-xs" role="alert">
            {busy}
          </p>
        )}
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 px-4 pb-4">
        {/* Focus lands on the safe choice (DESIGN.md: never on the destructive one). */}
        <Button size="sm" variant="ghost" autoFocus onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="destructive"
          disabled={pending || loading || unlisted || !folderSwitch.ready || !online}
          onClick={() => void archive()}
        >
          {pending && <Loader2 className="animate-spin" />}
          {busy ? "Try again" : archiveLabel(changes)}
        </Button>
      </div>
    </Dialog>
  );
}

export function Item({
  tone,
  icon,
  action,
  children,
}: {
  tone?: "bad" | "warn";
  icon: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md px-3 py-2 text-xs [&>svg]:mt-px [&>svg]:size-3.5 [&>svg]:shrink-0",
        tone === "bad" ? "bg-destructive/10 text-destructive" : tone === "warn" ? "bg-warn/10 text-warn-text" : "bg-muted/60",
      )}
    >
      {icon}
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

/** Worktrees being restored, shared so the row's menu and the banner both wait on one request. */
const inFlight = new Set<string>();
const restoreListeners = new Set<() => void>();
function setRestoring(id: string, on: boolean) {
  if (on) inFlight.add(id);
  else inFlight.delete(id);
  restoreListeners.forEach((l) => l());
}
function onRestoring(listener: () => void) {
  restoreListeners.add(listener);
  return () => void restoreListeners.delete(listener);
}

/**
 * Bringing back hidden worktree `id` (`checkout_kept`): the same folder and sessions, live again. Offered by a Host
 * with `workspace.restore_worktree`; a refusal goes to `onError`, as the row's other actions' do. While one restore
 * of it runs, every caller's `pending` is on.
 */
export function useRestoreWorktree(id: string, onError: (message: string | null) => void) {
  const controller = useController();
  const offered = useHost((s) => hasCapability(s.connection.compat, "workspace.restore_worktree"));
  const pending = useSyncExternalStore(onRestoring, () => inFlight.has(id));
  async function restore() {
    if (inFlight.has(id)) return;
    setRestoring(id, true);
    onError(null);
    try {
      await controller.restoreWorktree(id);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setRestoring(id, false);
    }
  }
  return { offered, pending, restore };
}

/**
 * Deleting a hidden worktree's kept folder for good, asked first. Its sessions stay, read-only. The Host refuses
 * uncommitted changes in the folder (`workspace_dirty`); this names how many, and only then discards them. A hidden
 * worktree's files can't be listed (`git.status` refuses it), so the count is what is shown.
 */
export function DeleteHiddenWorktree({
  workspace,
  onClose,
  onRemoved,
}: {
  workspace: WorkspaceInfo;
  onClose(): void;
  onRemoved(removed: WorktreeRemoved): void;
}) {
  const controller = useController();
  const online = useOnline();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The Host's count of uncommitted changes, once it refused them.
  const [changes, setChanges] = useState<number | null>(null);

  async function remove() {
    setPending(true);
    setError(null);
    try {
      const force = changes !== null && changes > 0;
      onRemoved(
        await controller.removeWorktree(workspace.workspace_id, { ...(force ? { force: true } : {}), keep_checkout: false }),
      );
      onClose();
    } catch (e) {
      const dirty = dirtyDetails(e);
      if (dirty) setChanges(dirty.changes);
      else setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog className="max-w-md" role="alertdialog" dismissible={!pending} onClose={onClose}>
      <DialogHeader
        title={`Delete ${worktreeLabel(workspace)} for good?`}
        description="Its folder and every file in it are deleted from this Mac. Its sessions stay readable."
      />
      {(error || (changes !== null && changes > 0)) && (
        <div className="flex flex-col gap-2 px-4 pt-4 text-xs" aria-live="polite">
          {changes !== null && changes > 0 && (
            <Item tone="bad" icon={<AlertTriangle />}>
              <b className="font-medium">
                {plural(changes, "change is", "changes are")} not committed and will be lost.
              </b>
            </Item>
          )}
          {error && (
            <p className="text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2 p-4">
        {/* Focus lands on the safe choice (DESIGN.md: never on the destructive one). */}
        <Button size="sm" variant="ghost" autoFocus onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="destructive" disabled={pending || !online} onClick={() => void remove()}>
          {pending && <Loader2 className="animate-spin" />}
          {changes !== null && changes > 0 ? `Discard ${plural(changes, "change", "changes")} and delete` : "Delete"}
        </Button>
      </div>
    </Dialog>
  );
}

/** Over an archived worktree's sessions: they're read-only, and a hidden one has Restore. */
export function ArchivedBanner({ workspace }: { workspace: WorkspaceInfo }) {
  const online = useOnline();
  const [error, setError] = useState<string | null>(null);
  const restoring = useRestoreWorktree(workspace.workspace_id, setError);
  const restorable = workspace.checkout_kept === true && restoring.offered;
  return (
    <div className="text-muted-foreground flex items-center gap-2 border-b px-5 py-1.5 text-xs">
      <p className="min-w-0 flex-1" role="status" data-testid="removed-banner">
        {restorable
          ? "This worktree is archived and hidden — its sessions are read-only."
          : "This worktree was archived — its sessions are read-only."}
      </p>
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {restorable && (
        <Button
          size="xs"
          variant="outline"
          data-testid="restore-worktree"
          disabled={restoring.pending || !online}
          onClick={() => void restoring.restore()}
        >
          {restoring.pending && <Loader2 className="animate-spin" />}
          {RESTORE_LABEL}
        </Button>
      )}
    </div>
  );
}
