// The Host this phone is controlling: one connection at a time, shared by the
// Hosts list, the Host bar and every tab of the Host shell. Choosing another
// Host closes the first. The connection mode and the worktree last opened from Workspaces
// are kept per Host across launches, and the Host itself is remembered to
// open again on launch.

import {
  ZwiimClientError,
  hasCapability,
  moveInLayout,
  stepTarget,
  type AgentType,
  type AgentUiEvent,
  type AgentUiOpened,
  type CloneStart,
  type ConnectionMode,
  type GithubRepoPage,
  type HostHello,
  type HostStore,
  type LayoutRef,
  type LayoutTarget,
  type MergeMethod,
  type OpName,
  type OpParams,
  type ForkTarget,
  type OpResult,
  type OptionsRequest,
  type PrAutoMerged,
  type PrMerged,
  type PrState,
  type PromptBlock,
  type ResolveStarted,
  type ResolveStrategy,
  type RequestAnswer,
  type SessionOptions,
  type SessionRevertResult,
  type WorkspaceGroup,
  type WorkspaceInfo,
  type WorkspaceLayout,
} from "@zwiim/sdk";
import type { SurfaceAction } from "@zwiim/agent-ui";
import { forgetPaired, type HostEntry } from "./paired";
import type { Preferences, SecureStore, SessionsView } from "../platform/capabilities";
import { settleClones } from "./clone";
import {
  errorInfo,
  sameConnectionView,
  type ErrorInfo,
  type HostConnection,
  type HostConnectionView,
  type TerminalHold,
} from "./connection";
import { emptyGroup, withGroup } from "./layout";
import { COPY } from "../constants";

export interface CurrentHostState {
  host: HostEntry | null;
  /** The connection, once opened. */
  view: HostConnectionView | null;
  /** The host's `host.hello`, once live. */
  hello: HostHello | null;
  /** The connection could not be opened (this phone isn't paired with it). */
  openError: ErrorInfo | null;
  /** The host's workspaces and sessions, once the connection is open. */
  store: HostStore | null;
  /** The worktree last opened from Workspaces (New session's default), once chosen; kept per host. */
  workspaceId: string | null;
  /** The workspace groups folded on this phone. */
  foldedGroups: readonly string[];
  /** What the Sessions tab lists, kept per host. */
  sessionsView: SessionsView;
  /** Failed clones whose card was dismissed on this phone. */
  dismissedClones: ReadonlySet<string>;
}

export interface CurrentHostDeps {
  store: SecureStore;
  prefs: Preferences;
  /** A connection to a paired host in `mode`, not yet connected. */
  open(hostId: string, mode: ConnectionMode): Promise<HostConnection>;
}

const EMPTY: CurrentHostState = {
  host: null,
  view: null,
  hello: null,
  openError: null,
  store: null,
  workspaceId: null,
  foldedGroups: [],
  sessionsView: "workspaces",
  dismissedClones: new Set(),
};

export class CurrentHost {
  readonly #deps: CurrentHostDeps;
  #state: CurrentHostState = EMPTY;
  #connection: HostConnection | null = null;
  /** Settles when the layout writes asked for so far are answered, refused or not. */
  #layoutWrites: Promise<void> = Promise.resolve();
  /** Bumped on every open, so a late result of an earlier one is dropped. */
  #run = 0;
  /** `host.hello` was asked on this live connection. */
  #asked = false;
  readonly #listeners = new Set<() => void>();
  /** The session last on screen in each worktree of this host (in memory, as Desktop keeps it). */
  readonly #lastSession = new Map<string, string>();
  /** What's typed and not yet sent in each session of this host (in memory; never sent to the host). */
  readonly #drafts = new Map<string, string>();
  /** Clones started here with `choose`: the first one done becomes the selection. */
  readonly #chosen = new Set<string>();
  #unwatch: (() => void) | null = null;
  /** Who hears this host's Agent UI events, whichever connection is open. */
  readonly #agentUi = new Set<(event: AgentUiEvent) => void>();

  constructor(deps: CurrentHostDeps) {
    this.#deps = deps;
  }

  get state(): CurrentHostState {
    return this.#state;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Control `host`, keeping an existing connection to it. */
  async select(host: HostEntry): Promise<void> {
    if (this.#state.host?.host_id === host.host_id && this.#connection) {
      this.#set({ host });
      this.#connection.connect();
      return;
    }
    await this.open(host);
  }

  /** Control `host` over a new connection, read again from the store (after pairing). */
  async open(host: HostEntry): Promise<void> {
    const sameHost = this.#state.host?.host_id === host.host_id;
    if (!sameHost) {
      this.#lastSession.clear();
      this.#drafts.clear();
      this.#chosen.clear();
    }
    this.#drop();
    const run = ++this.#run;
    this.#set({ ...EMPTY, host, dismissedClones: sameHost ? this.#state.dismissedClones : EMPTY.dismissedClones });
    await this.#deps.prefs.setLastHost({ host_id: host.host_id, name: host.name });
    const [modes, chosen, folded, views] = await Promise.all([
      this.#deps.prefs.connectionModes(),
      this.#deps.prefs.workspaces(),
      this.#deps.prefs.foldedGroups(),
      this.#deps.prefs.sessionViews(),
    ]);
    const mode = modes[host.host_id] ?? "auto";
    if (run === this.#run && this.#state.workspaceId === null) this.#set({ workspaceId: chosen[host.host_id] ?? null });
    if (run === this.#run) this.#set({ foldedGroups: folded[host.host_id] ?? [], sessionsView: views[host.host_id] ?? "workspaces" });
    let connection: HostConnection;
    try {
      connection = await this.#deps.open(host.host_id, mode);
    } catch (e) {
      if (run === this.#run) this.#set({ openError: errorInfo(e) });
      return;
    }
    if (run !== this.#run) return connection.close();
    this.#connection = connection;
    const stopClones = connection.store.subscribe(() => this.#settleClones());
    const stopAgentUi = connection.onAgentUi((event) => {
      for (const l of [...this.#agentUi]) l(event);
    });
    this.#unwatch = () => {
      stopClones();
      stopAgentUi();
    };
    connection.subscribe((view) => this.#onView(run, view));
    this.#set({ view: connection.view, store: connection.store });
    connection.connect();
  }

  /** Use `mode` for the current host, now and on later launches. */
  async setMode(mode: ConnectionMode): Promise<void> {
    const host = this.#state.host;
    if (!host) return;
    await this.#deps.prefs.setConnectionMode(host.host_id, mode);
    this.#connection?.setMode(mode);
  }

  /** Try again now: reconnect, or reopen if opening failed. */
  retry(): void {
    if (this.#connection) {
      this.#connection.connect();
      this.#connection.resume();
    } else if (this.#state.host) void this.open(this.#state.host);
  }

  /**
   * Answer a session's pending request. The host then resolves it on the
   * session's stream, which updates the store; nothing is changed here first.
   * Resolves to the new session a plan was handed off to, else null.
   */
  async respond(session_id: string, request_id: string, answer: RequestAnswer): Promise<string | null> {
    const connection = this.#connection;
    if (!connection) throw new ZwiimClientError("network", COPY.notConnected);
    const result = await connection.request("session.respond", { session_id, request_id, ...answer });
    return result.session_id ?? null;
  }

  /** A session is on screen: stream it and load its transcript until hidden. */
  showSession(session_id: string): void {
    this.#connection?.showSession(session_id);
  }

  hideSession(session_id: string): void {
    this.#connection?.hideSession(session_id);
  }

  /** `session_id` is the one on screen in `workspace_id`: switching back to that worktree opens it. */
  rememberSession(workspace_id: string, session_id: string): void {
    this.#lastSession.set(workspace_id, session_id);
  }

  /** The session last on screen in a worktree, if any. */
  lastSession(workspace_id: string): string | null {
    return this.#lastSession.get(workspace_id) ?? null;
  }

  /** What's typed in a session's composer and not yet sent; "" when nothing is. */
  draft(session_id: string): string {
    return this.#drafts.get(session_id) ?? "";
  }

  /** Keep what's typed in one session's composer, apart from every other session's. */
  setDraft(session_id: string, text: string): void {
    if (text) this.#drafts.set(session_id, text);
    else this.#drafts.delete(session_id);
  }

  /**
   * Send a message to a session, with any files already uploaded. The host
   * echoes it on the session's stream. Once the host takes it, that session's
   * draft is cleared (unless more was typed since); a failed send keeps it.
   */
  async removeTranscript(session_id: string): Promise<void> {
    const connection = this.#connection;
    if (!connection) throw new ZwiimClientError("network", COPY.notConnected);
    await connection.removeTranscript(session_id);
  }

  async send(session_id: string, text: string, client_message_id: string, files: PromptBlock[] = []): Promise<void> {
    const connection = this.#connection;
    if (!connection) throw new ZwiimClientError("network", COPY.notConnected);
    await connection.send(session_id, text, client_message_id, files);
    if (this.draft(session_id).trim() === text) this.setDraft(session_id, "");
  }

  /**
   * Start a session where `params.workspace_id` says, never elsewhere. The
   * worktree last opened from Workspaces stays as it is; nothing is listed until the
   * host reports the session on its feed.
   */
  async startSession(params: OpParams<"session.start">): Promise<string> {
    return this.#opened().startSession(params);
  }

  /** Read which agents the host can run again. */
  async refreshAgents(): Promise<void> {
    await this.#opened().refreshAgents();
  }

  /** Stop the session's current turn. The host ends it on the session's stream. */
  async cancel(session_id: string): Promise<void> {
    const connection = this.#connection;
    if (!connection) throw new ZwiimClientError("network", COPY.notConnected);
    await connection.request("session.cancel", { session_id });
  }

  /**
   * Send the turn that could not reach the agent's provider again. The Host
   * answers on the session's stream, as for any message. Never retried.
   */
  async retrySession(session_id: string): Promise<void> {
    const connection = this.#connection;
    if (!connection) throw new ZwiimClientError("network", COPY.notConnected);
    await connection.retrySession(session_id);
  }

  /** Carry that turn into a new session; resolves to the new session's id. Never retried. */
  async retryInNewChat(session_id: string): Promise<string> {
    const connection = this.#connection;
    if (!connection) throw new ZwiimClientError("network", COPY.notConnected);
    return (await connection.request("session.retry_in_new_chat", { session_id })).session_id;
  }

  /**
   * Start a new session that finishes the plan this session stopped part way,
   * with another agent if asked (omit it for the session's own); resolves to
   * the new session's id. Never retried.
   */
  async continuePlan(session_id: string, agent?: AgentType): Promise<string> {
    const connection = this.#connection;
    if (!connection) throw new ZwiimClientError("network", COPY.notConnected);
    return (await connection.request("session.continue_plan", agent ? { session_id, agent } : { session_id })).session_id;
  }

  /** Read the session's history again, so the screen shows what the Host holds now. */
  reloadSession(session_id: string): void {
    this.#connection?.reloadSession(session_id);
  }

  /**
   * Stop a session's agent and its background work. The session and its
   * transcript stay; the host reports it not live, and the next send starts
   * the agent again. Never retried.
   */
  async stopSession(session_id: string): Promise<void> {
    await this.#opened().stopSession(session_id);
  }

  /** Delete a session and its transcript on the Host. Never retried. */
  async deleteSession(session_id: string): Promise<void> {
    await this.#opened().deleteSession(session_id);
  }

  /** An Agent UI surface as the agent last set it. */
  openAgentUi(session_id: string, surface_id: string): Promise<AgentUiOpened> {
    return this.#opened().openAgentUi(session_id, surface_id);
  }

  /** A button's event in an Agent UI surface, for the chat's agent. Never retried. */
  sendAgentUiAction(session_id: string, surface_id: string, action: SurfaceAction): Promise<void> {
    return this.#opened().sendAgentUiAction(session_id, surface_id, action);
  }

  /** Every Agent UI event from this host, across reconnects and host switches; returns the way to stop. */
  onAgentUi(listener: (event: AgentUiEvent) => void): () => void {
    this.#agentUi.add(listener);
    return () => this.#agentUi.delete(listener);
  }

  /**
   * Reset a session to before one of its messages: the files it started
   * with and, when asked and possible, the chat. A rewound chat arrives as
   * the session's next snapshot. Never retried.
   */
  async revertSession(session_id: string, turn_id: string, what: { files: boolean; chat: boolean }): Promise<SessionRevertResult> {
    return this.#opened().revertSession(session_id, turn_id, what);
  }

  /** Start a new session from one of a session's turns (a chat's into the worktree `workspace_id`). Never retried. */
  async forkSession(session_id: string, turn_id: string, target: ForkTarget, workspace_id?: string): Promise<OpResult<"session.fork">> {
    return this.#opened().forkSession(session_id, turn_id, target, workspace_id);
  }

  /**
   * Merge a workspace's pull request now, pinned to the head the phone shows:
   * the Host refuses a PR that moved since (`pr_changed`) or that GitHub would
   * not merge now (`not_mergeable`). The feed then reports it merged. Never retried.
   */
  async mergePr(workspace_id: string, pr: PrState, method?: MergeMethod): Promise<PrMerged> {
    return this.#opened().mergePr(workspace_id, pr, method);
  }

  /**
   * Leave the merge to GitHub once its requirements are met, pinned to the head
   * the phone shows, or stop it. `merged` when GitHub would merge it now;
   * `auto_merge_disabled` when the repository doesn't allow it. GitHub keeps it
   * on across this user's later pushes. Never retried.
   */
  async setPrAutoMerge(workspace_id: string, pr: PrState, enabled: boolean, method?: MergeMethod): Promise<PrAutoMerged> {
    return this.#opened().setPrAutoMerge(workspace_id, pr, enabled, method);
  }

  /**
   * Hand a worktree's merge conflicts to `session_id`: the Host checkpoints,
   * then starts a turn there that merges (or rebases) the base and resolves
   * them. It refuses while any agent works in the worktree or once nothing
   * conflicts. Never retried.
   */
  async resolveConflicts(workspace_id: string, session_id: string, strategy?: ResolveStrategy): Promise<ResolveStarted> {
    return this.#opened().resolveConflicts(workspace_id, session_id, strategy);
  }

  /**
   * After pull request `number` merged, move the worktree in place to a new
   * branch from the PR's base; its sessions and terminals stay, and so does
   * the chosen worktree. The Host refuses while an agent works there (`workspace_busy`), with
   * uncommitted changes (`workspace_dirty`), or unless GitHub says it merged
   * this branch's head. Never retried.
   */
  async continueWorkspace(workspace_id: string, number: number): Promise<WorkspaceInfo> {
    return this.#opened().continueWorkspace(workspace_id, number);
  }

  /**
   * Change a session's model, effort or mode between turns. The host applies
   * it to the agent (or keeps it for the agent's next start) and reports the
   * options now in effect, which replace the ones shown. Never retried.
   */
  async setSessionOptions(session_id: string, request: OptionsRequest): Promise<SessionOptions> {
    return this.#opened().setSessionOptions(session_id, request);
  }

  /** Move a fork to another agent before its first message (`session.set_agent`). Never retried. */
  async setSessionAgent(session_id: string, agent: AgentType, request: OptionsRequest): Promise<SessionOptions> {
    return this.#opened().setSessionAgent(session_id, agent, request);
  }

  /** A read of the host (its files, its Git state), over the open connection. */
  async request<O extends OpName>(op: O, params: OpParams<O>, opts?: { timeoutMs?: number }): Promise<OpResult<O>> {
    return this.#opened().request(op, params, opts);
  }

  /** Remember `workspace_id` as the worktree last opened (New session's default), now and on later launches. */
  chooseWorkspace(workspace_id: string): void {
    this.#set({ workspaceId: workspace_id });
    const host = this.#state.host;
    if (host) void this.#deps.prefs.setWorkspace(host.host_id, workspace_id).catch(() => {});
  }

  /**
   * Add a folder under the host's home as a workspace (the Host makes a plain
   * folder a repository with its first commit), and choose it in a new
   * worktree, as Desktop opens a repository it adds. If the worktree fails the
   * workspace stays added and `worktreeError` says why. `choose: false` (New
   * session) adds it without changing the chosen worktree. `allowLarge`: the user confirmed a
   * `large_folder` refusal.
   */
  async addWorkspaceAt(
    home_path: string[],
    { choose = true, allowLarge = false }: { choose?: boolean; allowLarge?: boolean } = {},
  ): Promise<{ workspace: WorkspaceInfo; worktreeError: unknown }> {
    const workspace = await this.#opened().addWorkspaceAt(home_path, { allowLarge });
    let worktreeError: unknown = null;
    if (choose) {
      this.chooseWorkspace(workspace.workspace_id);
      await this.createWorktree(workspace.workspace_id).catch((e: unknown) => {
        worktreeError = e;
      });
    }
    return { workspace, worktreeError };
  }

  /**
   * Create a worktree of a root workspace from its current branch, and show it
   * as the chosen worktree. `choose: false` (New session) creates it without changing that.
   */
  async createWorktree(root_workspace_id: string, { choose = true }: { choose?: boolean } = {}): Promise<WorkspaceInfo> {
    const workspace = await this.#opened().createWorktree(root_workspace_id);
    if (choose) this.chooseWorkspace(workspace.workspace_id);
    return workspace;
  }

  /**
   * A new worktree of a root, as Desktop's click makes one: a plain folder or
   * a repository with no commits is made a repository with its first commit
   * first (locally; the phone has no publish dialog), then branched. A large
   * folder is refused with `large_folder` until `allowLarge`.
   */
  async openWorktree(
    root_workspace_id: string,
    { choose = true, allowLarge = false }: { choose?: boolean; allowLarge?: boolean } = {},
  ): Promise<WorkspaceInfo> {
    const connection = this.#opened();
    if (hasCapability(connection.view.compat, "workspace.publish")) {
      const inspection = await connection.inspectRoot(root_workspace_id);
      if (inspection.git === "none" || (inspection.git === "no_origin" && inspection.first_commit)) {
        await connection.addRoot(root_workspace_id, { allowLarge });
      }
    }
    return this.createWorktree(root_workspace_id, { choose });
  }

  /** One page of the Host's GitHub repositories; `refresh` skips the Host's cache. */
  async githubRepos(page?: number, refresh?: boolean): Promise<GithubRepoPage> {
    return this.#opened().githubRepos(page, refresh);
  }

  /**
   * Clone a GitHub repository on the Host. With `choose` (the default), its
   * worktree becomes the selection once the clone is done. A repository
   * already added replies with its root and starts nothing.
   */
  async startClone(owner: string, name: string, { choose = true }: { choose?: boolean } = {}): Promise<CloneStart> {
    const host_id = this.#state.host?.host_id;
    const started = await this.#opened().cloneWorkspace(owner, name);
    if (choose && "clone_id" in started && this.#state.host?.host_id === host_id) {
      this.#chosen.add(started.clone_id);
      // It may already be done: the feed can beat the reply.
      this.#settleClones();
    }
    return started;
  }

  /** Stop a clone; `false` once it is past cloning (it then finishes). */
  async cancelClone(clone_id: string): Promise<boolean> {
    return this.#opened().cancelClone(clone_id);
  }

  /** Hide a failed clone's card on this phone. */
  dismissClone(clone_id: string): void {
    if (this.#state.dismissedClones.has(clone_id)) return;
    this.#set({ dismissedClones: new Set([...this.#state.dismissedClones, clone_id]) });
  }

  /**
   * Remove a worktree. The host refuses while agents or terminals run there
   * (`workspace_busy`, even with `force`) and, without `force`, while it has
   * uncommitted changes. The chosen worktree moves to its workspace if it was this one.
   */
  async removeWorktree(workspace_id: string, opts: { force?: boolean } = {}): Promise<void> {
    const parent = this.#state.store?.getState().workspaces?.find((w) => w.workspace_id === workspace_id)?.parent_workspace_id;
    await this.#opened().removeWorktree(workspace_id, opts);
    if (this.#state.workspaceId === workspace_id && parent) this.chooseWorkspace(parent);
  }

  /**
   * Remove a workspace (a repository or a plain folder) and archive its
   * worktrees; its folder on the host is left as it is. Refused like
   * `removeWorktree`. The chosen worktree moves to another workspace if it was in this one.
   */
  async removeWorkspace(workspace_id: string, opts: { force?: boolean } = {}): Promise<void> {
    const open = (this.#state.store?.getState().workspaces ?? []).filter((w) => !w.removed);
    const gone = new Set([workspace_id, ...open.filter((w) => w.parent_workspace_id === workspace_id).map((w) => w.workspace_id)]);
    await this.#opened().removeWorkspace(workspace_id, opts);
    const next = open.find((w) => w.kind === "root" && !gone.has(w.workspace_id));
    if (this.#state.workspaceId !== null && gone.has(this.#state.workspaceId) && next) this.chooseWorkspace(next.workspace_id);
  }

  /** Fold or open a workspace group on this phone. Groups since deleted are forgotten here. */
  foldGroup(group_id: string, folded: boolean): void {
    const listed = this.#state.store?.getState().layout?.entries ?? [];
    const others = this.#state.foldedGroups.filter(
      (id) => id !== group_id && listed.some((e) => e.kind === "group" && e.group_id === id),
    );
    const foldedGroups = folded ? [...others, group_id] : others;
    this.#set({ foldedGroups });
    const host = this.#state.host;
    if (host) void this.#deps.prefs.setFoldedGroups(host.host_id, foldedGroups).catch(() => {});
  }

  /** Show workspaces' sessions or chats on the Sessions tab; kept for this host. */
  chooseSessionsView(sessionsView: SessionsView): void {
    this.#set({ sessionsView });
    const host = this.#state.host;
    if (host) void this.#deps.prefs.setSessionsView(host.host_id, sessionsView).catch(() => {});
  }

  /** Make a workspace group. It lands at the end of the top level. */
  async createWorkspaceGroup(name: string): Promise<WorkspaceGroup> {
    return this.#opened().createWorkspaceGroup(name);
  }

  async renameWorkspaceGroup(group_id: string, name: string): Promise<void> {
    await this.#opened().renameWorkspaceGroup(group_id, name);
  }

  /** Delete a workspace group; its repositories stay on the host, in place. */
  async deleteWorkspaceGroup(group_id: string): Promise<void> {
    await this.#opened().deleteWorkspaceGroup(group_id);
  }

  /**
   * Build a layout write once those before it are answered, and send it. The
   * Host takes a whole layout, so each one has to carry the one before. Says
   * whether anything went out.
   */
  #writeLayout(build: (layout: WorkspaceLayout) => WorkspaceLayout | null): Promise<boolean> {
    const write = this.#layoutWrites.then(async () => {
      const layout = this.#connection?.latestLayout();
      const next = layout && build(layout);
      if (next) await this.#opened().setWorkspaceLayout(next);
      return Boolean(next);
    });
    this.#layoutWrites = write.then(
      () => {},
      () => {},
    );
    return write;
  }

  /**
   * Move something in the workspace layout, from the layout as it stands then.
   * A move that is void by then sends nothing. The feed brings the result.
   */
  async moveInLayout(source: LayoutRef, target: LayoutTarget): Promise<void> {
    await this.#writeLayout((layout) => moveInLayout(layout, source, target));
  }

  /** Move up (-1) or down (1) past the neighbor there is by then; nothing at the ends. */
  async stepInLayout(source: LayoutRef, by: -1 | 1): Promise<void> {
    await this.#writeLayout((layout) => {
      const target = stepTarget(layout, source, by);
      return target && moveInLayout(layout, source, target);
    });
  }

  /**
   * Make a group and move `source` into it, ahead of the layout that lists it.
   * These are two writes: when the move fails the group stays, and the next try
   * moves into it. A move that sent nothing is a failure, or the sheet would
   * close on an empty group.
   */
  async moveToNewGroup(source: LayoutRef, name: string): Promise<void> {
    const layout = this.#connection?.latestLayout();
    const group = (layout && emptyGroup(layout, name)) ?? (await this.createWorkspaceGroup(name));
    const target: LayoutTarget = { at: "into", group_id: group.group_id };
    const sent = await this.#writeLayout((latest) => moveInLayout(withGroup(latest, group), source, target));
    if (!sent) throw new Error(`Nothing moved into ${name}`);
  }

  /** A terminal is on screen: its emulator, streamed until released. None before a connection opens. */
  openTerminal(terminal_id: string): TerminalHold | null {
    return this.#connection?.openTerminal(terminal_id) ?? null;
  }

  /** Start a terminal in a workspace. The host lists it on its feed. */
  async spawnTerminal(workspace_id: string): Promise<string> {
    return this.#opened().spawnTerminal(workspace_id);
  }

  /** Type into a terminal. */
  async writeTerminal(terminal_id: string, data: string): Promise<void> {
    await this.#opened().writeTerminal(terminal_id, data);
  }

  /** End a terminal's process. */
  async killTerminal(terminal_id: string): Promise<void> {
    await this.#opened().killTerminal(terminal_id);
  }

  /** When this phone first saw a request still pending. */
  requestSeenAt = (request_id: string): number | null => this.#connection?.requestSeenAt(request_id) ?? null;

  /** The app is in the foreground again: skip the rest of the backoff, or move a Cloud connection to the LAN. */
  resume(): void {
    this.#connection?.resume();
  }

  /** Stop controlling any host, and forget the last one (signing out). */
  async clear(): Promise<void> {
    this.#drop();
    this.#chosen.clear();
    this.#run++;
    this.#set(EMPTY);
    await this.#deps.prefs.setLastHost(null);
  }

  #onView(run: number, view: HostConnectionView): void {
    if (run !== this.#run) return;
    // Every feed update bumps the event count; the screens reading this state need only the rest.
    if (this.#state.view && sameConnectionView(this.#state.view, view)) return;
    const host = this.#state.host!;
    if (view.status !== "live") {
      this.#asked = false;
      this.#set({ view, hello: null });
    } else {
      this.#set({ view });
      if (!this.#asked) {
        this.#asked = true;
        this.#connection?.request("host.hello", {}).then(
          (hello) => run === this.#run && this.#set({ hello }),
          () => {},
        );
      }
    }
    // The host no longer trusts this phone: its pairing is gone for good.
    if (view.error?.code === "device_refused" && host.paired) {
      this.#set({ host: { ...host, paired: false } });
      void forgetPaired(this.#deps.store, this.#deps.prefs, host.host_id).catch(() => {});
    }
  }

  #opened(): HostConnection {
    if (!this.#connection) throw new ZwiimClientError("network", COPY.notConnected);
    return this.#connection;
  }

  /** Select the worktree of a chosen clone once it is done. Reads the connection's store: it can change before `#set`. */
  #settleClones(): void {
    if (this.#chosen.size === 0 || !this.#connection) return;
    const { done, left } = settleClones(this.#connection.store.getState().clones, [...this.#chosen]);
    this.#chosen.clear();
    for (const id of left) this.#chosen.add(id);
    for (const job of done) {
      const id = job.worktree_id ?? job.workspace_id;
      if (id) this.chooseWorkspace(id);
    }
  }

  #drop(): void {
    this.#asked = false;
    this.#unwatch?.();
    this.#unwatch = null;
    this.#connection?.close();
    this.#connection = null;
  }

  #set(patch: Partial<CurrentHostState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const l of [...this.#listeners]) l();
  }
}
