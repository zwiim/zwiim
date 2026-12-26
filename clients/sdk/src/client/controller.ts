// HostController: connects a HostClient to a HostStore. Every piece of
// state it writes comes from a host response or frame. Workspaces, sessions
// and terminals follow the host state feed: each (re)connect starts from its
// snapshot instead of trusting what the store had.

import type { BrowserStream, BrowserStreamHandlers } from "../browser/stream";
import { createHostStore, type HostStore } from "../state/store";
import type { TerminalOutput } from "../state/terminal";
import { backgroundMovedHistory, historyCovers, type SessionFrame, type SessionView } from "../state/session";
import type {
  AdapterStatus,
  AgentSummary,
  AgentUiEvent,
  AgentType,
  BrowserEngine,
  BrowserDownloads,
  BrowserClearScope,
  BrowserCleared,
  BrowserTab,
  BrowserPreviewId,
  BrowserTabOwner,
  BrowserLoginSites,
  BrowserStep,
  BrowserUiAnswer,
  BrowserViewport,
  CloneStart,
  ForkTarget,
  FollowUpOutcome,
  GithubAuth,
  GithubRepoPage,
  HostOwner,
  MergeMethod,
  OpParams,
  OpResult,
  OptionsRequest,
  PrAutoMerged,
  PrEntry,
  PrMerged,
  PrState,
  PublishTarget,
  RecentProject,
  RegistryList,
  RepositoryScript,
  ResolveStarted,
  ResolveStrategy,
  NewCatalogConnector,
  NewPackageConnector,
  NewRegistryConnector,
  NewConnector,
  PlaybookDraft,
  RunResolveChoice,
  SaveCustomAgent,
  SessionEvent,
  SessionOptions,
  SessionRevertResult,
  WorkspaceDiff,
  DiffRequest,
  WorkspaceGroup,
  WorkspaceInfo,
  WorkspaceInspection,
  WorkspaceLayout,
  WorkspaceRemoved,
  WorktreeCreated,
  WorktreeRemoved,
} from "../types/protocol";
import { SCRIPT_TERMINAL_TITLES } from "../types/protocol";
import type { HostClient } from "./host-client";
import { hasCapability } from "./compat";

/** Waits before re-reading a transcript that does not yet hold a finished turn. */
const HISTORY_SETTLE_DELAYS_MS = [250, 500, 1000, 2000];

/** `workspace.add` with `publish`: creating the GitHub repo and pushing can run long. */
const PUBLISH_TIMEOUT_MS = 330_000;

/** The Host's `gh` call has its own 15 s limit; leave room for it. */
const GITHUB_REPOS_TIMEOUT_MS = 20_000;

/** `github.sign_in` can take about 55 s at worst: gh's status (15 s), the code (10 s), then two more gh checks (15 s each). */
const GITHUB_SIGN_IN_TIMEOUT_MS = 60_000;

/**
 * Frames after which `session.history` may include more turns. `view` is the
 * session after the frame was applied.
 */
function transcriptMayHaveChanged(frame: SessionFrame, view: SessionView | undefined): boolean {
  switch (frame.type) {
    case "snapshot":
      // A reconnect mid-turn changes nothing on disk; the reducer compares
      // the Host's history generation with the one on screen.
      return view?.historyStale ?? true;
    case "detached":
      return frame.reason === "session_not_live";
    case "event":
      return frame.event.type === "agent.turn_complete" || movedHistory(frame.event, view);
    case "replay":
      return frame.events.some((e) => e.type === "agent.turn_complete" || movedHistory(e, view));
    default:
      return false;
  }
}

/**
 * A background event whose history generation differs from the history on
 * screen: turns landed outside a turn. Checked against the view after the
 * frame, so a read already done at that generation is not repeated.
 */
function movedHistory(ev: SessionEvent, view: SessionView | undefined): boolean {
  return view !== undefined && backgroundMovedHistory(ev, view);
}

/** Frames that carry the session's options as the host holds them now. */
function carriesOptions(frame: SessionFrame): boolean {
  switch (frame.type) {
    case "snapshot":
      return frame.snapshot.options !== null;
    case "event":
      return frame.event.type === "session.options";
    case "replay":
      return frame.events.some((e) => e.type === "session.options");
    default:
      return false;
  }
}

export interface AddOptions {
  /** Confirmed after a `large_folder` refusal (or the publish dialog's size line). */
  allowLarge?: boolean;
  /** Create this private GitHub repository from the folder. */
  publish?: PublishTarget;
}

/** Only the options set, so an older Host's strict params never see a new key. */
function addParams(opts: AddOptions): { allow_large?: true; publish?: PublishTarget } {
  return {
    ...(opts.allowLarge ? { allow_large: true as const } : {}),
    ...(opts.publish ? { publish: opts.publish } : {}),
  };
}

export class HostController {
  readonly store: HostStore;
  private readonly unsubscribe: () => void;
  private readonly openSessions = new Set<string>();
  private readonly historyInFlight = new Set<string>();
  private readonly historyDirty = new Set<string>();
  /** The `agent.list` read in flight, and whether the Host said the list moved since it began. */
  private agentsRead: Promise<AgentSummary[]> | null = null;
  private agentsDirty = false;
  /** Sessions being or already deleted; their transcript and options are not re-read. */
  private readonly deleted = new Set<string>();
  /**
   * Per session, bumped whenever options arrive; a `session.options` read
   * that raced a newer report is dropped.
   */
  private readonly optionsRevision = new Map<string, number>();
  private readonly terminalListeners = new Set<(id: string, out: TerminalOutput) => void>();
  private readonly agentUiListeners = new Set<(event: AgentUiEvent) => void>();
  /** The last write the Host answered, and the layout the feed held then. */
  private answeredLayout: { layout: WorkspaceLayout; over: WorkspaceLayout | null } | null = null;

  constructor(
    readonly client: HostClient,
    store: HostStore = createHostStore(),
  ) {
    this.store = store;
    this.unsubscribe = client.subscribe({
      connection: (state) => {
        const was = this.store.getState().connection.status;
        this.store.dispatch({ type: "connection", state });
        if (state.status === "live" && was !== "live") void this.refreshAll();
      },
      hello: (hello) => this.store.dispatch({ type: "host", hello }),
      feed: (update) => {
        this.store.dispatch(
          update.type === "snapshot"
            ? { type: "host_snapshot", snapshot: update.snapshot }
            : { type: "host_event", event: update.event },
        );
        // Another device changed the open session (a plan continued in a new
        // chat, say): its saved plan and links are only in the history. Reads
        // coalesce in `loadHistory`; the read can raise one more change (a
        // first title or model), after which none.
        if (update.type === "event" && update.event.type === "session.changed") {
          void this.loadHistory(update.event.payload.session.session_id);
        }
        // An agent call showed an MCP App: the history places it after its turn.
        if (update.type === "event" && update.event.type === "connector.ui") {
          void this.loadHistory(update.event.payload.session_id);
        }
        // An agent showed or deleted a surface: the history places it. An
        // update goes to the drawn surface, which keeps the person's values.
        if (update.type === "event" && update.event.type === "agent_ui") {
          const event = update.event.payload;
          if (event.change !== "updated") void this.loadHistory(event.session_id);
          for (const l of [...this.agentUiListeners]) l(event);
        }
        // An adapter's setup or health moved on the Host, or the feed started
        // over (connect, or missed events) and may have skipped such a move:
        // agents are not in the snapshot. Reads coalesce in `refreshAgents`; a
        // failed one is retried on the next event or snapshot.
        if (
          update.type === "snapshot" ||
          (update.type === "event" && update.event.type === "agent.list_changed")
        ) {
          void this.refreshAgents().catch(() => {});
        }
      },
      session: (session_id, frame) => {
        this.store.dispatch({ type: "session_frame", session_id, frame });
        if (carriesOptions(frame)) this.bumpOptions(session_id);
        if (transcriptMayHaveChanged(frame, this.store.getState().sessions[session_id])) {
          void this.loadHistory(session_id);
        }
      },
      terminal: (terminal_id, out) => {
        if (out.kind === "exit") {
          this.store.dispatch({ type: "terminal", terminal_id, patch: { alive: false, exitCode: out.exitCode } });
        } else if (out.kind === "reset") {
          this.store.dispatch({ type: "terminal", terminal_id, patch: { alive: true, exitCode: null } });
        }
        for (const l of [...this.terminalListeners]) l(terminal_id, out);
      },
      browser: (update) => this.store.dispatch({ type: "browser", update }),
    });
  }

  dispose(): void {
    this.unsubscribe();
    this.client.stop();
  }

  // ─── lists ─────────────────────────────────────────────────────────────

  /**
   * Lists arrive with the feed snapshot, and agents are re-read with it; open
   * sessions' options are re-read, and so is a transcript that may have moved
   * on. A session that is re-attaching with a current transcript is not: its
   * replay or snapshot says whether the history changed while the client was away.
   */
  private async refreshAll(): Promise<void> {
    await Promise.allSettled([
      ...[...this.openSessions].flatMap((sid) => [
        ...(this.historyMayBeBehind(sid) ? [this.loadHistory(sid)] : []),
        this.loadOptions(sid),
      ]),
    ]);
  }

  /**
   * Whether a reconnect must re-read `session_id`'s transcript: it was never
   * read or marked stale, or the session is not re-attaching (its agent was
   * gone), so no replay or snapshot will tell.
   */
  private historyMayBeBehind(session_id: string): boolean {
    const view = this.store.getState().sessions[session_id];
    if (!view || view.historyStale) return true;
    return view.attach !== "live" && view.attach !== "attaching";
  }

  /**
   * Which agents this host can run, and how far each one's setup is. Detection
   * only; nothing is installed. Calls made while a read is in flight share it
   * and cause one more read after it, so a burst costs at most two.
   */
  refreshAgents(): Promise<AgentSummary[]> {
    if (this.agentsRead) {
      this.agentsDirty = true;
      return this.agentsRead;
    }
    const read = (async () => {
      try {
        let agents: AgentSummary[];
        do {
          this.agentsDirty = false;
          agents = await this.client.request("agent.list", {});
          this.store.dispatch({ type: "agents", agents });
        } while (this.agentsDirty);
        return agents;
      } finally {
        this.agentsRead = null;
      }
    })();
    this.agentsRead = read;
    return read;
  }

  /**
   * Start downloading and installing `agent`'s adapter. Returns at once; the
   * list follows the progress. A failed re-read is left to the feed.
   */
  async setupAgent(agent: AgentType): Promise<AdapterStatus> {
    const status = await this.client.request("agent.setup", { agent });
    await this.refreshAgents().catch(() => {});
    return status;
  }

  /** Stop `agent`'s download; the list follows. */
  async cancelAgentSetup(agent: AgentType): Promise<AdapterStatus> {
    const status = await this.client.request("agent.cancel_setup", { agent });
    await this.refreshAgents().catch(() => {});
    return status;
  }

  /** Delete Zwiim's copy of `agent`; `setupAgent` downloads it again. */
  async removeAgentDownload(agent: AgentType): Promise<AdapterStatus> {
    const status = await this.client.request("agent.remove_download", { agent });
    await this.refreshAgents().catch(() => {});
    return status;
  }

  /**
   * The ACP registry's agents, as the Host fetched it (Zwiim's own left out).
   * `refresh` fetches again even when the Host's copy is fresh.
   */
  agentRegistry(refresh = false): Promise<RegistryList> {
    return this.client.request("agent.registry", refresh ? { refresh: true } : {});
  }

  /** Add a registry agent; the agent list follows. */
  async addAgentFromRegistry(registry_id: string): Promise<AgentType> {
    const { agent } = await this.client.request("agent.add_from_registry", { registry_id });
    await this.refreshAgents().catch(() => {});
    return agent;
  }

  /**
   * Add an agent that runs the person's own command, or change an added one.
   * Environment values go to the Host's keychain once; send null to keep one.
   */
  async saveCustomAgent(agent: SaveCustomAgent): Promise<AgentType> {
    const saved = await this.client.request("agent.save_custom", agent);
    await this.refreshAgents().catch(() => {});
    return saved.agent;
  }

  /** Remove an added agent; its chats stay. */
  async removeCustomAgent(id: string): Promise<void> {
    await this.client.request("agent.remove_custom", { id });
    await this.refreshAgents().catch(() => {});
  }

  /** Folders the Host's agents worked in lately (the Host's own Mac only). */
  async recentProjects(): Promise<RecentProject[]> {
    return (await this.client.request("host.recent_projects", {})).projects;
  }

  /**
   * Associate the host with a signed-in account. The first account wins; any
   * other is refused with `host_owned` and ownership never moves.
   */
  async claimHost(user_id: string, email?: string): Promise<HostOwner> {
    const { owner } = await this.client.request(
      "host.claim",
      email === undefined ? { user_id } : { user_id, email },
    );
    this.store.dispatch({ type: "host_owner", owner });
    return owner;
  }

  async refreshWorkspaces(): Promise<void> {
    const workspaces = await this.client.request("workspace.list", {});
    this.store.dispatch({ type: "workspaces", workspaces });
  }

  /**
   * Reload the workspace list and every listed workspace's sessions — the
   * whole tree, with the state behind its working counts.
   */
  async refreshWorkspaceTree(): Promise<void> {
    await this.refreshWorkspaces();
    const ids = (this.store.getState().workspaces ?? []).map((w) => w.workspace_id);
    await Promise.allSettled(ids.map((id) => this.refreshSessions(id)));
  }

  /** What a folder is before adding it: Git state, first-commit size, GitHub owners. Touches nothing. */
  async inspectWorkspace(path: string): Promise<WorkspaceInspection> {
    return this.client.request("workspace.inspect", { path });
  }

  /** `inspectWorkspace`, by folder names under the host user's home (from `workspace.browse`). */
  async inspectWorkspaceAt(home_path: string[]): Promise<WorkspaceInspection> {
    return this.client.request("workspace.inspect", { home_path });
  }

  /** Whether `owner/name` is free on GitHub for the Host's signed-in account. */
  async repoAvailable(owner: string, name: string): Promise<boolean> {
    return (await this.client.request("github.repo_available", { owner, name })).available;
  }

  /** One page (from 1) of the Host account's GitHub repositories. */
  async githubRepos(page?: number, refresh?: boolean): Promise<GithubRepoPage> {
    return this.client.request(
      "github.repos",
      { ...(page === undefined ? {} : { page }), ...(refresh ? { refresh } : {}) },
      { timeoutMs: GITHUB_REPOS_TIMEOUT_MS },
    );
  }

  /** How the Host's gh is signed in to GitHub. */
  async githubAuthStatus(): Promise<GithubAuth> {
    return this.client.request("github.auth_status", {}, { timeoutMs: GITHUB_REPOS_TIMEOUT_MS });
  }

  /** Start signing the Host's gh in to GitHub; `signing_in` carries the code to enter. */
  async githubSignIn(): Promise<GithubAuth> {
    return this.client.request("github.sign_in", {}, { timeoutMs: GITHUB_SIGN_IN_TIMEOUT_MS });
  }

  /** End the Host's GitHub sign-in in progress. */
  async cancelGithubSignIn(): Promise<GithubAuth> {
    return this.client.request("github.cancel_sign_in", {}, { timeoutMs: GITHUB_REPOS_TIMEOUT_MS });
  }

  /** Clone `owner/name` on the Host; progress arrives as `clones` state. */
  async cloneWorkspace(owner: string, name: string): Promise<CloneStart> {
    return this.client.request("workspace.clone", { owner, name });
  }

  /** `true` when the clone was stopped; `false` once it is past cloning. */
  async cancelClone(cloneId: string): Promise<boolean> {
    const r = await this.client.request("workspace.clone_cancel", { clone_id: cloneId });
    return r.cancelled;
  }

  async addWorkspace(path: string, opts: AddOptions = {}): Promise<WorkspaceInfo> {
    const workspace = await this.client.request(
      "workspace.add",
      { path, ...addParams(opts) },
      opts.publish ? { timeoutMs: PUBLISH_TIMEOUT_MS } : undefined,
    );
    this.store.dispatch({ type: "workspace_added", workspace });
    return workspace;
  }

  /** Add the folder named by `home_path` (folder names under the host user's home, from `workspace.browse`). */
  async addWorkspaceAt(home_path: string[], opts: AddOptions = {}): Promise<WorkspaceInfo> {
    const workspace = await this.client.request(
      "workspace.add",
      { home_path, ...addParams(opts) },
      opts.publish ? { timeoutMs: PUBLISH_TIMEOUT_MS } : undefined,
    );
    this.store.dispatch({ type: "workspace_added", workspace });
    return workspace;
  }

  /** `inspectWorkspace`, for a root already listed (§3.8): a plain folder left by part 1's sweep (too large to initialize), or an unborn repository. */
  async inspectRoot(workspace_id: string): Promise<WorkspaceInspection> {
    return this.client.request("workspace.inspect", { workspace_id });
  }

  /** `addWorkspace`, for a root already listed (§3.8): revives the same row and returns it. */
  async addRoot(workspace_id: string, opts: AddOptions = {}): Promise<WorkspaceInfo> {
    const workspace = await this.client.request(
      "workspace.add",
      { workspace_id, ...addParams(opts) },
      opts.publish ? { timeoutMs: PUBLISH_TIMEOUT_MS } : undefined,
    );
    this.store.dispatch({ type: "workspace_added", workspace });
    return workspace;
  }

  /**
   * Create a worktree of a root workspace, starting from branch `base` (one
   * of `git.branches`), open pull request `from_pr`, or else the root's HEAD;
   * the host picks branch and path. `run_setup: false` skips the setup
   * script. The reply's `fetch` says how bringing the base up to date went.
   */
  async createWorktree(
    root_workspace_id: string,
    opts: { base?: string; from_pr?: number; run_setup?: boolean } = {},
  ): Promise<WorktreeCreated> {
    const created = await this.client.request("workspace.create_worktree", {
      workspace_id: root_workspace_id,
      ...(opts.base ? { base: opts.base } : {}),
      ...(opts.from_pr !== undefined ? { from_pr: opts.from_pr } : {}),
      ...(opts.run_setup === false ? { run_setup: false } : {}),
    });
    const { fetch: _fetch, ...workspace } = created;
    this.store.dispatch({ type: "workspace_added", workspace });
    if (!(workspace.workspace_id in this.store.getState().sessionsByWorkspace)) {
      this.store.dispatch({ type: "sessions", workspace_id: workspace.workspace_id, sessions: [] });
    }
    return created;
  }

  /**
   * Remove a worktree. The host refuses with `workspace_busy` while agents run
   * in it, and with `workspace_dirty` for uncommitted changes unless `force`;
   * it kills the worktree's terminals itself. The host feed then updates the tree: a removed worktree
   * that keeps sessions stays listed as `removed`. `keep_checkout` (revision 72) hides it and keeps
   * its folder, over the Host's `git.archive_deletes_checkout`.
   */
  async removeWorktree(
    workspace_id: string,
    opts: { force?: boolean; delete_branch?: boolean; discard?: string[]; keep_checkout?: boolean } = {},
  ): Promise<WorktreeRemoved> {
    const removed = await this.client.request("workspace.remove_worktree", {
      workspace_id,
      ...(opts.force ? { force: true } : {}),
      ...(opts.delete_branch !== undefined ? { delete_branch: opts.delete_branch } : {}),
      ...(opts.force && opts.discard ? { discard: opts.discard } : {}),
      ...(opts.keep_checkout !== undefined ? { keep_checkout: opts.keep_checkout } : {}),
    });
    return removed;
  }

  /**
   * Restore a hidden worktree: the same folder and `workspace_id` come back
   * live, its sessions resumable. Never retried. The answer shows it live at
   * once.
   */
  async restoreWorktree(workspace_id: string): Promise<WorkspaceInfo> {
    const workspace = await this.client.request("workspace.restore_worktree", { workspace_id });
    this.store.dispatch({ type: "workspace_added", workspace });
    return workspace;
  }

  /**
   * Remove a repository from the Host: archive each of its worktrees as
   * `removeWorktree` does, then hide the root. Its folder is untouched, and
   * adding the folder again brings back the same workspace with its sessions.
   * Refused like `removeWorktree`, before anything is archived; the host feed
   * then drops the root and its worktrees. `keep_checkout` (revision 74):
   * false deletes the worktrees' folders, hidden ones too; only `false`
   * deletes hidden ones.
   */
  async removeWorkspace(
    workspace_id: string,
    opts: { force?: boolean; keep_checkout?: boolean } = {},
  ): Promise<WorkspaceRemoved> {
    return this.client.request("workspace.remove", {
      workspace_id,
      ...(opts.force ? { force: true } : {}),
      ...(opts.keep_checkout !== undefined ? { keep_checkout: opts.keep_checkout } : {}),
    });
  }

  /** A new group, at the end of the top level. The feed then shows it. */
  async createWorkspaceGroup(name: string): Promise<WorkspaceGroup> {
    return this.client.request("workspace.group_create", { name });
  }

  async renameWorkspaceGroup(group_id: string, name: string): Promise<WorkspaceGroup> {
    return this.client.request("workspace.group_rename", { group_id, name });
  }

  /** Delete a group. Its repositories move to the top level, in its place. */
  async deleteWorkspaceGroup(group_id: string): Promise<void> {
    await this.client.request("workspace.group_delete", { group_id });
  }

  /**
   * Ask the Host to arrange its workspaces like `layout`. Answers nothing: a
   * response can land after a newer feed event, so only the feed moves
   * `state.layout`.
   */
  async setWorkspaceLayout(layout: WorkspaceLayout): Promise<void> {
    const entries = layout.entries.map((e) =>
      e.kind === "group"
        ? { kind: e.kind, group_id: e.group_id, workspaces: e.workspaces }
        : e,
    );
    await this.client.request("workspace.layout_set", { entries });
    this.answeredLayout = { layout, over: this.store.getState().layout };
  }

  /**
   * What the next move builds on. The feed's layout trails an answered write,
   * and the first layout after the answer has that write in it.
   */
  latestLayout(): WorkspaceLayout | null {
    const stored = this.store.getState().layout;
    return this.answeredLayout?.over === stored ? this.answeredLayout.layout : stored;
  }

  /**
   * After pull request `number` merged, move the worktree in place to a new
   * branch from the PR's base; its sessions and terminals stay. Never
   * retried. The answer shows the new branch at once; the feed then clears the
   * PR and the diff.
   */
  async continueWorkspace(workspace_id: string, number: number): Promise<WorkspaceInfo> {
    const workspace = await this.client.request("workspace.continue", { workspace_id, number });
    this.store.dispatch({ type: "workspace_added", workspace });
    return workspace;
  }

  /**
   * Ask session `session_id`'s agent to resolve the worktree's conflicts with
   * its base, in a turn the Host writes. Never retried. The feed then names
   * the session in `resolving` until the turn ends; merging stays the user's.
   */
  async resolveConflicts(
    workspace_id: string,
    session_id: string,
    strategy?: ResolveStrategy,
  ): Promise<ResolveStarted> {
    return this.client.request("workspace.resolve_conflicts", {
      workspace_id,
      session_id,
      ...(strategy ? { strategy } : {}),
    });
  }

  /**
   * Stop a session's agent: its turn is cancelled, then the agent and its
   * background work end. The session and its transcript stay; the feed reports
   * it not live, and the next send starts the agent again. Never retried: a
   * dropped connection leaves the outcome `unknown_outcome`.
   */
  async stopSession(session_id: string): Promise<void> {
    await this.client.request("session.stop", { session_id });
  }

  /**
   * Delete a session. The host refuses with `turn_in_progress` while its agent
   * is working; `session.removed` on the feed drops it from every client.
   */
  async deleteSession(session_id: string): Promise<void> {
    // Stopping the agent detaches the session before it is gone; do not re-read it.
    this.deleted.add(session_id);
    try {
      await this.client.request("session.delete", { session_id });
    } catch (e) {
      this.deleted.delete(session_id);
      void this.loadHistory(session_id);
      throw e;
    }
  }

  /**
   * Take session `session_id` back to before user turn `turn_id` (one whose
   * history turn is `revertible`). `files` restores the files and staged
   * changes the turn started with; `chat` takes the conversation back to the
   * agent reply before it (Hosts with `session.revert.chat`, agents whose
   * options say `can_rewind_chat`). Refused with `turn_in_progress`,
   * `workspace_busy` or `checkpoint_unavailable`. Never retried.
   */
  async revertSession(
    session_id: string,
    turn_id: string,
    what: { files?: boolean; chat?: boolean },
  ): Promise<SessionRevertResult> {
    return this.client.revertSession({
      session_id,
      turn_id,
      files: what.files ?? false,
      chat: what.chat ?? false,
    });
  }

  /**
   * Start a new session from turn `turn_id` (one whose history turn lists
   * `target` in `fork_targets`), leaving this one as it is. Refused with
   * `turn_in_progress`, `workspace_busy`, `checkpoint_unavailable`,
   * `root_workspace`, `invalid_input` (`workspace_id` missing from target
   * `worktree`, or given with another), `free_session` (target `current` or
   * `new_worktree` on a free session) or `fork_unavailable`. Target `worktree`
   * moves a free session's last exchange into the existing worktree
   * `workspace_id`, once: a chat that moved offers it no more while its
   * destination lives. Never retried.
   */
  async forkSession(
    session_id: string,
    turn_id: string,
    target: ForkTarget,
    workspace_id?: string,
  ): Promise<OpResult<"session.fork">> {
    return this.client.forkSession(workspace_id === undefined ? { session_id, turn_id, target } : { session_id, turn_id, target, workspace_id });
  }

  /** Take a fork's waiting transcript back; the session's `session.changed` updates the view. Never retried. */
  async removeTranscript(session_id: string): Promise<void> {
    await this.client.removeTranscript({ session_id });
  }

  /** Stage and commit `files` (repo-relative). Never retried. */
  async commit(workspace_id: string, message: string, files: string[]): Promise<number> {
    const { committed_files } = await this.client.request("git.commit", { workspace_id, message, files });
    return committed_files;
  }

  /** The workspace's read-only diff; with `file`, that file's patch too. */
  /**
   * The workspace's diff; with `file`, its patch too. `options` go only to a
   * Host with `git.diff_scopes`: an older one refuses them, and shows its
   * one diff.
   */
  async loadDiff(workspace_id: string, file?: string, options: DiffRequest = {}): Promise<WorkspaceDiff> {
    const asked = hasCapability(this.client.state.compat, "git.diff_scopes")
      ? Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined && v !== false))
      : {};
    return this.client.request("git.diff", { workspace_id, ...(file === undefined ? {} : { file }), ...asked });
  }

  /**
   * Merge the workspace's pull request now, pinned to the head the user saw.
   * Never retried. The feed's `workspace.pr_changed` brings the merged state.
   * `admin` merges past required checks or review, and is sent only where
   * the Host said the user can (`merge.can_bypass`).
   */
  async mergePr(workspace_id: string, pr: PrState, method?: MergeMethod, admin = false): Promise<PrMerged> {
    const params = {
      workspace_id,
      number: pr.number,
      head_sha: pr.head_sha,
      ...(method === undefined ? {} : { method }),
      ...(admin && pr.merge?.can_bypass ? { admin: true } : {}),
    };
    return this.client.request("git.pr_merge", params);
  }

  /**
   * Turn GitHub's auto-merge for the workspace's pull request on, pinned to
   * the head the user saw, or off. Never retried. GitHub does the merge; the
   * feed's `workspace.pr_changed` brings it.
   */
  async setPrAutoMerge(workspace_id: string, pr: PrState, enabled: boolean, method?: MergeMethod): Promise<PrAutoMerged> {
    const params = enabled
      ? { workspace_id, number: pr.number, enabled, head_sha: pr.head_sha }
      : { workspace_id, number: pr.number, enabled };
    return this.client.request("git.pr_auto_merge", method === undefined ? params : { ...params, method });
  }

  /** Ask the Host to look the pull request up on GitHub now. */
  async refreshPr(workspace_id: string): Promise<PrEntry> {
    return this.client.request("git.pr", { workspace_id, refresh: true });
  }

  async refreshSessions(workspace_id: string): Promise<void> {
    const sessions = await this.client.request("session.list", { workspace_id });
    this.store.dispatch({ type: "sessions", workspace_id, sessions });
  }

  async refreshTerminals(): Promise<void> {
    const terminals = await this.client.request("terminal.list", {});
    this.store.dispatch({ type: "terminals", terminals });
  }

  // ─── sessions ──────────────────────────────────────────────────────────

  /** Show a session: load its transcript and stream its live state. */
  openSession(session_id: string): void {
    this.openSessions.add(session_id);
    this.client.attachSession(session_id);
    void this.loadHistory(session_id);
    void this.loadOptions(session_id);
  }

  closeSession(session_id: string): void {
    this.openSessions.delete(session_id);
    this.client.detachSession(session_id);
    this.optionsRevision.delete(session_id);
    this.store.dispatch({ type: "session_forget", session_id });
  }

  /**
   * Change model, effort or mode. Only between turns (`turn_in_progress`
   * otherwise); a value the agent does not offer is `option_unavailable` and
   * nothing changes. Applies to an idle session's next agent too.
   */
  async setSessionOptions(session_id: string, request: OptionsRequest): Promise<SessionOptions> {
    const { options } = await this.client.request("session.set_options", { session_id, ...request });
    this.bumpOptions(session_id);
    this.store.dispatch({ type: "session_frame", session_id, frame: { type: "options", options } });
    return options;
  }

  /**
   * Move a fork to `agent` before its first message, with `request` as a new
   * session of that agent starts with. `agent_fixed` once its agent started.
   */
  async setSessionAgent(session_id: string, agent: AgentType, request: OptionsRequest): Promise<SessionOptions> {
    const { options } = await this.client.request("session.set_agent", { session_id, agent, options: request });
    this.bumpOptions(session_id);
    this.store.dispatch({ type: "session_frame", session_id, frame: { type: "options", options } });
    return options;
  }

  private bumpOptions(session_id: string): void {
    this.optionsRevision.set(session_id, (this.optionsRevision.get(session_id) ?? 0) + 1);
  }

  private async loadOptions(session_id: string): Promise<void> {
    if (!this.openSessions.has(session_id) || this.deleted.has(session_id)) return;
    const revision = this.optionsRevision.get(session_id) ?? 0;
    let options: SessionOptions;
    try {
      ({ options } = await this.client.request("session.options", { session_id }));
    } catch {
      return; // re-read on reconnect
    }
    if (!this.openSessions.has(session_id)) return;
    if ((this.optionsRevision.get(session_id) ?? 0) !== revision) return;
    this.store.dispatch({ type: "session_frame", session_id, frame: { type: "options", options } });
  }

  async startSession(params: OpParams<"session.start">): Promise<string> {
    const { session_id } = await this.client.request("session.start", params);
    this.openSession(session_id);
    return session_id;
  }

  async sendMessage(params: OpParams<"session.send">): Promise<void> {
    await this.client.sendMessage(params);
  }

  /** See `HostClient.sendFollowUp`. */
  async sendFollowUp(params: OpParams<"session.follow_up">): Promise<FollowUpOutcome> {
    return (await this.client.sendFollowUp(params)).outcome;
  }

  async editFollowUp(session_id: string, follow_up_id: string, text: string): Promise<void> {
    await this.client.request("session.follow_up_edit", { session_id, follow_up_id, text });
  }

  async removeFollowUp(session_id: string, follow_up_id: string): Promise<void> {
    await this.client.request("session.follow_up_remove", { session_id, follow_up_id });
  }

  /** See `HostClient.sendQueuedFollowUp`. */
  async sendQueuedFollowUp(session_id: string, follow_up_id: string): Promise<FollowUpOutcome> {
    return (await this.client.sendQueuedFollowUp({ session_id, follow_up_id })).outcome;
  }

  /** Send a session's failed can't-reach turn again; see `HostClient.retrySession`. */
  async retrySession(session_id: string): Promise<void> {
    await this.client.retrySession({ session_id });
  }

  private async loadHistory(session_id: string): Promise<void> {
    if (!this.openSessions.has(session_id) || this.deleted.has(session_id)) return;
    if (this.historyInFlight.has(session_id)) {
      this.historyDirty.add(session_id);
      return;
    }
    this.historyInFlight.add(session_id);
    let settleAttempt = 0;
    try {
      do {
        this.historyDirty.delete(session_id);
        const { turns, history_generation, last_error, progress, continues, continued_in, forked_from, moved_to, pending_transcript, connector_ui, agent_ui } = await this.client.request("session.history", { session_id });
        if (!this.openSessions.has(session_id)) return;
        const settled = this.store.getState().sessions[session_id]?.settled ?? null;
        const delay = HISTORY_SETTLE_DELAYS_MS[settleAttempt];
        if (settled && delay !== undefined && !historyCovers(turns, settled)) {
          // Keep the finished turn on screen until the agent's transcript has it;
          // after the last retry the host's history wins regardless.
          settleAttempt++;
          await new Promise((r) => setTimeout(r, delay));
          this.historyDirty.add(session_id);
          continue;
        }
        this.store.dispatch({
          type: "session_frame",
          session_id,
          frame: {
            type: "history",
            turns,
            generation: history_generation ?? null,
            lastError: last_error ?? null,
            savedPlan: progress ?? null,
            continues: continues ?? null,
            continuedIn: continued_in?.session_id ?? null,
            forkedFrom: forked_from ?? null,
            movedTo: moved_to ?? null,
            pendingTranscript: pending_transcript ?? null,
            connectorUi: connector_ui ?? [],
            agentUi: agent_ui ?? [],
          },
        });
      } while (this.historyDirty.has(session_id));
    } catch {
      // Retried on the next stale mark or reconnect.
    } finally {
      this.historyInFlight.delete(session_id);
    }
  }

  // ─── terminals ─────────────────────────────────────────────────────────

  /** A shell, or with `agent` that agent's CLI running `command`. */
  async spawnTerminal(workspace_id: string, agent?: { agent: AgentType; command?: string }): Promise<string> {
    const { terminal_id } = await this.client.request("terminal.spawn", { workspace_id, ...agent });
    this.store.dispatch({ type: "terminal", terminal_id, patch: { alive: true, workspace_id } });
    return terminal_id;
  }

  /**
   * Run a worktree's repository script in a new terminal, which takes the
   * place of its live one of that script; the list then drops that one.
   */
  async runScript(workspace_id: string, script: RepositoryScript): Promise<string> {
    const { terminal_id } = await this.client.request("workspace.run_script", { workspace_id, script });
    const title = SCRIPT_TERMINAL_TITLES[script];
    this.store.dispatch({ type: "terminal", terminal_id, patch: { alive: true, workspace_id, title } });
    await this.refreshTerminals();
    // The ones it replaced, still shown if attached, go with them.
    for (const t of Object.values(this.store.getState().terminals)) {
      if (t.terminal_id !== terminal_id && t.workspace_id === workspace_id && t.title === title && !t.alive) {
        this.detachTerminal(t.terminal_id);
      }
    }
    return terminal_id;
  }

  attachTerminal(terminal_id: string): void {
    this.store.dispatch({ type: "terminal", terminal_id, patch: { attached: true } });
    this.client.attachTerminal(terminal_id);
  }

  /** Stop streaming a terminal; an ended one is then forgotten, as the host has. */
  detachTerminal(terminal_id: string): void {
    this.client.detachTerminal(terminal_id);
    const meta = this.store.getState().terminals[terminal_id];
    this.store.dispatch(
      meta && !meta.alive
        ? { type: "terminal_forget", terminal_id }
        : { type: "terminal", terminal_id, patch: { attached: false } },
    );
  }

  onTerminalOutput(listener: (terminal_id: string, out: TerminalOutput) => void): () => void {
    this.terminalListeners.add(listener);
    return () => this.terminalListeners.delete(listener);
  }

  // ─── browser ───────────────────────────────────────────────────────────

  /** Follow the Host browser's tabs and engine into `store.browser`. Idempotent. */
  watchBrowser(): void {
    this.client.watchBrowser();
  }

  /** Open a tab, on `url` or a blank page. The engine starts (or downloads) first if it must. */
  async openBrowserTab(owner: BrowserTabOwner, url?: string): Promise<BrowserTab> {
    const tab = await this.client.request("browser.tab.open", { owner, ...(url ? { url } : {}) });
    this.store.dispatch({ type: "browser", update: { type: "browser.tab.state", tab } });
    return tab;
  }

  async closeBrowserTab(tab_id: string): Promise<void> {
    await this.client.request("browser.tab.close", { tab_id });
  }

  /** Load `url` in the tab. */
  async navigateBrowserTab(tab_id: string, url: string): Promise<BrowserTab> {
    return this.browserTabStep(await this.client.request("browser.tab.navigate", { tab_id, url }));
  }

  async browserTabHistory(tab_id: string, action: "back" | "forward" | "reload" | "stop"): Promise<BrowserTab> {
    return this.browserTabStep(await this.client.request("browser.tab.navigate", { tab_id, action }));
  }

  /** Stop the engine and start it again, as after a crash loop. */
  async resetBrowserEngine(): Promise<BrowserEngine> {
    const { engine } = await this.client.request("browser.engine.reset", {});
    this.store.dispatch({ type: "browser", update: { type: "browser.engine.state", engine } });
    return engine;
  }

  /**
   * Start streaming a tab at `viewport`. Open the returned stream with
   * `openBrowserStream` within 30 s; close it with `closeBrowserView`.
   */
  async openBrowserView(tab_id: string, viewport: BrowserViewport): Promise<string> {
    const { stream_id } = await this.client.request("browser.view.open", { tab_id, viewport });
    return stream_id;
  }

  async closeBrowserView(stream_id: string): Promise<void> {
    await this.client.request("browser.view.close", { stream_id });
  }

  // ── Connectors to outside services (revision 46) ───────────────────────

  listConnectors(): Promise<OpResult<"connector.list">> {
    return this.client.request("connector.list", {});
  }

  /** Add a remote server by URL, a catalog service by id or a Registry server by name and version, and connect it; only on the Host itself. */
  createConnector(
    connector: NewConnector | NewCatalogConnector | NewRegistryConnector | NewPackageConnector,
  ): Promise<OpResult<"connector.create">> {
    return this.client.request("connector.create", connector);
  }

  /** Look an npm or PyPI package up (capability `connector.stdio`); the latest version when none is named. */
  resolveConnectorPackage(params: OpParams<"connector.package.resolve">): Promise<OpResult<"connector.package.resolve">> {
    return this.client.request("connector.package.resolve", params);
  }

  /** Approve a local connector's folders, replacing what it had; only on the Host itself. */
  setConnectorFolders(
    connector_id: string,
    folders: OpParams<"connector.folders.set">["folders"],
  ): Promise<OpResult<"connector.folders.set">> {
    return this.client.request("connector.folders.set", { connector_id, folders });
  }

  /** Let a local connector reach a host it was refused; only on the Host itself. */
  allowConnectorEndpoint(connector_id: string, origin: string): Promise<OpResult<"connector.endpoint.allow">> {
    return this.client.request("connector.endpoint.allow", { connector_id, origin });
  }

  /** Take back an allowed host; only on the Host itself. */
  removeConnectorEndpoint(connector_id: string, origin: string): Promise<OpResult<"connector.endpoint.remove">> {
    return this.client.request("connector.endpoint.remove", { connector_id, origin });
  }

  /** Node and uv as local connectors run on them (capability `connector.stdio`). */
  connectorRuntimeStatus(): Promise<OpResult<"connector.runtime.status">> {
    return this.client.request("connector.runtime.status", {});
  }

  /** Download Zwiim's own Node or uv, or resume a paused download; progress is `connector.runtime.updated`. Only on the Host itself. */
  installConnectorRuntime(runtime: OpParams<"connector.runtime.install">["runtime"]): Promise<OpResult<"connector.runtime.install">> {
    return this.client.request("connector.runtime.install", { runtime });
  }

  /** The built-in services (capability `connector.catalog`). */
  listConnectorCatalog(): Promise<OpResult<"connector.catalog.list">> {
    return this.client.request("connector.catalog.list", {});
  }

  /** Search the official MCP Registry through the Host (capability `connector.registry`). */
  searchConnectorRegistry(query: string, cursor?: string): Promise<OpResult<"connector.registry.search">> {
    return this.client.request("connector.registry.search", cursor === undefined ? { query } : { query, cursor });
  }

  /** The servers in the Host user's agents' settings (capability `connector.import`); only on the Host itself. */
  scanConnectorImports(): Promise<OpResult<"connector.import.scan">> {
    return this.client.request("connector.import.scan", {});
  }

  /** Add found servers by key, and with `remove_from_agents` take each out of its agents' settings; only on the Host itself. */
  importConnectors(imports: OpParams<"connector.import.apply">["imports"]): Promise<OpResult<"connector.import.apply">> {
    return this.client.request("connector.import.apply", { imports });
  }

  validateConnector(connector_id: string): Promise<OpResult<"connector.validate">> {
    return this.client.request("connector.validate", { connector_id });
  }

  /**
   * Replace the connector's key and connect again; only on the Host itself.
   * `field` is one of a local connector's `local.keys`, to replace that key only.
   */
  setConnectorSecret(connector_id: string, secret: string, field?: string): Promise<OpResult<"connector.set_secret">> {
    return this.client.request("connector.set_secret", field === undefined ? { connector_id, secret } : { connector_id, secret, field });
  }

  /** Start a connector's browser sign-in; only on the Host itself. */
  startConnectorSignIn(params: OpParams<"connector.sign_in.start">): Promise<OpResult<"connector.sign_in.start">> {
    return this.client.request("connector.sign_in.start", params);
  }

  async cancelConnectorSignIn(connector_id: string): Promise<void> {
    await this.client.request("connector.sign_in.cancel", { connector_id });
  }

  revokeConnector(connector_id: string): Promise<OpResult<"connector.revoke">> {
    return this.client.request("connector.revoke", { connector_id });
  }

  listConnectorGrants(connector_id: string): Promise<OpResult<"connector.grant.list">> {
    return this.client.request("connector.grant.list", { connector_id });
  }

  /** Grant a connector to a scope, or change that scope's grant; only on the Host itself. */
  setConnectorGrant(params: OpParams<"connector.grant.set">): Promise<OpResult<"connector.grant.set">> {
    return this.client.request("connector.grant.set", params);
  }

  async removeConnectorGrant(grant_id: number): Promise<void> {
    await this.client.request("connector.grant.remove", { grant_id });
  }

  setConnectorToolPolicy(
    grant_id: number,
    tool: string,
    policy: "allow" | "ask" | "deny" | null,
  ): Promise<OpResult<"connector.tool_policy.set">> {
    return this.client.request("connector.tool_policy.set", { grant_id, tool, policy });
  }

  allowAllConnectorTools(grant_id: number): Promise<OpResult<"connector.grant.allow_all">> {
    return this.client.request("connector.grant.allow_all", { grant_id });
  }

  connectorTools(connector_id: string): Promise<OpResult<"connector.tools">> {
    return this.client.request("connector.tools", { connector_id });
  }

  /** Every `agent_ui` event, for the surfaces drawn: an update applies on top of the person's values. */
  onAgentUi(listener: (event: AgentUiEvent) => void): () => void {
    this.agentUiListeners.add(listener);
    return () => this.agentUiListeners.delete(listener);
  }

  /** An Agent UI surface, as the agent last set it. */
  openAgentUi(session_id: string, surface_id: string): Promise<OpResult<"agent_ui.open">> {
    return this.client.request("agent_ui.open", { session_id, surface_id });
  }

  /** A click on a surface's button, for the session's agent. */
  sendAgentUiAction(
    session_id: string,
    surface_id: string,
    action: { name: string; context: Record<string, unknown>; userMessage?: string },
  ): Promise<OpResult<"agent_ui.action">> {
    return this.client.request("agent_ui.action", {
      session_id,
      surface_id,
      name: action.name,
      context: action.context,
      ...(action.userMessage !== undefined && { user_message: action.userMessage }),
    });
  }

  /** An MCP App shown in a chat: its HTML and what it was shown. */
  openConnectorUi(instance_id: string): Promise<OpResult<"connector.ui.open">> {
    return this.client.request("connector.ui.open", { instance_id });
  }

  /** An MCP App's `tools/call` or `resources/read` to its own connector. */
  callConnectorUi(
    instance_id: string,
    method: "tools/call" | "resources/read",
    params: Record<string, unknown>,
  ): Promise<OpResult<"connector.ui.call">> {
    return this.client.request("connector.ui.call", { instance_id, method, params });
  }

  /** A connector's tool calls, newest first; pass `next_cursor` for the next page. */
  listConnectorExecutions(
    params: OpParams<"connector.executions">,
  ): Promise<OpResult<"connector.executions">> {
    return this.client.request("connector.executions", params);
  }

  /** Turn one of a connector's tools on or off for agents; only on the Host itself. */
  setConnectorToolEnabled(
    connector_id: string,
    tool: string,
    enabled: boolean,
  ): Promise<OpResult<"connector.tool.set_enabled">> {
    return this.client.request("connector.tool.set_enabled", { connector_id, tool, enabled });
  }

  /** Turn a whole connector on or off for agents; only on the Host itself. */
  setConnectorEnabled(connector_id: string, enabled: boolean): Promise<OpResult<"connector.set_enabled">> {
    return this.client.request("connector.set_enabled", { connector_id, enabled });
  }

  /** Set how much a connector's tools that are on may take; only on the Host itself. */
  setConnectorToolBudget(
    connector_id: string,
    tool_budget: number,
  ): Promise<OpResult<"connector.tool_budget.set">> {
    return this.client.request("connector.tool_budget.set", { connector_id, tool_budget });
  }

  // ── Playbooks, runs and sites (capability `playbooks`) ──────────────────

  listPlaybooks(): Promise<OpResult<"playbook.list">> {
    return this.client.request("playbook.list", {});
  }

  getPlaybook(playbook_id: string): Promise<OpResult<"playbook.get">> {
    return this.client.request("playbook.get", { playbook_id });
  }

  createPlaybook(source: string): Promise<OpResult<"playbook.create">> {
    return this.client.request("playbook.create", { source });
  }

  savePlaybook(playbook_id: string, source: string): Promise<OpResult<"playbook.save">> {
    return this.client.request("playbook.save", { playbook_id, source });
  }

  /** A new playbook from a reviewed recording draft. */
  createPlaybookFromDraft(draft: PlaybookDraft): Promise<OpResult<"playbook.create_from_draft">> {
    return this.client.request("playbook.create_from_draft", { draft });
  }

  /** The playbook's file and fact inputs. */
  listPlaybookInputs(playbook_id: string): Promise<OpResult<"playbook.inputs">> {
    return this.client.request("playbook.inputs", { playbook_id });
  }

  /** Add or change fact input `input_name`. */
  setPlaybookFact(playbook_id: string, input_name: string, value: string): Promise<OpResult<"playbook.input.set_fact">> {
    return this.client.request("playbook.input.set_fact", { playbook_id, input_name, value });
  }

  /** The text that shows a send worked; null for the agent to judge. */
  setPlaybookCheck(playbook_id: string, text: string | null): Promise<OpResult<"playbook.check.set">> {
    return this.client.request("playbook.check.set", { playbook_id, text });
  }

  /** Copy the file at `path` in as input `input_name` (added or replaced). */
  setPlaybookFile(playbook_id: string, input_name: string, path: string): Promise<OpResult<"playbook.file.set">> {
    return this.client.request("playbook.file.set", { playbook_id, input_name, path });
  }

  removePlaybookFile(playbook_id: string, input_name: string): Promise<OpResult<"playbook.file.remove">> {
    return this.client.request("playbook.file.remove", { playbook_id, input_name });
  }

  /** Start a run; its `run_id`. Progress arrives on the feed (`run.changed`). */
  async startRun(playbook_id: string): Promise<string> {
    const { run_id } = await this.client.request("run.start", { playbook_id });
    return run_id;
  }

  /** "Try on one item": a one-item run; its `run_id`. */
  async tryRun(playbook_id: string): Promise<string> {
    const { run_id } = await this.client.request("run.try", { playbook_id });
    return run_id;
  }

  pauseRun(run_id: string): Promise<OpResult<"run.pause">> {
    return this.client.request("run.pause", { run_id });
  }

  resumeRun(run_id: string): Promise<OpResult<"run.resume">> {
    return this.client.request("run.resume", { run_id });
  }

  stopRun(run_id: string): Promise<OpResult<"run.stop">> {
    return this.client.request("run.stop", { run_id });
  }

  /** Past runs, newest first; one page. */
  listRuns(opts: { playbookId?: string; cursor?: string; limit?: number } = {}): Promise<OpResult<"run.list">> {
    const params: OpParams<"run.list"> = {};
    if (opts.playbookId !== undefined) params.playbook_id = opts.playbookId;
    if (opts.cursor !== undefined) params.cursor = opts.cursor;
    if (opts.limit !== undefined) params.limit = opts.limit;
    return this.client.request("run.list", params);
  }

  /** Load one page of a run's items into `runItems`; the next page's cursor, or null at the end. */
  async loadRunItems(run_id: string, cursor?: string): Promise<string | null> {
    const page = await this.client.request("run.items", cursor === undefined ? { run_id } : { run_id, cursor });
    this.store.dispatch({ type: "run_items_loaded", run_id, items: page.items });
    return page.next_cursor;
  }

  approve(approval_id: string): Promise<OpResult<"run.approve">> {
    return this.client.request("run.approve", { approval_id });
  }

  reject(approval_id: string): Promise<OpResult<"run.reject">> {
    return this.client.request("run.reject", { approval_id });
  }

  /** Answer the question an item waits on; it goes back to the queue. */
  answer(item_id: string, answer: string): Promise<OpResult<"run.answer">> {
    return this.client.request("run.answer", { item_id, answer });
  }

  /** Settle an item waiting on the person: it was sent, it was not (redo), or skip it. */
  resolve(item_id: string, choice: RunResolveChoice): Promise<OpResult<"run.resolve">> {
    return this.client.request("run.resolve", { item_id, choice });
  }

  listSites(): Promise<OpResult<"site.list">> {
    return this.client.request("site.list", {});
  }

  acceptSiteRisk(site: string): Promise<OpResult<"site.risk_accept">> {
    return this.client.request("site.risk_accept", { site });
  }

  resumeSite(site: string): Promise<OpResult<"site.resume">> {
    return this.client.request("site.resume", { site });
  }

  /** Find `query` in the tab and go to its next match (the one before with `backwards`). */
  async findInBrowserTab(
    tab_id: string,
    query: string,
    backwards = false,
  ): Promise<{ matches: number; current: number }> {
    return this.client.request("browser.tab.find", { tab_id, query, backwards });
  }

  /** Save the tab's page as a PDF in its downloads folder; the file's name. */
  async printBrowserTab(tab_id: string): Promise<string> {
    return (await this.client.request("browser.tab.print", { tab_id })).name;
  }

  /** Clear the browser profile the tab uses: Google's cookies, or everything. */
  clearBrowserProfile(tab_id: string, scope: BrowserClearScope): Promise<BrowserCleared> {
    return this.client.request("browser.profile.clear", { tab_id, scope });
  }

  /** Open a clean window to sign in to the tab's site; it finishes by itself once logged in. */
  async openBrowserSignIn(tab_id: string): Promise<void> {
    await this.client.request("browser.signin.open", { tab_id });
  }

  /** The person signed in: quit the sign-in window and bring its sign-in in. */
  async finishBrowserSignIn(): Promise<void> {
    await this.client.request("browser.signin.done", {});
  }

  /** Close the sign-in window, taking nothing from it. */
  async cancelBrowserSignIn(): Promise<void> {
    await this.client.request("browser.signin.cancel", {});
  }

  /** The finished files in the tab's downloads folder, newest first. */
  listBrowserDownloads(tab_id: string): Promise<BrowserDownloads> {
    return this.client.request("browser.downloads.list", { tab_id });
  }

  /** Reload a session's tab whenever files in its worktree change (`on`), or stop. */
  async setBrowserReloadOnSave(tab_id: string, on: boolean): Promise<BrowserTab> {
    return this.client.request("browser.tab.reload_on_save", { tab_id, on });
  }

  /** Show the tab as that phone or tablet shows it, or as a desktop page again with null. */
  async setBrowserPreview(tab_id: string, preview: BrowserPreviewId | null): Promise<BrowserTab> {
    return this.client.request("browser.tab.preview", { tab_id, preview });
  }

  /** Let the person point at an element of the tab's page; the outcome arrives in the browser state's `picks`. */
  async pickInBrowserTab(tab_id: string): Promise<void> {
    await this.client.request("browser.tab.pick", { tab_id });
  }

  /** Record what the person does in their tab `tab_id`; steps arrive in the browser state's `recordings`. */
  async startRecording(tab_id: string): Promise<void> {
    await this.client.request("browser.record.start", { tab_id });
  }

  /** End the tab's recording and get it back. */
  stopRecording(tab_id: string): Promise<OpResult<"browser.record.stop">> {
    return this.client.request("browser.record.stop", { tab_id });
  }

  /** Call the tab's element pick off. */
  async cancelBrowserPick(tab_id: string): Promise<void> {
    await this.client.request("browser.tab.pick_cancel", { tab_id });
  }

  /** Drop workspace files (`paths`) or uploaded ones (`attachment_ids`) on the page at `(x, y)`. */
  async dropOnBrowserTab(
    tab_id: string,
    x: number,
    y: number,
    workspace_id: string,
    files: { paths?: string[]; attachment_ids?: string[] },
  ): Promise<void> {
    await this.client.request("browser.tab.drop", { tab_id, x, y, workspace_id, ...files });
  }

  /** Session `session_id`'s strict site list; empty for none. */
  async browserSites(session_id: string): Promise<string[]> {
    return (await this.client.request("browser.sites.get", { session_id })).sites;
  }

  /** Replace session `session_id`'s strict site list (empty removes it); the list as kept. */
  async setBrowserSites(session_id: string, sites: string[]): Promise<string[]> {
    return (await this.client.request("browser.sites.set", { session_id, sites })).sites;
  }

  /** The sites session `session_id` could keep as its workspace's login, and those kept. */
  async browserLogin(session_id: string): Promise<BrowserLoginSites> {
    return this.client.request("browser.login.get", { session_id });
  }

  /** Keep session `session_id`'s sign-ins to `sites` for its workspace; the sites kept. */
  async saveBrowserLogin(session_id: string, sites: string[]): Promise<string[]> {
    return (await this.client.request("browser.login.save", { session_id, sites })).saved;
  }

  /** Forget `sites` from session `session_id`'s workspace login, or all of it; the sites kept. */
  async forgetBrowserLogin(session_id: string, sites?: string[]): Promise<string[]> {
    return (await this.client.request("browser.login.forget", { session_id, ...(sites ? { sites } : {}) })).saved;
  }

  /** Session `session_id`'s recorded browser steps, newest first, older than `before` when given. */
  async browserSteps(session_id: string, before?: number): Promise<BrowserStep[]> {
    return (await this.client.request("browser.timeline.list", { session_id, ...(before ? { before } : {}) })).steps;
  }

  /** Step `seq`'s picture, as base64 JPEG. */
  async browserStepImage(session_id: string, seq: number): Promise<string> {
    return (await this.client.request("browser.timeline.image", { session_id, seq })).jpeg;
  }

  /** Answer what a tab waits on. Another client may have answered first: then `request_not_found`. */
  async answerBrowserUi(request_id: string, answer: BrowserUiAnswer): Promise<void> {
    await this.client.request("browser.ui.answer", { request_id, answer });
  }

  /** Watch a stream `openBrowserView` returned, and send it input. */
  openBrowserStream(stream_id: string, handlers: BrowserStreamHandlers): Promise<BrowserStream> {
    return this.client.openBrowserStream(stream_id, handlers);
  }

  private browserTabStep(tab: BrowserTab): BrowserTab {
    this.store.dispatch({ type: "browser", update: { type: "browser.tab.state", tab } });
    return tab;
  }
}
