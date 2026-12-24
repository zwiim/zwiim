// The app's connection to one paired host: the SDK's `HostClient` over its
// `ConnectionManager`, which alone chooses between the direct LAN path and
// the Cloud relay by the mode. Screens read a `HostConnectionView` and call
// these methods; they never pick a transport. The host's state (workspaces,
// sessions, their live views) is the SDK's `HostStore`, kept by its
// `HostController`; it outlives a change of mode and is rebuilt from the
// host on every connect.

import {
  activeConnection,
  ConnectionManager,
  createHostStore,
  followNetwork,
  HostClient,
  HostController,
  isClientError,
  ZwiimClientError,
  type ActiveConnection,
  type BackoffOptions,
  type ClientInfo,
  type CloneStart,
  type Compatibility,
  type CloudClient,
  type ConnectionMode,
  type ConnectionStatus,
  type ConnectProgress,
  type GithubRepoPage,
  type HostLanEndpoint,
  type HostStore,
  type MergeMethod,
  type NetworkSignal,
  type OpName,
  type OpParams,
  type ForkTarget,
  type OpResult,
  type TicketSource,
  type AgentType,
  type AgentUiEvent,
  type AgentUiOpened,
  type OptionsRequest,
  type PrAutoMerged,
  type PrMerged,
  type PrState,
  type PromptBlock,
  type ResolveStarted,
  type ResolveStrategy,
  type SessionOptions,
  type SessionRevertResult,
  type WorkspaceGroup,
  type WorkspaceInfo,
  type WorkspaceLayout,
  type WorkspaceInspection,
} from "@zwiim/sdk";
import type { SurfaceAction } from "@zwiim/agent-ui";
import type { LanAccess } from "../platform/capabilities";
import { SessionFollower } from "../sessions/follow";
import { TerminalScreen } from "../terminal/screen";
import { COPY } from "../constants";

export interface HostConnectionConfig {
  hostId: string;
  /** Pinned at pairing. */
  hostStaticPubkey: string;
  /** This device's X25519 secret, read from the secure store for this connection. */
  deviceSecret: Uint8Array;
  /** The relay path; none without an account. */
  cloud: CloudClient | null;
  /** A Cloud ticket asked for ahead of time, for the first relay connection. */
  ticket?: TicketSource | null;
  /** The direct path; none where the phone cannot reach the LAN. */
  lan: LanAccess | null;
  /**
   * Where the host last said it can be dialed on its network, and where to
   * keep what it says next: asked on every connect. Absent: the direct
   * path's endpoint comes from `lan` alone.
   */
  lanEndpoint?: LanEndpointRecord;
  mode?: ConnectionMode;
  /** Which network the phone is on: no LAN attempt on mobile data, and a change reconnects or moves to the LAN at once. */
  network?: NetworkSignal | null;
  /** This app, as it introduces itself in `host.hello`. */
  client?: ClientInfo;
  /** Tests: faster timings. */
  tuning?: { backoff?: BackoffOptions; timeoutMs?: number; lanRetry?: BackoffOptions };
}

/** The host's LAN endpoint as this phone last heard it (`ReportedEndpoint`). */
export interface LanEndpointRecord {
  readonly known: HostLanEndpoint | null;
  report(endpoint: HostLanEndpoint | null): Promise<void>;
}

/** A failure, as the app shows it. */
export interface ErrorInfo {
  code: string;
  message: string;
}

/** What a screen shows about the connection. */
export interface HostConnectionView {
  mode: ConnectionMode;
  status: ConnectionStatus;
  /** `lan` / `relay` while live. */
  active: ActiveConnection;
  hostId: string | null;
  error: ErrorInfo | null;
  /** Host feed updates received (snapshots and events). */
  events: number;
  /** While reconnecting: when the next attempt starts (ms since the epoch). */
  retryAt: number | null;
  /** Whether this phone knows where to dial the host directly. */
  lanKnown: boolean;
  /** The SDK's verdict on this app and the host; null before the handshake. */
  compat: Compatibility | null;
  /** How far the connect under way has got; null when none is, or once the tunnel is up. */
  progress: ConnectProgress | null;
  /** Whether the connection to the host is open, from before the client is live. */
  transportOpen: boolean;
}

/**
 * Whether two views say the same, counting events only as none or some: the count changes on every feed update,
 * and only the dev screen shows it, so screens re-render for the rest and for the feed's first update.
 */
export function sameConnectionView(a: HostConnectionView, b: HostConnectionView): boolean {
  return (Object.keys(a) as (keyof HostConnectionView)[]).every((k) =>
    k === "events" ? (a.events > 0) === (b.events > 0) : a[k] === b[k],
  );
}

/** A view's hold on a terminal's emulator; let go when the view goes. */
export interface TerminalHold {
  screen: TerminalScreen;
  release(): void;
}

/** Any failure as a code and message; codes are the SDK's. */
export function errorInfo(e: unknown): ErrorInfo {
  if (isClientError(e)) return { code: e.code, message: e.message };
  return { code: "internal", message: e instanceof Error ? e.message : String(e) };
}

export class HostConnection {
  readonly #config: HostConnectionConfig;
  #mode: ConnectionMode;
  #manager: ConnectionManager | null = null;
  #client: HostClient | null = null;
  #controller: HostController | null = null;
  #follower: SessionFollower | null = null;
  readonly #store: HostStore = createHostStore();
  readonly #requestsSeen = new Map<string, number>();
  readonly #shown = new Set<string>();
  /** Terminals on screen: each one's emulator and how many views hold it. */
  readonly #terminals = new Map<string, { screen: TerminalScreen; holds: number }>();
  /** Per terminal, the last input sent: input goes to the host in order. */
  readonly #input = new Map<string, Promise<unknown>>();
  #unsubscribe: (() => void)[] = [];
  #events = 0;
  #retryAt: number | null = null;
  #view: HostConnectionView;
  readonly #listeners = new Set<(view: HostConnectionView) => void>();
  /** Who hears agents show, update and delete Agent UI surfaces, across reconnects. */
  readonly #agentUi = new Set<(event: AgentUiEvent) => void>();
  #closed = false;

  constructor(config: HostConnectionConfig) {
    this.#config = config;
    this.#mode = config.mode ?? "auto";
    this.#view = this.#compute();
  }

  get view(): HostConnectionView {
    return this.#view;
  }

  /** The host's state as this connection last heard it. */
  get store(): HostStore {
    return this.#store;
  }

  /** When this phone first saw a request that is still pending. */
  requestSeenAt(request_id: string): number | null {
    return this.#requestsSeen.get(request_id) ?? null;
  }

  subscribe(listener: (view: HostConnectionView) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Use `mode` from now on; an open connection is reopened by it. */
  setMode(mode: ConnectionMode): void {
    if (mode === this.#mode || this.#closed) return;
    const wasOn = !!this.#client && this.#client.state.status !== "disconnected";
    this.#teardown();
    this.#mode = mode;
    this.#update();
    if (wasOn) this.connect();
  }

  /** Connect (or retry after a terminal failure). No-op while connecting or live. */
  connect(): void {
    if (this.#closed) return;
    this.#ensure().start();
  }

  /** Close the connection. The host and its sessions are unaffected. */
  disconnect(): void {
    this.#client?.stop();
  }

  /** The app came back to the foreground: reconnect now, or on the Cloud look for the host on the LAN now. */
  resume(): void {
    this.#client?.retryNow();
    this.#manager?.foreground();
  }

  /** A session is on screen: stream it and load its transcript, on this and later connections. */
  showSession(session_id: string): void {
    if (this.#follower) this.#follower.show(session_id);
    else this.#shown.add(session_id);
  }

  hideSession(session_id: string): void {
    if (this.#follower) this.#follower.hide(session_id);
    else this.#shown.delete(session_id);
  }

  /** Read a shown session's history again, for when the Host refused something its view still offered. */
  reloadSession(session_id: string): void {
    this.#controller?.openSession(session_id);
  }

  /**
   * A terminal is on screen: stream it into its emulator, on this and later
   * connections, until every view holding it has let go.
   */
  openTerminal(terminal_id: string): TerminalHold {
    let held = this.#terminals.get(terminal_id);
    if (held) held.holds++;
    else {
      held = { screen: new TerminalScreen(), holds: 1 };
      this.#terminals.set(terminal_id, held);
      this.#controller?.attachTerminal(terminal_id);
    }
    let released = false;
    return {
      screen: held.screen,
      release: () => {
        if (released) return;
        released = true;
        this.#release(terminal_id);
      },
    };
  }

  /** Add the folder named by its folder names under the host's home (`workspace.add`); never retried. */
  async addWorkspaceAt(home_path: string[], opts: { allowLarge?: boolean } = {}): Promise<WorkspaceInfo> {
    return this.#live().addWorkspaceAt(home_path, opts);
  }

  /** What a root is on disk: Git state, and what a first commit would hold (`workspace.inspect`). */
  async inspectRoot(workspace_id: string): Promise<WorkspaceInspection> {
    return this.#live().inspectRoot(workspace_id);
  }

  /** Make a listed root a repository with a first commit (`workspace.add`); never retried. */
  async addRoot(workspace_id: string, opts: { allowLarge?: boolean } = {}): Promise<WorkspaceInfo> {
    return this.#live().addRoot(workspace_id, opts);
  }

  /** Create a worktree of a root workspace from its current branch; never retried. */
  async createWorktree(root_workspace_id: string): Promise<WorkspaceInfo> {
    return this.#live().createWorktree(root_workspace_id);
  }

  /** One page of the repositories the Host's GitHub account can see (`github.repos`); `refresh` skips the Host's cache. */
  async githubRepos(page?: number, refresh?: boolean): Promise<GithubRepoPage> {
    return this.#live().githubRepos(page, refresh);
  }

  /** Clone `owner/name` on the Host (`workspace.clone`); never retried. Progress arrives as `clones` state. */
  async cloneWorkspace(owner: string, name: string): Promise<CloneStart> {
    return this.#live().cloneWorkspace(owner, name);
  }

  /** Stop a clone (`workspace.clone_cancel`); `false` once it is past cloning. Never retried. */
  async cancelClone(clone_id: string): Promise<boolean> {
    return this.#live().cancelClone(clone_id);
  }

  /** Remove a worktree (`workspace.remove_worktree`); never retried. The host may refuse it. */
  async removeWorktree(workspace_id: string, opts: { force?: boolean } = {}): Promise<void> {
    await this.#live().removeWorktree(workspace_id, opts);
  }

  /** Remove a workspace and archive its worktrees (`workspace.remove`); never retried. The host may refuse it. */
  async removeWorkspace(workspace_id: string, opts: { force?: boolean } = {}): Promise<void> {
    await this.#live().removeWorkspace(workspace_id, opts);
  }

  /** Make a workspace group (`workspace.group_create`). The layout follows on the feed. */
  async createWorkspaceGroup(name: string): Promise<WorkspaceGroup> {
    return this.#live().createWorkspaceGroup(name);
  }

  /** Rename a workspace group (`workspace.group_rename`). */
  async renameWorkspaceGroup(group_id: string, name: string): Promise<void> {
    await this.#live().renameWorkspaceGroup(group_id, name);
  }

  /** Delete a workspace group (`workspace.group_delete`); its repositories stay, in place. */
  async deleteWorkspaceGroup(group_id: string): Promise<void> {
    await this.#live().deleteWorkspaceGroup(group_id);
  }

  /** Send the workspace layout (`workspace.layout_set`). The Host reconciles it and answers on the feed. */
  async setWorkspaceLayout(layout: WorkspaceLayout): Promise<void> {
    await this.#live().setWorkspaceLayout(layout);
  }

  /** What the next layout write builds on. The feed's layout trails an answered write. */
  latestLayout(): WorkspaceLayout | null {
    return this.#controller?.latestLayout() ?? this.#store.getState().layout;
  }

  /** Start a terminal in a workspace (`terminal.spawn`); never retried. */
  async spawnTerminal(workspace_id: string): Promise<string> {
    return this.#live().spawnTerminal(workspace_id);
  }

  /**
   * Type into a terminal. Input is sent in order, one write after another.
   * Once a write fails, the input queued behind it fails too, unsent: it
   * may not have reached the shell, and later keys must not run without it.
   */
  async writeTerminal(terminal_id: string, data: string): Promise<void> {
    const controller = this.#live();
    const prev = this.#input.get(terminal_id) ?? Promise.resolve();
    const next = prev.then(() => controller.client.request("terminal.write", { terminal_id, data })).then(() => {});
    this.#input.set(terminal_id, next);
    // Drained: new input starts a fresh queue.
    const drained = () => {
      if (this.#input.get(terminal_id) === next) this.#input.delete(terminal_id);
    };
    next.then(drained, drained);
    return next;
  }

  /** End a terminal's process; the host then reports it exited. */
  async killTerminal(terminal_id: string): Promise<void> {
    await this.#live().client.request("terminal.kill", { terminal_id });
  }

  /**
   * Start a session (`session.start`); never retried. The controller opens
   * it at once, so its first prompt and the agent's reply stream in.
   */
  async startSession(params: OpParams<"session.start">): Promise<string> {
    return this.#live().startSession(params);
  }

  /** Stop a session's agent (`session.stop`), keeping the session; never retried. */
  async stopSession(session_id: string): Promise<void> {
    await this.#live().stopSession(session_id);
  }

  /** Delete a session (`session.delete`); the Host refuses while its agent works (`turn_in_progress`). Never retried. */
  async deleteSession(session_id: string): Promise<void> {
    await this.#live().deleteSession(session_id);
  }

  /** An Agent UI surface as the agent last set it (`agent_ui.open`). */
  openAgentUi(session_id: string, surface_id: string): Promise<AgentUiOpened> {
    return this.#live().openAgentUi(session_id, surface_id);
  }

  /** A button's event in an Agent UI surface, for the chat's agent (`agent_ui.action`). Never retried. */
  async sendAgentUiAction(session_id: string, surface_id: string, action: SurfaceAction): Promise<void> {
    await this.#live().sendAgentUiAction(session_id, surface_id, action);
  }

  /** Every `agent_ui` event; returns the way to stop. */
  onAgentUi(listener: (event: AgentUiEvent) => void): () => void {
    this.#agentUi.add(listener);
    return () => this.#agentUi.delete(listener);
  }

  /**
   * Reset a session to before history turn `turn_id` (`session.revert`):
   * its files and, where the Host and agent can, its chat. Never retried.
   */
  async revertSession(session_id: string, turn_id: string, what: { files: boolean; chat: boolean }): Promise<SessionRevertResult> {
    return this.#live().revertSession(session_id, turn_id, what);
  }

  /** Start a new session from history turn `turn_id` (`session.fork`); `workspace_id` is the worktree of target `worktree`. Never retried. */
  async forkSession(session_id: string, turn_id: string, target: ForkTarget, workspace_id?: string): Promise<OpResult<"session.fork">> {
    return this.#live().forkSession(session_id, turn_id, target, workspace_id);
  }

  /**
   * After pull request `number` merged, move the worktree to a new branch from
   * its base (`workspace.continue`); never retried. The store shows the new branch.
   */
  async continueWorkspace(workspace_id: string, number: number): Promise<WorkspaceInfo> {
    return this.#live().continueWorkspace(workspace_id, number);
  }

  /** Resolve a worktree's conflicts in a session's turn (`workspace.resolve_conflicts`); never retried. */
  async resolveConflicts(workspace_id: string, session_id: string, strategy?: ResolveStrategy): Promise<ResolveStarted> {
    return this.#live().resolveConflicts(workspace_id, session_id, strategy);
  }

  /** Merge the workspace's pull request at the head shown (`git.pr_merge`); never retried. */
  async mergePr(workspace_id: string, pr: PrState, method?: MergeMethod): Promise<PrMerged> {
    return this.#live().mergePr(workspace_id, pr, method);
  }

  /** Turn GitHub's auto-merge on at the head shown, or off (`git.pr_auto_merge`); never retried. */
  async setPrAutoMerge(workspace_id: string, pr: PrState, enabled: boolean, method?: MergeMethod): Promise<PrAutoMerged> {
    return this.#live().setPrAutoMerge(workspace_id, pr, enabled, method);
  }

  /**
   * Change a session's options between turns (`session.set_options`); never
   * retried. The store takes the options the host reports back.
   */
  async setSessionOptions(session_id: string, request: OptionsRequest): Promise<SessionOptions> {
    return this.#live().setSessionOptions(session_id, request);
  }

  /** Move a fork to another agent before its first message (`session.set_agent`). Never retried. */
  async setSessionAgent(session_id: string, agent: AgentType, request: OptionsRequest): Promise<SessionOptions> {
    return this.#live().setSessionAgent(session_id, agent, request);
  }

  /** Read the host's agents again (`agent.list`) into the store. */
  async refreshAgents(): Promise<void> {
    await this.#live().refreshAgents();
  }

  /** Send a prompt to a session (`session.send`), with any uploaded files after the text; never retried. */
  async send(session_id: string, text: string, client_message_id: string, files: PromptBlock[] = []): Promise<void> {
    const blocks: PromptBlock[] = text ? [{ type: "text", text }, ...files] : files;
    await this.#live().sendMessage({ session_id, blocks, client_message_id });
  }

  /** Take a fork's waiting transcript back; its next message goes without it. */
  async removeTranscript(session_id: string): Promise<void> {
    await this.#live().removeTranscript(session_id);
  }

  /** Send a session's failed can't-reach turn again (`session.retry`), re-attaching it if its agent was gone; never retried. */
  async retrySession(session_id: string): Promise<void> {
    await this.#live().retrySession(session_id);
  }

  /** A request to the host, over the open connection only. */
  async request<O extends OpName>(op: O, params: OpParams<O>, opts?: { timeoutMs?: number }): Promise<OpResult<O>> {
    const client = this.#client;
    const status = client?.state.status;
    // Incompatible: the SDK refuses with `update_required`, which says why.
    if (!client || (status !== "live" && status !== "incompatible")) {
      throw new ZwiimClientError("network", COPY.notConnected);
    }
    return client.request(op, params, opts);
  }

  /** Disconnect and stop reporting. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#teardown();
    this.#listeners.clear();
    for (const { screen } of this.#terminals.values()) screen.dispose();
    this.#terminals.clear();
  }

  #release(terminal_id: string): void {
    const held = this.#terminals.get(terminal_id);
    if (!held || --held.holds > 0) return;
    this.#terminals.delete(terminal_id);
    this.#input.delete(terminal_id);
    this.#controller?.detachTerminal(terminal_id);
    held.screen.dispose();
  }

  #live(): HostController {
    const controller = this.#controller;
    if (!controller || controller.client.state.status !== "live") {
      throw new ZwiimClientError("network", COPY.notConnected);
    }
    return controller;
  }

  #ensure(): HostClient {
    if (this.#client) return this.#client;
    const { tuning } = this.#config;
    const manager = new ConnectionManager({
      mode: this.#mode,
      hostId: this.#config.hostId,
      hostStaticPubkey: this.#config.hostStaticPubkey,
      deviceSecret: this.#config.deviceSecret,
      lan: this.#config.lan,
      cloud: this.#config.cloud,
      ticket: this.#config.ticket,
      network: this.#config.network,
      timeoutMs: tuning?.timeoutMs,
      lanRetry: tuning?.lanRetry,
    });
    const client = new HostClient({
      transport: manager,
      expectedHostId: this.#config.hostId,
      backoff: tuning?.backoff,
      client: this.#config.client,
    });
    this.#unsubscribe = [
      client.subscribe({
        connection: (state) => {
          this.#retryAt = state.retryInMs == null ? null : Date.now() + state.retryInMs;
          const connected = state.status === "live" && this.#view.status !== "live";
          this.#update();
          if (connected) this.#learnLanEndpoint(client);
        },
        feed: () => {
          this.#events++;
          this.#update();
        },
      }),
      manager.onPath(() => this.#update()),
      manager.onProgress(() => this.#update()),
      // A network change: reconnect now, or check a direct connection still answers.
      followNetwork(client, manager),
    ];
    const controller = new HostController(client, this.#store);
    this.#unsubscribe.push(
      controller.onTerminalOutput((id, out) => this.#terminals.get(id)?.screen.apply(out)),
      controller.onAgentUi((event) => {
        for (const l of [...this.#agentUi]) l(event);
      }),
    );
    for (const id of this.#terminals.keys()) controller.attachTerminal(id);
    this.#manager = manager;
    this.#client = client;
    this.#controller = controller;
    this.#follower = new SessionFollower(controller, this.#store, this.#requestsSeen, this.#shown);
    return client;
  }

  /**
   * Ask the host where to dial it directly next time. Best effort: a host
   * without the operation, or a dropped connection, leaves what is known.
   */
  #learnLanEndpoint(client: HostClient): void {
    const record = this.#config.lanEndpoint;
    if (!record) return;
    client
      .request("host.lan_endpoint", {})
      .then(async ({ endpoint }) => {
        if (this.#client !== client) return;
        await record.report(endpoint ?? null);
        this.#update();
      })
      .catch(() => {});
  }

  #teardown(): void {
    for (const off of this.#unsubscribe.splice(0)) off();
    this.#follower?.dispose();
    this.#controller?.dispose();
    this.#follower = null;
    this.#controller = null;
    this.#client?.stop();
    this.#manager?.close();
    this.#client = null;
    this.#manager = null;
    this.#retryAt = null;
  }

  #compute(): HostConnectionView {
    const state = this.#client?.state;
    const status = state?.status ?? "disconnected";
    return {
      mode: this.#mode,
      status,
      active: activeConnection(status, this.#manager?.path ?? null),
      hostId: state?.hostId ?? null,
      error: state?.error ?? null,
      events: this.#events,
      retryAt: this.#client ? this.#retryAt : null,
      lanKnown: !!this.#config.lan && (this.#config.lanEndpoint ? this.#config.lanEndpoint.known !== null : true),
      compat: state?.compat ?? null,
      progress: this.#manager?.progress ?? null,
      transportOpen: this.#manager?.connected ?? false,
    };
  }

  #update(): void {
    this.#view = this.#compute();
    for (const l of [...this.#listeners]) l(this.#view);
  }
}
