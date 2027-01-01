import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Code,
  Loader2,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Search,
  Settings,
  WifiOff,
  X,
} from "lucide-react";
import { previewKind } from "@zwiim/preview";
import {
  hasCapability,
  isClientError,
  openTarget,
  supportsFreeSessions,
  type ConnectionMode,
  type ConnectionPath,
  type DiffRequest,
  type HostController,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { CODE_LABEL, DRAG_TO_RESIZE, EDITOR_LABEL, FOLLOW_TABS, NEW_CHAT, NEW_SESSION, TERMINAL_BAR, TERMINAL_STEP, WIDE_CHAT } from "@/constants";
import { FileLinksContext } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Dialog } from "@/components/ui/dialog";
import { useDrawer } from "@/components/ui/drawer";
import { useAccount } from "@/lib/account";
import { useAppMenu } from "@/lib/app-menu";
import { stepZoom } from "@/lib/appearance";
import { useTurnAlerts } from "@/lib/attention";
import { bootHost, type BootOptions, type BootPhase } from "@/lib/boot";
import { openLink, VoiceContext, type NativeBridge } from "@/lib/bridge";
import { draggedFile } from "@/lib/file-drag";
import { errorMessage, HostProvider, RemoteHostContext, useController, useHost, useOnline } from "@/lib/host-context";
import {
  connectionMode,
  type ExplorerSection,
  editorLayout,
  hostChoice,
  inEditor,
  lastSelection,
  panelLayout,
  rememberConnectionMode,
  rememberEditorLayout,
  rememberHostChoice,
  rememberInEditor,
  rememberPanel,
  rememberSelection,
  rememberSidebar,
  rememberSidebarView,
  rememberWelcomed,
  rememberZoom,
  sidebarLayout,
  sidebarView,
  TERMINAL_MAX,
  TERMINAL_MIN,
  welcomed,
  zoom,
  type HostChoice,
  type PanelLayout,
  type SidebarLayout,
  type SidebarView,
} from "@/lib/prefs";
import { connectRemote } from "@/lib/remote";
import { LocalPairRequests, PairRequestPrompt } from "@/panels/PairRequestPrompt";
import { CENTER_MIN, CHAT_BESIDE, EDITOR_CHAT, EDITOR_RAIL, editorMode, EXPLORER, PANEL, panelRoom, SIDEBAR, shellMode, useWindowWidth, type PanelMode, type SideMode } from "@/lib/shell";
import { needingYou, nextNeedingYou } from "@/lib/jump";
import { hint, runCommand, shortcut, ShortcutsOn, useShortcut } from "@/lib/shortcuts";
import { Kbd } from "@/components/ui/kbd";
import { basename } from "@/lib/diff";
import { cn, plural } from "@/lib/utils";
import { ConnectionStatus, type RemoteLink } from "@/panels/ConnectionStatus";
import { AutomationsRow } from "@/panels/automations/AutomationsRow";
import { AutomationsView } from "@/panels/automations/AutomationsView";
import { RecordingProvider, useRecording } from "@/panels/automations/recording";
import { AUTOMATIONS_SHOWN } from "@/panels/automations/shown";
import { ControlCenter } from "@/panels/ControlCenter";
import { BrowserPanel, lastBrowserViewport, viewportOf } from "@/panels/BrowserPanel";
import { useBrowserAutoOpen } from "@/panels/browser-auto-open";
import { BrowserPipLayer } from "@/panels/BrowserPip";
import { DiffPanel, type DiffCount, type DiffFocus } from "@/panels/DiffPanel";
import { FilesPanel, FileView } from "@/panels/FilesPanel";
import { movedPath } from "@/panels/files/tree";
import { fileBlock, handToChat, type PageBlock } from "@/lib/page-handoff";
import { GitPanel } from "@/panels/GitPanel";
import { HostPathDialog, HostPicker, PairDialog, type PairTarget } from "@/panels/Hosts";
import { MergeCard } from "@/panels/merge/MergeCard";
import { PrPill } from "@/panels/merge/PrPill";
import { CommandPalette, type PaletteRequest } from "@/panels/palette/CommandPalette";
import { ShortcutSheet } from "@/panels/palette/ShortcutSheet";
import type { Scope } from "@/panels/palette/providers";
import { SessionPanel, type NewChatSeed } from "@/panels/SessionPanel";
import { SettingsDialog } from "@/panels/Settings";
import { OpenSettingsContext, type SettingsTarget } from "@/settings/open";
import { AgentsLibrary } from "@/panels/agents/AgentsLibrary";
import { Splash, SplashOver } from "@/panels/launch/Splash";
import { FirstRun } from "@/panels/launch/FirstRun";
import { ConnectionStrip, useConnectionStrip } from "@/panels/launch/ConnectionStrip";
import { BootFailure, RemoteOffline } from "@/panels/launch/Failures";
import { Home } from "@/panels/launch/Home";
import { OpenAgentsContext } from "@/panels/agents/open";
import { ArchivedBanner } from "@/panels/ArchiveWorktree";
import { Sidebar, type AddKind, type AddRequest, type ContinueRequest } from "@/panels/Sidebar";
import { TerminalElsewhere, TerminalPanel, type TerminalPlace } from "@/panels/TerminalPanel";
import { TerminalActionsContext, webAddress, type TerminalActions } from "@/panels/terminal/actions";
import { AgentTerminalsContext, useAgentTerminalsState } from "@/panels/AgentTerminal";
import { UpdateCard, useUpdates } from "@/panels/UpdateCard";
import { BROWSER_TAB, CenterTabs, docKey, GIT_TAB, PAGE_NAMES, TERMINAL_TAB, type OpenDoc, type PageTab } from "@/panels/center/tabs";
import { ChatAnnouncements } from "@/panels/chats/ChatAnnouncements";
import { ChatList } from "@/panels/chats/ChatList";
import { ChatsCenter } from "@/panels/chats/ChatsCenter";
import { MoveDialog } from "@/panels/chats/MoveDialog";
import { ViewSwitch } from "@/panels/chats/ViewSwitch";
import { focusArea, nextArea } from "@/panels/editor/areas";
import { ChatHead } from "@/panels/editor/ChatHead";
import { ColumnEdge } from "@/panels/editor/ColumnEdge";
import { editedFile, useChangedOnDisk, useFollow } from "@/panels/editor/drive/follow";
import { useReview } from "@/panels/editor/review/store";
import { ChangedPlace, FollowButton } from "@/panels/editor/drive/FollowButton";
import { moveRequests, useEditRequest } from "@/panels/editor/drive/requests";
import { besides, proposedFiles } from "@/panels/editor/drive/proposal";
import { isAsking, useIsAsking } from "@/panels/editor/drive/selection";
import { EditorGit } from "@/panels/editor/EditorGit";
import { EditorRail, type Tool } from "@/panels/editor/EditorRail";
import { EditorStatus } from "@/panels/editor/EditorStatus";
import { EditorTabs } from "@/panels/editor/EditorTabs";
import { EditorTitle } from "@/panels/editor/EditorTitle";
import { EditorTerminal, useHasTerminal } from "@/panels/editor/EditorTerminal";
import { Explorer, type OpenFrom } from "@/panels/editor/Explorer";
import { useDocHistory } from "@/panels/editor/history";
import { SessionPicker } from "@/panels/editor/SessionPicker";
import { SwitchView } from "@/panels/editor/SwitchView";
import { setPacks } from "@/panels/editor/code/snippets";
import { useSnippetPacks } from "@/lib/extensions";

const LOCAL: HostChoice = { kind: "local" };
const sameChoice = (a: HostChoice, b: HostChoice) =>
  a.kind === b.kind && (a.kind === "local" || a.hostId === (b as { hostId: string }).hostId);
const choiceKey = (c: HostChoice) => (c.kind === "local" ? "local" : `remote:${c.hostId}`);

/** The kinds of file that open as numbered lines. */
const LINED: ReadonlySet<ReturnType<typeof previewKind>> = new Set(["text", "html"]);

/**
 * A host on another computer, directly or through the account's Cloud as
 * `mode` says. Throws when this computer cannot reach it at all (no way to
 * in this build, not paired): the window then shows this computer's host
 * instead.
 */
async function bootRemote(
  bridge: NativeBridge,
  hostId: string,
  mode: ConnectionMode,
  onPhase: (p: BootPhase) => void,
  onPath: (path: ConnectionPath | null) => void,
): Promise<HostController> {
  onPhase({ phase: "discovering" });
  const remote = bridge.remote;
  const status = await bridge.accountStatus();
  // Local only never contacts the Cloud.
  const cloudUrl = mode === "local" ? null : (status.cloud_url ?? null);
  const lan = mode !== "cloud" && Boolean(remote?.lan);
  if (!remote || (!cloudUrl && !lan)) throw new Error("Remote hosts are not available in this build");
  const { controller, manager } = await connectRemote(remote, cloudUrl, hostId, mode);
  manager.onPath(onPath);
  onPhase({ phase: "ready", controller });
  return controller;
}

export function App({ bridge, bootOptions }: { bridge: NativeBridge; bootOptions?: BootOptions }) {
  const [choice, setChoice] = useState<HostChoice>(() => (bridge.remote ? hostChoice() : LOCAL));
  const [boot, setBoot] = useState<BootPhase>({ phase: "discovering" });
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<ConnectionMode>(connectionMode);
  /** The path the remote host's connection takes now. */
  const [path, setPath] = useState<ConnectionPath | null>(null);
  /** The pairing dialog, when open. */
  const [pairing, setPairing] = useState<PairTarget | null>(null);
  /** The pairing dialog is pairing (a new link then waits its turn: it is dropped). */
  const pairingBusy = useRef(false);
  /** The remote Mac can't be reached: its screen covers the workbench, which is inert meanwhile. */
  const [unreachable, setUnreachable] = useState(false);
  /** Why the window showed this Mac instead of the remote one chosen (never silently, spec §9.2.7). */
  const [notice, setNotice] = useState<string | null>(null);
  /** The splash, shown once as the window opens (spec §9.2.1); a later host switch shows the plain wait. */
  const [splash, setSplash] = useState(true);
  // The macOS menu bar, from the shortcut registry; its items follow what the workbench runs.
  useAppMenu(bridge.menu);
  // A `zwiim://pair` link opened on this Mac (also the one that launched the app, or one that
  // arrives while it starts): the pairing dialog shows what it pairs with, and pairs only when asked.
  useEffect(() => {
    void bridge.pairLinks
      ?.listen((link) => {
        // A pairing already under way finishes first; the link is dropped.
        if (pairingBusy.current) return;
        setSplash(false);
        setPairing({ link });
      })
      .catch(() => {});
  }, [bridge]);

  /**
   * Show another host. The current connection is closed and its state
   * dropped with it; nothing carries over between hosts.
   */
  const shown = useRef(choice);
  shown.current = choice;
  const choose = useCallback((next: HostChoice) => {
    if (sameChoice(shown.current, next)) return;
    setSplash(false);
    rememberHostChoice(next);
    setBoot({ phase: "discovering" });
    setChoice(next);
  }, []);

  /** This Mac's own Host, for its pairing prompt while another Mac is shown. */
  const connectLocal = useCallback(() => bootHost(bridge, () => {}, bootOptions), [bridge, bootOptions]);

  const chooseMode = useCallback((next: ConnectionMode) => {
    rememberConnectionMode(next);
    setMode(next);
  }, []);

  // A new mode reconnects a remote host (the user asked); this computer's
  // host is always reached locally.
  const remoteMode = choice.kind === "remote" ? mode : null;
  useEffect(() => {
    let disposed = false;
    let controller: { dispose(): void } | null = null;
    const onPhase = (p: BootPhase) => {
      if (!disposed) setBoot(p);
    };
    const onPath = (p: ConnectionPath | null) => {
      if (!disposed) setPath(p);
    };
    setPath(null);
    const connecting =
      choice.kind === "local" || !remoteMode
        ? bootHost(bridge, onPhase, bootOptions)
        : bootRemote(bridge, choice.hostId, remoteMode, onPhase, onPath);
    connecting.then(
      (c) => {
        controller = c;
        if (disposed) c?.dispose();
      },
      (e: unknown) => {
        if (disposed) return;
        // It can never be reached from here (not paired any more, or no way to in this build).
        setNotice(
          isClientError(e, "device_refused")
            ? "The Mac this window showed is no longer paired with this computer. Showing this Mac instead."
            : `The Mac this window showed can't be reached from here (${errorMessage(e)}). Showing this Mac instead.`,
        );
        choose(LOCAL);
      },
    );
    // Closing the window (or switching hosts) only drops this connection;
    // the host keeps running.
    return () => {
      disposed = true;
      controller?.dispose();
    };
  }, [bridge, bootOptions, attempt, choice, choose, remoteMode]);

  const pairDialog = pairing && (
    <PairDialog
      // A newer link starts the dialog over with it (the first may have expired).
      key={pairing.link ?? pairing.hostId ?? "pair"}
      bridge={bridge}
      target={pairing}
      onPending={(busy) => (pairingBusy.current = busy)}
      onClose={() => setPairing(null)}
      onPaired={(host) => {
        setPairing(null);
        // Re-pairing the host already shown reconnects it with the new trust.
        if (choice.kind === "remote" && choice.hostId === host.host_id) setAttempt((a) => a + 1);
        else choose({ kind: "remote", hostId: host.host_id });
      }}
    />
  );

  if (boot.phase !== "ready") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3" data-testid="boot">
        {boot.phase === "failed" ? (
          <BootFailure message={boot.message} bridge={bridge} onRetry={() => setAttempt((a) => a + 1)}>
            {bridge.remote && (
              <div className="w-64">
                <HostPicker bridge={bridge} mode={mode} choice={choice} onChoose={choose} onPair={setPairing} />
              </div>
            )}
          </BootFailure>
        ) : splash ? (
          <Splash line={boot.phase === "starting" ? "Starting Zwiim on this Mac" : "Finding your agents"} />
        ) : (
          <>
            <Loader2 className="text-muted-foreground size-5 animate-spin" />
            <p className="text-muted-foreground">
              {choice.kind === "remote"
                ? "Connecting to the host…"
                : boot.phase === "discovering"
                  ? "Looking for the local host…"
                  : "Starting the host…"}
            </p>
          </>
        )}
        {pairDialog}
      </div>
    );
  }

  return (
    <HostProvider value={boot.controller} key={choiceKey(choice)}>
      <div className="contents" inert={unreachable && choice.kind === "remote"}>
      <Workbench
        bridge={bridge}
        choice={choice}
        onChoose={choose}
        onPair={setPairing}
        link={{ mode, path, onMode: chooseMode }}
        notice={notice}
        onDismissNotice={() => setNotice(null)}
      />
      </div>
      {choice.kind === "remote" && (
        <RemoteOffline bridge={bridge} hostId={choice.hostId} onLocal={() => choose(LOCAL)} onShown={setUnreachable} />
      )}
      {/* Only this Mac's owner lets a device in, also while another Mac is shown. */}
      {choice.kind === "local" ? <PairRequestPrompt /> : <LocalPairRequests connect={connectLocal} />}
      {splash && <SplashOver onDone={() => setSplash(false)} />}
      {pairDialog}
    </HostProvider>
  );
}

type Tab = "files" | "diff" | "git" | "browser";
const NO_PAGES: readonly PageTab[] = [];

const TABS: { id: Tab; label: string }[] = [
  { id: "files", label: "Files" },
  { id: "diff", label: "Diff" },
  { id: "git", label: "Git" },
  { id: "browser", label: "Browser" },
];

export function Workbench({
  bridge,
  choice = LOCAL,
  onChoose,
  onPair,
  link,
  notice = null,
  onDismissNotice,
}: {
  bridge: NativeBridge;
  /** Said once over the middle, until dismissed: why this host is the one shown. */
  notice?: string | null;
  onDismissNotice?(): void;
  /** The host shown; this computer's unless one was chosen. */
  choice?: HostChoice;
  onChoose?(choice: HostChoice): void;
  onPair?(target: PairTarget): void;
  /** How a remote host is reached. */
  link?: RemoteLink;
}) {
  const workspaces = useHost((s) => s.workspaces);
  const controller = useController();
  const hostId = useHost((s) => s.host?.host_id ?? null);
  // A current Host shows a root through a worktree, never as the selection (§5.3).
  const publishable = useHost((s) => hasCapability(s.connection.compat, "workspace.publish"));
  const remote = choice.kind === "remote";
  const refusedCode = useHost((s) => (s.connection.status === "live" ? null : (s.connection.error?.code ?? null)));
  /** Where settings are open; null when they are closed. */
  const [settings, setSettings] = useState<SettingsTarget | null>(null);
  /** Where the Agents library is open (the agent it shows first); null when it is closed. */
  const [agentsLibrary, setAgentsLibrary] = useState<{ agent?: string } | null>(null);
  const openAgents = useCallback((agent?: string) => setAgentsLibrary({ agent }), []);
  const updates = useUpdates(bridge, remote);
  useTurnAlerts(bridge);
  /** A remote host's folder path being asked for, and where the answer goes. */
  const [askPath, setAskPath] = useState<((path: string | null) => void) | null>(null);
  const [askFile, setAskFile] = useState<((path: string | null) => void) | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  /** A new chat the model picker asked for, with the agent and options it starts with. */
  const [newChat, setNewChat] = useState<(NewChatSeed & { workspaceId: string | null }) | null>(null);
  /** What the middle shows: the workspace's sessions and files, or the Automations canvas. */
  const [pane, setPane] = useState<"workspace" | "automations">("workspace");
  const automations = useHost((s) => AUTOMATIONS_SHOWN && hasCapability(s.connection.compat, "playbooks"));
  // The browser widened over the chat (Expand): the chat narrows to a column
  // and the sidebar folds, until the person shrinks it again.
  const [browserWide, setBrowserWide] = useState(false);
  // The same, for the Browser beside a chat: its own, as the hidden worktree panel resets the other.
  const [chatBrowserWide, setChatBrowserWide] = useState(false);
  // The side columns' layouts (client preferences) live here, where the window's width picks how each shows.
  const [sideLayout, setSideLayout] = useState(sidebarLayout);
  const [panelSize, setPanelSize] = useState(panelLayout);
  useEffect(() => rememberSidebar(sideLayout), [sideLayout]);
  useEffect(() => rememberPanel(panelSize), [panelSize]);
  // What the sidebar lists: the workspaces, or the chats that have none. A Host without free sessions has only the first.
  const freeSessions = useHost((s) => supportsFreeSessions(s.connection.compat));
  const [chosenView, setChosenView] = useState(sidebarView);
  function setView(next: SidebarView) {
    setChosenView(next);
    // The Automations canvas is of the workspaces: the chats show in place of it.
    if (next === "chats") setPane("workspace");
  }
  useEffect(() => rememberSidebarView(chosenView), [chosenView]);
  const listing: SidebarView = freeSessions ? chosenView : "workspaces";
  // Each is on while the other view shows, so the palette and the menu list only the switch there is to make.
  useShortcut("show-workspaces", () => setView("workspaces"), freeSessions && listing === "chats");
  useShortcut("show-chats", () => setView("chats"), freeSessions && listing === "workspaces");
  useShortcut(
    "new-chat-anywhere",
    () => {
      setView("chats");
      selectChat(null);
    },
    freeSessions,
  );
  /** The chats open as tabs while the sidebar lists chats, and the one shown (null: a new one). */
  const [chatTabs, setChatTabs] = useState<string[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  /** The session a landing's first message just started, for its thread to dock its composer once (SessionPanel). */
  const [arrived, setArrived] = useState<string | null>(null);
  /** The chat the Move dialog is open for. */
  const [moving, setMoving] = useState<string | null>(null);
  /** What a move had to say of the session it made, shown in that session. */
  const [moveNote, setMoveNote] = useState<{ id: string; text: string } | null>(null);
  /** Each ask for a new chat, so the landing already shown takes focus again. */
  const [newChatAsks, setNewChatAsks] = useState(0);
  const windowWidth = useWindowWidth();
  const sidebarTakes = sideLayout.collapsed ? RAIL : sideLayout.width;
  const mode = shellMode({ window: windowWidth, sidebar: sidebarTakes, panel: panelSize.width });
  // Docked, a drag stops at the room beside the center: the panel never shows wider than that.
  const panelMax = Math.max(PANEL.min, Math.min(PANEL.max, panelRoom(windowWidth, sidebarTakes)));
  // And a sidebar drag stops where a docked panel would lose the room it needs, rather than flipping it to a drawer.
  const sidebarMax =
    mode.panel === "docked"
      ? Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, sideLayout.width + panelRoom(windowWidth, sideLayout.width) - PANEL.min))
      : SIDEBAR.max;
  /** The sidebar or the panel open as a drawer (in the modes that have one); one at a time. */
  const [sideDrawer, setSideDrawer] = useState(false);
  const [panelDrawer, setPanelDrawer] = useState(false);
  function openSideDrawer(open: boolean) {
    setSideDrawer(open);
    if (open) setPanelDrawer(false);
  }
  function openPanelDrawer(open: boolean) {
    setPanelDrawer(open);
    if (open) setSideDrawer(false);
  }
  /** The workspace's center, where focus goes once a pick in the sidebar's drawer is done with it. */
  const center = useRef<HTMLElement>(null);
  // Read through a ref: a worktree created after an await is picked from an older render.
  const sideDrawerOpen = useRef(false);
  sideDrawerOpen.current = sideDrawer;
  /** A worktree or session picked in the sidebar's drawer: the drawer closes and focus goes on to the center. */
  function leaveSideDrawer() {
    if (!sideDrawerOpen.current) return;
    center.current?.focus();
    setSideDrawer(false);
  }
  // Crossing a breakpoint closes any open drawer; the drawer gives focus back as it goes.
  const modeKey = `${mode.sidebar}/${mode.panel}`;
  const [shownMode, setShownMode] = useState(modeKey);
  if (shownMode !== modeKey) {
    setShownMode(modeKey);
    setSideDrawer(false);
    setPanelDrawer(false);
  }
  const [docs, setDocs] = useState<OpenDoc[]>([]);
  /** A path to show in the Files list (a viewer's breadcrumb); numbered so each click runs once. */
  const [reveal, setReveal] = useState<{ workspaceId: string; path: string; n: number } | null>(null);
  /** A file whose changes the panel's review shows (a link in the chat); a new `n` shows it again. */
  const [showChange, setShowChange] = useState<{ workspaceId: string; path: string; n: number } | null>(null);
  /** The panel's Diff tab asked for, open (the palette's review suggestion); a new `n` shows it again. */
  const [showReview, setShowReview] = useState<{ workspaceId: string; n: number } | null>(null);
  /** The panel's Git tab asked for, open (from the Editor, which has none); a new `n` shows it again. */
  /** The open file showing in the middle; null shows the session. */
  const [activeDoc, setActiveDoc] = useState<string | null>(null);
  /** Open files with typing not yet saved; closing one asks first. */
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(() => new Set());
  const [closing, setClosing] = useState<string | null>(null);
  const markUnsaved = useCallback((key: string, dirty: boolean) => {
    setUnsaved((all) => {
      if (all.has(key) === dirty) return all;
      const next = new Set(all);
      if (dirty) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  /** Slash commands running in an agent's CLI, over each workspace's composer. */
  const agentTerminals = useAgentTerminalsState();
  /** Worktrees whose terminals show as a center tab instead of the dock. */
  const [terminalTabs, setTerminalTabs] = useState<ReadonlySet<string>>(() => new Set());
  /** A browser tab to bring forward in the panel (a terminal's link); a new `n` shows it again. */
  const [browserAsk, setBrowserAsk] = useState<{ workspaceId: string; tabId: string; n: number } | null>(null);
  /** Each workspace's file tabs closed here, newest last (at most 10), for ⌘⇧T. */
  const closedDocs = useRef<Record<string, OpenDoc[]>>({});
  /** Each workspace's session last shown here (null: a new one), to return to it. */
  const lastSession = useRef<Record<string, string | null>>({});
  const restored = useRef(false);
  // Signed out, a remote host cannot be reached through the Cloud: show
  // this computer's. A direct connection never needed the account.
  const direct = link?.mode === "local" || link?.path === "lan";
  const onSignedOut = useCallback(() => {
    if (remote && !direct) onChoose?.(LOCAL);
  }, [remote, direct, onChoose]);
  const account = useAccount(bridge, { remote, onSignedOut });
  const startHost = useMemo(() => (remote ? undefined : () => bridge.startHost()), [remote, bridge]);
  const remoteHostId = choice.kind === "remote" ? choice.hostId : null;

  // ⌘, opens settings, as in any Mac app; Mod with = - 0 zooms the window where it can.
  const zoomable = !!bridge.zoom;
  useShortcut("settings", () => setSettings((t) => t ?? { tab: "general" }));
  useShortcut("zoom-in", () => rememberZoom(stepZoom(zoom(), 1)), zoomable);
  useShortcut("zoom-out", () => rememberZoom(stepZoom(zoom(), -1)), zoomable);
  useShortcut("zoom-reset", () => rememberZoom(1), zoomable);
  // ⌘⇧A: the Agents library.
  useShortcut("agents", () => setAgentsLibrary((open) => open ?? {}));

  // The host no longer trusts this device (revoked): its pairing is void.
  useEffect(() => {
    if (remoteHostId && refusedCode === "device_refused") void bridge.remote?.forgetHost(remoteHostId);
  }, [bridge, remoteHostId, refusedCode]);
  /**
   * First launch's checklist (spec §9.2.2), in the middle until Start working or Skip. Decided once the
   * workspaces are read: a Mac that already has projects (from before the checklist) never sees it.
   */
  const [firstRun, setFirstRun] = useState<boolean | null>(() => (remote || welcomed() ? false : null));
  useEffect(() => {
    if (firstRun !== null || workspaces === null) return;
    const fresh = workspaces.length === 0;
    if (!fresh) rememberWelcomed();
    setFirstRun(fresh);
  }, [firstRun, workspaces]);
  const workspace = workspaces?.find((w) => w.workspace_id === workspaceId) ?? null;
  // A panel signal is spent once its worktree is left: the panel may unmount
  // there (a root, nothing selected) and would show it again on return.
  useEffect(() => {
    const kept = <S extends { workspaceId: string }>(s: S | null) => (s?.workspaceId === workspaceId ? s : null);
    setReveal(kept);
    setShowChange(kept);
    setShowReview(kept);
  }, [workspaceId]);
  // A removed worktree has no checkout: only its sessions' history remains.
  const removed = workspace?.removed ?? false;
  // On a current Host the repository folder's own sessions are read-only history too (§5.3, D8).
  const readOnlyRoot = publishable && workspace?.parent_workspace_id === null;
  const readOnly = removed || readOnlyRoot;
  /** The shown worktree can be read and written here, so it has an Editor. */
  const hasEditor = !!workspace && !readOnly && !firstRun;
  /** The worktree is what the window shows, not the chats or the Automations canvas in front of it. */
  const onStage = pane === "workspace" && listing === "workspaces";
  /** The worktrees whose view is the Editor, for this host (a client preference). */
  const [editors, setEditors] = useState<{ host: string | null; ids: string[] }>({ host: null, ids: [] });
  if (editors.host !== hostId) setEditors({ host: hostId, ids: hostId ? inEditor(hostId) : [] });
  /** The worktree is in the Editor: the same chat and files, laid out around the code. So it stays behind the chats. */
  const inEditorView = hasEditor && editors.ids.includes(workspace.workspace_id);
  /** And it is on screen. */
  const editing = inEditorView && onStage;
  useSnippetPacks(inEditorView, setPacks);
  const [editorSize, setEditorSize] = useState(editorLayout);
  useEffect(() => rememberEditorLayout(editorSize), [editorSize]);
  const editor = editorMode({ window: windowWidth, ...editorSize });
  const beside = inEditorView && editor.chat === "side";
  /** What the Explorer shows, and whether it is open as a drawer (in a window with no column for it). */
  const [tool, setTool] = useState<Tool>("explorer");
  const [explorerDrawer, setExplorerDrawer] = useState(false);
  useEffect(() => setExplorerDrawer(false), [workspaceId, editing, editor.explorer]);
  const explorerDocked = editor.explorer === "docked";
  const explorerShown = explorerDocked ? !editorSize.explorerHidden : explorerDrawer;
  function showExplorer(on: boolean) {
    if (explorerDocked) return setEditorSize((l) => (l.explorerHidden === !on ? l : { ...l, explorerHidden: !on }));
    setExplorerDrawer(on);
    if (on) setSideDrawer(false);
  }
  const [searchAsk, setSearchAsk] = useState(0);
  /** Where the open file says how it stands, in the Editor's last row. */
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  /** The worktree whose terminal bar was asked for while it has no terminal. */
  const [terminalAsked, setTerminalAsked] = useState<string | null>(null);
  /** One of the Explorer's lists asked for: it unfolds and takes the focus. A new `n` asks again. */
  const [sectionAsk, setSectionAsk] = useState<{ section: ExplorerSection; n: number } | null>(null);
  const foldSection = (section: ExplorerSection, on: boolean) =>
    setEditorSize((l) => (l.folded[section] === on ? l : { ...l, folded: { ...l.folded, [section]: on } }));
  function openSection(section: ExplorerSection) {
    setTool("explorer");
    foldSection(section, false);
    showExplorer(true);
    setSectionAsk((a) => ({ section, n: (a?.n ?? 0) + 1 }));
  }
  /** Its key: goes to the list, or, already in it, folds the Explorer. */
  function goToSection(section: ExplorerSection) {
    const at = document.activeElement?.closest<HTMLElement>("[data-explorer-section]")?.dataset.explorerSection;
    if (explorerShown && at === section) return showExplorer(false);
    openSection(section);
  }
  /** Show a tool in the Explorer; the one that shows already folds it. */
  function showTool(t: Tool) {
    if (explorerShown && tool === t) return showExplorer(false);
    setTool(t);
    showExplorer(true);
  }
  const canSearch = useHost((s) => hasCapability(s.connection.compat, "files.search"));
  useShortcut("show-files", () => goToSection("files"), editing);
  useShortcut("show-review", () => goToSection("changes"), editing);
  useShortcut(
    "search-files",
    () => {
      setTool("search");
      showExplorer(true);
      setSearchAsk((n) => n + 1);
    },
    editing && canSearch,
  );
  /** Changed files not marked viewed, for the rail. */
  const [unviewed, setUnviewed] = useState<number | null>(null);
  /** The conversation is open over the code (it has no column beside it). */
  const [convoOpen, setConvoOpen] = useState(false);
  const composerNext = useRef(false);
  /**
   * Gives the conversation its column beside the code, or takes it away. Focus stays on the title row's button; from anywhere
   * else it goes to the composer, which never goes.
   */
  function showChatBeside(on: boolean) {
    setEditorSize((l) => ({ ...l, chatHidden: !on }));
    composerNext.current = !document.activeElement?.closest('[data-editor-area="title"]');
  }
  /** There is room for that column, shown or not. */
  const canBeside = windowWidth >= CHAT_BESIDE;
  useShortcut("toggle-panel", () => (canBeside ? showChatBeside(!beside) : setConvoOpen((open) => !open)), editing);
  useLayoutEffect(() => {
    if (!composerNext.current) return;
    composerNext.current = false;
    center.current?.querySelector<HTMLElement>('[data-active="true"] [data-testid="composer"] textarea')?.focus();
  }, [beside]);
  // How far each column's edge goes: the code keeps its room, and the Explorer never pushes the conversation out.
  const editorRoom = windowWidth - EDITOR_RAIL - CENTER_MIN;
  const explorerMax = Math.max(EXPLORER.min, Math.min(EXPLORER.max, editorRoom - (beside ? EDITOR_CHAT.min : 0)));
  const chatMax = Math.min(EDITOR_CHAT.max, editorRoom - (explorerDocked && explorerShown ? editor.explorerWidth : 0));
  // An open drawer keeps the keyboard inside it.
  const roaming = editing && !explorerDrawer && !sideDrawer;
  useShortcut("next-area", () => nextArea(1), roaming);
  useShortcut("prev-area", () => nextArea(-1), roaming);
  /** How the view was just switched, until focus has followed. */
  const switched = useRef<"click" | "key" | null>(null);
  function setEditing(on: boolean, how: "click" | "key" = "click") {
    if (!workspace || !hostId) return;
    const id = workspace.workspace_id;
    const others = editors.ids.filter((x) => x !== id && workspaces?.some((w) => w.workspace_id === x));
    const ids = on ? [...others, id] : others;
    rememberInEditor(hostId, ids);
    setEditors({ host: hostId, ids });
    // What one view was asked to show is not asked of the other.
    setReveal(null);
    setShowChange(null);
    setShowReview(null);
    setBrowserAsk(null);
    setSideDrawer(false);
    setPanelDrawer(false);
    // Back to chat shows the chat; the Editor remembers its file.
    if (!on) setActiveDoc(null);
    switched.current = how;
  }
  useShortcut("toggle-editor", () => setEditing(!editing, "key"), hasEditor && onStage);
  // Focus goes to the button that leads back. A key pressed while typing in what stays on screen leaves it there.
  useLayoutEffect(() => {
    const how = switched.current;
    switched.current = null;
    if (!how) return;
    const at = document.activeElement;
    if (how === "key" && at && center.current?.contains(at) && at.closest('[data-active="true"]')) return;
    const to = document.querySelector<HTMLElement>("[data-view-switch]");
    (to?.querySelector<HTMLElement>('[aria-checked="true"]') ?? to)?.focus();
  }, [editing]);
  // Nothing open: the task composer starts in a repository's new worktree (a Host with worktrees only).
  const homeRepo = publishable
    ? (workspaces?.find((w) => w.parent_workspace_id === null && w.is_git_repo && !w.removed) ?? null)
    : null;
  // On the way back to the host the content stays, dimmed (DESIGN.md "Reconnecting").
  const status = useHost((s) => s.connection.status);
  const reconnecting = status === "reconnecting" || status === "connecting" || status === "handshaking";
  /** A read-only root's Continue, until the sidebar takes it; numbered so each click runs once. */
  const [continueRequest, setContinueRequest] = useState<ContinueRequest | null>(null);
  // The empty state's Add repository and first run's project card: the sidebar runs its own add flow once per click.
  const [addRequest, setAddRequest] = useState<AddRequest | undefined>(undefined);
  const requestAdd = (r: AddKind) => {
    setAddRequest((last) => ({ ...r, n: (last?.n ?? 0) + 1 }));
    // The sidebar shows its errors and confirm, so it must be in view, on the workspaces.
    setRevealAdd(true);
    setView("workspaces");
  };
  const [revealAdd, setRevealAdd] = useState(false);
  useEffect(() => {
    if (revealAdd) setRevealAdd(false);
  }, [revealAdd]);
  const online = useOnline();
  const continues = useRef(0);
  const shownDocs = workspace && !readOnly ? docs.filter((d) => d.workspaceId === workspaceId) : [];
  /** Each worktree's file last shown in its Editor, where a file shows whenever one is open. */
  const editorDoc = useRef<Record<string, string>>({});
  /** The browser and Git, where a worktree's Editor has them open as tabs. */
  const [pageTabs, setPageTabs] = useState<Readonly<Record<string, readonly PageTab[]>>>({});
  const pages = (inEditorView && pageTabs[workspace.workspace_id]) || NO_PAGES;
  /** The one the code area shows, in place of a file. */
  const page = pages.find((p) => p === activeDoc) ?? null;
  const showingBrowser = page === BROWSER_TAB;
  function openPage(tab: PageTab) {
    if (!workspaceId) return;
    setPageTabs((all) => (all[workspaceId]?.includes(tab) ? all : { ...all, [workspaceId]: [...(all[workspaceId] ?? []), tab] }));
    setActiveDoc(tab);
  }
  const openBrowserTab = () => openPage(BROWSER_TAB);
  const openGitTab = () => openPage(GIT_TAB);
  useShortcut("show-browser", openBrowserTab, editing);
  useShortcut("show-git", openGitTab, editing);
  /** A page opened by an agent waits to be looked at. */
  const [browserDot, setBrowserDot] = useState(false);
  const canBrowse = useHost((s) => hasCapability(s.connection.compat, "browser"));
  const docAt = (key: string | null | undefined) => (key ? shownDocs.find((d) => docKey(d) === key) : undefined);
  const current =
    docAt(activeDoc) ?? (inEditorView && !page ? (docAt(editorDoc.current[workspace.workspace_id]) ?? shownDocs.at(-1)) : undefined) ?? null;
  /** The tab showing in the code area. */
  const currentKey = page ?? (current && docKey(current));
  useEffect(() => {
    if (inEditorView && workspaceId && currentKey && !page) editorDoc.current[workspaceId] = currentKey;
  }, [inEditorView, workspaceId, currentKey, page]);
  // The conversation over the code makes way for what is asked for there.
  useEffect(() => setConvoOpen(false), [workspaceId, inEditorView, beside, currentKey, current?.at?.n]);
  const seen = useDocHistory(
    inEditorView ? workspaceId : null,
    currentKey,
    (key) => pages.some((p) => p === key) || !!docAt(key),
    setActiveDoc,
  );
  // A terminal's link opened a page: in the Editor its tab comes forward.
  useSignal(inEditorView && browserAsk?.workspaceId === workspaceId ? browserAsk : null, openBrowserTab);
  const hasTerminal = useHasTerminal(workspaceId, agentTerminals.ids);
  const terminalTab = !!workspaceId && !readOnly && terminalTabs.has(workspaceId);
  /** The center shows the worktree's terminals. */
  const showingTerminal = !inEditorView && terminalTab && activeDoc === TERMINAL_TAB;
  const terminalActions = useMemo<TerminalActions>(
    () => ({
      openUrl: (text) => {
        const url = webAddress(text);
        if (!url || !workspaceId) return;
        const shownIn = workspaceId;
        if (!hasCapability(controller.store.getState().connection.compat, "browser")) {
          // No browser on that Host: this computer's own, only where its `localhost` is the Host's.
          if (!remote) void openLink(url).catch(() => {});
          return;
        }
        controller.openBrowserTab({ kind: "personal" }, url).then(
          (tab) => setBrowserAsk((a) => ({ workspaceId: shownIn, tabId: tab.tab_id, n: (a?.n ?? 0) + 1 })),
          () => {},
        );
      },
      openFile: (id, path) => openDoc({ workspaceId: id, path }),
      addToChat: (id, block) => addToChat(id, block),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller, workspaceId, sessionId, docs, remote],
  );

  /** Show the worktree's terminals in the center, or put them back in the dock. */
  function placeTerminal(id: string, place: TerminalPlace) {
    setTerminalTabs((all) => {
      if (all.has(id) === (place === "tab")) return all;
      const next = new Set(all);
      if (place === "tab") next.add(id);
      else next.delete(id);
      return next;
    });
    if (place === "tab") setActiveDoc(TERMINAL_TAB);
    else if (activeDoc === TERMINAL_TAB) setActiveDoc(null);
  }

  function selectSession(id: string | null, wid = workspaceId) {
    setPane("workspace");
    setSessionId(id);
    // The Editor shows the session beside the code, which stays as it is.
    if (!inEditorView || wid !== workspaceId) setActiveDoc(null);
    setNewChat(null);
  }

  /** Show chat `id` (opening its tab), or a new chat when null. */
  function selectChat(id: string | null) {
    leaveSideDrawer();
    setPane("workspace");
    setNewChat(null);
    if (!id) setNewChatAsks((n) => n + 1);
    if (id) setChatTabs((all) => (all.includes(id) ? all : [...all, id]));
    setChatId(id);
  }

  // A chat deleted from another device closes its tab. One the feed has not listed yet (just started) is left alone.
  const listedChats = useHost((s) => s.freeSessions);
  const seenChats = useRef(new Set<string>());
  useEffect(() => {
    const listed = new Set(listedChats.map((c) => c.session_id));
    for (const id of listed) seenChats.current.add(id);
    const gone = (id: string) => seenChats.current.has(id) && !listed.has(id);
    if (!chatTabs.some(gone)) return;
    setChatTabs((all) => all.filter((id) => !gone(id)));
    setChatId((shown) => (shown && gone(shown) ? null : shown));
  }, [listedChats, chatTabs]);

  /** Ask to move chat `id`: it opens, so its history is read, and the dialog over it. */
  function moveChat(id: string) {
    selectChat(id);
    setMoving(id);
  }

  /** Close a chat's tab; if it was shown, its neighbour is. */
  function closeChat(id: string) {
    const at = chatTabs.indexOf(id);
    setChatTabs((all) => all.filter((x) => x !== id));
    if (chatId === id) setChatId(chatTabs[at + 1] ?? chatTabs[at - 1] ?? null);
  }

  /** Show a workspace at the session last shown in it, else its newest one. */
  function selectWorkspace(id: string) {
    leaveSideDrawer();
    setPane("workspace");
    if (id === workspaceId) return;
    // A new chat the picker asked for belongs to the worktree it was asked in, once.
    setNewChat(null);
    const sessions = controller.store.getState().sessionsByWorkspace[id] ?? [];
    const last = lastSession.current[id];
    // A removed worktree or read-only root cannot start a new session, so it opens at its newest.
    const shown = workspaces?.find((w) => w.workspace_id === id);
    const readOnly = (shown?.removed ?? false) || (publishable && shown?.parent_workspace_id === null);
    const keep = last === null ? !readOnly : sessions.some((x) => x.session_id === last);
    setWorkspaceId(id);
    setSessionId(keep ? (last ?? null) : (sessions[0]?.session_id ?? null));
    setActiveDoc(null);
  }

  const opens = useRef(0);
  /** Open a file from the Editor: in its changes or at a line, when asked. A drawer it was picked in is done with. */
  function openInEditor(path: string, from: OpenFrom = {}, byHand = true) {
    const { diff, view, line, change } = from;
    const key = openDoc({ workspaceId: workspaceId!, path, diff, at: view || line ? { view, line, change, n: ++opens.current } : undefined });
    if (!explorerDrawer || !byHand) return key;
    center.current?.focus();
    setExplorerDrawer(false);
    return key;
  }

  // Following the agent: the Editor goes to each file as it changes, until the person does something in the code.
  const [followOff, setFollowOff] = useState<ReadonlySet<string>>(() => new Set());
  const following = !!workspaceId && !followOff.has(workspaceId);
  function setFollowing(on: boolean) {
    if (!workspaceId || on === following) return;
    if (!on) followed.current = [];
    setFollowOff((all) => new Set(on ? [...all].filter((id) => id !== workspaceId) : [...all, workspaceId]));
  }
  /** The tab the Editor went to by itself, and those Follow opened, of which the oldest close as it goes on. */
  const went = useRef<string | null>(null);
  const followed = useRef<string[]>([]);
  const pending = useHost((s) => (editing && sessionId ? (s.sessions[sessionId]?.pendingRequest ?? null) : null));
  // Only what is read of the running turn: the window does not draw again for every word of it.
  const followFile = useHost((s) => (editing && sessionId && workspace ? editedFile(s.sessions[sessionId], workspace) : null));
  const working = useHost((s) => editing && !!sessionId && s.sessions[sessionId]?.agentStatus === "prompting");
  const agentName = useHost((s) => {
    const agent = sessionId && workspaceId ? s.sessionsByWorkspace[workspaceId]?.find((x) => x.session_id === sessionId)?.agent : null;
    return s.agents?.find((a) => a.agent === agent)?.name ?? "the agent";
  });
  const review = useReview(editing ? workspaceId : null);
  const toReview = review?.files?.length ?? 0;
  const asking = useIsAsking(workspaceId);
  const edit = useEditRequest(controller, workspaceId ?? "", current?.path ?? "");
  const followHeld =
    !!page || asking || !!pending || (!review && edit?.state === "done") || (!!currentKey && unsaved.has(currentKey));
  /** The Editor goes to a file unasked: focus stays where it is, unless it was in the code that goes. */
  function goByItself(path: string, from: OpenFrom = {}) {
    const inCode = !!document.activeElement?.closest('[data-editor-area="code"] [data-file-body]');
    went.current = openInEditor(path, from, false);
    if (inCode) requestAnimationFrame(() => focusArea("code"));
  }
  // In the Chat view a tab Follow opened is the person's like any other.
  useEffect(() => {
    if (!editing) followed.current = [];
  }, [editing]);
  const changedOnDisk = useChangedOnDisk(editing && workspace?.is_git_repo ? workspaceId : null, working);
  const lastChanged = changedOnDisk?.at(-1) ?? (followFile ? { path: followFile } : null);
  useFollow({ working, following: editing && following, held: followHeld }, followFile, changedOnDisk, (changed) => {
    const to = changed.at(-1)!;
    const isOpen = (path: string) => docs.some((d) => d.workspaceId === workspaceId && d.path === path);
    const view = workspace?.is_git_repo ? ("changes" as const) : undefined;
    // Each file that changed gets a tab; the newest is the one shown.
    const opened = changed.slice(0, -1).flatMap(({ path, line }) => (isOpen(path) ? [] : openInEditor(path, { view, line }, false)));
    if (current?.path !== to.path) {
      const had = isOpen(to.path);
      goByItself(to.path, { view, line: to.line });
      if (!had) opened.push(went.current!);
    } else if (opened.length) went.current = openInEditor(to.path, {}, false);
    const all = [...followed.current.filter((k) => !opened.includes(k)), ...opened];
    followed.current = all.slice(-FOLLOW_TABS);
    const old = all.slice(0, -FOLLOW_TABS).filter((k) => !unsaved.has(k) && k !== went.current);
    if (old.length) setDocs((open) => open.filter((d) => !old.includes(docKey(d))));
  });
  // Another file on screen that the Editor did not go to itself: the person opened it.
  const wasAt = useRef<{ place: string; key: string | null } | null>(null);
  useEffect(() => {
    const place = `${workspaceId} ${editing}`;
    const was = wasAt.current;
    wasAt.current = { place, key: currentKey };
    if (!editing || was?.place !== place || was.key === currentKey || !currentKey || currentKey === went.current) {
      if (currentKey === went.current) went.current = null;
      return;
    }
    setFollowing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, editing, currentKey]);

  // An approval of an edit shows on the code it would change, unless the person is typing or asking about lines there.
  const toChange = workspace ? proposedFiles(pending, workspace) : [];
  const showProposal = () => {
    if (!current || !toChange.includes(current.path)) goByItself(toChange[0]!);
    setShowAsked((n) => n + 1);
  };
  /** Counts the times the card was asked to show it. */
  const [showAsked, setShowAsked] = useState(0);
  /** The proposal drawn on the code now. */
  const [drawnProposal, setDrawnProposal] = useState<string | null>(null);
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    if (!pending || !toChange.length || shownFor.current === pending.request_id) return;
    shownFor.current = pending.request_id;
    const busy = page || (currentKey && unsaved.has(currentKey)) || isAsking(workspaceId!);
    if (!busy && !(current && toChange.includes(current.path))) goByItself(toChange[0]!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  /** Show the file's tab, opening one if it has none here (with `id`, the tab closed last); the tab's key. */
  function openDoc(doc: Omit<OpenDoc, "id"> & { id?: string }): string {
    const open = docs.find((d) => d.workspaceId === doc.workspaceId && d.path === doc.path);
    if (open) {
      if (doc.diff || doc.at)
        setDocs((all) => all.map((d) => (d === open ? { ...d, diff: doc.diff ?? d.diff, at: doc.at ?? d.at } : d)));
      setActiveDoc(docKey(open));
      return docKey(open);
    }
    const next: OpenDoc = { ...doc, id: doc.id ?? crypto.randomUUID() };
    setDocs((all) => [...all, next]);
    setActiveDoc(docKey(next));
    return docKey(next);
  }

  /** The chat a file goes to: the one on screen, else the newest in the worktree. */
  function chatFor(id: string): string | null {
    if (id === workspaceId && sessionId) return sessionId;
    return controller.store.getState().sessionsByWorkspace[id]?.[0]?.session_id ?? null;
  }

  /** Hand `block` to the worktree's chat, and show that chat. */
  function addToChat(id: string, block: Omit<PageBlock, "id">) {
    const chat = chatFor(id);
    if (!chat) return;
    handToChat(chat, block);
    selectSession(chat);
  }

  /** A file or folder was renamed: its open tabs, and those of what it holds, follow it. */
  function moveDocs(id: string, from: string, to: string) {
    const moved = (d: OpenDoc) => (d.workspaceId === id ? movedPath(d.path, from, to) : null);
    moveRequests(controller, id, (path) => movedPath(path, from, to));
    // The id stays: the tab, and its unsaved typing, follow the new path.
    setDocs((all) =>
      all.map((d) => {
        const path = moved(d);
        return path === null ? d : { ...d, path };
      }),
    );
  }

  function closeDoc(key: string) {
    if (key === TERMINAL_TAB) return workspaceId && placeTerminal(workspaceId, "dock");
    if (workspaceId && pages.some((p) => p === key)) {
      setPageTabs((all) => ({ ...all, [workspaceId]: pages.filter((p) => p !== key) }));
      return setActiveDoc((k) => (k === key ? null : k));
    }
    if (unsaved.has(key)) setClosing(key);
    else dropDoc(key);
  }

  function dropDoc(key: string) {
    markUnsaved(key, false);
    const doc = docs.find((d) => docKey(d) === key);
    if (doc) {
      const stack = (closedDocs.current[doc.workspaceId] ?? []).filter((d) => docKey(d) !== key);
      closedDocs.current[doc.workspaceId] = [...stack, doc].slice(-10);
    }
    const at = shownDocs.findIndex((d) => docKey(d) === key);
    setDocs((all) => all.filter((d) => docKey(d) !== key));
    if (currentKey === key) {
      const next = shownDocs[at + 1] ?? shownDocs[at - 1];
      setActiveDoc(next ? docKey(next) : null);
    }
  }

  /** The ⌘K palette, and the scope it opened at; null while closed. */
  const [palette, setPalette] = useState<PaletteRequest | null>(null);
  const paletteOpens = useRef(0);
  /** ⌘K toggles the palette; ⌘P opens it on Files, or closes it there. */
  const togglePalette = (scope: Scope) => {
    setSheet(false);
    setPalette((p) => (p && (scope === "all" || p.scope === scope) ? null : { scope, n: ++paletteOpens.current }));
  };
  useShortcut("palette", () => togglePalette("all"));
  useShortcut("open-file", () => togglePalette("file"), !!workspace && !readOnly && pane === "workspace" && listing === "workspaces");
  // One read as lines: an image, a table or a document has none.
  const openFile = editing ? docs.find((d) => docKey(d) === currentKey && LINED.has(previewKind(basename(d.path)))) : undefined;
  /** Goes to a line of the file the Editor shows, in its text or its changes, whichever is on screen. */
  function goToLine(line: number) {
    setDocs((all) => all.map((d) => (d === openFile ? { ...d, at: { view: "same", line, n: ++opens.current } } : d)));
    focusArea("code");
  }
  useShortcut("go-to-line", () => setPalette({ scope: "file", query: ":", n: ++paletteOpens.current }), !!openFile);

  /** The ⌘/ sheet of every shortcut; it takes the palette's place. */
  const [sheet, setSheet] = useState(false);
  useShortcut("shortcut-sheet", () => {
    setPalette(null);
    setSheet((s) => !s);
  });
  const seeds = useRef(0);

  /** "Ask <agent>" in the palette: the text goes to the worktree's chat, as its composer would send it, and that chat shows. */
  async function ask(text: string) {
    const chat = workspace ? chatFor(workspace.workspace_id) : null;
    if (!chat) return;
    const params = { session_id: chat, blocks: [{ type: "text" as const, text }], client_message_id: crypto.randomUUID() };
    if (hasCapability(controller.store.getState().connection.compat, "session.follow_ups")) await controller.sendFollowUp(params);
    else await controller.sendMessage(params);
    selectSession(chat);
  }

  /** ⌘J: the next chat that waits on the person, this worktree's first, after the one on screen. */
  const shownChat = listing === "chats" ? chatId : pane === "workspace" && (editing || activeDoc === null) ? sessionId : null;
  const anyWaiting = useHost(
    (s) =>
      Object.values(s.sessionsByWorkspace).some((list) => list?.some((x) => x.attention === "needs_you")) ||
      s.freeSessions.some((x) => x.attention === "needs_you"),
  );
  /** Show a chat wherever it is: a chat with no workspace in Chats, a worktree's session in Workspaces. */
  function openChatIn(wid: string | null, id: string) {
    if (wid === null) {
      setView("chats");
      selectChat(id);
    } else {
      setView("workspaces");
      setWorkspaceId(wid);
      selectSession(id, wid);
    }
  }
  useShortcut(
    "jump",
    () => {
      const state = controller.store.getState();
      const waiting = needingYou(state.sessionsByWorkspace, state.workspaces, workspaceId, state.freeSessions, listing === "chats");
      const next = nextNeedingYou(waiting, shownChat);
      if (next) openChatIn(next.workspaceId, next.sessionId);
    },
    anyWaiting,
  );

  /** ⌘⇧T: the file tab last closed in this workspace opens again, if files open here. */
  useShortcut(
    "reopen-tab",
    () => {
      const stack = closedDocs.current[workspaceId!] ?? [];
      const doc = stack.pop();
      if (doc) openDoc(doc);
    },
    !!workspace && !readOnly && pane === "workspace" && listing === "workspaces",
  );

  useEffect(() => {
    if (!workspaces || !hostId) return;
    const state = controller.store.getState();
    /** Show `root`'s `openTarget` worktree as its click would, else nothing. Never creates one. */
    const showTarget = (root: WorkspaceInfo | undefined) => {
      const target = root ? openTarget(state, root.workspace_id) : null;
      setWorkspaceId(target?.workspace_id ?? null);
      setSessionId(target ? (state.sessionsByWorkspace[target.workspace_id]?.[0]?.session_id ?? null) : null);
      setActiveDoc(null);
    };
    /** The first root with a worktree to open (§5.3), else nothing: the empty state. */
    const showFirstTarget = () =>
      showTarget(workspaces.find((w) => w.parent_workspace_id === null && openTarget(state, w.workspace_id)));
    if (!restored.current) {
      // Once per launch: reopen what this client showed last, if the host still has it.
      restored.current = true;
      const last = lastSelection(hostId);
      const remembered = workspaces.find((w) => w.workspace_id === last.workspaceId);
      // On a current Host a remembered root is replaced by its worktree, else nothing.
      if (remembered && publishable && remembered.parent_workspace_id === null) return showTarget(remembered);
      if (remembered) {
        const listed = state.sessionsByWorkspace[remembered.workspace_id] ?? [];
        setWorkspaceId(remembered.workspace_id);
        setSessionId(listed.some((x) => x.session_id === last.sessionId) ? last.sessionId : null);
        return;
      }
      if (publishable) return showFirstTarget();
    }
    if (workspaceId && !workspaces.some((w) => w.workspace_id === workspaceId)) {
      if (publishable) return showFirstTarget();
      setWorkspaceId(null);
      setSessionId(null);
    }
    // A Host from before publishing shows its first workspace, root or not, as it always did.
    if (!publishable && !workspaceId && workspaces.length > 0) setWorkspaceId(workspaces[0]!.workspace_id);
  }, [workspaces, workspaceId, hostId, controller, publishable]);

  useEffect(() => {
    if (workspaceId) lastSession.current[workspaceId] = sessionId;
    if (hostId && restored.current) rememberSelection(hostId, { workspaceId, sessionId });
  }, [hostId, workspaceId, sessionId]);

  // Under 860 the sidebar has no rail: a ☰ at the start of the center's bar opens it.
  const sidebarMode: SideMode = editing ? "overlay" : mode.sidebar;
  // The Editor's title row opens the worktrees itself.
  const menu = !editing && sidebarMode === "overlay" && (
    <Button
      className="text-muted-foreground my-auto shrink-0"
      size="icon-sm"
      variant="ghost"
      title={`Show sidebar (${hint("toggle-sidebar")})`}
      aria-label="Show sidebar"
      onClick={() => openSideDrawer(true)}
    >
      <Menu />
    </Button>
  );

  // One strip under the tabs when the link to the Host is really gone (spec §9.2.5).
  const stripModel = useConnectionStrip(remote, startHost);
  const strip = (
    <>
      {notice && (
        <div className="bg-brand-soft text-ui flex min-h-10 shrink-0 items-center gap-2.5 border-b px-4 py-1.5" role="status" data-testid="host-notice">
          <span className="min-w-0 flex-1">{notice}</span>
          <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={onDismissNotice}>
            <X />
          </Button>
        </div>
      )}
      <ConnectionStrip model={stripModel} />
    </>
  );

  /** New session in the worktree shown, as ⌘N; from the overlay sidebar, the drawer goes so the composer shows. */
  function newSession() {
    leaveSideDrawer();
    selectSession(null);
  }

  useShortcut("new-session", newSession, editing);
  useShortcut("new-chat", newSession, editing);

  /** A worktree's +: a new session there; from the overlay sidebar, the drawer goes so the composer shows. */
  function newSessionIn(id: string) {
    selectWorkspace(id);
    selectSession(null, id);
  }

  const view = (
    // In the Editor its title row and its status stand over and under every part, in the room left for them here: nothing is
    // mounted again for them.
    <div className={cn("relative flex h-full", editing && "pt-10 pb-6")}>
      <SidebarFrame
        layout={sideLayout}
        onLayout={setSideLayout}
        maxWidth={sidebarMax}
        mode={sidebarMode}
        drawer={sideDrawer}
        onDrawer={openSideDrawer}
        // A Continue shows the sidebar, where its dialog or "Preparing workspace…" appears.
        reveal={continueRequest !== null || revealAdd}
        folded={listing === "chats" ? chatBrowserWide : browserWide && !!workspace && !readOnly}
        onUnfold={() => (listing === "chats" ? setChatBrowserWide(false) : setBrowserWide(false))}
        railTop={
          <Button
            size="icon-sm"
            variant="ghost"
            title={`${listing === "chats" ? NEW_CHAT : NEW_SESSION} (${hint("new-session")})`}
            aria-label={listing === "chats" ? NEW_CHAT : NEW_SESSION}
            disabled={listing === "workspaces" && (!workspace || readOnly)}
            onClick={listing === "chats" ? () => selectChat(null) : newSession}
          >
            <Plus />
          </Button>
        }
        rail={
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              title={`Settings (${hint("settings")})`}
              aria-label="Settings"
              onClick={() => setSettings({ tab: "general" })}
            >
              <Settings />
            </Button>
            <ControlCenter
              compact
              account={account}
              remote={remote}
              updateHint={updates.hint}
              onSettings={(tab) => setSettings({ tab })}
              onCheckUpdates={updates.check}
            />
          </>
        }
        footer={
          <>
            <UpdateCard
              bridge={bridge}
              updates={updates}
              remote={remote}
              onSeeChanges={() => setSettings({ tab: "about" })}
            />
            {automations && (
              <AutomationsRow
                active={pane === "automations"}
                onOpen={() => {
                  setSideDrawer(false);
                  setPane("automations");
                }}
              />
            )}
            <button
              className="hover:bg-sidebar-accent text-ui flex items-center gap-2 rounded-md px-2 py-1.5 text-left font-medium transition-colors"
              onClick={() => setSettings({ tab: "general" })}
            >
              <Settings className="text-muted-foreground size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">Settings</span>
              <Kbd keys={shortcut("settings").combo} />
            </button>
            <ControlCenter
              account={account}
              remote={remote}
              updateHint={updates.hint}
              onSettings={(tab) => setSettings({ tab })}
              onCheckUpdates={updates.check}
            />
          </>
        }
      >
        {freeSessions && <ViewSwitch view={listing} onChange={setView} onMoveChat={moveChat} />}
        {listing === "chats" && (
          <Button
            variant="outline"
            className="bg-card enabled:hover:bg-sidebar-accent text-ui -mt-1 mb-1 shrink-0 justify-start gap-2 px-2.5 shadow-xs"
            size="sm"
            onClick={() => selectChat(null)}
          >
            <Plus className="text-muted-foreground" />
            {NEW_CHAT}
            <span className="ml-auto">
              <Kbd keys={shortcut("new-session").combo} />
            </span>
          </Button>
        )}
        <div className="flex flex-col gap-2 px-1 empty:hidden">
          {bridge.remote && onChoose && (
            <HostPicker
              bridge={bridge}
              mode={link?.mode ?? "auto"}
              choice={choice}
              onChoose={onChoose}
              onPair={(t) => onPair?.(t)}
            />
          )}
          <ConnectionStatus
            onStartHost={remote ? undefined : () => bridge.startHost()}
            remote={
              remoteHostId
                ? {
                    onSignIn: account.signIn,
                    onPair: () => onPair?.({ hostId: remoteHostId }),
                  }
                : undefined
            }
            link={remote ? link : undefined}
          />
        </div>
        {listing === "chats" && (
          <ChatList
            openId={chatId}
            onOpen={selectChat}
            onMove={moveChat}
            onDeleted={closeChat}
          />
        )}
        {/* Kept mounted behind the chats: its dialogs and what it is adding go on. */}
        <div className={cn("flex min-h-0 flex-1 flex-col", listing === "chats" && "hidden")}>
        <ShortcutsOn.Provider value={listing === "workspaces"}>
        <Sidebar
          workspaceId={workspaceId}
          onSelectWorkspace={selectWorkspace}
          onNewSession={newSessionIn}
          onSessionStarted={(wid, id) => {
            leaveSideDrawer();
            setWorkspaceId(wid);
            selectSession(id, wid);
          }}
          pickFolder={() =>
            remote ? new Promise<string | null>((resolve) => setAskPath(() => resolve)) : bridge.pickFolder()
          }
          remote={remote}
          continueRequest={continueRequest}
          addRequest={addRequest}
          onContinued={() => setContinueRequest(null)}
        />
        </ShortcutsOn.Provider>
        </div>
      </SidebarFrame>
      {/* Outside the sidebar, which a collapsed window hides from a screen reader. */}
      {freeSessions && <ChatAnnouncements />}
      {settings && (
        <SettingsDialog
          bridge={bridge}
          remote={remote}
          account={account}
          link={remote ? link : undefined}
          updateHint={updates.hint}
          workspaceId={workspaceId}
          target={settings}
          onTarget={setSettings}
          onClose={() => setSettings(null)}
        />
      )}
      {agentsLibrary && (
        <AgentsLibrary initial={agentsLibrary.agent} remote={remote} onClose={() => setAgentsLibrary(null)} />
      )}
      {palette && (
        <CommandPalette
          request={palette}
          workspace={listing === "workspaces" && workspace && !readOnly ? workspace : null}
          sessionId={listing === "chats" ? chatId : pane === "workspace" ? sessionId : null}
          shownChat={shownChat}
          askChat={listing === "workspaces" && workspace && !readOnly ? chatFor(workspace.workspace_id) : null}
          settings={{ bridge, remote, account, link: remote ? link : undefined, updateHint: updates.hint, workspaceId }}
          onClose={() => setPalette(null)}
          onOpenChat={openChatIn}
          onMoveChat={moveChat}
          onOpenWorktree={(id) => {
            setView("workspaces");
            selectWorkspace(id);
          }}
          onOpenFile={(path) => workspace && openDoc({ workspaceId: workspace.workspace_id, path })}
          onGoToLine={openFile && goToLine}
          onAddFile={
            workspace && chatFor(workspace.workspace_id) ? (path) => addToChat(workspace.workspace_id, fileBlock(path)) : undefined
          }
          onOpenSetting={setSettings}
          onOpenReview={
            workspace && !readOnly && workspace.is_git_repo
              ? () => {
                  if (!editing) return setShowReview((r) => ({ workspaceId: workspace.workspace_id, n: (r?.n ?? 0) + 1 }));
                  openSection("changes");
                }
              : undefined
          }
          onAsk={ask}
          onNewSession={
            listing === "chats"
              ? (text) => {
                  selectChat(null);
                  setNewChat({ workspaceId: null, text, n: ++seeds.current });
                }
              : workspace && !readOnly
                ? (text) => {
                    selectSession(null);
                    setNewChat({ workspaceId: workspace.workspace_id, text, n: ++seeds.current });
                  }
                : undefined
          }
        />
      )}
      {moving && (
        <MoveDialog
          sessionId={moving}
          onClose={() => setMoving(null)}
          onMoved={({ session_id, workspace_id, note }) => {
            setMoving(null);
            setMoveNote(note ? { id: session_id, text: note } : null);
            // The new session shows with the workspaces, its composer ready: the chat carries on there.
            setArrived(session_id);
            openChatIn(workspace_id, session_id);
          }}
        />
      )}
      {sheet && <ShortcutSheet onClose={() => setSheet(false)} />}
      {closing && (
        <UnsavedDialog
          name={docs.find((d) => docKey(d) === closing)?.path ?? closing}
          onDiscard={() => {
            dropDoc(closing);
            setClosing(null);
          }}
          onClose={() => setClosing(null)}
        />
      )}
      {askPath && (
        <HostPathDialog
          onDone={(path) => {
            askPath(path);
            setAskPath(null);
          }}
        />
      )}
      {askFile && (
        <HostPathDialog
          kind="file"
          onDone={(path) => {
            askFile(path);
            setAskFile(null);
          }}
        />
      )}
      {pane === "automations" && (
        <main className="flex min-w-0 flex-1 flex-col outline-none" tabIndex={-1} data-shell-center="">
          {strip}
          <AutomationsView
            onChat={() => setPane("workspace")}
            pickFile={() =>
              !remote && bridge.pickFile
                ? bridge.pickFile()
                : new Promise<string | null>((resolve) => setAskFile(() => resolve))
            }
          />
        </main>
      )}
      {editing && (
        <div className="bg-popover shadow-pop absolute top-1.5 left-1.5 z-50 flex gap-1 rounded-control border p-1 not-focus-within:sr-only">
          <Button size="xs" variant="ghost" onClick={() => focusArea("code")}>
            Skip to code
          </Button>
          <Button size="xs" variant="ghost" onClick={() => focusArea("composer")}>
            Skip to composer
          </Button>
        </div>
      )}
      {editing && (
        <EditorTitle
          workspace={workspace}
          panels={{
            explorer: explorerShown,
            terminal: hasTerminal ? !panelSize.terminalCollapsed : terminalAsked === workspaceId,
            conversation: canBeside ? beside : null,
          }}
          onPanel={(panel) => {
            if (panel === "explorer") return showExplorer(!explorerShown);
            if (panel === "terminal") return void runCommand("toggle-terminal");
            showChatBeside(!beside);
          }}
          onWorktrees={() => openSideDrawer(true)}
          onGoTo={() => runCommand("open-file")}
          onChat={() => setEditing(false)}
        />
      )}
      {editing && (
        <EditorRail
          tool={tool}
          explorerShown={explorerShown}
          search={canSearch}
          unviewed={unviewed}
          toReview={review && toReview}
          onTool={(t, how) => {
            if (how === "press") return showTool(t);
            if (!explorerDocked) return;
            setTool(t);
            showExplorer(true);
          }}
          browserDot={browserDot}
          onGit={workspace.is_git_repo ? openGitTab : undefined}
          onBrowser={canBrowse ? openBrowserTab : undefined}
          onShortcuts={() => runCommand("shortcut-sheet")}
          onSettings={() => setSettings({ tab: "general" })}
        />
      )}
      {editing && (
        <Explorer
          key={workspace.workspace_id}
          workspace={workspace}
          tool={tool}
          mode={editor.explorer}
          shown={explorerShown}
          width={editor.explorerWidth}
          maxWidth={explorerMax}
          onWidth={(explorer) => setEditorSize((l) => ({ ...l, explorer }))}
          searchAsk={searchAsk}
          folded={editorSize.folded}
          onFold={foldSection}
          ask={sectionAsk}
          showing={current}
          reveal={reveal?.workspaceId === workspace.workspace_id ? reveal : null}
          onOpen={openInEditor}
          onUnviewed={setUnviewed}
          review={review}
          onAddToChat={chatFor(workspace.workspace_id) ? (path) => addToChat(workspace.workspace_id, fileBlock(path)) : undefined}
          onMoved={(from, to) => moveDocs(workspace.workspace_id, from, to)}
          onClose={() => setExplorerDrawer(false)}
        />
      )}
      {/* Hidden, not unmounted, behind the canvas: open files keep typing not yet saved. */}
      <main
        ref={center}
        className={cn("flex min-w-0 flex-1 flex-col outline-none", pane === "automations" && "hidden")}
        // Where focus goes when a drawer closes and what opened it is gone.
        tabIndex={-1}
        data-shell-center={pane === "automations" ? undefined : ""}
      >
        {listing === "chats" && (
          <ChatsCenter
            chatId={chatId}
            tabs={chatTabs}
            onSelect={selectChat}
            onClose={closeChat}
            onStarted={(id, wid) => {
              if (!wid) return selectChat(id);
              // A worktree picked before the first message made it a regular session: it shows with the workspaces.
              setView("workspaces");
              setWorkspaceId(wid);
              selectSession(id, wid);
            }}
            seed={newChat?.workspaceId === null ? newChat : null}
            arrived={arrived}
            onArrive={setArrived}
            newChatAsks={newChatAsks}
            onMove={moveChat}
            onOpenSession={openChatIn}
            onNewChat={(agent, request) => {
              selectChat(null);
              setNewChat({ workspaceId: null, agent, request });
            }}
            panel={{ mode: mode.panel, width: mode.panelWidth }}
            wide={chatBrowserWide}
            onWide={setChatBrowserWide}
            leading={menu}
            strip={strip}
            shortcuts={pane === "workspace"}
          />
        )}
        {/* Kept mounted, hidden, behind the chats: an open file's typing not yet saved stays. */}
        <div className={listing === "chats" ? "hidden" : "contents"}>
          <ShortcutsOn.Provider value={listing === "workspaces"}>
          {(!workspaceId || firstRun) && menu && <div className="flex h-11 shrink-0 items-center border-b px-2">{menu}</div>}
          {(!workspaceId || firstRun) && pane === "workspace" && strip}
          {firstRun ? (
            <FirstRun
              account={account}
              project={workspace && !readOnly ? workspace : null}
              onOpenFolder={() => requestAdd({ kind: "pick" })}
              onClone={() => requestAdd({ kind: "clone" })}
              onOpenRecent={(path) => requestAdd({ kind: "path", path })}
              onDone={() => {
                rememberWelcomed();
                setFirstRun(false);
              }}
            />
          ) : workspaceId ? (
            <>
              {removed && workspace && <ArchivedBanner key={workspace.workspace_id} workspace={workspace} />}
              {readOnlyRoot && (
                <p className="text-muted-foreground border-b px-5 py-1.5 text-xs" role="status" data-testid="root-banner">
                  These sessions ran in the repository folder — they're read-only.
                </p>
              )}
              {/* One tree in two layouts: in the Editor the same chat and files are a grid around the code, in Chat a stack
                  under the tabs. Nothing here remounts, so typing, scroll and framed pages survive the switch. */}
              <div
                className={inEditorView ? "grid min-h-0 flex-1" : "contents"}
                style={inEditorView ? editorGrid(beside ? editor.chatWidth : null) : undefined}
                data-testid="center-layout"
              >
              {inEditorView && <h1 className="sr-only">{page ? PAGE_NAMES[page] : current ? basename(current.path) : EDITOR_LABEL}</h1>}
              {inEditorView ? (
                <EditorTabs
                  docs={shownDocs}
                  active={currentKey}
                  pages={pages}
                  history={seen}
                  unsaved={unsaved}
                  onSelect={setActiveDoc}
                  onClose={closeDoc}
                  trailing={
                    <>
                      {working && lastChanged && (
                        <ChangedPlace
                          at={lastChanged}
                          onOpen={({ path, line }) => openInEditor(path, { view: workspace?.is_git_repo ? "changes" : undefined, line })}
                        />
                      )}
                      {working && <FollowButton agent={agentName} on={following} onChange={setFollowing} />}
                    </>
                  }
                  shortcuts={editing}
                />
              ) : (
                <CenterTabs
                  workspaceId={workspaceId}
                  sessionId={sessionId}
                  removed={readOnly}
                  docs={shownDocs}
                  active={showingTerminal ? TERMINAL_TAB : current && docKey(current)}
                  terminal={terminalTab}
                  onSelectSession={selectSession}
                  onSelectDoc={setActiveDoc}
                  onCloseDoc={closeDoc}
                  leading={menu}
                  trailing={
                    workspace && !readOnly && !(mode.panel === "docked" ? !panelSize.collapsed : panelDrawer) ? (
                      <>
                        <PrPill
                          workspaceId={workspace.workspace_id}
                          sessionId={sessionId}
                          onOpen={() =>
                            mode.panel === "docked"
                              ? setPanelSize((l) => ({ ...l, collapsed: false }))
                              : openPanelDrawer(true)
                          }
                        />
                        <SwitchView className="ml-1" onClick={() => setEditing(true)} />
                      </>
                    ) : null
                  }
                  // Behind the Automations canvas, or the chats, the tabs are out of view: their keys are left alone.
                  shortcuts={pane === "workspace" && listing === "workspaces"}
                />
              )}
              {beside && (
                <ChatHead
                  workspaceId={workspaceId}
                  sessionId={sessionId}
                  onSelectSession={selectSession}
                />
              )}
              {beside && (
                <ColumnEdge
                  label="Resize conversation"
                  className="relative z-20 -ml-1"
                  style={{ gridColumn: 2, gridRow: "1 / -1", justifySelf: "start" }}
                  grows="left"
                  value={editor.chatWidth}
                  min={EDITOR_CHAT.min}
                  max={chatMax}
                  onChange={(chat) => setEditorSize((l) => ({ ...l, chat }))}
                />
              )}
              <div className={inEditorView ? "min-w-0" : "contents"} style={{ gridArea: "strip" }}>
                {pane === "workspace" && strip}
              </div>
              <div
                className={
                  inEditorView ? "contents" : cn("relative min-h-0 flex-1 transition-opacity duration-200", reconnecting && "opacity-60")
                }
              >
                <TabPane
                  active={inEditorView || (current === null && !showingTerminal)}
                  area={inEditorView ? "chat" : undefined}
                  dim={inEditorView && reconnecting}
                  // Over the files' cells: the conversation opens, and the composer's menus reach, over the code.
                  className={inEditorView ? cn("z-10", beside ? "border-l" : "border-t") : undefined}
                  // With nothing to stop, Esc in the composer goes back to the code.
                  onEscape={inEditorView ? (from) => from.closest('[data-testid="composer"]') !== null && focusArea("code") : undefined}
                >
                  {/* A removed worktree has no files to open, nor does a read-only root. */}
                  <FileLinksContext.Provider
                    value={
                      workspace && !readOnly
                        ? {
                            workspace,
                            open: (path) => openDoc({ workspaceId: workspace.workspace_id, path }),
                            // Changes review in the panel, beside the chat; a plain folder has none: the file opens as it is.
                            openDiff: (path) =>
                              editing
                                ? openInEditor(path, workspace.is_git_repo ? { view: "changes" } : {})
                                : workspace.is_git_repo
                                ? setShowChange((c) => ({ workspaceId: workspace.workspace_id, path, n: (c?.n ?? 0) + 1 }))
                                : openDoc({ workspaceId: workspace.workspace_id, path }),
                          }
                        : null
                    }
                  >
                    <AgentTerminalsContext.Provider value={agentTerminals}>
                      <SessionPanel
                        workspaceId={workspaceId}
                        sessionId={sessionId}
                        arrived={arrived}
                        onArrive={setArrived}
                        notice={moveNote && moveNote.id === sessionId ? moveNote.text : null}
                        onSessionStarted={(id) => {
                          setNewChat(null);
                          setSessionId(id);
                        }}
                  onOpenSession={openChatIn}
                        onSent={() => setFollowing(true)}
                        onShowChange={toChange.length ? showProposal : undefined}
                        onCode={!!pending && drawnProposal === pending.request_id && !!workspace && !besides(pending, workspace)}
                        onNewChat={(agent, request) => {
                          selectSession(null);
                          setNewChat({ workspaceId, agent, request });
                        }}
                        newChat={newChat?.workspaceId === workspaceId ? newChat : null}
                        dock={
                          inEditorView && !beside
                            ? {
                                open: convoOpen,
                                onOpen: setConvoOpen,
                                onShowBeside: canBeside ? () => showChatBeside(true) : undefined,
                                sessions: (
                                  <SessionPicker workspaceId={workspaceId} sessionId={sessionId} side="top" plus={false} className="max-w-52 @max-[760px]/row:max-w-36" onSelect={selectSession} />
                                ),
                              }
                            : null
                        }
                        onContinue={
                          readOnlyRoot
                            ? () =>
                                setContinueRequest({
                                  root: workspaceId,
                                  nonce: ++continues.current,
                                })
                            : undefined
                        }
                      />
                    </AgentTerminalsContext.Provider>
                  </FileLinksContext.Provider>
                </TabPane>
                {/* Every workspace's open files stay mounted, so typing not yet saved survives a switch. */}
                {docs.map((d) => {
                  const own = workspaces?.find((w) => w.workspace_id === d.workspaceId);
                  if (!own) return null;
                  const key = docKey(d);
                  const onDirty = (dirty: boolean) => markUnsaved(key, dirty);
                  return (
                    <TabPane
                      key={key}
                      active={current === d}
                      area={inEditorView ? "code" : undefined}
                      dim={inEditorView && reconnecting}
                      onPress={inEditorView ? () => setConvoOpen(false) : undefined}
                      onUse={inEditorView ? (at) => at.closest("[data-file-body]") && setFollowing(false) : undefined}
                    >
                      <FileView
                        workspaceId={d.workspaceId}
                        path={d.path}
                        changesFrom={d.diff}
                        at={d.at}
                        active={current === d}
                        code={inEditorView}
                        follow={editing && following && working}
                        statusSlot={statusSlot}
                        onDirty={onDirty}
                        driveTo={editing && d.workspaceId === workspaceId ? { sessionId, agent: agentName, onAsked: () => setConvoOpen(!beside), onOpen: (path) => goByItself(path), onReview: (path, change) => openInEditor(path, { view: "changes", change }), onProposal: setDrawnProposal, showAsked } : null}
                        onReveal={(path) => {
                          setReveal((r) => ({ workspaceId: d.workspaceId, path, n: (r?.n ?? 0) + 1 }));
                          if (!editing) return;
                          setTool("explorer");
                          foldSection("files", false);
                          showExplorer(true);
                        }}
                        onAddToChat={
                          chatFor(d.workspaceId) ? (path) => addToChat(d.workspaceId, fileBlock(path)) : undefined
                        }
                      />
                    </TabPane>
                  );
                })}
                {pages.includes(BROWSER_TAB) && (
                  <TabPane active={showingBrowser} area="code" onPress={() => setConvoOpen(false)}>
                    <BrowserPanel
                      workspaceId={workspaceId}
                      sessionId={sessionId}
                      active={showingBrowser && editing}
                      reveal={browserAsk?.workspaceId === workspaceId ? browserAsk : null}
                    />
                  </TabPane>
                )}
                {pages.includes(GIT_TAB) && (
                  <TabPane active={page === GIT_TAB} area="code" dim={reconnecting} onPress={() => setConvoOpen(false)}>
                    <EditorGit key={workspaceId} workspace={workspace!} active={page === GIT_TAB && editing} onOpenFile={(path) => openInEditor(path)} />
                  </TabPane>
                )}
                {inEditorView && (
                  <EditorTerminal
                    key={`terminal-${workspaceId}`}
                    workspaceId={workspaceId}
                    hidden={agentTerminals.ids}
                    remote={remote}
                    layout={panelSize}
                    asked={terminalAsked === workspaceId}
                    onAsked={(on) => setTerminalAsked(on ? workspaceId : null)}
                    onUse={() => setConvoOpen(false)}
                    shortcuts={editing}
                    onLayout={setPanelSize}
                  />
                )}
                {inEditorView && !currentKey && (
                  <div
                    className={cn(AREA_FOCUS, "grid min-h-0 place-items-center overflow-y-auto")}
                    style={{ gridArea: "code" }}
                    role="region"
                    aria-label={CODE_LABEL}
                    data-editor-area="code"
                    tabIndex={-1}
                  >
                    <EmptyState
                      icon={<Code />}
                      title={toReview ? `${plural(toReview, "file", "files")} to review` : "No file open"}
                      body={toReview ? "Keep or undo what the agent changed." : `Pick one from the list, or press ${hint("open-file")}.`}
                      actions={
                        toReview > 0 && (
                          <Button size="sm" onClick={() => openInEditor(review!.files![0]!.path, { view: "changes" })}>
                            Start with {basename(review!.files![0]!.path)}
                          </Button>
                        )
                      }
                    />
                  </div>
                )}
                {terminalTab && !inEditorView && workspaceId && (
                  <TabPane active={showingTerminal}>
                    <TerminalPanel
                      key={workspaceId}
                      workspaceId={workspaceId}
                      hidden={agentTerminals.ids}
                      remote={remote}
                      place="tab"
                      onPlace={(place) => placeTerminal(workspaceId, place)}
                    />
                  </TabPane>
                )}
              </div>
              </div>
            </>
          ) : homeRepo ? (
            <Home
              rootId={homeRepo.workspace_id}
              onCreated={selectWorkspace}
              onStarted={(wid, id) => {
                setWorkspaceId(wid);
                selectSession(id, wid);
              }}
              onOpenChat={(wid, id) => {
                setWorkspaceId(wid);
                selectSession(id, wid);
              }}
            />
          ) : (
            <div className="m-auto">
              <EmptyState
                title={
                  publishable && workspaces?.some((w) => w.parent_workspace_id === null)
                    ? "No worktree open"
                    : "No workspace yet"
                }
                body={
                  publishable && workspaces?.some((w) => w.parent_workspace_id === null)
                    ? "Pick a repository to open one."
                    : "Add a project folder to get started."
                }
                actions={
                  <Button size="sm" variant="secondary" disabled={!online} onClick={() => requestAdd({ kind: "pick" })}>
                    Add repository
                  </Button>
                }
              />
            </div>
          )}
          </ShortcutsOn.Provider>
        </div>
      </main>
      {editing && (
        <EditorStatus branch={workspace.branch} onGit={workspace.is_git_repo ? openGitTab : undefined} slot={setStatusSlot} />
      )}
      {workspace && !readOnly && (
        // Mounted but parked in the Editor, whose own parts stand in for it: its lists and open terminals keep their state.
        <div
          className={pane === "automations" || listing === "chats" || inEditorView ? "hidden" : "contents"}
          aria-hidden={inEditorView || undefined}
        >
          <ShortcutsOn.Provider value={listing === "workspaces" && !inEditorView}>
          <WorkspacePanel
            parked={inEditorView}
            onEditor={() => setEditing(true)}
            workspace={workspace}
            sessionId={sessionId}
            hiddenTerminals={agentTerminals.ids}
            terminalInTab={inEditorView || terminalTabs.has(workspace.workspace_id)}
            browserShown={showingBrowser}
            onBrowserDot={setBrowserDot}
            onPlaceTerminal={(place) => placeTerminal(workspace.workspace_id, place)}
            browserTab={!inEditorView && browserAsk?.workspaceId === workspace.workspace_id ? browserAsk : null}
            showing={current}
            remote={remote}
            onOpen={(path, diff) => openDoc({ workspaceId: workspace.workspace_id, path, diff })}
            onAddToChat={chatFor(workspace.workspace_id) ? (path) => addToChat(workspace.workspace_id, fileBlock(path)) : undefined}
            onMoved={(from, to) => moveDocs(workspace.workspace_id, from, to)}
            reveal={!inEditorView && reveal?.workspaceId === workspace.workspace_id ? reveal : null}
            showChange={showChange?.workspaceId === workspace.workspace_id ? showChange : null}
            showReview={showReview?.workspaceId === workspace.workspace_id ? showReview : null}
            wide={browserWide}
            onWide={setBrowserWide}
            layout={panelSize}
            onLayout={setPanelSize}
            maxWidth={panelMax}
            panelWidth={mode.panelWidth}
            mode={mode.panel}
            // Kept shut behind the canvas: a drawer there would open on nothing; its keys wait too.
            drawer={panelDrawer && pane === "workspace" && listing === "workspaces"}
            shortcuts={pane === "workspace" && listing === "workspaces"}
            onDrawer={openPanelDrawer}
          />
          </ShortcutsOn.Provider>
        </div>
      )}
    </div>
  );
  return (
    <VoiceContext.Provider value={bridge.voice}>
      <OpenSettingsContext.Provider value={setSettings}>
        <OpenAgentsContext.Provider value={openAgents}>
        <RecordingProvider
          canShowBrowser={!!workspace && !readOnly}
          onShowBrowser={() => {
            setPane("workspace");
            if (inEditorView) openBrowserTab();
          }}
          onReview={() => setPane("automations")}
        >
          <RemoteHostContext.Provider value={remote}>
            <TerminalActionsContext.Provider value={terminalActions}>{view}</TerminalActionsContext.Provider>
          </RemoteHostContext.Provider>
        </RecordingProvider>
        </OpenAgentsContext.Provider>
      </OpenSettingsContext.Provider>
    </VoiceContext.Provider>
  );
}

/**
 * The workspace beside the conversation: files, changes and history above,
 * its terminals below. Docked, it is resizable and collapsible (the layout is a
 * client preference); in a narrower window the same contents open as a drawer
 * from a rail, and the stored collapse does not apply.
 */
function WorkspacePanel({
  parked,
  onEditor,
  browserShown,
  onBrowserDot,
  workspace,
  sessionId,
  hiddenTerminals,
  terminalInTab = false,
  onPlaceTerminal,
  browserTab = null,
  showing,
  remote,
  onOpen,
  onAddToChat,
  onMoved,
  reveal: revealAt,
  showChange = null,
  showReview = null,
  wide,
  onWide,
  layout,
  onLayout: setLayout,
  maxWidth,
  panelWidth,
  mode,
  drawer,
  onDrawer,
  shortcuts,
}: {
  workspace: WorkspaceInfo;
  /** The chat on screen, which resolves the branch's conflicts. */
  sessionId: string | null;
  /** Terminals shown over the composer, left out of the dock. */
  hiddenTerminals: ReadonlySet<string>;
  /** The worktree's terminals show as a center tab; the dock says so. */
  terminalInTab?: boolean;
  onPlaceTerminal?(place: TerminalPlace): void;
  /** A browser tab to bring forward; a new `n` shows it again. */
  browserTab?: { tabId: string; n: number } | null;
  /** The file showing in the middle, to mark it in its list. */
  showing: OpenDoc | null;
  /** The host is on another computer, so its `localhost` is not this one's. */
  remote: boolean;
  /** Open a file; from the Diff list, with the comparison its changes come from. */
  onOpen(path: string, diff?: DiffRequest): void;
  /** Hand a file to the worktree's chat; absent while it has none. */
  onAddToChat?(path: string): void;
  onMoved(from: string, to: string): void;
  /** A path to show in Files; a new `n` shows it again. */
  reveal: { path: string; n: number } | null;
  /** A file to review in Diff; a new `n` shows it again. */
  showChange?: { path: string; n: number } | null;
  /** The Diff tab to show, open; a new `n` shows it again. */
  showReview?: { n: number } | null;
  /** The browser fills the window beside a narrow chat (Expand). */
  wide: boolean;
  onWide(wide: boolean): void;
  layout: PanelLayout;
  onLayout: React.Dispatch<React.SetStateAction<PanelLayout>>;
  /** The widest a resize takes it while it docks. */
  maxWidth: number;
  /** The width it shows at (`shellMode`): docked, the stored width or the room left, whichever is less. */
  panelWidth: number;
  /** Docked beside the center, or a drawer over it (`shellMode`). */
  mode: PanelMode;
  /** The drawer is open (drawer modes). */
  drawer: boolean;
  onDrawer(open: boolean): void;
  /** The panel's shortcuts run (it is on screen, not behind the Automations canvas). */
  shortcuts: boolean;
  /** Out of view while the worktree is in the Editor: nothing brings it forward. */
  parked: boolean;
  /** Switch the worktree to the Editor. */
  onEditor(): void;
  /** Parked, the browser is on screen as the Editor's tab. */
  browserShown: boolean;
  /** Whether a page an agent opened waits to be looked at. */
  onBrowserDot(on: boolean): void;
}) {
  const [tab, setTab] = useState<Tab>("files");
  // Views mount on first visit and then stay mounted, so switching tabs
  // keeps each one's state (open files, selected diff, scroll).
  // Diff mounts from the start too: its tab shows how many files changed.
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set(["files", "diff"]));
  const [changes, setChanges] = useState<DiffCount | null>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const split = useRef<HTMLDivElement>(null);
  const splitting = useRef(false);
  // Height follows the pointer directly while dragging; otherwise it animates.
  const [splitDrag, setSplitDrag] = useState(false);
  const workspaceId = workspace.workspace_id;
  // The dock is only its bar until this worktree has a terminal to show.
  const hasTerminal = useHost((s) =>
    Object.values(s.terminals).some((t) => t.workspace_id === workspaceId && !hiddenTerminals.has(t.terminal_id)),
  );
  const terminalBar = layout.terminalCollapsed || !hasTerminal || terminalInTab;

  const docked = mode === "docked";
  // Collapsed, the docked panel snaps to a rail and its contents fade out but stay
  // mounted, so open files and terminals survive. A closed drawer keeps them mounted too.
  const collapsed = layout.collapsed;
  /** Its contents are in view: docked and not collapsed, or the drawer open. */
  const shown = !parked && (docked ? !collapsed : drawer);
  function setShown(open: boolean) {
    if (!docked) return onDrawer(open);
    setLayout((l) => (l.collapsed === !open ? l : { ...l, collapsed: !open }));
  }
  const latestSetShown = useRef(setShown);
  latestSetShown.current = setShown;

  // A breadcrumb brings Files forward, open, at its path.
  useSignal(revealAt, () => {
    setTab("files");
    latestSetShown.current(true);
  });

  // An agent's new page brings the browser forward on its tab, unless the person is busy here (spec 7.4.4).
  const panelBox = useRef<HTMLDivElement>(null);
  const [browserReveal, setBrowserReveal] = useState<{ tabId: string; n: number } | null>(null);
  const showBrowserTab = (tabId: string) => {
    setBrowserReveal((r) => ({ tabId, n: (r?.n ?? 0) + 1 }));
    setTab("browser");
    latestSetShown.current(true);
  };
  const autoOpen = useBrowserAutoOpen({
    workspaceId,
    sessionId,
    panel: panelBox,
    shown,
    onBrowser: tab === "browser",
    docked,
    onShow: showBrowserTab,
    parked,
    browserShown,
  });
  useEffect(() => onBrowserDot(autoOpen.dot), [onBrowserDot, autoOpen.dot]);

  // A terminal's link brings the browser forward on its tab.
  useSignal(browserTab, (b) => showBrowserTab(b.tabId));

  // A recording brings the browser forward, open.
  const showBrowser = useRecording()?.showBrowser ?? 0;
  useEffect(() => {
    if (!showBrowser || parked) return;
    setTab("browser");
    latestSetShown.current(true);
  }, [showBrowser]);

  useEffect(() => {
    setVisited((v) => (v.has(tab) ? v : new Set([...v, tab])));
  }, [tab]);

  // The Diff tab's review, or its list.
  const [reviewing, setReviewing] = useState(false);
  // A file asked for from the chat, or a commit's file from the Git tab: the review opens at it.
  const [diffFocus, setDiffFocus] = useState<DiffFocus | null>(null);
  const reviewChange = (path: string, commit?: string) => {
    setDiffFocus((f) => ({ path, commit, n: (f?.n ?? 0) + 1 }));
    setTab("diff");
    latestSetShown.current(true);
    setReviewing(true);
    if (docked) onWide(true);
  };
  useSignal(showReview, () => {
    setTab("diff");
    latestSetShown.current(true);
  });
  useSignal(showChange, (c) => reviewChange(c.path));
  // One panel serves every worktree: another worktree starts on its Diff list, not the last one's review.
  useEffect(() => setReviewing(false), [workspaceId]);

  // Wide holds only for the browser, the review and the Git graph, open and docked.
  const expanded = docked && wide && (tab === "browser" || tab === "git" || (tab === "diff" && reviewing)) && !collapsed;
  useEffect(() => {
    if (wide && !expanded) onWide(false);
  }, [wide, expanded, onWide]);
  // Docked, the review needs the wide panel: narrowed, collapsed or left, the panel goes back to the list.
  useEffect(() => {
    if (docked && reviewing && !expanded) setReviewing(false);
  }, [docked, reviewing, expanded]);
  const width = expanded ? `calc(100vw - ${RAIL + WIDE_CHAT}px)` : collapsed ? RAIL : panelWidth;

  useShortcut("toggle-panel", () => setShown(!shown), shortcuts);
  /** A view's shortcut opens it; pressed again while it shows, the panel collapses (or its drawer closes). */
  const showView = (t: Tab) => {
    if (shown && tab === t) return setShown(false);
    setTab(t);
    setShown(true);
  };
  useShortcut("show-files", () => showView("files"), shortcuts);
  useShortcut("show-review", () => showView("diff"), shortcuts);
  useShortcut("show-git", () => showView("git"), shortcuts);
  useShortcut("show-browser", () => showView("browser"), shortcuts);
  // A hidden panel opens with its terminal showing; an open one folds or unfolds it.
  // With no terminal there is nothing to fold: the shortcut leads to New terminal instead, and the layout stays.
  const [newTerminal, setNewTerminal] = useState(0);
  const dock = useRef<HTMLElement>(null);
  useEffect(() => {
    if (newTerminal) dock.current?.querySelector<HTMLElement>("[data-new-terminal]")?.focus();
  }, [newTerminal]);
  useShortcut("toggle-terminal", () => {
    // Shown as a center tab: the key brings it forward there.
    if (terminalInTab) return onPlaceTerminal?.("tab");
    if (!hasTerminal) {
      setShown(true);
      return setNewTerminal((n) => n + 1);
    }
    if (shown) return setLayout((l) => ({ ...l, terminalCollapsed: !l.terminalCollapsed }));
    setLayout((l) => (l.terminalCollapsed ? { ...l, terminalCollapsed: false } : l));
    setShown(true);
  }, shortcuts);
  // Docked and collapsed, the contents stay mounted but out of reach under the rail.
  const tucked = docked && collapsed;
  const reveal = (
    <Button
      className="animate-fade-in absolute top-1.5 left-1.5"
      size="icon-sm"
      variant="ghost"
      title={`Show panel (${hint("toggle-panel")})`}
      aria-label="Show panel"
      onClick={() => setShown(true)}
    >
      <PanelRightOpen />
    </Button>
  );
  const sheet = useDrawer({
    open: drawer,
    enabled: !docked,
    side: "right",
    width: layout.width,
    label: "Workspace panel",
    onClose: () => onDrawer(false),
  });
  const contents = (
    <div
      ref={panelBox}
      className={cn("flex h-full flex-col transition-opacity duration-150 ease-out", tucked && "opacity-0")}
      style={docked ? { width: expanded ? "100%" : panelWidth - 1 } : undefined}
      aria-hidden={tucked}
      inert={tucked}
      data-testid="workspace-panel"
    >
      {/* The branch's pull request, above the tabs; when the panel is closed, its pill in the tab bar stands in. */}
      <div className="shrink-0 px-2 pt-2 empty:hidden">
        <MergeCard workspaceId={workspaceId} sessionId={sessionId} />
      </div>
      {/* Mockup v24 `.ptabs`: words on the 44px line, the one shown medium over a 2px underline. */}
      <nav className="@container/switch flex h-11 shrink-0 items-stretch gap-4 border-b px-3.5" aria-label="Views">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={cn(
              "focus-visible:ring-ring/50 text-ui relative flex items-center gap-1.5 rounded-sm transition-colors outline-none focus-visible:ring-2",
              tab === t.id
                ? "text-foreground after:bg-foreground font-medium after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-full"
                : "text-muted-foreground hover:text-foreground",
            )}
            aria-current={tab === t.id ? "page" : undefined}
            title={t.id === "diff" && changes ? changedFiles(changes) : undefined}
            onClick={() => setTab(t.id)}
            // A file dragged from Files opens the browser on the way to a page.
            onDragEnter={() => t.id === "browser" && draggedFile() && setTab("browser")}
          >
            {t.label}
            {t.id === "diff" && changes && (
              <span
                className="bg-accent text-muted-foreground text-2xs rounded-full px-1.5 font-normal tabular-nums"
                aria-hidden
                data-testid="diff-count"
              >
                {changes.count}
                {changes.truncated && "+"}
              </span>
            )}
            {t.id === "browser" && autoOpen.dot && (
              <span className="bg-brand ring-background absolute top-3 -right-2 size-1.5 rounded-full ring-2" data-testid="browser-dot">
                <span className="sr-only">, an agent opened a page</span>
              </span>
            )}
          </button>
        ))}
        {!parked && <SwitchView className="mr-1 ml-auto self-center" onClick={onEditor} />}
        <Button
          className={cn("-mr-1.5 -ml-3 self-center", parked && "ml-auto")}
          size="icon-sm"
          variant="ghost"
          title={`Hide panel (${hint("toggle-panel")})`}
          aria-label="Hide panel"
          onClick={() => setShown(false)}
        >
          <PanelRightClose />
        </Button>
      </nav>
      <div ref={split} className="flex min-h-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          <TabPane active={tab === "files"}>
            <FilesPanel
              workspaceId={workspaceId}
              isGitRepo={workspace.is_git_repo}
              selected={showing?.path ?? null}
              onOpen={onOpen}
              onAddToChat={onAddToChat}
              onMoved={onMoved}
              reveal={revealAt}
              active={tab === "files" && shown}
            />
          </TabPane>
          {visited.has("diff") && (
            <TabPane active={tab === "diff"}>
              <DiffPanel
                workspace={workspace}
                onCount={setChanges}
                active={tab === "diff"}
                paused={parked}
                review={reviewing}
                onReview={(on) => {
                  setReviewing(on);
                  // The review takes the room beside a narrow chat; the list gives it back.
                  if (docked) onWide(on);
                }}
                focus={diffFocus}
                onOpenFile={onOpen}
                onMissing={(path) => {
                  // No changes to review: the file opens as it is.
                  setReviewing(false);
                  onOpen(path);
                }}
              />
            </TabPane>
          )}
          {visited.has("git") && (
            <TabPane active={tab === "git"}>
              <GitPanel
                workspace={workspace}
                wide={expanded}
                onWide={docked ? onWide : undefined}
                onOpenDiff={reviewChange}
              />
            </TabPane>
          )}
          {visited.has("browser") && (
            <TabPane active={tab === "browser"}>
              <BrowserPanel
                workspaceId={workspaceId}
                sessionId={sessionId}
                active={tab === "browser" && shown}
                reveal={browserReveal}
                wide={expanded}
                // A drawer has no room to widen into.
                onWide={docked ? () => onWide(!expanded) : undefined}
              />
            </TabPane>
          )}
        </div>
        {terminalBar ? (
          <div className="shrink-0 border-t" />
        ) : (
          <div
            className="hover:bg-sidebar-border focus-visible:bg-sidebar-border h-1 shrink-0 cursor-row-resize border-t transition-colors"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize terminal"
            aria-valuenow={Math.round(layout.terminal * 100)}
            aria-valuemin={Math.round(TERMINAL_MIN * 100)}
            aria-valuemax={Math.round(TERMINAL_MAX * 100)}
            tabIndex={0}
            title={DRAG_TO_RESIZE}
            onKeyDown={(e) => {
              const step = e.key === "ArrowUp" ? TERMINAL_STEP : e.key === "ArrowDown" ? -TERMINAL_STEP : 0;
              if (!step) return;
              e.preventDefault();
              setLayout((l) => ({
                ...l,
                terminal: Math.min(TERMINAL_MAX, Math.max(TERMINAL_MIN, l.terminal + step)),
              }));
            }}
            onPointerDown={(e) => {
              splitting.current = true;
              setSplitDrag(true);
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const box = split.current?.getBoundingClientRect();
              if (!splitting.current || !box || box.height === 0) return;
              const terminal = Math.min(
                TERMINAL_MAX,
                Math.max(TERMINAL_MIN, (box.bottom - e.clientY) / box.height),
              );
              setLayout((l) => ({ ...l, terminal }));
            }}
            onPointerUp={() => {
              splitting.current = false;
              setSplitDrag(false);
            }}
          />
        )}
        <section
          ref={dock}
          // Not clipped: a folded dock's menu opens upward over the views. The panel clips the body itself.
          className={cn("min-h-0 shrink-0", !splitDrag && "ease-std transition-[height] duration-200")}
          // Both heights inline (the folded bar's, or a share of the split) so the change animates.
          style={{
            height: terminalBar ? TERMINAL_BAR : `${layout.terminal * 100}%`,
          }}
          aria-label="Terminal"
        >
          {terminalInTab ? (
            <TerminalElsewhere onBack={() => onPlaceTerminal?.("dock")} />
          ) : (
            <TerminalPanel
              workspaceId={workspaceId}
              hidden={hiddenTerminals}
              remote={remote}
              bar={terminalBar}
              onStarted={() => setLayout((l) => (l.terminalCollapsed ? { ...l, terminalCollapsed: false } : l))}
              onFold={(folded) => setLayout((l) => ({ ...l, terminalCollapsed: folded }))}
              place="dock"
              onPlace={onPlaceTerminal}
            />
          )}
        </section>
      </div>
    </div>
  );
  // Docked or a drawer, the column is one element in one place, so its contents never remount.
  return (
    <>
      <BrowserPipLayer
        pip={autoOpen.pip}
        note={autoOpen.note}
        // The size the Browser tab would show the page at, so it never reflows.
        viewport={() => lastBrowserViewport() ?? viewportOf({ width: panelWidth, height: window.innerHeight - 200 })}
        onOpen={showBrowserTab}
        onShrink={autoOpen.shrink}
        onGrow={autoOpen.grow}
        onHide={autoOpen.hide}
      />
      {!docked && (
        <aside className="bg-sidebar border-sidebar-border relative shrink-0 border-l" style={{ width: RAIL }}>
          {reveal}
        </aside>
      )}
      {sheet.scrim}
      <aside
        ref={sheet.ref}
        {...sheet.props}
        className={cn("bg-sidebar border-sidebar-border", docked ? "relative shrink-0 border-l" : sheet.props.className)}
        style={docked ? { width } : sheet.props.style}
      >
        <div className="absolute inset-0 overflow-hidden">{contents}</div>
        {!docked || expanded ? null : collapsed ? (
          reveal
        ) : (
          <div
            className="hover:bg-sidebar-border focus-visible:bg-sidebar-border absolute top-0 -left-1 z-10 h-full w-2 cursor-col-resize transition-colors"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize panel"
            aria-valuenow={panelWidth}
            aria-valuemin={PANEL.min}
            aria-valuemax={maxWidth}
            tabIndex={0}
            title={DRAG_TO_RESIZE}
            onKeyDown={(e) => {
              // The panel sits on the right: Left widens it.
              const step = e.key === "ArrowLeft" ? 16 : e.key === "ArrowRight" ? -16 : 0;
              if (!step) return;
              e.preventDefault();
              setLayout((l) => ({
                ...l,
                // From the width it shows: a stored width wider than the room steps from the room.
                width: Math.min(maxWidth, Math.max(PANEL.min, panelWidth + step)),
              }));
            }}
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, width: panelWidth };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d) return;
              const width = Math.min(maxWidth, Math.max(PANEL.min, d.width - (e.clientX - d.x)));
              setLayout((l) => ({ ...l, width }));
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
          />
        )}
      </aside>
    </>
  );
}

/**
 * Runs `run` once for each new signal (a `{ n }` request). Switching worktrees hides a worktree's
 * signal and shows it again on return; that is the same signal, so it does not run again.
 */
function useSignal<T>(signal: T | null | undefined, run: (signal: T) => void) {
  const seen = useRef<T | null>(null);
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (!signal || signal === seen.current) return;
    seen.current = signal;
    latest.current(signal);
  }, [signal]);
}

/** "3 changed files", for the Diff tab's count. */
function changedFiles({ count, truncated }: DiffCount): string {
  return `${count}${truncated ? "+" : ""} changed ${count === 1 && !truncated ? "file" : "files"}`;
}

/** Asks before closing a file tab whose typing is not saved. */
function UnsavedDialog({ name, onDiscard, onClose }: { name: string; onDiscard(): void; onClose(): void }) {
  return (
    <Dialog className="max-w-md" aria-label="Discard unsaved edits?" onClose={onClose}>
      <div className="flex flex-col gap-2 px-5 pt-5">
        <h2 className="text-xl font-semibold tracking-tight">Discard unsaved edits?</h2>
        <p className="text-muted-foreground text-sm leading-relaxed">
          <span className="text-foreground font-mono">{name.slice(name.lastIndexOf("/") + 1)}</span> has edits that
          aren't saved. Closing the tab loses them; press ⌘S first to keep them.
        </p>
      </div>
      <div className="flex justify-end gap-2 p-5">
        <Button variant="secondary" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="destructive" size="sm" onClick={onDiscard}>
          Discard
        </Button>
      </div>
    </Dialog>
  );
}

/** A part of the Editor with nothing in it to focus takes the focus itself, and shows it. */
const AREA_FOCUS = "focus-visible:ring-ring/50 outline-none focus-visible:ring-2 focus-visible:ring-inset";

/** A mounted panel; hidden ones keep their state. With an `area` it is a cell of the Editor's grid, not a layer. */
function TabPane({
  active,
  area,
  dim = false,
  className,
  onPress,
  onUse,
  onEscape,
  children,
}: {
  active: boolean;
  area?: "code" | "chat";
  /** On the way back to the host: the content stays, dimmed. */
  dim?: boolean;
  className?: string;
  /** Anything in it is pressed. */
  onPress?(): void;
  /** The person does something in it: a press, a scroll or a key (not an app's command). */
  onUse?(at: Element): void;
  /** Esc in it that nothing in it took; true when it was used. */
  onEscape?(from: Element): boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        area ? cn(AREA_FOCUS, "relative min-h-0 min-w-0 transition-opacity duration-200") : "absolute inset-0",
        dim && "opacity-60",
        active ? "animate-fade-in" : "invisible",
        className,
      )}
      onPointerDown={(e) => {
        onPress?.();
        onUse?.(e.target as Element);
      }}
      // On the way down: the code keeps the scrolls and keys it uses to itself.
      onWheelCapture={onUse && ((e) => onUse(e.target as Element))}
      onKeyDownCapture={
        onUse &&
        ((e) => {
          if (!e.metaKey && !["Shift", "Control", "Alt", "Meta"].includes(e.key)) onUse(e.target as Element);
        })
      }
      onKeyDown={
        onEscape &&
        ((e) => {
          if (e.key === "Escape" && !e.defaultPrevented && e.currentTarget.contains(e.target as Node) && onEscape(e.target as Element))
            e.preventDefault();
        })
      }
      style={area ? { gridArea: area } : undefined}
      {...(area && {
        role: "region",
        "aria-label": area === "code" ? CODE_LABEL : "Conversation",
        "data-editor-area": area === "code" ? "code" : "composer",
        tabIndex: -1,
      })}
      aria-hidden={!active}
      data-active={active}
    >
      {children}
    </div>
  );
}

/**
 * The Editor's grid: the files' bar, the code and its terminals, and the conversation beside them at `chat` pixels, or (null)
 * only its composer docked under them all: it stays at the foot of the window whatever opens above it.
 */
function editorGrid(chat: number | null): React.CSSProperties {
  return chat === null
    ? {
        gridTemplateAreas: '"bar" "strip" "code" "term" "chat"',
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: "2.25rem auto minmax(0, 1fr) auto auto",
      }
    : {
        gridTemplateAreas: '"bar head" "strip strip" "code chat" "term chat"',
        gridTemplateColumns: `minmax(0, 1fr) ${chat}px`,
        gridTemplateRows: "2.25rem auto minmax(0, 1fr) auto",
      };
}

/** The collapsed sidebar's width: a ghost icon button (28px), its padding and the border. */
const RAIL = 41;

/** The sidebar header's dot: there while the host is live; any other state has its own line below. */
function LiveDot() {
  const live = useHost((s) => s.connection.status === "live");
  if (!live) return null;
  return <span className="bg-done -ml-0.5 size-1.5 shrink-0 rounded-full" role="img" aria-label="Connected" title="Connected" />;
}

/**
 * The sidebar. Docked, it is resizable and collapsible (its layout is a client
 * preference). In a narrower window it is a rail, or no column at all and a ☰
 * in the center's bar, and opens as a drawer from the left; the stored
 * collapse does not apply there.
 */
function SidebarFrame({
  layout,
  onLayout: setLayout,
  maxWidth,
  mode,
  drawer,
  onDrawer,
  children,
  footer,
  rail,
  railTop,
  reveal = false,
  folded = false,
  onUnfold,
}: {
  layout: SidebarLayout;
  onLayout: React.Dispatch<React.SetStateAction<SidebarLayout>>;
  /** The widest a resize takes it. */
  maxWidth: number;
  /** Docked, a rail, or no column (`shellMode`). */
  mode: SideMode;
  /** The drawer is open (rail and overlay modes). */
  drawer: boolean;
  onDrawer(open: boolean): void;
  children: React.ReactNode;
  footer: React.ReactNode;
  /** The collapsed rail's foot (account and settings). */
  rail: React.ReactNode;
  /** The collapsed rail's buttons under Show (mockup v24 `.rail`: New session). */
  railTop?: React.ReactNode;
  /** Show a collapsed sidebar, for work that happens there. */
  reveal?: boolean;
  /** Shown as a rail for now, its own layout kept (the expanded browser). */
  folded?: boolean;
  /** Showing it again ends what folded it. */
  onUnfold?(): void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);

  const docked = mode === "docked";
  const collapsed = layout.collapsed || folded;
  function show() {
    if (!docked) return onDrawer(true);
    if (folded) onUnfold?.();
    setLayout((l) => ({ ...l, collapsed: false }));
  }
  function hide() {
    if (!docked) return onDrawer(false);
    setLayout((l) => ({ ...l, collapsed: true }));
  }
  const latestReveal = useRef(() => {});
  latestReveal.current = () => {
    if (!docked) return onDrawer(true);
    setLayout((l) => (l.collapsed ? { ...l, collapsed: false } : l));
  };
  useEffect(() => {
    if (reveal) latestReveal.current();
  }, [reveal]);
  useShortcut("toggle-sidebar", () => ((docked ? collapsed : !drawer) ? show() : hide()));

  // Docked and collapsed, the contents stay mounted but out of reach under the rail.
  const tucked = docked && collapsed;
  const sheet = useDrawer({
    open: drawer,
    enabled: !docked,
    side: "left",
    width: SIDEBAR.initial,
    label: "Sidebar",
    onClose: () => onDrawer(false),
  });
  const contents = (
    <div
      className={cn("relative flex h-full flex-col transition-opacity duration-150 ease-out", tucked && "opacity-0")}
      style={docked ? { width: layout.width - 1 } : undefined}
      aria-hidden={tucked || undefined}
      inert={tucked}
      data-testid="sidebar"
    >
      {/* On the tab bars' 44px line (mockup v24 `.sbar`): the mark, the name, a dot while the host is live, search and hide. */}
      <div className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-3.5" data-testid="sidebar-header">
        <span
          className="bg-foreground text-background text-2xs grid size-4.5 shrink-0 place-items-center rounded-sm font-bold"
          aria-hidden
        >
          Z
        </span>
        <span className="text-sm font-semibold">Zwiim</span>
        <LiveDot />
        <span className="flex-1" />
        <Button
          size="icon-sm"
          variant="ghost"
          title={`Search (${hint("palette")})`}
          aria-label="Search"
          onClick={() => runCommand("palette")}
        >
          <Search />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          title={`Hide sidebar (${hint("toggle-sidebar")})`}
          aria-label="Hide sidebar"
          onClick={hide}
        >
          <PanelLeftClose />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-2.5 pt-1">
        {children}
        {/* The foot (mockup v24 `.sfoot`): the updates card, then the rows and the account, under a hairline. */}
        <div className="border-sidebar-border -mx-2.5 mt-auto flex shrink-0 flex-col gap-px border-t px-2 pt-1.5 pb-2">
          {footer}
        </div>
      </div>
    </div>
  );
  // The collapsed or narrow window's rail: show, and the account at its foot.
  const railed = (
    <>
      <div className="animate-fade-in absolute inset-x-0 top-1.5 flex flex-col items-center gap-1.5">
        <Button
          size="icon-sm"
          variant="ghost"
          title={`Show sidebar (${hint("toggle-sidebar")})`}
          aria-label="Show sidebar"
          onClick={show}
        >
          <PanelLeftOpen />
        </Button>
        {railTop}
        <Button
          size="icon-sm"
          variant="ghost"
          title={`Search (${hint("palette")})`}
          aria-label="Search"
          onClick={() => runCommand("palette")}
        >
          <Search />
        </Button>
      </div>
      {/* Its fade makes it a layer of its own: over the center, so the account menu opening into it stays on top. */}
      <div className="animate-fade-in absolute inset-x-0 bottom-2 z-30 flex flex-col items-center gap-1.5">{rail}</div>
    </>
  );
  // Collapsed, the sidebar narrows to a rail and stays mounted, so its state survives. Docked
  // or a drawer, the column is one element in one place, so its contents never remount.
  return (
    <>
      {mode === "rail" && (
        <aside
          className="bg-sidebar text-sidebar-foreground border-sidebar-border relative shrink-0 border-r"
          style={{ width: RAIL }}
        >
          {railed}
        </aside>
      )}
      {sheet.scrim}
      <aside
        ref={sheet.ref}
        {...sheet.props}
        className={cn(
          "bg-sidebar text-sidebar-foreground border-sidebar-border",
          docked ? "relative shrink-0 border-r" : sheet.props.className,
        )}
        style={docked ? { width: collapsed ? RAIL : layout.width } : sheet.props.style}
      >
        <div className="absolute inset-0 overflow-hidden">{contents}</div>
        {!docked ? null : collapsed ? (
          railed
        ) : (
          <div
            className="hover:bg-sidebar-border focus-visible:bg-sidebar-border absolute top-0 -right-1 z-10 h-full w-2 cursor-col-resize transition-colors"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-valuenow={layout.width}
            aria-valuemin={SIDEBAR.min}
            aria-valuemax={maxWidth}
            tabIndex={0}
            title={DRAG_TO_RESIZE}
            onKeyDown={(e) => {
              const step = e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0;
              if (!step) return;
              e.preventDefault();
              setLayout((l) => ({
                ...l,
                width: Math.min(maxWidth, Math.max(SIDEBAR.min, l.width + step)),
              }));
            }}
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, width: layout.width };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d) return;
              const width = Math.min(maxWidth, Math.max(SIDEBAR.min, d.width + e.clientX - d.x));
              setLayout((l) => ({ ...l, width }));
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
          />
        )}
      </aside>
    </>
  );
}
