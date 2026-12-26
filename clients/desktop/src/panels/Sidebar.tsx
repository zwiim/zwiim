import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderGit2,
  FolderMinus,
  FolderOpen,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  GripVertical,
  History,
  ListPlus,
  Pencil,
  Plus,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import {
  busyDetails,
  conflictView,
  dirtyDetails,
  fullName,
  groupOf,
  hasCapability,
  isActive,
  largeFolderDetails,
  largeFolderText,
  openTarget,
  progressLabel,
  sameRepo,
  selectSidebarTree,
  type CloneJob,
  type LargeFolderDetails,
  type LayoutRef,
  type SidebarEntry,
  type WorkspaceGroup,
  type WorkspaceBusyDetails,
  type WorkspaceInfo,
  type WorkspaceInspection,
  type WorkspaceNode,
  type ScriptRun,
  type WorktreeRemoved,
} from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { RESTORE_LABEL } from "@/constants";
import { clipBox } from "@/components/ui/popover";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import {
  endZone,
  groupZone,
  lineAt,
  repositoryZone,
  useLayoutMoves,
  worktreeZone,
  type LayoutMoves,
  type SidebarNote,
} from "@/lib/layout-moves";
import { rememberSidebarFolds, sidebarFolds, type SidebarFolds } from "@/lib/prefs";
import { usePresence } from "@/lib/presence";
import { useShortcut } from "@/lib/shortcuts";
import { WorkingMark } from "@/components/WorkingMark";
import { cn } from "@/lib/utils";
import { useOpenSettings } from "@/settings/open";
import { focusMenu, moveMenuFocus } from "./ControlCenter";
import { GithubCloneDialog, GithubMark, ProgressBar, cloneErrorLine } from "./GithubCloneDialog";
import { GithubSignIn, useGithubSignInOffered } from "./Github";
import { ArchiveWorktree, DeleteHiddenWorktree, useRestoreWorktree } from "./ArchiveWorktree";
import { NewWorktree } from "./NewWorktree";
import { worktreeStatus, type WorktreeState } from "./worktree-status";
import { PublishDialog, type PublishSubject } from "./PublishDialog";

export interface SidebarProps {
  workspaceId: string | null;
  onSelectWorkspace(id: string): void;
  /** A new worktree started its first session. */
  onSessionStarted(workspaceId: string, sessionId: string): void;
  /** A worktree's +: a new session there. Absent, the rows have none. */
  onNewSession?(workspaceId: string): void;
  pickFolder(): Promise<string | null>;
  /** Whether the Host is another computer (the publish dialog's "the host") or this one ("this Mac"). */
  remote: boolean;
  /** A read-only root session's Continue to a new worktree; each `nonce` is taken once, then `onContinued`. */
  continueRequest?: ContinueRequest | null;
  /** The main area's Add repository (or first run's card): each new `n` runs its flow once. */
  addRequest?: AddRequest;
  onContinued?(): void;
}

/** Add a project as the sidebar's + does: pick a folder, clone from GitHub, or a folder already known. */
export type AddKind = { kind: "pick" } | { kind: "clone" } | { kind: "path"; path: string };
export type AddRequest = AddKind & { n: number };

/** One Continue click: the root to continue, and a number no earlier click used. */
export interface ContinueRequest {
  root: string;
  nonce: number;
}

/** A worktree's label: its branch, or its folder name once the checkout is gone. */
export function worktreeLabel(w: WorkspaceInfo): string {
  return w.branch ?? w.name;
}

/** "base main@3f9e1a2" */
export function baseLabel(w: WorkspaceInfo): string | null {
  if (!w.base_commit) return null;
  return `base ${w.base_branch ?? "detached"}@${w.base_commit.slice(0, 7)}`;
}

/** Row actions stay out of the way until the row is hovered or focused. */
export const HOVER_ACTION =
  "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100";

/**
 * A tree row's action button: no width until the row is hovered or holds keyboard focus, so the name keeps the
 * row's room. It stays in the tab order, and taking focus shows it. Its border goes too, or 2px would stay.
 */
const ROW_ACTION =
  "max-w-0 overflow-hidden border-0 opacity-0 transition-opacity group-hover:max-w-none group-hover:overflow-visible group-hover:border group-hover:opacity-100 group-has-focus-visible:max-w-none group-has-focus-visible:overflow-visible group-has-focus-visible:border group-has-focus-visible:opacity-100";
/** A row action shown whatever the pointer does (the selected worktree's +, an open menu's ⋯). */
const ROW_ACTION_SHOWN = "max-w-none overflow-visible border opacity-100";
/** A row's trailing detail (a branch, a session count) gives way to the actions while they show; screen readers keep it. */
const GIVES_WAY = "group-hover:sr-only group-has-focus-visible:sr-only";

/**
 * Before a chosen item runs, focus goes back to the menu's button: a dialog the item opens returns focus there
 * on close, where the item itself, gone with the menu, would leave it nowhere.
 */
export function backToTrigger(e: React.MouseEvent, root: HTMLElement | null) {
  if ((e.target as Element).closest('[role="menuitem"]'))
    root?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus({ preventScroll: true });
}

/** The `+` menu's items, as the account menu's. */
const MENU_ITEM =
  "hover:bg-muted focus-visible:bg-muted flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-ui transition-colors disabled:opacity-50";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 agents running, 1 terminal open — stop them to archive." */
export function busyMessage(d: WorkspaceBusyDetails, verb = "archive"): string {
  const parts = [
    d.live_sessions > 0 && `${plural(d.live_sessions, "agent", "agents")} running`,
    d.terminals > 0 && `${plural(d.terminals, "terminal", "terminals")} open`,
  ].filter(Boolean);
  const one = d.live_sessions + d.terminals === 1;
  return `${parts.join(", ") || "Work is still running"} — stop ${one ? "it" : "them"} to ${verb}.`;
}

/**
 * The workspaces a click on their row selects, top to bottom as the sidebar
 * shows them: folded groups and repositories hide theirs, archived worktrees
 * are history. On a current Host a root's click opens a worktree instead, so
 * it is not one of them.
 */
export function visibleWorkspaceOrder(
  entries: readonly SidebarEntry[],
  folds: SidebarFolds,
  publishable: boolean,
): string[] {
  if (folds.workspaces) return [];
  const order: string[] = [];
  const add = (node: WorkspaceNode) => {
    const w = node.workspace;
    if (w.removed) return;
    if (w.parent_workspace_id !== null || !publishable) order.push(w.workspace_id);
    if (!folds.repositories.includes(w.workspace_id)) node.worktrees.forEach(add);
  };
  for (const entry of entries) {
    if (entry.kind === "repo") add(entry.node);
    else if (!folds.groups.includes(entry.group.group_id)) entry.repos.forEach(add);
  }
  return order;
}

export function Sidebar(props: SidebarProps) {
  const controller = useController();
  const online = useOnline();
  const entries = useHost(selectSidebarTree);
  const loaded = useHost((s) => s.workspaces !== null);
  // A Host from before publishing adds a picked folder as it is, as it always did.
  const publishable = useHost((s) => hasCapability(s.connection.compat, "workspace.publish"));
  const [error, setError] = useState<string | null>(null);
  // What became of a removed worktree's branch, or a move, until dismissed.
  const [note, setNote] = useState<SidebarNote | null>(null);
  const [adding, setAdding] = useState(false);
  // A folder the Host refused as too large: a picked path, or a root added without GitHub.
  const [large, setLarge] = useState<{ subject: PublishSubject; details: LargeFolderDetails } | null>(null);
  // A picked folder or clicked root without an origin, asking before it becomes a GitHub repository.
  const [publishing, setPublishing] = useState<{ subject: PublishSubject; inspection: WorkspaceInspection } | null>(
    null,
  );
  // The root whose click is reading it or preparing its worktree.
  const [opening, setOpening] = useState<string | null>(null);
  // A worktree the New worktree dialog just made: its row flashes in once.
  const [fresh, setFresh] = useState<string | null>(null);
  useEffect(() => {
    if (fresh === null) return;
    const t = window.setTimeout(() => setFresh(null), FRESH_MS);
    return () => window.clearTimeout(t);
  }, [fresh]);
  // One inspect or dialog at a time, from + or a root's click.
  const busy = adding || opening !== null || publishing !== null;
  const [folds, setFolds] = useState(sidebarFolds);

  // A Host from before cloning has only folders to add: `+` picks one at once.
  const cloneable = useHost((s) => hasCapability(s.connection.compat, "workspace.clone"));
  // A Host from before groups keeps its flat list and has no group to add.
  const groupable = useHost((s) => hasCapability(s.connection.compat, "workspace.layout"));
  // The new group's name, in a draft row at the end of the list; `for` moves there once made.
  const [drafting, setDrafting] = useState<{ for?: { source: LayoutRef; label: string } } | null>(null);
  const moves = useLayoutMoves({ entries, groupable, onNote: setNote, onUnfold: (id) => foldGroup(id, false) });
  const clones = useHost((s) => s.clones);
  const [menu, setMenu] = useState(false);
  const menuRoot = useRef<HTMLDivElement>(null);
  const menuList = useRef<HTMLDivElement>(null);
  const menuPresence = usePresence(menu);
  // Its width, as far as the sidebar's left edge: in a narrow sidebar the sidebar would cut off its icons.
  const [menuRoom, setMenuRoom] = useState<number>();
  useLayoutEffect(() => {
    const node = menuRoot.current;
    if (menu && node) setMenuRoom(node.getBoundingClientRect().right - clipBox(node).left - 4);
  }, [menu]);
  // Not part of `busy`: a clone's `{ workspace_id }` opens its root while the dialog is still open.
  const [github, setGithub] = useState(false);
  // Failed clones this window put away; the Host expires them on its own.
  const [dismissed, setDismissed] = useState<string[]>([]);
  // Clones this window started: only their `done` moves the selection.
  const [started, setStarted] = useState<string[]>([]);
  const jobs = useMemo(
    () => Object.values(clones).filter((j) => j.state !== "cancelled" && !dismissed.includes(j.clone_id)),
    [clones, dismissed],
  );
  // In flight or failed: a row in the workspace list, so closing the dialog loses nothing (spec §6).
  const pending = jobs.filter((j) => isActive(j) || j.state === "failed");

  useEffect(() => {
    if (!menu) return;
    focusMenu(menuList.current);
    const onDown = (e: PointerEvent) => {
      if (!menuRoot.current?.contains(e.target as Node)) setMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenu(false);
      menuRoot.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  // Offline or busy, the menu's items could not run.
  useEffect(() => {
    if (!online || busy) setMenu(false);
  }, [online, busy]);

  // A selection made inside a folded group opens it, also when the feed lists the selection later;
  // folding one around the selection stays folded.
  const held = entries.find((e) => e.kind === "group" && holdsWorkspace(e.repos, props.workspaceId));
  const heldGroup = held?.kind === "group" ? held.group.group_id : null;
  useEffect(() => {
    if (heldGroup) foldGroup(heldGroup, false);
  }, [props.workspaceId, heldGroup]);

  // A clone this window started has ended: done selects its worktree and closes the dialog.
  useEffect(() => {
    const ended = started.map((id) => clones[id]).filter((j): j is CloneJob => j !== undefined && !isActive(j));
    if (ended.length === 0) return;
    setStarted((s) => s.filter((id) => !ended.some((j) => j.clone_id === id)));
    const done = ended.filter((j) => j.state === "done" && (j.worktree_id ?? j.workspace_id) !== null);
    const last = done[done.length - 1];
    if (!last) return;
    fold({
      ...folds,
      workspaces: false,
      repositories: folds.repositories.filter((r) => !done.some((j) => j.workspace_id === r)),
    });
    props.onSelectWorkspace((last.worktree_id ?? last.workspace_id)!);
    setGithub(false);
  }, [clones, started]);

  /** ⌘⌥↓ / ⌘⌥↑: the next or previous workspace in the list as shown, wrapping. */
  function step(by: 1 | -1) {
    const order = visibleWorkspaceOrder(moves.entries, folds, publishable);
    if (order.length === 0) return;
    const at = props.workspaceId === null ? -1 : order.indexOf(props.workspaceId);
    const next = at === -1 ? (by === 1 ? 0 : order.length - 1) : (at + by + order.length) % order.length;
    if (order[next] !== props.workspaceId) props.onSelectWorkspace(order[next]!);
  }
  useShortcut("next-worktree", () => step(1));
  useShortcut("prev-worktree", () => step(-1));

  function fold(next: SidebarFolds) {
    setFolds(next);
    rememberSidebarFolds(next);
  }

  function foldRepository(id: string, folded: boolean) {
    if (folds.repositories.includes(id) === folded) return;
    const repositories = folds.repositories.filter((r) => r !== id);
    fold({ ...folds, repositories: folded ? [...repositories, id] : repositories });
  }

  function foldGroup(id: string, folded: boolean) {
    if (folds.groups.includes(id) === folded) return;
    const groups = folds.groups.filter((g) => g !== id);
    fold({ ...folds, groups: folded ? [...groups, id] : groups });
  }

  async function addWorkspace() {
    setError(null);
    setLarge(null);
    // Busy from the picker on, so a root's click can't inspect alongside this add.
    setAdding(true);
    try {
      const path = await props.pickFolder();
      if (!path) return;
      if (publishable) await addPicked(path);
      else await add(path, false);
    } finally {
      setAdding(false);
    }
  }

  /**
   * The folder as `workspace.inspect` reads it: one with an origin is added
   * at once; any other opens the publish dialog only when GitHub can be used,
   * and only its click adds (D11). Without GitHub it is added locally (D4).
   */
  async function addPicked(path: string) {
    try {
      const inspection = await controller.inspectWorkspace(path);
      if (inspection.git === "origin") await openFirstWorktree((await controller.addWorkspace(path)).workspace_id);
      else if (inspection.github?.available === false) await addLocal({ kind: "path", path }, false);
      else setPublishing({ subject: { kind: "path", path }, inspection });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  /**
   * A repository just added opens in a new worktree, selected with its
   * composer, never the root. If the worktree fails the repository stays
   * added and the error shows. Never throws: the dialog's `onAdded` lands here.
   */
  async function openFirstWorktree(rootId: string) {
    try {
      // The new repository shows even if the list or the repository was folded away.
      fold({ ...folds, workspaces: false, repositories: folds.repositories.filter((r) => r !== rootId) });
      const worktree = await controller.createWorktree(rootId);
      props.onSelectWorkspace(worktree.workspace_id);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  /**
   * A root's click (§5.3): its `openTarget` worktree; without one, the root
   * as `workspace.inspect` reads it — a plain or unborn repository opens the
   * publish dialog, anything else gets a new worktree. Never selects the root,
   * except on a Host from before publishing, as it always did.
   */
  async function openRoot(rootId: string) {
    if (!publishable) return props.onSelectWorkspace(rootId);
    const target = openTarget(controller.store.getState(), rootId);
    if (target) return props.onSelectWorkspace(target.workspace_id);
    await newWorktree(rootId);
  }

  /**
   * A new worktree for `rootId` as its click makes one, even beside others: a
   * plain or unborn repository opens the publish dialog first, only when
   * GitHub can be used; without GitHub it is added locally first (D4).
   */
  async function newWorktree(rootId: string) {
    // Offline, an inspect could not be told apart from a lost one; a click that only selects still works.
    if (busy || !online) return;
    setError(null);
    setLarge(null);
    setOpening(rootId);
    try {
      const inspection = await controller.inspectRoot(rootId);
      if (inspection.git === "none" || (inspection.git === "no_origin" && inspection.first_commit)) {
        const subject: PublishSubject = { kind: "root", workspace_id: rootId };
        if (inspection.github?.available === false) await addLocal(subject, false);
        else setPublishing({ subject, inspection });
      } else await openFirstWorktree(rootId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setOpening(null);
    }
  }

  /**
   * Start cloning `owner/name` (spec §6). A clone this window starts is
   * selected once done; a repository already added opens as its click does.
   * Once the Host accepts, an earlier failure of the same repository is put
   * away. Rejects with the Host's refusal, shown by the row that asked.
   */
  async function startClone(owner: string, name: string) {
    const repo = { owner, name };
    const failed = jobs.filter((j) => j.state === "failed" && sameRepo(j, repo)).map((j) => j.clone_id);
    const start = await controller.cloneWorkspace(owner, name);
    if (failed.length > 0) setDismissed((d) => [...d, ...failed]);
    if ("clone_id" in start) {
      // The new row shows even if the list was folded away.
      if (folds.workspaces) fold({ ...folds, workspaces: false });
      setStarted((s) => [...s, start.clone_id]);
      return;
    }
    setGithub(false);
    await openRoot(start.workspace_id);
  }

  // A root session's Continue (§5.3, D8): a new worktree, never its open target.
  // Each click runs once, though StrictMode runs the effect twice, as on a sidebar mounting with a request.
  const request = props.continueRequest ?? null;
  const taken = useRef(0);
  useEffect(() => {
    if (!request || request.nonce === taken.current) return;
    taken.current = request.nonce;
    props.onContinued?.();
    const root = controller.store.getState().workspaces?.find((w) => w.workspace_id === request.root);
    if (root) void newWorktree(root.workspace_id);
  }, [request?.nonce]);

  // The main area's Add repository, as the + does; each click runs once, as with Continue.
  const addTaken = useRef(props.addRequest?.n ?? 0);
  useEffect(() => {
    const request = props.addRequest;
    if (!request || request.n === addTaken.current) return;
    addTaken.current = request.n;
    if (request.kind === "pick") void addWorkspace();
    else if (request.kind === "path") void addPath(request.path);
    else {
      setError(null);
      setGithub(true);
    }
  }, [props.addRequest]);

  /** A folder already known (a recent project): added as a picked one is. */
  async function addPath(path: string) {
    setError(null);
    setLarge(null);
    setAdding(true);
    try {
      if (publishable) await addPicked(path);
      else await add(path, false);
    } finally {
      setAdding(false);
    }
  }

  /**
   * Adds the folder as a local Git repository, with no GitHub repository
   * (its first commit included), then opens its first worktree: roots are
   * read-only (D7). A folder past the size limit shows the large card.
   */
  async function addLocal(subject: PublishSubject, allowLarge: boolean) {
    if (subject.kind === "path") setAdding(true);
    else setOpening(subject.workspace_id);
    try {
      const ws =
        subject.kind === "path"
          ? await controller.addWorkspace(subject.path, { allowLarge })
          : await controller.addRoot(subject.workspace_id, { allowLarge });
      setLarge(null);
      await openFirstWorktree(ws.workspace_id);
    } catch (e) {
      const details = largeFolderDetails(e);
      if (details) setLarge({ subject, details });
      else {
        setLarge(null);
        setError(errorMessage(e));
      }
    } finally {
      if (subject.kind === "path") setAdding(false);
      else setOpening(null);
    }
  }

  async function add(path: string, allowLarge: boolean) {
    setAdding(true);
    try {
      const ws = await controller.addWorkspace(path, { allowLarge });
      setLarge(null);
      // The new workspace shows even if the list was folded away.
      if (folds.workspaces) fold({ ...folds, workspaces: false });
      props.onSelectWorkspace(ws.workspace_id);
    } catch (e) {
      const details = largeFolderDetails(e);
      if (details) setLarge({ subject: { kind: "path", path }, details });
      else {
        setLarge(null);
        setError(errorMessage(e));
      }
    } finally {
      setAdding(false);
    }
  }

  const rowProps = {
    ...props,
    publishable,
    folded: folds.repositories,
    onFold: foldRepository,
    onError: setError,
    onNote: (text: string | null) => setNote(text === null ? null : { text }),
    moves,
    onMoveToNewGroup: (source: LayoutRef, label: string) => {
      setError(null);
      setDrafting({ for: { source, label } });
    },
    opening,
    onOpenRoot: openRoot,
    onNewWorktree: (id: string) => void newWorktree(id),
    fresh,
    onFresh: setFresh,
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div className="flex items-center pr-1">
        <button
          className="text-faint hover:text-foreground text-2xs flex h-6 items-center gap-1 rounded-sm px-2 font-semibold tracking-wide uppercase transition-colors"
          aria-expanded={!folds.workspaces}
          onClick={() => fold({ ...folds, workspaces: !folds.workspaces })}
        >
          Workspaces
          <ChevronDown className={cn("size-3 transition-transform", folds.workspaces && "-rotate-90")} />
        </button>
        <div className="relative ml-auto" ref={menuRoot}>
          <Button
            className="text-muted-foreground"
            size="icon-sm"
            variant="ghost"
            title={cloneable ? "Add" : "Add workspace"}
            aria-haspopup={cloneable ? "menu" : undefined}
            aria-expanded={cloneable ? menu : undefined}
            onClick={() => (cloneable ? setMenu((m) => !m) : void addWorkspace())}
            disabled={busy || !online}
          >
            <Plus />
          </Button>
          {menuPresence.mounted && (
            <div
              ref={menuList}
              className="bg-card text-card-foreground ring-border presence-menu shadow-pop absolute top-full right-0 z-40 mt-1 w-52 rounded-xl p-1.5 ring-1 outline-none"
              style={{ "--origin": "top right", maxWidth: menuRoom } as CSSProperties}
              role="menu"
              tabIndex={-1}
              aria-label="Add"
              data-state={menuPresence.state}
              onClickCapture={(e) => backToTrigger(e, menuRoot.current)}
              aria-hidden={!menu || undefined}
              inert={!menu}
              onKeyDown={moveMenuFocus}
            >
              <button
                className={MENU_ITEM}
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  void addWorkspace();
                }}
              >
                <FolderOpen className="text-muted-foreground size-4" />
                Open project
              </button>
              <button
                className={MENU_ITEM}
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  setError(null);
                  setGithub(true);
                }}
              >
                <GithubMark className="text-muted-foreground" />
                Open GitHub project
              </button>
              {groupable && (
                <button
                  className={MENU_ITEM}
                  role="menuitem"
                  onClick={() => {
                    setMenu(false);
                    setError(null);
                    // The draft row shows even if the list was folded away.
                    if (folds.workspaces) fold({ ...folds, workspaces: false });
                    setDrafting({});
                  }}
                >
                  <ListPlus className="text-muted-foreground size-4" />
                  New group
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {error && (
        <p className="text-destructive px-2 text-xs" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p
          className={cn("flex items-start gap-1 px-2 text-xs", note.alert ? "text-destructive" : "text-muted-foreground")}
          role={note.alert ? "alert" : "status"}
        >
          <span className="min-w-0 flex-1">{note.text}</span>
          {note.undo && (
            <button
              className="hover:text-foreground -my-1 shrink-0 py-1 font-medium disabled:opacity-50"
              disabled={!moves.canDrag}
              onClick={note.undo}
            >
              Undo
            </button>
          )}
          <button
            aria-label="Dismiss"
            className="hover:text-foreground -m-1 flex size-6 shrink-0 items-center justify-center"
            onClick={() => setNote(null)}
          >
            <X className="size-3" />
          </button>
        </p>
      )}
      {publishing && (
        <PublishDialog
          // A new folder never inherits an earlier dialog's state.
          key={publishing.subject.kind === "path" ? publishing.subject.path : publishing.subject.workspace_id}
          subject={publishing.subject}
          inspection={publishing.inspection}
          remote={props.remote}
          onClose={() => setPublishing(null)}
          // Shows "Preparing workspace…" until the worktree step ends, either way;
          // then closes this dialog only, never one opened since.
          onAdded={(root) => {
            const shown = publishing;
            void openFirstWorktree(root.workspace_id).finally(() => setPublishing((p) => (p === shown ? null : p)));
          }}
        />
      )}
      {github && (
        <GithubCloneDialog remote={props.remote} jobs={jobs} onClose={() => setGithub(false)} onClone={startClone} />
      )}
      {large && (
        <div
          className="bg-card animate-pop-in mx-1 flex flex-col gap-2 rounded-lg p-2.5 text-xs shadow-sm"
          role="alertdialog"
          aria-label="Large folder"
        >
          <p className="font-medium">Large folder</p>
          <p>
            Zwiim will commit <strong>{largeFolderText(large.details)}</strong> as "Initial Commit". Add it anyway?
          </p>
          <div className="flex justify-end gap-1.5">
            {/* The Host finishes an add it has started, so Cancel cannot stop it. */}
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setLarge(null)}>
              Cancel
            </Button>
            <Button
              size="xs"
              variant="brand"
              disabled={busy || !online}
              onClick={() => {
                const { subject } = large;
                if (publishable) void addLocal(subject, true);
                else if (subject.kind === "path") void add(subject.path, true);
              }}
            >
              Add anyway
            </Button>
          </div>
        </div>
      )}
      {!folds.workspaces && (
        <div
          className="animate-fade-in -mx-2 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2"
          data-testid="workspace-tree"
          onDragOver={moves.clearOver}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) moves.clearOver();
          }}
        >
          {!loaded && <p className="text-muted-foreground px-2 text-xs">Loading…</p>}
          {pending.map((job) => (
            <CloneRow
              key={job.clone_id}
              job={job}
              remote={props.remote}
              onRetry={() => startClone(job.owner, job.name)}
              onDismiss={() => setDismissed((d) => [...d, job.clone_id])}
            />
          ))}
          {loaded && entries.length === 0 && pending.length === 0 && !drafting && (
            <p className="text-muted-foreground px-2 text-xs">No workspaces yet. Add a folder with +.</p>
          )}
          {moves.entries.map((entry) =>
            entry.kind === "group" ? (
              <GroupRow
                key={entry.group.group_id}
                entry={entry}
                workspaceId={props.workspaceId}
                folded={folds.groups.includes(entry.group.group_id)}
                onFold={foldGroup}
                onError={setError}
                onDeleted={() => setNote(null)}
                moves={moves}
              >
                {entry.repos.map((node) => (
                  <WorkspaceRow key={node.workspace.workspace_id} {...rowProps} node={node} grouped />
                ))}
              </GroupRow>
            ) : (
              <WorkspaceRow key={entry.node.workspace.workspace_id} {...rowProps} node={entry.node} />
            ),
          )}
          {drafting && (
            <GroupName
              label="New group name"
              initial=""
              onCommit={async (name) => {
                const moving = drafting.for;
                if (moving) await moves.moveToNewGroup(moving.source, moving.label, name);
                else await controller.createWorkspaceGroup(name);
              }}
              onError={setError}
              onClose={() => setDrafting(null)}
            />
          )}
          {moves.canMove && (
            <div aria-hidden className="relative min-h-6 shrink-0 flex-1" data-layout-end {...moves.dropProps(endZone)}>
              {moves.over?.at === "end" && <DropLine side="before" />}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Whether `id` is one of these repositories or a worktree of one. */
function holdsWorkspace(repos: WorkspaceNode[], id: string | null): boolean {
  return repos.some(
    (r) => r.workspace.workspace_id === id || r.worktrees.some((n) => n.workspace.workspace_id === id),
  );
}

/** Where a drag would land between rows. Rows sit in their container, so it starts at their level. */
function DropLine({ side }: { side: "before" | "after" }) {
  return (
    <div
      aria-hidden
      className={cn(
        "bg-ring pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded-full",
        side === "before" ? "-top-px" : "-bottom-px",
      )}
      data-drop={side}
    />
  );
}

/** The sign that a row drags, in the sidebar's left edge so it costs the row no width. */
function DragGrip() {
  return (
    <GripVertical
      aria-hidden
      className={cn(HOVER_ACTION, "text-muted-foreground absolute top-1/2 -left-1.5 size-3 -translate-y-1/2 cursor-grab")}
    />
  );
}

/** Move up and Move down, which stay in the row's container and disable at its ends. */
function MoveItems(props: { moves: LayoutMoves; source: LayoutRef; label: string; onPick(): void }) {
  const { moves, source, label } = props;
  const item = (by: -1 | 1, name: string, icon: ReactNode) => (
    <button
      className={MENU_ITEM}
      role="menuitem"
      disabled={!moves.canDrag || !moves.canStep(source, by)}
      onClick={() => {
        props.onPick();
        moves.step(source, label, by);
      }}
    >
      {icon}
      {name}
    </button>
  );
  return (
    <>
      {item(-1, "Move up", <ArrowUp className="text-muted-foreground size-4" />)}
      {item(1, "Move down", <ArrowDown className="text-muted-foreground size-4" />)}
    </>
  );
}

/**
 * A group's name being typed: Enter or leaving the field commits, Esc or an
 * empty or unchanged name closes. A refused name stays to be fixed.
 */
function GroupName(props: {
  label: string;
  initial: string;
  onCommit(name: string): Promise<unknown>;
  onError(message: string | null): void;
  onClose(): void;
}) {
  const online = useOnline();
  const input = useRef<HTMLInputElement>(null);
  // Esc unmounts the field, which must not read as leaving it.
  const settled = useRef(false);
  const [name, setName] = useState(props.initial);

  useEffect(() => {
    input.current?.select();
    input.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  useEffect(() => {
    if (!online) props.onClose();
  }, [online]);

  async function commit() {
    if (settled.current) return;
    settled.current = true;
    const trimmed = name.trim();
    if (!trimmed || trimmed === props.initial) return props.onClose();
    props.onError(null);
    try {
      await props.onCommit(trimmed);
      props.onClose();
    } catch (e) {
      settled.current = false;
      props.onError(errorMessage(e));
    }
  }

  return (
    <input
      ref={input}
      autoFocus
      className="bg-sidebar-accent focus-visible:ring-ring text-ui h-8 w-full min-w-0 rounded-md px-2 font-semibold outline-none focus-visible:ring-1"
      aria-label={props.label}
      maxLength={64}
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === "Enter") void commit();
        if (e.key !== "Escape") return;
        settled.current = true;
        props.onClose();
      }}
    />
  );
}

/**
 * A group and, unfolded, its members. The whole row folds it. Folded, it shows
 * its members' working agents and the selection, as a folded repository does.
 */
function GroupRow(props: {
  entry: Extract<SidebarEntry, { kind: "group" }>;
  workspaceId: string | null;
  folded: boolean;
  onFold(id: string, folded: boolean): void;
  onError(message: string | null): void;
  onDeleted(): void;
  moves: LayoutMoves;
  children: ReactNode;
}) {
  const { entry, folded, moves } = props;
  const { group, repos } = entry;
  const source: LayoutRef = { kind: "group", id: group.group_id };
  const firstMember = !folded && repos[0] ? repos[0].workspace.workspace_id : null;
  const line = lineAt(moves.over, source);
  const into = moves.over?.at === "into" && moves.over.group_id === group.group_id;
  const controller = useController();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);
  const holdsSelected = folded && holdsWorkspace(repos, props.workspaceId);
  const working = folded ? entry.working : 0;

  // Focus left with the name field, unless the click that closed it took it elsewhere.
  useEffect(() => {
    if (wasRenaming.current && !renaming && document.activeElement === document.body) row.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);

  async function remove() {
    props.onError(null);
    try {
      await controller.deleteWorkspaceGroup(group.group_id);
      props.onDeleted();
    } catch (e) {
      props.onError(errorMessage(e));
    }
  }

  return (
    <div
      className="relative"
      data-testid={`group-${group.group_id}`}
      {...moves.dropProps(groupZone(group.group_id, firstMember ? { kind: "workspace", id: firstMember } : null))}
    >
      {renaming ? (
        <GroupName
          label={`Rename ${group.name}`}
          initial={group.name}
          onCommit={(name) => controller.renameWorkspaceGroup(group.group_id, name)}
          onError={props.onError}
          onClose={() => setRenaming(false)}
        />
      ) : (
        <div
          className={cn(
            "group hover:bg-sidebar-accent relative flex min-h-8 items-center rounded-md pr-1 transition-colors",
            holdsSelected && "bg-sidebar-accent",
            into && "bg-sidebar-accent ring-ring ring-1",
            moves.canDrag && "cursor-grab",
          )}
          {...moves.dragProps(source, group.name)}
        >
          {moves.canDrag && <DragGrip />}
          <button
            ref={row}
            className="flex min-w-0 flex-1 items-center gap-1 self-stretch pr-1 text-left"
            data-row={group.group_id}
            title={`${group.name} · ${plural(repos.length, "workspace", "workspaces")}`}
            aria-expanded={!folded}
            onClick={() => props.onFold(group.group_id, !folded)}
          >
            <span className="text-muted-foreground flex w-6 shrink-0 items-center justify-center">
              {folded ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </span>
            <span className="text-muted-foreground text-ui min-w-0 truncate font-semibold">{group.name}</span>
            <span className="text-muted-foreground ml-auto flex shrink-0 items-center gap-1.5 text-2xs">
              {working > 0 && (
                <>
                  <WorkingMark />
                  <span className="sr-only">{working} working</span>
                </>
              )}
              <span aria-hidden>{repos.length}</span>
              <span className="sr-only">{plural(repos.length, "workspace", "workspaces")}</span>
            </span>
          </button>
          <RowMenu label={`${group.name} actions`} title="Group actions" open={menu} onOpen={setMenu}>
            <button
              className={MENU_ITEM}
              role="menuitem"
              onClick={() => {
                setMenu(false);
                setRenaming(true);
              }}
            >
              <Pencil className="text-muted-foreground size-4" />
              Rename
            </button>
            {moves.canMove && (
              <MoveItems moves={moves} source={source} label={group.name} onPick={() => setMenu(false)} />
            )}
            <div className="bg-border my-1 h-px" role="separator" />
            <button
              className={cn(MENU_ITEM, "text-destructive")}
              role="menuitem"
              onClick={() => {
                setMenu(false);
                if (repos.length > 0) setDeleting(true);
                else void remove();
              }}
            >
              <Trash2 className="size-4" />
              Delete group
            </button>
          </RowMenu>
        </div>
      )}
      {deleting && (
        <DeleteGroup
          group={group}
          members={repos.length}
          onDeleted={props.onDeleted}
          onClose={() => {
            setDeleting(false);
            row.current?.focus();
          }}
        />
      )}
      {!folded && (
        <div className="flex flex-col gap-px pl-3">
          {props.children}
          {repos.length === 0 && (
            <p className="text-muted-foreground py-1 pl-6 text-xs">Drag here, or use Move to group</p>
          )}
        </div>
      )}
      {line && <DropLine side={line} />}
    </div>
  );
}

/** Deleting a group with members, asked in its row. Its members stay where they are, ungrouped. */
function DeleteGroup({
  group,
  members,
  onDeleted,
  onClose,
}: {
  group: WorkspaceGroup;
  members: number;
  onDeleted(): void;
  onClose(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function remove() {
    setPending(true);
    setError(null);
    try {
      await controller.deleteWorkspaceGroup(group.group_id);
      onDeleted();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="bg-card animate-pop-in my-1 ml-2 flex flex-col gap-2 rounded-lg p-2.5 text-xs shadow-sm"
      role="alertdialog"
      aria-label={`Delete ${group.name}`}
    >
      <p>
        Delete <span className="font-medium">{group.name}</span>?{" "}
        {members === 1 ? "Its repository moves" : `Its ${members} repositories move`} to the top level, in place.
        Nothing on disk changes.
      </p>
      {error && <p className="text-destructive">{error}</p>}
      <div className="flex justify-end gap-1.5">
        {/* Focus lands on the safe choice (DESIGN.md: never on the destructive one). */}
        <Button size="xs" variant="ghost" autoFocus onClick={onClose}>
          Cancel
        </Button>
        <Button size="xs" variant="destructive" disabled={pending || !online} onClick={() => void remove()}>
          Delete
        </Button>
      </div>
    </div>
  );
}

/**
 * A clone in the workspace list: muted `owner/name` with an uncolored
 * progress bar and a cancel `×`, or its failure with Retry and Dismiss.
 */
function CloneRow(props: { job: CloneJob; remote: boolean; onRetry(): Promise<void>; onDismiss(): void }) {
  const { job } = props;
  const controller = useController();
  const online = useOnline();
  const signInOffered = useGithubSignInOffered();
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const failed = job.state === "failed";
  const host = props.remote ? "the host" : "this Mac";

  async function cancel() {
    setError(null);
    try {
      await controller.cancelClone(job.clone_id);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function retry() {
    setError(null);
    setRetrying(true);
    try {
      await props.onRetry();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div className="flex flex-col gap-1 py-1 pr-1" data-testid={`clone-${job.clone_id}`}>
      <div className="flex items-center gap-2">
        {/* Under a repository's chevron, so the icon lines up with theirs. */}
        <span className="w-4 shrink-0" />
        <FolderGit2 className="text-muted-foreground size-3.5 shrink-0" />
        <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-ui">{fullName(job)}</span>
        {!failed && (
          <Button
            className="text-muted-foreground"
            size="icon-sm"
            variant="ghost"
            title="Cancel clone"
            disabled={job.state === "adding" || !online}
            onClick={() => void cancel()}
          >
            <X />
          </Button>
        )}
      </div>
      {!failed && (
        <div className="pr-2 pl-7">
          <ProgressBar percent={job.percent} fill="bg-muted-foreground/60" label={progressLabel(job)} />
        </div>
      )}
      {failed && (
        <div className="flex flex-col gap-1 pl-7">
          <p className="text-destructive text-xs">{cloneErrorLine(job, host, signInOffered)}</p>
          {job.error?.code === "gh_unauthenticated" && signInOffered && <GithubSignIn host={host} />}
          <div className="flex gap-1">
            <Button size="xs" variant="ghost" disabled={retrying || !online} onClick={() => void retry()}>
              Retry
            </Button>
            <Button size="xs" variant="ghost" onClick={props.onDismiss}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
      {error && <p className="text-destructive pl-7 text-xs">{error}</p>}
    </div>
  );
}

type RowProps = SidebarProps & {
  node: WorkspaceNode;
  /** Repositories whose worktrees are folded away. */
  folded: readonly string[];
  onFold(id: string, folded: boolean): void;
  onError(message: string | null): void;
  /** What became of a removed worktree's branch. */
  onNote(message: string | null): void;
  moves: LayoutMoves;
  /** "New group..." from a repository's menu. */
  onMoveToNewGroup(source: LayoutRef, label: string): void;
  /** A repository in a group, or a worktree of one. */
  grouped?: boolean;
  /** The root whose click is reading it or preparing its worktree. */
  opening: string | null;
  onOpenRoot(rootId: string): void;
  /** A new worktree from the root's current branch, as a click on a root without one makes. */
  onNewWorktree(rootId: string): void;
  /** A current Host: a root is selected only read-only, through its earlier-sessions row. */
  publishable: boolean;
  /** The worktree just made from the New worktree dialog, whose row flashes in. */
  fresh: string | null;
  onFresh(id: string): void;
};

/**
 * A worktree's dot by its most urgent session (DESIGN.md): brand with a halo is "needs you", so shape tells it
 * from failed as well as colour; working breathes, neutral. Idle shows none.
 */
const STATUS_DOT: Record<Exclude<WorktreeState, "idle">, string> = {
  needs_you: "bg-brand ring-brand-halo ring-2",
  failed: "bg-destructive",
  working: "bg-muted-foreground motion-safe:animate-breathe",
};

/** How long a new worktree's row keeps its flash (the animation's own length, and a little more). */
const FRESH_MS = 2000;

function WorkspaceRow(props: RowProps) {
  const online = useOnline();
  const { workspace: w, worktrees } = props.node;
  const isRoot = w.parent_workspace_id === null;
  // On a current Host a root's own sessions are read-only history under one row (§5.3, D8).
  const earlier = isRoot && props.publishable ? (props.node.sessions?.length ?? 0) : 0;
  const earlierSelected = earlier > 0 && props.workspaceId === w.workspace_id;
  const selected = props.workspaceId === w.workspace_id && !earlierSelected;
  const nested = worktrees.length > 0 || earlier > 0;
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [menu, setMenu] = useState(false);
  const kept = !isRoot && w.removed && w.checkout_kept === true;
  const restoring = useRestoreWorktree(w.workspace_id, props.onError);
  const folded = props.folded.includes(w.workspace_id);
  // Folded away, worktrees still show their working agents and selection on the repository.
  const hidden = folded ? worktrees : [];
  const working = props.node.working + hidden.reduce((n, c) => n + c.working, 0);
  const holdsSelected =
    hidden.some((n) => n.workspace.workspace_id === props.workspaceId) || (folded && earlierSelected);
  const base = baseLabel(w);
  const preparing = props.opening === w.workspace_id;
  const conflicts = useHost((s) => conflictView(s, w.workspace_id)?.line ?? null);
  // A worktree's dot: its most urgent session, and how many it has (primitives, so a token re-renders nothing).
  const sessions = props.node.sessions;
  const dot = useHost((s) => worktreeStatus(sessions, s.sessions).state);
  const dotLabel = useHost((s) => worktreeStatus(sessions, s.sessions).label);
  const sessionCount = sessions?.length ?? 0;
  const status = !isRoot && !w.removed && sessionCount > 0;
  const { moves } = props;
  const standalone = isRoot && w.kind === "worktree";
  const source: LayoutRef = { kind: isRoot ? "workspace" : "worktree", id: w.workspace_id, standalone };
  const label = isRoot ? (w.alias ?? w.name) : worktreeLabel(w);
  const movable = moves.canMove && !w.removed;
  const line = lineAt(moves.over, source);
  // A repository being dragged takes its worktrees with it, so they look picked up together: one block in
  // the selected row's fill where it was, and one solid card under the pointer (`liftCard`). A state change, not motion.
  const block = useRef<HTMLDivElement>(null);
  const lifted = isRoot && moves.lifted?.kind === "workspace" && moves.lifted.id === w.workspace_id;

  return (
    <div
      ref={block}
      className={cn("relative rounded-md transition-colors", lifted && "bg-sidebar-accent")}
      data-lifted={lifted || undefined}
      data-testid={`workspace-${w.workspace_id}`}
      {...(!w.removed &&
        moves.dropProps(isRoot ? repositoryZone(source, props.grouped ?? false) : worktreeZone(source)))}
    >
      <div
        className={cn(
          "group hover:bg-sidebar-accent relative flex min-h-8 items-center rounded-md pr-1 transition-colors",
          (selected || holdsSelected) && "bg-sidebar-accent",
          // A new worktree flashes in: a glow that settles, or only a fade with reduced motion.
          props.fresh === w.workspace_id && "motion-safe:animate-line-flash motion-reduce:animate-fade-in",
          movable && moves.canDrag && "cursor-grab",
        )}
        {...(!w.removed &&
          moves.dragProps(source, label, isRoot ? (e) => block.current && liftCard(block.current, e) : undefined))}
      >
        {movable && moves.canDrag && <DragGrip />}
        {isRoot &&
          (nested ? (
            <button
              className="text-muted-foreground hover:text-foreground flex w-6 shrink-0 items-center justify-center self-stretch rounded-sm transition-colors"
              title={folded ? "Show worktrees" : "Hide worktrees"}
              aria-expanded={!folded}
              onClick={() => props.onFold(w.workspace_id, !folded)}
            >
              {folded ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </button>
          ) : (
            <span className="w-6 shrink-0" />
          ))}
        <button
          className={cn(
            "text-ui flex min-w-0 flex-1 items-center gap-2 self-stretch pr-1 text-left",
            !isRoot && CHILD_INDENT,
          )}
          aria-current={selected || undefined}
          data-row={w.workspace_id}
          // The whole name, and what the trailing detail says while the actions cover it.
          title={[label, isRoot && w.branch, base, status && dotLabel].filter(Boolean).join(" · ")}
          onClick={() => (isRoot ? props.onOpenRoot(w.workspace_id) : props.onSelectWorkspace(w.workspace_id))}
        >
          {/* Every row has one 14px icon, so names line up at every level and never move when an agent starts. */}
          {!isRoot && <ChildStep />}
          {working > 0 ? (
            // A row with an agent at work trades its icon for the working mark.
            <WorkingMark />
          ) : isRoot && !w.is_git_repo ? (
            <Folder className="text-muted-foreground size-3.5 shrink-0" aria-label="Folder, not a Git repository" />
          ) : isRoot ? (
            <FolderGit2 className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
          ) : (
            <GitBranch className="text-muted-foreground size-3.5 shrink-0" />
          )}
          <span
            className={cn(
              "truncate",
              // The name keeps its room; the branch beside it gives way first.
              isRoot && w.branch ? "max-w-[70%] shrink-0" : "min-w-0",
              (isRoot || selected) && "font-medium",
              w.removed && "text-muted-foreground line-through",
            )}
          >
            {label}
          </span>
          <span className="ml-auto flex min-w-0 items-center gap-1.5 text-2xs font-normal">
            {preparing ? (
              <span className="text-muted-foreground min-w-0 truncate">Preparing workspace…</span>
            ) : (
              isRoot &&
              w.branch && (
                <span className={cn("text-muted-foreground min-w-0 truncate font-mono", GIVES_WAY, menu && "sr-only")}>
                  {w.branch}
                </span>
              )
            )}
            {conflicts && (
              <GitMerge className="text-brand size-3 shrink-0" role="img" aria-label={conflicts}>
                <title>{conflicts}</title>
              </GitMerge>
            )}
            {isRoot && working > 0 && <span className="sr-only">{working} working</span>}
          </span>
          {/* The name takes the row: the count is only in the tooltip and, being in the row's button, its name
              ("pune 2 sessions, 1 needs you"); a dot shows only while a session is not idle. */}
          {status && (
            <span
              className={cn(
                "flex size-3.5 shrink-0 items-center justify-center",
                dot === "idle" ? "sr-only" : GIVES_WAY,
                menu && "sr-only",
              )}
              role="img"
              aria-label={dotLabel}
            >
              {dot !== "idle" && <span aria-hidden className={cn("size-1.5 rounded-full", STATUS_DOT[dot])} />}
            </span>
          )}
        </button>
        {isRoot && w.is_git_repo && (
          <Button
            className={ROW_ACTION}
            size="icon-sm"
            variant="ghost"
            title="New worktree"
            onClick={() => {
              props.onError(null);
              setCreating(true);
            }}
            disabled={!online}
          >
            <GitBranchPlus />
          </Button>
        )}
        {isRoot && (
          <RepositoryMenu
            workspace={w}
            open={menu}
            onOpen={setMenu}
            onNewWorktree={() => {
              props.onError(null);
              props.onNewWorktree(w.workspace_id);
            }}
            onNewWorktreeFrom={() => {
              props.onError(null);
              setCreating(true);
            }}
            onRemove={() => setRemoving(true)}
            moves={moves}
            onMoveToNewGroup={() => props.onMoveToNewGroup(source, label)}
          />
        )}
        {!isRoot && movable && (
          <RowMenu label={`${label} actions`} title="Worktree actions" open={menu} onOpen={setMenu}>
            <MoveItems moves={moves} source={source} label={label} onPick={() => setMenu(false)} />
          </RowMenu>
        )}
        {kept && (
          <RowMenu label={`${label} actions`} title="Archived worktree actions" open={menu} onOpen={setMenu}>
            {restoring.offered && (
              <button
                className={MENU_ITEM}
                role="menuitem"
                disabled={restoring.pending}
                onClick={() => {
                  setMenu(false);
                  void restoring.restore();
                }}
              >
                <ArchiveRestore className="text-muted-foreground size-4" />
                {RESTORE_LABEL}
              </button>
            )}
            {restoring.offered && <div className="bg-border my-1 h-px" role="separator" />}
            <button
              className={cn(MENU_ITEM, "text-destructive")}
              role="menuitem"
              onClick={() => {
                setMenu(false);
                props.onError(null);
                setDeleting(true);
              }}
            >
              <Trash2 className="size-4" />
              Delete for good
            </button>
          </RowMenu>
        )}
        {props.onNewSession && !w.removed && (!isRoot || !props.publishable) && (
          <Button
            className={cn(ROW_ACTION, selected && ROW_ACTION_SHOWN)}
            size="icon-sm"
            variant="ghost"
            title={`New session in ${label}`}
            aria-label={`New session in ${label}`}
            onClick={() => props.onNewSession?.(w.workspace_id)}
          >
            <Plus />
          </Button>
        )}
        {!isRoot && !w.removed && (
          <Button
            className={ROW_ACTION}
            size="icon-sm"
            variant="ghost"
            title="Archive worktree"
            disabled={!online}
            onClick={() => setRemoving(true)}
          >
            <Archive />
          </Button>
        )}
      </div>
      {creating && (
        <NewWorktree
          rootId={w.workspace_id}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            props.onFold(w.workspace_id, false);
            props.onFresh(id);
            props.onSelectWorkspace(id);
          }}
          onStarted={props.onSessionStarted}
        />
      )}
      {removing && isRoot && (
        <RemoveWorkspace
          workspace={w}
          worktrees={worktrees.filter((n) => !n.workspace.removed).length}
          onClose={() => setRemoving(false)}
        />
      )}
      {removing && !isRoot && (
        <ArchiveWorktree
          workspace={w}
          onClose={() => setRemoving(false)}
          onRemoved={(r) => props.onNote(removalNote(r))}
        />
      )}
      {deleting && (
        <DeleteHiddenWorktree
          workspace={w}
          onClose={() => setDeleting(false)}
          onRemoved={(r) => props.onNote(removalNote(r))}
        />
      )}
      {nested && !folded && (
        <div className="animate-fade-in flex flex-col gap-px py-0.5">
          {worktrees
            .filter((n) => !n.workspace.removed)
            .map((n) => (
              <WorkspaceRow key={n.workspace.workspace_id} {...props} node={n} />
            ))}
          <RemovedWorktrees {...props} nodes={worktrees.filter((n) => n.workspace.removed)} />
          {earlier > 0 && (
            <button
              className={cn(FOLDED_ROW, earlierSelected && "bg-sidebar-accent text-foreground")}
              aria-current={earlierSelected || undefined}
              onClick={() => props.onSelectWorkspace(w.workspace_id)}
            >
              <ChildStep />
              <History className="size-3.5" />
              {plural(earlier, "earlier session", "earlier sessions")}
            </button>
          )}
        </div>
      )}
      {line && <DropLine side={line} />}
    </div>
  );
}

/**
 * A repository's child rows span the tree's width, so their highlight does, and step in inside: past the
 * repository's chevron (`pl-6`), then one icon and gap (`ChildStep`), so a child's icon starts where its
 * repository's name does.
 */
const CHILD_INDENT = "pl-6";
function ChildStep() {
  return <span aria-hidden className="size-3.5 shrink-0" />;
}

/**
 * The drag's image for a repository: a copy of it and its worktrees on one solid card. The browser snapshots
 * the image inside `dragstart`, before React draws the block's own fill, and that fill is translucent, so the
 * block itself would leave rows on nothing. The card is the sidebar's opaque surface under the selected row's
 * fill, raised (`shadow-pop`, a hairline ring), with room round it for the shadow. It sits behind the page for
 * the snapshot and goes on the next frame, or at the drag's end.
 */
export function liftCard(block: HTMLElement, e: DragEvent<HTMLElement>) {
  if (!e.dataTransfer.setDragImage) return;
  const at = block.getBoundingClientRect();
  const copy = block.cloneNode(true) as HTMLElement;
  // A copy, not the rows: nothing in it is found, focused, read or clicked.
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>("[data-testid], [id]")]) {
    el.removeAttribute("data-testid");
    el.removeAttribute("id");
  }
  // A copied entrance animation restarts from transparent, and the snapshot is
  // taken on its first frame: the worktree rows would come out blank.
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    el.style.animation = "none";
    el.style.transition = "none";
  }
  copy.className = "";
  const card = document.createElement("div");
  card.className =
    "bg-sidebar text-sidebar-foreground rounded-control shadow-pop border border-transparent bg-[linear-gradient(var(--sidebar-accent),var(--sidebar-accent))]";
  card.style.width = `${at.width}px`;
  card.append(copy);
  const frame = document.createElement("div");
  frame.className = "pointer-events-none fixed -z-10 p-3";
  frame.dataset.dragImage = "";
  frame.setAttribute("aria-hidden", "true");
  frame.inert = true;
  frame.style.top = `${at.top}px`;
  frame.style.left = `${at.left}px`;
  frame.append(card);
  document.body.append(frame);
  // The frame's padding: the pointer keeps its place on the card.
  const pad = 12;
  e.dataTransfer.setDragImage(frame, e.clientX - at.left + pad, e.clientY - at.top + pad);
  const drop = () => frame.remove();
  requestAnimationFrame(drop);
  e.currentTarget.addEventListener("dragend", drop, { once: true });
}

/** A muted row standing for history folded beneath a repository. */
const FOLDED_ROW = cn(
  "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent flex min-h-8 items-center gap-2 rounded-md pr-3 text-left text-xs transition-colors",
  CHILD_INDENT,
);

/** Archived worktrees keep their sessions' history, folded under one row. */
function RemovedWorktrees({ nodes, ...row }: RowProps & { nodes: WorkspaceNode[] }) {
  const holdsSelected = nodes.some((n) => n.workspace.workspace_id === row.workspaceId);
  const [open, setOpen] = useState(holdsSelected);
  useEffect(() => {
    if (holdsSelected) setOpen(true);
  }, [holdsSelected]);
  if (nodes.length === 0) return null;
  return (
    <>
      <button
        className={FOLDED_ROW}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChildStep />
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        {nodes.length} archived
      </button>
      {open && nodes.map((n) => <WorkspaceRow key={n.workspace.workspace_id} {...row} node={n} />)}
    </>
  );
}

type RemovePhase = { kind: "confirm" } | { kind: "dirty"; changes: number } | { kind: "busy"; message: string };

/** What to say of a worktree just archived: how its archive script failed, and its branch; null when nothing. */
export function removalNote(r: WorktreeRemoved): string | null {
  const notes = [archiveFailure(r.archive_script), branchOutcome(r)].filter((n): n is string => n !== null);
  return notes.length > 0 ? notes.join(" ") : null;
}

function archiveFailure(run: ScriptRun | null | undefined): string | null {
  if (!run || run.exit_code === 0) return null;
  if (run.timed_out) return "The archive script was stopped after 5 minutes.";
  if (run.exit_code !== null) return `The archive script failed with exit code ${run.exit_code}.`;
  return "The archive script did not finish.";
}

function branchOutcome(r: WorktreeRemoved): string | null {
  if (r.branch_deleted && r.branch) return `Deleted branch ${r.branch}.`;
  if (r.branch_kept_reason) return `Kept the branch: ${r.branch_kept_reason}.`;
  return null;
}

/** A row's `⋯`, drawn over the page so the scrolling list never clips it. */
function RowMenu(props: {
  label: string;
  title: string;
  open: boolean;
  onOpen(open: boolean): void;
  children: ReactNode;
}) {
  const { open, onOpen } = props;
  const online = useOnline();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const presence = usePresence(open);

  useEffect(() => {
    if (!open) return;
    focusMenu(list.current);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!root.current?.contains(t) && !list.current?.contains(t)) onOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      onOpen(false);
      root.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onOpen]);

  // Offline, none of its items could run.
  useEffect(() => {
    if (!online) onOpen(false);
  }, [online, onOpen]);

  // Low in the list, the menu opens upward.
  const up = anchor ? anchor.bottom > window.innerHeight * 0.6 : false;
  const style: CSSProperties | undefined = anchor
    ? {
        left: anchor.right,
        ...(up ? { bottom: window.innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 }),
        // `translate`, not `transform`: the exit's keyframes animate `transform` and would drop the shift.
        translate: "-100% 0",
        // The exit scales toward the ⋯ (DESIGN.md "Motion"): the keyframes read `--origin`.
        ...({ "--origin": up ? "bottom right" : "top right" } as CSSProperties),
      }
    : undefined;

  return (
    <div ref={root} className="flex">
      <Button
        className={open ? ROW_ACTION_SHOWN : ROW_ACTION}
        size="icon-sm"
        variant="ghost"
        title={props.title}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!online}
        onClick={() => {
          if (!open) setAnchor(root.current!.getBoundingClientRect());
          onOpen(!open);
        }}
      >
        <Ellipsis />
      </Button>
      {presence.mounted &&
        createPortal(
          <div
            ref={list}
            className="bg-card text-card-foreground ring-border presence-menu shadow-pop fixed z-50 w-52 rounded-xl p-1.5 ring-1 outline-none"
            style={style}
            role="menu"
            tabIndex={-1}
            aria-label={props.label}
            data-state={presence.state}
            aria-hidden={!open || undefined}
            inert={!open}
            onKeyDown={moveMenuFocus}
            onClickCapture={(e) => backToTrigger(e, root.current)}
          >
            {props.children}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** A repository's `⋯`: a new worktree from its current branch or from one picked, its settings, its place in the list, and Remove. */
function RepositoryMenu(props: {
  workspace: WorkspaceInfo;
  open: boolean;
  onOpen(open: boolean): void;
  onNewWorktree(): void;
  onNewWorktreeFrom(): void;
  onRemove(): void;
  moves: LayoutMoves;
  onMoveToNewGroup(): void;
}) {
  const { workspace: w, onOpen, moves } = props;
  const openSettings = useOpenSettings();
  const configurable = useHost((s) => hasCapability(s.connection.compat, "repository.settings"));
  const removable = useHost((s) => hasCapability(s.connection.compat, "workspace.remove"));

  function pick(run: () => void) {
    onOpen(false);
    run();
  }

  const name = w.alias ?? w.name;
  const configure = openSettings && configurable;
  if (!w.is_git_repo && !configure && !removable && !moves.canMove) return null;
  const standalone = w.kind === "worktree";
  const source: LayoutRef = { kind: "workspace", id: w.workspace_id, standalone };
  const home = moves.layout ? groupOf(moves.layout, source) : null;

  return (
    <RowMenu label={`${name} actions`} title="Repository actions" open={props.open} onOpen={onOpen}>
      {w.is_git_repo && (
        <>
          <button className={MENU_ITEM} role="menuitem" onClick={() => pick(props.onNewWorktree)}>
            <GitBranchPlus className="text-muted-foreground size-4" />
            New worktree
          </button>
          <button className={MENU_ITEM} role="menuitem" onClick={() => pick(props.onNewWorktreeFrom)}>
            <GitBranch className="text-muted-foreground size-4" />
            New worktree from…
          </button>
        </>
      )}
      {configure && (
        <button
          className={MENU_ITEM}
          role="menuitem"
          onClick={() => pick(() => openSettings({ tab: "repository", workspaceId: w.workspace_id }))}
        >
          <Settings2 className="text-muted-foreground size-4" />
          Configuration
        </button>
      )}
      {moves.canMove && (
        <>
          {(w.is_git_repo || configure) && <div className="bg-border my-1 h-px" role="separator" />}
          {!standalone && (
            <>
              <div role="group" aria-label="Move to group">
                <p className="text-muted-foreground text-2xs px-2.5 py-1 font-semibold tracking-wide uppercase">
                  Move to group
                </p>
                <div className="max-h-40 overflow-y-auto">
                  {moves.groups.map((g) => (
                    <button
                      key={g.group_id}
                      className={MENU_ITEM}
                      role="menuitem"
                      disabled={!moves.canDrag || g.group_id === home}
                      onClick={() =>
                        pick(() =>
                          void moves.move(
                            source,
                            name,
                            { at: "into", group_id: g.group_id },
                            { targetName: g.name, focus: true },
                          ),
                        )
                      }
                    >
                      <span aria-hidden className="size-4 shrink-0" />
                      <span className="min-w-0 truncate">{g.name}</span>
                    </button>
                  ))}
                </div>
                <button
                  className={MENU_ITEM}
                  role="menuitem"
                  disabled={!moves.canDrag || !home}
                  onClick={() =>
                    pick(() => {
                      if (home) void moves.move(source, name, { at: "after", ref: { kind: "group", id: home } }, { focus: true });
                    })
                  }
                >
                  <span aria-hidden className="size-4 shrink-0" />
                  <span>No group</span>
                </button>
                <button
                  className={MENU_ITEM}
                  role="menuitem"
                  disabled={!moves.canDrag}
                  onClick={() => pick(props.onMoveToNewGroup)}
                >
                  <ListPlus className="text-muted-foreground size-4" />
                  New group...
                </button>
              </div>
              <div className="bg-border my-1 h-px" role="separator" />
            </>
          )}
          <MoveItems moves={moves} source={source} label={name} onPick={() => onOpen(false)} />
        </>
      )}
      {removable && (
        <>
          <div className="bg-border my-1 h-px" role="separator" />
          <button className={cn(MENU_ITEM, "text-destructive")} role="menuitem" onClick={() => pick(props.onRemove)}>
            <FolderMinus className="size-4" />
            Remove
          </button>
        </>
      )}
    </RowMenu>
  );
}

/**
 * Removing a repository from Zwiim, asked as a worktree's archive is: a plain
 * request first, then the Host's `workspace_busy` (stop the work) or
 * `workspace_dirty` (confirm the loss, then force). Its worktrees are archived
 * and the row goes; the folder itself is never touched, and adding it again
 * brings the repository back with its sessions.
 */
function RemoveWorkspace({
  workspace,
  worktrees,
  onClose,
}: {
  workspace: WorkspaceInfo;
  /** Worktrees not yet archived. */
  worktrees: number;
  onClose(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const [phase, setPhase] = useState<RemovePhase>({ kind: "confirm" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = workspace.alias ?? workspace.name;
  const folder = workspace.display_path ? (
    <span className="font-mono">{workspace.display_path}</span>
  ) : (
    "its folder"
  );

  async function remove(force: boolean) {
    setPending(true);
    setError(null);
    try {
      await controller.removeWorkspace(workspace.workspace_id, { force });
      onClose();
    } catch (e) {
      const busy = busyDetails(e);
      const dirty = dirtyDetails(e);
      if (busy) setPhase({ kind: "busy", message: busyMessage(busy, "remove") });
      else if (dirty) setPhase({ kind: "dirty", changes: dirty.changes });
      else setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="bg-card animate-pop-in my-1 ml-2 flex flex-col gap-2 rounded-lg p-2.5 text-xs shadow-sm"
      role="alertdialog"
      aria-label={`Remove ${name}`}
    >
      {phase.kind === "confirm" && (
        <p>
          Remove <span className="font-medium">{name}</span>
          {worktrees > 0 && <> and archive its {worktrees === 1 ? "worktree" : `${worktrees} worktrees`}</>}? Files in {folder}{" "}
          are not changed. Add the folder again to bring it back.
        </p>
      )}
      {phase.kind === "dirty" && (
        <p>
          {plural(phase.changes, "uncommitted change", "uncommitted changes")} in its worktrees will be lost.
        </p>
      )}
      {phase.kind === "busy" && <p className="text-destructive">{phase.message}</p>}
      {error && <p className="text-destructive">{error}</p>}
      <div className="flex justify-end gap-1.5">
        {/* Focus lands on the safe choice (DESIGN.md: never on the destructive one). */}
        <Button size="xs" variant="ghost" autoFocus onClick={onClose}>
          Cancel
        </Button>
        {phase.kind === "dirty" ? (
          <Button size="xs" variant="destructive" disabled={pending || !online} onClick={() => remove(true)}>
            Discard and remove
          </Button>
        ) : (
          <Button size="xs" variant="destructive" disabled={pending || !online} onClick={() => remove(false)}>
            {phase.kind === "busy" ? "Try again" : "Remove"}
          </Button>
        )}
      </div>
    </div>
  );
}
