import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { busyDetails, dirtyDetails, type WorkspaceInfo } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { DELETE_FOLDERS, REMOVE_FOLDERS_REVISION } from "@/constants";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { Item, useDeleteFolders } from "./ArchiveWorktree";
import { plural } from "@/lib/utils";
import { busyMessage } from "./removal-copy";

/** The switch's line, on: what is deleted, its `live` worktrees' folders and its `hidden` (archived) ones'. */
function deletesLine(live: number, hidden: number): string {
  const total = live + hidden;
  const kind = live === 0 ? "archived worktree folder" : "worktree folder";
  const what = total === 1 ? kind : `${total} ${kind}s`;
  const too = live > 0 && hidden > 0 ? (hidden === 1 ? ", the archived one too," : ", archived ones too,") : "";
  return `Deletes its ${what}${too} from this Mac.`;
}

/** The switch's line, off: its live worktrees are hidden, archived ones stay so; every file is kept. */
function keepsLine(live: number, hidden: number): string {
  if (live === 0) return `Its archived ${hidden === 1 ? "worktree stays" : "worktrees stay"} hidden, with every file kept.`;
  return `Hides its ${live === 1 ? "worktree" : "worktrees"}, with every file kept, so you can restore ${live === 1 ? "it" : "them"}.`;
}

/**
 * Removing a repository from Zwiim, asked as a worktree's archive is: a plain request first, then the Host's
 * `workspace_busy` (stop the work, never forced past) or `workspace_dirty` (confirm the loss, then force). On a Host
 * that can, a switch says whether its worktrees' folders go, hidden ones too, or stay hidden. The repository's own
 * folder is never touched, and adding it again brings the repository back with its sessions. Focus starts on Cancel.
 */
export function RemoveRepository({
  workspace,
  live,
  hidden,
  onClose,
}: {
  workspace: WorkspaceInfo;
  /** Its worktrees not archived. */
  live: number;
  /** Its archived worktrees whose folders were kept (hidden). */
  hidden: number;
  onClose(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const able = useHost((s) => (s.connection.compat?.hostRevision ?? 0) >= REMOVE_FOLDERS_REVISION);
  // Asked only where there is a folder to delete or keep.
  const asked = able && live + hidden > 0;
  const folderSwitch = useDeleteFolders(asked);
  const deleteFolders = folderSwitch.on;
  const [changes, setChanges] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = workspace.alias ?? workspace.name;
  const dirty = changes !== null && changes > 0;

  async function remove() {
    setPending(true);
    setError(null);
    setBusy(null);
    try {
      await controller.removeWorkspace(workspace.workspace_id, {
        ...(dirty ? { force: true } : {}),
        // Always said to a Host that takes it: unasked, the folders are kept, never deleted.
        ...(able ? { keep_checkout: !(asked && deleteFolders) } : {}),
      });
      onClose();
    } catch (e) {
      const isBusy = busyDetails(e);
      const isDirty = dirtyDetails(e);
      if (isBusy) setBusy(busyMessage(isBusy, "remove"));
      else if (isDirty) setChanges(isDirty.changes);
      else setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog className="max-w-md" role="alertdialog" dismissible={!pending} onClose={onClose}>
      <DialogHeader
        title={`Remove ${name}?`}
        description={`${workspace.display_path ?? "Its folder"} stays as it is. Its sessions stay readable; add the folder again to bring them back.`}
      />
      <div className="flex flex-col gap-2 p-4 text-ui" aria-live="polite">
        {dirty && (
          <Item tone="bad" icon={<AlertTriangle />}>
            <b className="font-medium">
              {plural(changes ?? 0, "uncommitted change", "uncommitted changes")} in its worktrees will be lost.
            </b>
          </Item>
        )}
        {!able && live > 0 && (
          <p className="text-muted-foreground text-xs">
            Its {live === 1 ? "worktree is" : `${live} worktrees are`} archived.
          </p>
        )}
        {asked && (
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div>{DELETE_FOLDERS}</div>
              <div className="text-muted-foreground text-xs">
                {deleteFolders ? deletesLine(live, hidden) : keepsLine(live, hidden)}
              </div>
            </div>
            <Switch
              checked={deleteFolders}
              onChange={(on) => {
                setChanges(null);
                folderSwitch.choose(on);
              }}
              label={DELETE_FOLDERS}
              disabled={pending}
            />
          </div>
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
        <Button size="sm" variant="destructive" disabled={pending || !folderSwitch.ready || !online} onClick={() => void remove()}>
          {pending && <Loader2 className="animate-spin" />}
          {busy ? "Try again" : dirty ? `Discard ${plural(changes ?? 0, "change", "changes")} and remove` : "Remove"}
        </Button>
      </div>
    </Dialog>
  );
}
