import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  FileText,
  GitBranchPlus,
  Loader2,
  Paperclip,
  SquareDashedMousePointer,
  Square,
  SquareTerminal,
  StickyNote,
  Code,
  X,
} from "lucide-react";
import {
  effortFor,
  fastFor,
  FORK_BUSY_NOTE,
  FORK_OFFLINE_NOTE,
  forkRefusalText,
  forkTurnOf,
  hasCapability,
  historyLaunches,
  historyReply,
  isClientError,
  isFullAccess,
  linkAgentMentions,
  modesOf,
  speedFor,
  typedMentionParts,
  offersChatRewind,
  offersFork,
  optionUnavailableDetails,
  revertNotes,
  turnGroups,
  type AgentDefaults,
  type AttachmentBlock,
  type AgentSummary,
  type AgentType,
  type AttachmentTarget,
  type ChoiceOption,
  type ForkTarget,
  type HistoryTurn,
  type LiveTurn,
  type OpParams,
  type OptionsRequest,
  type PendingUserMessage,
  type PromptBlock,
  type QueuedFollowUp,
  type RevertChoice,
  type SessionBackground,
  type SessionCommand,
  type SessionOptions,
  type SessionView,
  type TurnGroup,
  waitingTranscript,
} from "@zwiim/sdk";
import { PendingAttachments, TranscriptChip } from "@/attachments/AttachmentChip";
import { CHAT_STARTERS, CHATS_HEADING, CHATS_SUB, LANDING_OUT_MS, WORKTREE_STARTERS, WORKTREE_SUB } from "@/constants";
import { RevertDialog } from "@/components/RevertDialog";
import { pastedFiles } from "@/attachments/long-paste";
import { UPLOAD_FAILED_MESSAGE, usePendingAttachments } from "@/attachments/usePendingAttachments";
import { Button } from "@/components/ui/button";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { offlinePlaceholder } from "@/panels/launch/ConnectionStrip";
import { ChatCards } from "./agent-ui/AgentUiCard";
import { mergeCards, placeCards } from "./connector-ui/cards";
import { prefersReducedMotion } from "@/lib/motion";
import { answerRequest, clearReceipts, useAnswers } from "@/lib/answers";
import { removeFromChat, sentToChat, useHandedBlocks, type PageBlock } from "@/lib/page-handoff";
import { formatShortcut } from "@/lib/platform";
import { hint, matches, shortcut, useShortcut } from "@/lib/shortcuts";
import { agentChoices, autoConvertLongText, followUpMode, rememberAgentChoices, rememberModelEffort, modelFast, sendKey } from "@/lib/prefs";
import { isOtherSendKey, isSendKey, sendShortcut } from "@/lib/send-key";
import { usePref } from "@/lib/use-pref";
import { sessionState, type SessionState } from "@/lib/session-state";
import { cn } from "@/lib/utils";
import { ContextRing } from "./ContextRing";
import { ModelPicker } from "./ModelPicker";
import { startSpeed } from "./model-picker-state";
import { FullAccessBanner, isPlanning, PlanBanner } from "./OptionsBar";
import { linesText, reference } from "./editor/drive/lines";
import { letLinesGo, useSelected } from "./editor/drive/selection";
import { RequestCard } from "./RequestCard";
import { UnreachableCard } from "./UnreachableCard";
import { MovedBanner } from "./chats/MovedBanner";
import { ContinuedCard, ForkedFromRow, ForkStart } from "./ContinuedCard";
import { dropForkedDraft, EMPTY_DRAFT, forkedDraft, keepForkedDraft, type ComposerDraft } from "./forkedDraft";
import { PlanStrip } from "./PlanStrip";
import { currentPlan, planTurn } from "./tasks/plan";
import { PlanRow } from "./tasks/PlanRow";
import { QueueChips } from "./tasks/QueueChips";
import { TasksButton } from "./tasks/TasksButton";
import { HostDownloads } from "./HostDownloads";
import { Dictation } from "./Dictation";
import { TypedMentions, useDelegationAgents, useMentionMenu } from "./AgentMentions";
import { useSlashMenu } from "./SlashCommands";
import { AgentTerminalCard, AgentTerminalsContext } from "./AgentTerminal";
import { SignInNeededCard } from "./SignInNeededCard";
import { NewChatCard } from "./NewChatCard";
import { closeOnEscape, convoLayer, DockLead, measureFoot, type ConvoDock } from "./editor/DockStrip";
import { ConnectorsButton } from "./connectors/ConnectorsButton";
import { LandingHeading, Starters, WherePicker, WorktreeChip } from "./Landing";
import { worktreeLabel } from "./Sidebar";
import {
  BackgroundWaiting,
  carriedBlocks,
  continuedKeys,
  HistoryTurnView,
  KeptStateContext,
  LiveTurnView,
  moveKept,
  rowGap,
  type RowKind,
  sentKeys,
  stopReasonText,
  TurnFooter,
  type TurnFork,
  type KeptState,
} from "./Transcript";
import { FoldAllContext, type FoldAll } from "./activity/TurnFold";
import { ReceiptLine } from "./activity/Receipt";

const UNAVAILABLE: Record<string, string> = {
  not_installed: "not installed",
  unsupported_platform: "not supported here",
  disabled: "disabled",
  installing: "setting up",
  needs_network: "setup needs network",
  setup_failed: "setup failed",
};

/** "Codex — not installed"; "Gemini CLI — experimental" for agents Zwiim does not support yet. */
export function agentLabel(a: AgentSummary): string {
  if (!a.available) return `${a.name} — ${UNAVAILABLE[a.reason ?? ""] ?? "unavailable"}`;
  return a.support === "experimental" ? `${a.name} — experimental` : a.name;
}

/** The agents a new session offers: the supported ones (Claude Code, Codex). */
export function offeredAgents(agents: readonly AgentSummary[]): AgentSummary[] {
  return agents.filter((a) => a.support === "supported");
}

/**
 * What a new session of an agent starts with: the agent's advertised options,
 * explicit picks, then the Host's defaults (shared by every device), then the
 * model/effort this client last chose for it — each only while still
 * offered. Effort is the chosen model's own (`effortOn`; none on a model
 * without one). The mode is the agent's own one the Host shows (its start
 * mode, or the default chosen in Settings), unless one it offers was picked;
 * only a pick is sent. Codex's plan switch is sent only when flipped. Fast mode, where the chosen model offers it (`fastOn`: as
 * last chosen there, else null), starts as picked, else as remembered. The
 * agent's own speed (`speedOn`: the chosen model's) starts where the Host says,
 * and is sent only when picked.
 */
export function newSessionOptions(
  advertised: SessionOptions,
  remembered: { model: string | null; effort: string | null },
  picks: OptionsRequest,
  effortOn: (model: string | null) => ChoiceOption | null = () => advertised.effort,
  hostDefaults?: AgentDefaults,
  fastOn: (model: string | null) => boolean | null = () => advertised.fast ?? null,
  speedOn: (model: string | null) => ChoiceOption | null = () => advertised.speed ?? null,
): { shown: SessionOptions; request: OptionsRequest } {
  const request: OptionsRequest = {};
  const choose = (key: "model" | "effort", option: ChoiceOption | null) => {
    if (!option) return null;
    // A new session starts from the agent's defaults, so the shown value is
    // always sent — even when it matches what the agent last reported.
    const offered = (v: string | null | undefined): v is string => !!v && option.values.some((o) => o.value === v);
    const current = [picks[key], hostDefaults?.[key], remembered[key]].find(offered) ?? option.current;
    if (current) request[key] = current;
    return { ...option, current };
  };
  const modes = advertised.modes ?? null;
  const pickedMode = modes?.values.some((v) => v.value === picks.mode_id) ? picks.mode_id : undefined;
  if (modes && pickedMode && pickedMode !== modes.current) request.mode_id = pickedMode;
  const advertisedPlan = advertised.plan ?? null;
  if (advertisedPlan !== null && picks.plan !== undefined) request.plan = picks.plan;
  const model = choose("model", advertised.model);
  const rememberedFast = fastOn(model?.current ?? null);
  const fast = rememberedFast === null ? null : (picks.fast ?? rememberedFast);
  if (fast !== null) request.fast = fast;
  const speed = startSpeed(speedOn(model?.current ?? null), picks.speed);
  if (speed.send) request.speed = speed.send;
  return {
    shown: {
      model,
      effort: choose("effort", effortOn(model?.current ?? null)),
      speed: speed.shown,
      modes: modes && { ...modes, current: pickedMode ?? modes.current },
      plan: advertisedPlan === null ? null : (picks.plan ?? advertisedPlan),
      fast,
    },
    request,
  };
}

/**
 * The agent to preselect: the one picked here if still usable, else the
 * Host's default agent, else none while that agent sets up, else the first
 * usable supported one, else the first usable one.
 */
export function defaultAgent(agents: AgentSummary[], preferred: string | null): string | null {
  const usable = agents.filter((a) => a.available);
  const picked = usable.find((a) => a.agent === preferred);
  if (!picked && agents.some((a) => a.default && a.reason === "installing")) return null;
  return (
    picked ??
    usable.find((a) => a.default) ??
    usable.find((a) => a.support === "supported") ??
    usable[0]
  )?.agent ?? null;
}

/** The offered agent the Host is setting up (its default first), which a new session waits for. */
export function settingUpAgent(agents: AgentSummary[]): AgentSummary | null {
  const installing = offeredAgents(agents).filter((a) => a.reason === "installing");
  return installing.find((a) => a.default) ?? installing[0] ?? null;
}

/** How often, and how many times, to look for an agent's options being learned. */
const LEARN_POLL_MS = 2000;
const LEARN_POLLS = 30;

/**
 * What a new session starts with, chosen before it was shown: an agent and its picks (a new chat
 * with another agent), or a task typed in the palette. Each seed is a new `n`.
 */
export interface NewChatSeed {
  agent?: string;
  request?: OptionsRequest;
  /** The message the composer starts with. */
  text?: string;
  n?: number;
}

/**
 * The agent a new session starts with and its options: the agent picked here
 * (else `seed`'s, else the first usable one), and the model/effort/mode picks for it.
 */
export function useNewSessionAgent(seed: NewChatSeed | null = null) {
  const controller = useController();
  const listed = useHost((s) => s.agents);
  const agents = useMemo(() => listed && offeredAgents(listed), [listed]);
  // An agent's defaults move with its last session (a model without effort,
  // say), so a new session starts from what the host reports now.
  useEffect(() => {
    void controller.refreshAgents().catch(() => {});
  }, [controller]);
  const [chosen, setChosen] = useState<string | null>(null);
  const agent = agents ? defaultAgent(agents, chosen) : null;
  const settingUp = agents && agent === null ? settingUpAgent(agents) : null;
  // The agent a held first message waits for, remembered after its setup ends.
  const [waited, setWaited] = useState<string | null>(null);
  if (settingUp && settingUp.agent !== waited) setWaited(settingUp.agent);
  const summary = agents?.find((a) => a.agent === agent) ?? null;
  const compat = useHost((s) => s.connection.compat);
  const listedOptions = summary?.options ?? null;
  // The agent's own modes show only on a Host that reports them.
  const advertised = useMemo(
    () => listedOptions && { ...listedOptions, modes: modesOf(listedOptions, compat) },
    [listedOptions, compat],
  );
  // A supported agent that has not run on this host yet: the host learns its
  // options in the background, so read the agents again until they arrive.
  const learning = !!summary?.available && summary.support === "supported" && !advertised;
  useEffect(() => {
    if (!learning) return;
    let polls = 0;
    const timer = window.setInterval(() => {
      if (++polls > LEARN_POLLS) window.clearInterval(timer);
      else void controller.refreshAgents().catch(() => {});
    }, LEARN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [controller, learning, agent]);
  const [picks, setPicks] = useState<OptionsRequest>({});
  /** Starts `next` with the model and effort just picked for it. */
  function chooseWith(next: string, request: OptionsRequest) {
    setChosen(next);
    setPicks(request);
    rememberAgentChoices(next, { model: request.model, effort: request.effort });
  }
  // A seed is applied once, as that pick would be, before the first paint.
  const seeded = useRef(false);
  useLayoutEffect(() => {
    if (seeded.current || !seed?.agent) return;
    seeded.current = true;
    chooseWith(seed.agent, seed.request ?? {});
  });
  const start =
    advertised && summary
      ? newSessionOptions(
          advertised,
          agentChoices(summary.agent),
          picks,
          (model) => effortFor(summary, model),
          summary.defaults,
          (model) => (fastFor(summary, model) ? !!model && modelFast({ agent: summary.agent, model }) : null),
          (model) => speedFor(summary, model),
        )
      : null;
  return {
    agents,
    agent,
    /** While no agent is usable: the one being set up, which a first message waits for. */
    settingUp,
    /**
     * A message held for `settingUp` may go to `agent` now: it is the agent the
     * message waited for, or the one the person picked. Not one the list fell to.
     */
    heldGoes: agent !== null && (agent === waited || agent === chosen),
    /** What the agent offers before any pick. */
    advertised,
    /** Its slash commands, from its last session on this host. */
    commands: agents?.find((a) => a.agent === agent)?.commands ?? null,
    start,
    pick(req: OptionsRequest) {
      setPicks((p) => ({ ...p, ...req }));
      if (agent) rememberAgentChoices(agent, { model: req.model, effort: req.effort });
    },
    chooseWith,
  };
}

const NO_OPTIONS: SessionOptions = { model: null, effort: null, modes: null };

/** The value after `current` in `values`, wrapping; null when there is nothing else to pick. */
function nextValue(values: readonly string[], current: string): string | null {
  const next = values[(values.indexOf(current) + 1) % values.length];
  return values.length > 1 && next !== current ? next : null;
}

/**
 * The composer's keys, read from the shortcut table: `Mod+.` toggles the
 * picker; `Mod+Shift+.` cycles the effort and `Shift+Tab` the mode from the
 * message box, each refused (with `locked` as the reason) while the options
 * cannot change. Escape runs `stop` from the message box, once nothing else
 * (a picker, a menu, the slash list) has taken it; `stop` is null when there
 * is nothing to stop.
 */
function useOptionKeys(
  options: SessionOptions | null,
  locked: string | null,
  agent: string | null,
  change: (request: OptionsRequest) => void,
  refuse: (reason: string) => void,
  stop: ((from: HTMLTextAreaElement) => void) | null = null,
) {
  const handle = useRef<{ toggle(): void } | null>(null);
  function onKey(e: React.KeyboardEvent) {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (matches(e, shortcut("model-picker").combo)) {
      e.preventDefault();
      handle.current?.toggle();
      return;
    }
    if (!(e.target instanceof HTMLTextAreaElement)) return;
    if (stop && matches(e, shortcut("stop-agent").combo)) {
      e.preventDefault();
      stop(e.target);
      return;
    }
    if (!options) return;
    const effort = matches(e, shortcut("cycle-effort").combo);
    const mode = matches(e, shortcut("cycle-mode").combo);
    if (!effort && !mode) return;
    e.preventDefault();
    if (locked !== null) return refuse(locked);
    if (effort && options.effort) {
      const value = nextValue(options.effort.values.map((v) => v.value), options.effort.current);
      if (!value) return;
      if (agent && options.model) rememberModelEffort({ agent, model: options.model.current }, value);
      change({ effort: value });
    } else if (mode && options.modes) {
      const value = nextValue(options.modes.values.map((v) => v.value), options.modes.current);
      if (value) change({ mode_id: value });
    }
  }
  return { handle, onKey };
}

/** The agent picker and its options, as composer controls. */
export function NewSessionControls({
  picker,
  disabled,
  handle,
}: {
  picker: ReturnType<typeof useNewSessionAgent>;
  disabled: boolean;
  handle?: React.Ref<{ toggle(): void }>;
}) {
  const { agents, start } = picker;
  // While it sets up, the picker shows that agent, and another can be picked.
  const agent = picker.agent ?? picker.settingUp?.agent ?? null;
  if (!agents || agent === null) return null;
  return (
    <ModelPicker
      agents={agents}
      agent={agent}
      options={start?.shown ?? NO_OPTIONS}
      started={false}
      disabled={disabled}
      onChange={picker.pick}
      onAgent={picker.chooseWith}
      handle={handle}
    />
  );
}

/**
 * `session.start` for a new session's first message; with no `workspace_id` it is a free session, which runs in
 * the `draft_id` its first message's files were uploaded to, when it has one.
 */
export function startParams(
  picker: ReturnType<typeof useNewSessionAgent>,
  workspace_id: string | null,
  blocks: PromptBlock[],
  client_message_id: string,
  draft_id?: string | null,
): OpParams<"session.start"> | null {
  if (picker.agent === null) return null;
  const options = picker.start?.request ?? {};
  return {
    ...(workspace_id === null ? (draft_id ? { draft_id } : {}) : { workspace_id }),
    agent: picker.agent,
    blocks,
    client_message_id,
    ...(Object.keys(options).length > 0 ? { options } : {}),
  };
}

/** Running a slash command in the agent's CLI, over the composer. */
interface AgentTerminal {
  agentName: string;
  run(command: string): Promise<void>;
}

/**
 * Where the composer runs a slash command the agent does not run itself
 * (`/mcp`, `/login`): the agent's own CLI, in a terminal of the workspace
 * shown over the composer. Only for an agent the host installed, so its CLI
 * is there. A new command replaces the workspace's last one.
 */
function useAgentTerminal(workspaceId: string | null, agent: AgentType | null | undefined): AgentTerminal | null {
  const controller = useController();
  const terminals = useContext(AgentTerminalsContext);
  const summary = useHost((s) => s.agents?.find((a) => a.agent === agent) ?? null);
  const offered = useHost((s) => hasCapability(s.connection.compat, "terminal.agent"));
  // A free session has no workspace to open a terminal in.
  if (!workspaceId || !terminals || !offered || !summary?.adapter?.installed || summary.adapter.source !== "managed") return null;
  return {
    agentName: summary.name,
    async run(command) {
      const last = terminals.runs[workspaceId];
      const terminalId = await controller.spawnTerminal(workspaceId, { agent: summary.agent, command });
      terminals.open(workspaceId, { terminalId, command });
      if (last) {
        // Not ended, it shows in the dock, where the user can end it.
        controller.client
          .request("terminal.kill", { terminal_id: last.terminalId })
          .catch(() => terminals.release(last.terminalId));
      }
    },
  };
}

export function SessionPanel(props: {
  /** Null: a free session, which has no workspace. */
  workspaceId: string | null;
  sessionId: string | null;
  /** A session started or handed off; `workspaceId` is the worktree a new chat was started in, when it was given one. */
  onSessionStarted(id: string, workspaceId?: string): void;
  /**
   * The session whose first message just went from a landing, and what clears it: that session's thread opens with
   * its composer fading into the dock and taking focus (the Swap), once. Held by the owner, since the thread may
   * open in another column than the landing was.
   */
  arrived?: string | null;
  onArrive?(id: string | null): void;
  /** Something to tell of this session, above its composer: why a move could not do all it was asked. */
  notice?: string | null;
  /** A session that may be in another workspace: a fork, or the one it came from. */
  onOpenSession?(workspaceId: string | null, id: string): void;
  /** A repository-folder session's Continue: a new worktree for its root. */
  onContinue?(): void;
  /** The model picker's "new chat with another agent": show a new session that starts with `agent` and `request`. */
  onNewChat?(agent: string, request: OptionsRequest): void;
  /** What a new session shown for `onNewChat` starts with. */
  newChat?: NewChatSeed | null;
  /** In the Editor with no column for the conversation: only the composer shows, under a line that opens the rest. */
  dock?: ConvoDock | null;
  /** Shows what an approval would change on the code (the Editor), when it changes files there. */
  onShowChange?(): void;
  /** It is on the code already. */
  onCode?: boolean;
  /** A message went from the composer. */
  onSent?(): void;
}) {
  const removed = useHost((s) => s.workspaces?.find((w) => w.workspace_id === props.workspaceId)?.removed ?? false);
  // On a current Host a root's own sessions are read-only history (§5.3, D8).
  const root = useHost(
    (s) =>
      props.workspaceId !== null &&
      hasCapability(s.connection.compat, "workspace.publish") &&
      s.workspaces?.find((w) => w.workspace_id === props.workspaceId)?.parent_workspace_id === null,
  );
  if (props.sessionId === null) {
    if (root) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-muted-foreground">Work in this repository continues in a worktree.</p>
          <ContinueButton onContinue={props.onContinue} />
        </div>
      );
    }
    if (removed) {
      return (
        <p className="text-muted-foreground p-6 text-center">
          This worktree was archived. Its sessions stay readable, but no new work can start here.
        </p>
      );
    }
    return (
      <NewSession
        key={`${props.workspaceId ?? "free"}/${props.newChat?.n ?? ""}`}
        workspaceId={props.workspaceId}
        seed={props.newChat ?? null}
        onStarted={props.onSessionStarted}
        onArrive={props.onArrive}
        dock={props.dock}
      />
    );
  }
  return (
    <OpenSession
      key={props.sessionId}
      workspaceId={props.workspaceId}
      sessionId={props.sessionId}
      removed={removed}
      root={root}
      onContinue={props.onContinue}
      onSessionStarted={props.onSessionStarted}
      notice={props.notice}
      arrived={props.arrived === props.sessionId}
      onArrived={() => props.onArrive?.(null)}
      onOpenSession={props.onOpenSession}
      onNewChat={props.onNewChat}
      dock={props.dock}
      onShowChange={props.onShowChange}
      onCode={props.onCode}
      onSent={props.onSent}
    />
  );
}

function ContinueButton({ onContinue }: { onContinue?(): void }) {
  const online = useOnline();
  return (
    <Button
      size="xs"
      variant="brand"
      className="shrink-0"
      disabled={!online || !onContinue}
      title={online ? "A new worktree of this repository, with an empty composer" : "The Host is offline"}
      onClick={onContinue}
    >
      <GitBranchPlus />
      Continue in a new worktree
    </Button>
  );
}

function NewSession({
  workspaceId,
  seed,
  onStarted,
  onArrive,
  dock = null,
}: {
  /** Null: a new chat, which can pick a worktree to run in before its first message. */
  workspaceId: string | null;
  seed: NewChatSeed | null;
  onStarted(id: string, workspaceId?: string): void;
  onArrive?(id: string): void;
  dock?: ConvoDock | null;
}) {
  const controller = useController();
  const online = useOnline();
  const offline = useHost((s) => offlinePlaceholder(s.connection, false));
  const workspace = useHost((s) => s.workspaces?.find((w) => w.workspace_id === workspaceId) ?? null);
  const picker = useNewSessionAgent(seed);
  const { agents, agent, start, settingUp } = picker;
  // A new chat starts with no place, never the last one's; picking a worktree makes it a regular session there.
  const [where, setWhere] = useState<string | null>(null);
  const place = workspaceId ?? where;
  const terminal = useAgentTerminal(place, agent);
  const optionKeys = useOptionKeys(start?.shown ?? null, null, agent, picker.pick, () => {});
  // A starter replaces what is in the composer; each pick is a new `n`.
  const [fill, setFill] = useState<{ text: string; n: number } | null>(null);
  // The palette and the menu bar open the picker too (the composer reads ⌘. itself).
  useShortcut("model-picker", () => optionKeys.handle.current?.toggle(), agent !== null);
  // Sending fades the landing where it stands, while the session starts; the thread shows once both are done.
  const [leaving, setLeaving] = useState(false);
  const chat = workspaceId === null;
  const name = workspace ? (workspace.parent_workspace_id === null ? (workspace.alias ?? workspace.name) : worktreeLabel(workspace)) : null;
  return (
    <div
      className={cn(
        dock ? "relative flex flex-col" : "flex h-full flex-col justify-center pb-24",
        leaving && !dock && "animate-landing-out",
        leaving && "pointer-events-none",
      )}
      data-testid="landing"
      data-convo=""
      ref={measureFoot}
      onKeyDown={dock ? closeOnEscape(dock) : undefined}
    >
      {dock ? (
        <div className={convoLayer(dock.open)} aria-hidden={!dock.open} data-convo-layer="">
          <p className="text-muted-foreground text-ui m-auto px-6 text-center">Write below to start a session in this worktree.</p>
        </div>
      ) : (
        <LandingHeading
          title={chat ? CHATS_HEADING : <>New session in <span className="font-mono text-xl">{name}</span></>}
          sub={chat ? CHATS_SUB : WORKTREE_SUB}
        />
      )}
      {agents === null && <p className="text-muted-foreground px-6 pb-2 text-center text-xs">Checking which agents this host can run…</p>}
      {agents !== null && agent === null && settingUp && (
        <p className="text-muted-foreground px-6 pb-2 text-center text-xs" role="status">{`Setting up ${settingUp.name}…`}</p>
      )}
      {agents !== null && agent === null && !settingUp && (
        <div className="flex justify-center px-6 pb-2">
          <NoAgents />
        </div>
      )}
      <Composer
        workspaceId={place}
        landing
        docked={!!dock}
        lead={dock && workspaceId && <DockLead workspaceId={workspaceId} sessionId={null} dock={dock} />}
        fill={fill}
        initialDraft={seed?.text ? { text: seed.text, files: [] } : undefined}
        autoFocus={chat || !!seed?.text}
        placeholder={offline ?? "Describe the task. Ask for a task list to track progress"}
        disabled={agent === null && !settingUp}
        offline={!online}
        waitingFor={settingUp?.name ?? null}
        heldGoes={picker.heldGoes}
        fullAccess={isFullAccess(start?.shown.modes ?? null)}
        planning={isPlanning(start?.shown.modes ?? null, start?.shown.plan)}
        banner={
          start && (
            <>
              <FullAccessBanner modes={start.shown.modes ?? null} disabled={!online} quiet={!!dock} onChange={picker.pick} />
              <PlanBanner modes={start.shown.modes ?? null} plan={start.shown.plan} disabled={!online} quiet={!!dock} onChange={picker.pick} />
            </>
          )
        }
        leading={chat ? <WherePicker value={where} onChange={setWhere} disabled={!online} /> : name && <WorktreeChip name={name} />}
        controls={<NewSessionControls picker={picker} disabled={!online} handle={optionKeys.handle} />}
        onOptionKey={optionKeys.onKey}
        commands={picker.commands}
        terminal={terminal}
        notice={place && <AgentTerminalCard workspaceId={place} />}
        onSend={async (blocks, client_message_id, _steer, draft_id) => {
          const params = startParams(picker, place, blocks, client_message_id, draft_id);
          if (!params) return;
          const faded = prefersReducedMotion() || dock ? null : new Promise((done) => setTimeout(done, LANDING_OUT_MS));
          if (faded) setLeaving(true);
          try {
            const [id] = await Promise.all([controller.startSession(params), faded]);
            onArrive?.(id);
            if (where) onStarted(id, where);
            else onStarted(id);
          } catch (e) {
            setLeaving(false);
            throw e;
          }
        }}
      />
      {!dock && (
        <Starters
          label="Starters"
          starters={chat ? CHAT_STARTERS : WORKTREE_STARTERS}
          onPick={(text) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }))}
        />
      )}
    </div>
  );
}

export function NoAgents() {
  const controller = useController();
  return (
    <div className="text-muted-foreground max-w-sm text-center text-xs" data-testid="no-agents">
      <p>No agent is available on this host.</p>
      <p className="mt-1">
        Install one on the host (for example Claude Code), then{" "}
        <button className="hover:text-foreground underline underline-offset-2 transition-colors" onClick={() => void controller.refreshAgents().catch(() => {})}>
          check again
        </button>
        .
      </p>
    </div>
  );
}

function OpenSession({
  workspaceId,
  sessionId,
  removed: gone,
  root,
  onContinue,
  onSessionStarted,
  arrived,
  onArrived,
  notice: told,
  onOpenSession,
  onNewChat,
  dock = null,
  onShowChange,
  onCode,
  onSent,
}: {
  /** Null: a free session, which has no workspace. */
  workspaceId: string | null;
  sessionId: string;
  removed: boolean;
  /** It ran in the repository folder: read-only, with Continue in place of the composer. */
  root: boolean;
  onContinue?(): void;
  /** A plan was handed off to a new session in this workspace. */
  onSessionStarted(id: string): void;
  /** Its first message went from a landing: see `SessionPanel`'s `arrived`. */
  arrived: boolean;
  onArrived?(): void;
  notice?: string | null;
  onOpenSession?(workspaceId: string | null, id: string): void;
  onNewChat?(agent: string, request: OptionsRequest): void;
  dock?: ConvoDock | null;
  onShowChange?(): void;
  /** It is on the code already. */
  onCode?: boolean;
  onSent?(): void;
}) {
  // Neither a removed worktree nor the repository folder takes new work.
  const removed = gone || root;
  // Opened by the first message of a landing: its composer takes the dock with a fade, and the focus, once.
  const [arrivedNow] = useState(arrived);
  useEffect(() => {
    if (arrived) onArrived?.();
  }, [arrived, onArrived]);
  const controller = useController();
  const online = useOnline();
  // Offline the message can still be written; it says why it can't go yet.
  const offline = useHost((s) => offlinePlaceholder(s.connection, false));
  const view = useHost((s) => s.sessions[sessionId]);
  const summary = useHost((s) =>
    (workspaceId === null ? s.freeSessions : s.sessionsByWorkspace[workspaceId])?.find((x) => x.session_id === sessionId),
  );
  // No workspace: no plan hand-off, retry, continue, revert or fork (the Host refuses them).
  const free = workspaceId === null;
  // Where this chat went: the list is the Host's latest word (a destination that was deleted clears it); the open
  // view only stands in until the list has the chat.
  const movedTo = free ? (summary ? (summary.moved_to ?? null) : (view?.movedTo ?? null)) : null;
  const agentName = useHost((s) => s.agents?.find((a) => a.agent === summary?.agent)?.name ?? null);
  const handOff = useHost((s) => !free && hasCapability(s.connection.compat, "session.plan_hand_off"));
  const canRetry = useHost((s) => !free && hasCapability(s.connection.compat, "session.retry"));
  const planned = useHost((s) => hasCapability(s.connection.compat, "agent.progress"));
  const canFollowUp = useHost((s) => hasCapability(s.connection.compat, "session.follow_ups"));
  const canSteer = useHost((s) => hasCapability(s.connection.compat, "session.steer"));
  const canFork = useHost((s) => !free && offersFork(s.connection.compat));
  const followUps = summary?.follow_ups ?? NO_FOLLOW_UPS;
  const compat = useHost((s) => s.connection.compat);
  // Before its agent announces them (or while it is away), the commands it
  // offered last.
  const agentCommands = useHost((s) => s.agents?.find((a) => a.agent === summary?.agent)?.commands ?? null);
  const terminal = useAgentTerminal(workspaceId, removed ? null : summary?.agent);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  /** The composer box whose Esc asked to stop (null: the Stop button did), where focus returns. */
  const stopFrom = useRef<HTMLTextAreaElement | null>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const [cancelling, setCancelling] = useState(false);
  // The message a reset is being asked about, and what the last one left to say.
  const [resetting, setResetting] = useState<{ turnId: string; chat: boolean } | null>(null);
  const [resetNotes, setResetNotes] = useState<string[]>([]);
  // A fork on its way, and which turn's the Host last refused.
  const [forking, setForking] = useState(false);
  const [forkError, setForkError] = useState<{ turnId: string; message: string } | null>(null);
  // A steer the agent could not take mid-turn, which waits instead.
  const [steerQueued, setSteerQueued] = useState(false);
  // What the plan's Continue was refused with.
  const [planNotice, setPlanNotice] = useState<string | null>(null);
  // What is open in the history, kept while the session is open.
  const [kept] = useState<KeptState>(() => new Map());
  // What the person answered the agent's approvals with, this turn: a line each in the live chat,
  // never saved, so a reload shows none.
  const { receipts, sent: answered } = useAnswers(sessionId);
  // ⌥-click on a turn's line folds or opens every turn, kept while the session is open.
  const [foldAllState, setFoldAll] = useState<FoldAll["state"]>(null);
  const foldAll = useMemo<FoldAll>(
    () => ({ state: foldAllState, set: (folded) => setFoldAll((s) => ({ folded, serial: (s?.serial ?? 0) + 1 })) }),
    [foldAllState],
  );
  const scroller = useRef<HTMLDivElement>(null);
  const history = view?.history;
  // The history without the turn shown live: a history read during a turn can
  // already hold its start, which the live turn draws.
  const liveSent = view?.live.userMessage ?? null;
  // A new message starts a new turn: the last one's receipts go (as they do with the session).
  const receiptTurn = useRef<string | null>(null);
  useEffect(() => {
    const id = liveSent?.message_id;
    if (!id || id === receiptTurn.current) return;
    receiptTurn.current = id;
    clearReceipts(controller, sessionId);
  }, [liveSent?.message_id]);
  useEffect(() => () => clearReceipts(controller, sessionId), [controller, sessionId]);
  const settledSent = view?.settled?.userMessage ?? null;
  const before = useMemo(
    () => (history ? historyBefore(history, [liveSent, settledSent]) : NO_TURNS),
    [history, liveSent, settledSent],
  );
  // One row per reply: an agent can record a reply as several turns.
  const { turns, rowOf } = useMemo(() => joinReplies(before), [before]);
  // What a new turn opens is kept under its message until the history has the
  // turn, then under its reply there, before that reply's row first draws. A
  // history read before the turn ended (back after it ended while away) waits
  // for the fresh one.
  const sent = useRef(new Map<string, PendingUserMessage>());
  for (const t of [view?.settled, view?.live])
    if (t?.userMessage) sent.current.set(t.userMessage.message_id, t.userMessage);
  if (history && !view?.historyStale) {
    for (const [id, message] of sent.current) {
      if (id === view?.settled?.userMessage?.message_id || id === view?.live.userMessage?.message_id) continue;
      const reply = historyReply(history, message);
      if (reply) moveKept(kept, `live:${id}/`, `${reply.turn_id}/`);
      sent.current.delete(id);
    }
  }
  // Only the history rows in and near view are mounted; the live turn and
  // what follows it always are.
  const list = useRef<HTMLDivElement>(null);
  const [listTop, setListTop] = useState(0);
  const rows = useVirtualizer({
    count: turns.length,
    getScrollElement: () => scroller.current,
    estimateSize: estimateRow,
    getItemKey: useCallback((i: number) => turns[i]!.turn_id, [turns]),
    overscan: ROW_OVERSCAN,
    scrollMargin: listTop,
    // Attaching to the transcript leaves it where it is.
    initialOffset: () => scroller.current?.scrollTop ?? 0,
  });
  useLayoutEffect(() => {
    const top = list.current?.offsetTop ?? 0;
    if (top !== listTop) setListTop(top);
  });
  const { atBottom, jump, scrollProps, following } = useStickToBottom(
    scroller,
    [view?.history, view?.live, view?.settled, view?.pendingRequest, view?.lastError, view?.background],
    rows.getTotalSize(),
  );
  // While the view follows the end, the end keeps it in place: a row measured
  // then (a running turn's fold opening as it starts) must not also shift the
  // view by its growth, or that shift, cut short at the end, is replayed later
  // when the reader opens something. Otherwise the virtualizer's own rule.
  useLayoutEffect(() => {
    Object.defineProperty(rows, "shouldAdjustScrollPositionOnItemSizeChange", {
      configurable: true,
      get: () => (following() ? neverAdjust : undefined),
    });
  }, [rows, following]);

  useEffect(() => {
    controller.openSession(sessionId);
    return () => controller.closeSession(sessionId);
  }, [controller, sessionId]);

  const running = view?.agentStatus === "prompting";
  // A starting agent may be about to run a queued first turn.
  const starting = view?.agentStatus === "connecting";
  useEffect(() => {
    if (!running) {
      setConfirmCancel(false);
      setSteerQueued(false);
    }
  }, [running]);
  const stopped = running ? null : stopReasonText(view?.lastStopReason ?? null);
  const [optionsBusy, setOptionsBusy] = useState(false);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const footers = useMemo(() => new Map(turnGroups(turns).map((g) => [g.end, g])), [turns]);
  const lastFooter = useMemo(() => Math.max(-1, ...footers.keys()), [footers]);
  const composerDraft = useRef(EMPTY_DRAFT);
  // What puts an MCP App's message in the composer, while there is one.
  const composerPut = useRef<((text: string) => void) | null>(null);
  const draftFromApp = useCallback((text: string) => {
    const put = composerPut.current;
    put?.(text);
    return !!put;
  }, []);
  const [startingDraft] = useState(() => forkedDraft(sessionId));
  useEffect(() => dropForkedDraft(sessionId), [sessionId]);
  const fork = useCallback(
    async (turnId: string, target: ForkTarget) => {
      setForking(true);
      setForkError(null);
      try {
        const forked = await controller.forkSession(sessionId, turnId, target);
        keepForkedDraft(forked.session_id, composerDraft.current);
        onOpenSession?.(forked.workspace_id, forked.session_id);
      } catch (e) {
        setForkError({ turnId, message: forkRefusalText(e) ?? errorMessage(e) });
      } finally {
        setForking(false);
      }
    },
    [controller, sessionId, onOpenSession],
  );
  const forkDisabled = !online ? FORK_OFFLINE_NOTE : running || forking ? FORK_BUSY_NOTE : null;
  // One object per turn while nothing about forking changes, so streaming leaves the rows memoized.
  const forks = useMemo(() => {
    const out = new Map<number, TurnFork>();
    if (!canFork || removed || !history) return out;
    // Read from the turns as recorded: the one a fork starts from is the reply's last.
    for (const group of turnGroups(before)) {
      const forkTurn = forkTurnOf(before, group);
      if (!forkTurn) continue;
      const end = rowOf[group.end]!;
      out.set(end, {
        turnId: forkTurn.turn_id,
        targets: forkTurn.fork_targets!,
        older: end !== lastFooter,
        disabledReason: forkDisabled,
        error: forkError?.turnId === forkTurn.turn_id ? forkError.message : null,
        onFork: fork,
      });
    }
    return out;
  }, [canFork, removed, history, before, rowOf, lastFooter, forkDisabled, forkError, fork]);
  // A prompt already in the history while the agent still answers it has no
  // row yet, nor once it has finished until the history has the turn: that
  // live turn carries on the history's last.
  const tail = running ? view?.live : view?.settled;
  // So while a finished turn the history lacks carries on it, the history's
  // last turn reads unended too, with no footer.
  const runningEnd = tail && !tail.userMessage && turns.length ? turns.length - 1 : -1;
  // A run of tool calls it ends with folds with the live reply's first ones
  // there, and what that reply opens is kept as the history will key it;
  // not when a finished turn the history lacks comes between them.
  const continues = tail && runningEnd >= 0 && !(running && view?.settled) ? tail : undefined;
  const carried = continues ? carriedBlocks(turns[runningEnd]!, continues) : 0;
  const continued = continues ? turns[runningEnd] : undefined;
  const keys = useMemo(() => continued && continuedKeys(continued), [continued]);
  // Each launch in the history, by its turn: a background sub-agent can keep
  // working after its turn, and its live work shows under its card there.
  const launchTurns = useMemo(
    () => new Map(turns.flatMap((t, i) => [...historyLaunches([t])].map((id) => [id, i] as const))),
    [turns],
  );
  const earlier = useMemo(() => new Set(launchTurns.keys()), [launchTurns]);
  const lateTurns = new Set(Object.keys(view?.live.subagents ?? {}).flatMap((id) => launchTurns.get(id) ?? []));
  // A session started to finish another's plan: its first message, the
  // prompt the Host wrote, shows as a card.
  const planFrom = planned ? (view?.continues ?? null) : null;
  const firstUser = planFrom ? turns.findIndex((t) => t.role === "user") : -1;
  // Not in the history yet: the live turn's message is the first.
  const liveFirst = planFrom && firstUser < 0 ? (view?.settled ?? view?.live)?.userMessage : undefined;
  const firstBlocks = firstUser >= 0 ? turns[firstUser]!.blocks : liveFirst?.blocks;
  const firstCard = useMemo(
    () =>
      planFrom && (
        <ContinuedCard continues={planFrom} attachments={firstBlocks ?? []} onOpenSession={onSessionStarted} />
      ),
    [planFrom, firstBlocks, onSessionStarted],
  );
  // The plan's row in the chat: under the running turn while it works through it, else where the
  // saved plan was made. It reads the session itself, so the rows around it do not redraw.
  const planRow = useMemo(() => <PlanRow sessionId={sessionId} className="mt-4" />, [sessionId]);
  const livePlanRow = useMemo(() => <PlanRow sessionId={sessionId} side="top" className="mt-4 first:mt-0" />, [sessionId]);
  // A turn that just ended keeps its list until the history that saves it is read.
  const livePlan = planned && currentPlan(view)?.state === "working";
  const planAt = planned && view && !livePlan ? (rowOf[planTurn(view)] ?? -1) : -1;
  // The MCP Apps and Agent UI shown in the session, each after the reply it
  // came in, in the order shown. Of the turn on screen live, an app waits for
  // the history to have that turn; an Agent UI shows under it at once.
  const connectorUi = view?.connectorUi;
  const agentUi = view?.agentUi;
  const appsLive = running || !!view?.settled;
  const appRows = useMemo(() => {
    const placed = placeCards(mergeCards(connectorUi ?? [], agentUi ?? []), before, rowOf, appsLive);
    const cards = (list: Parameters<typeof ChatCards>[0]["cards"]) =>
      list.length > 0 ? <ChatCards sessionId={sessionId} cards={list} onDraft={draftFromApp} /> : undefined;
    const after = new Map([...placed.after].map(([row, list]) => [row, cards(list)] as const));
    return { after, first: cards(placed.first), pending: cards(placed.pending.filter((c) => c.kind === "ui")) };
  }, [connectorUi, agentUi, before, rowOf, appsLive, draftFromApp, sessionId]);
  // The can't-reach card shows in place of the error line, and of the task list's Continue.
  const unreachable = view?.lastError?.code === "agent_unreachable" && canRetry;
  const strip = view && <PlanStrip view={view} onOpenSession={onSessionStarted} />;
  /** A refused `/clear` offers a new chat with the same agent. */
  const newChatAgent = summary?.agent ?? null;
  // The agent waits on an answer: its card docks above the composer, in the composer's column.
  const requestCard = view?.pendingRequest && (
    <div className={cn("overflow-y-auto", dock ? DOCKED_NOTICES : "max-h-[60vh]")}>
      <RequestCard
        key={view.pendingRequest.request_id}
        request={view.pendingRequest}
        disabled={!online || answered === view.pendingRequest.request_id}
        handOff={handOff}
        onShowChange={onShowChange}
        onCode={onCode}
        row={!!dock && !dock.open}
        onAnswer={async (answer) => {
          const started = await answerRequest(controller, sessionId, view.pendingRequest!, answer);
          if (started) onSessionStarted(started);
        }}
      />
    </div>
  );
  const queue = canFollowUp && !removed ? followUps : NO_FOLLOW_UPS;
  const tasks = view && (
    <TasksButton
      view={view}
      root={root}
      archived={gone}
      cardShown={unreachable}
      free={free}
      onOpenSession={onSessionStarted}
      onNotice={setPlanNotice}
    />
  );
  // Read back up the chat: the way down sits in the composer's top gutter, over no text.
  const jumpToLatest = !atBottom && (!dock || dock.open) && (
    <div className="flex justify-center">
      <Button className="animate-fade-in rounded-full" size="xs" variant="outline" onClick={jump}>
        <ArrowDown /> Jump to latest
      </Button>
    </div>
  );
  const empty =
    view?.history?.length === 0 && !view.settled && !view.live.userMessage && !view.live.message && !running;
  // A fork can still change agent until its first message.
  const canSetAgent = useHost((s) => hasCapability(s.connection.compat, "session.set_agent"));
  const agentOpen = canSetAgent && !!view?.forkedFrom && empty;

  async function changeOptions(request: OptionsRequest) {
    setOptionsBusy(true);
    setOptionsError(null);
    try {
      await controller.setSessionOptions(sessionId, request);
      if (summary?.agent) rememberAgentChoices(summary.agent, { model: request.model, effort: request.effort });
    } catch (e) {
      // The host changed nothing; the controls keep showing what the agent holds.
      const unavailable = optionUnavailableDetails(e);
      setOptionsError(
        unavailable
          ? `The agent does not offer ${unavailable.value} for ${unavailable.option} now; nothing was changed.`
          : errorMessage(e),
      );
    } finally {
      setOptionsBusy(false);
    }
  }

  async function changeAgent(agent: AgentType, request: OptionsRequest) {
    setOptionsBusy(true);
    setOptionsError(null);
    try {
      await controller.setSessionAgent(sessionId, agent, request);
      rememberAgentChoices(agent, { model: request.model, effort: request.effort });
    } catch (e) {
      setOptionsError(errorMessage(e));
    } finally {
      setOptionsBusy(false);
    }
  }

  async function reset(turnId: string, choice: RevertChoice) {
    setResetNotes([]);
    // A chat rewind arrives as a fresh snapshot; nothing to refetch.
    const result = await controller.revertSession(sessionId, turnId, choice);
    setResetNotes(revertNotes(result, choice));
  }

  async function cancel() {
    setCancelError(null);
    setCancelling(true);
    try {
      await controller.client.request("session.cancel", { session_id: sessionId });
      // Focus back to the box Esc came from, or the composer's own: the confirm going would leave it nowhere.
      const box = composerBox();
      setConfirmCancel(false);
      box?.focus({ preventScroll: true });
      stopFrom.current = null;
    } catch (e) {
      setCancelError(errorMessage(e));
    } finally {
      setCancelling(false);
    }
  }

  // One reset handler for every row, so a row redraws only when it changes.
  const latest = useRef({ turns, options: view?.options, compat });
  useLayoutEffect(() => {
    latest.current = { turns, options: view?.options, compat };
  });
  const askReset = useCallback((i: number) => {
    const { turns, options, compat } = latest.current;
    const t = turns[i];
    if (t) setResetting({ turnId: t.turn_id, chat: offersChatRewind(turns[i - 1], options, compat) });
  }, []);

  const shown = rows.getVirtualItems();
  const total = rows.getTotalSize();
  const first = shown[0];
  const last = shown[shown.length - 1];

  const listedOptions = view?.options && !removed ? view.options : null;
  // The agent's own modes show only on a Host that reports them.
  const options = useMemo(
    () => listedOptions && { ...listedOptions, modes: modesOf(listedOptions, compat) },
    [listedOptions, compat],
  );
  const optionsDisabled = running || starting || !online || optionsBusy;
  const optionsLock = running ? "Options change between turns" : starting ? "The agent is starting…" : null;
  // A lock message ("Options change between turns") is stale once the lock lifts.
  useEffect(() => {
    if (!optionsLock) setOptionsError(null);
  }, [optionsLock]);
  const optionKeys = useOptionKeys(
    options,
    optionsLock ?? (optionsDisabled ? "" : null),
    summary?.agent ?? null,
    (req) => void changeOptions(req),
    (reason) => reason && setOptionsError(reason),
    // Esc asks to stop a running turn (as the Stop button does), with focus on
    // Stop so Enter confirms; with the question open, it takes it back unless
    // the stop is under way. An approval card has the turn's attention.
    running && !removed && !view?.pendingRequest
      ? (from) => {
          if (confirmCancel) return void (!cancelling && setConfirmCancel(false));
          if (!online) return;
          stopFrom.current = from;
          setConfirmCancel(true);
        }
      : null,
  );
  // The palette and the menu bar run these too; the composer reads their keys itself.
  useShortcut("model-picker", () => optionKeys.handle.current?.toggle(), !!options);
  useShortcut(
    "stop-agent",
    () => {
      stopFrom.current = null;
      setConfirmCancel(true);
    },
    running && !removed && !view?.pendingRequest && online && !confirmCancel,
  );
  // The confirm takes focus on its Stop button, so Enter confirms and Esc reaches it, however it opened: the Stop
  // button it came from is disabled while it shows, and would hold focus where no key does anything.
  useEffect(() => {
    if (confirmCancel) stopButton.current?.focus({ preventScroll: true });
  }, [confirmCancel]);
  /** The box a stop goes back to: the one Esc came from, or the composer's own. */
  const composerBox = (): HTMLTextAreaElement | null => {
    if (stopFrom.current) return stopFrom.current;
    // The confirm sits beside the composer, not in it: up to the column that holds both.
    let at = stopButton.current?.parentElement ?? null;
    while (at && !at.querySelector('[data-testid="composer"]')) at = at.parentElement;
    return at?.querySelector<HTMLTextAreaElement>('[data-testid="composer"] textarea') ?? null;
  };
  const offered = useHost((s) => s.agents);
  const announcement = useStateAnnouncement(sessionState(summary, view), view?.attach === "live");
  return (
    <div
      className={dock ? "relative flex flex-col" : "flex h-full min-h-0 flex-col"}
      data-answer-keys
      data-convo=""
      ref={measureFoot}
      onKeyDown={dock ? closeOnEscape(dock) : undefined}
    >
      {/* The tab carries the state; this says its changes aloud, once. */}
      <p className="sr-only" aria-live="polite" aria-atomic data-testid="session-announcement">
        {announcement}
      </p>
      {/* One element wherever the conversation shows, so its scroll and its measured rows stay. */}
      <div
        className={dock ? convoLayer(dock.open) : "relative flex min-h-0 flex-1 flex-col"}
        aria-hidden={(dock && !dock.open) || undefined}
        data-convo-layer=""
      >
        <div
          ref={scroller}
          {...scrollProps}
          // The rows keep the view in place as they are measured; the browser does not as well.
          className="relative min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
          data-testid="transcript"
        >
          <div className="mx-auto flex w-full max-w-chat flex-col gap-4 px-6 pt-4 pb-6">
            {view?.history === null && (
              <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                <Loader2 className="size-3 animate-spin" /> Loading the conversation…
              </p>
            )}
            {movedTo && <MovedBanner moved={movedTo} onOpen={onOpenSession} />}
            {view?.forkedFrom && <ForkedFromRow from={view.forkedFrom} onOpenSession={onOpenSession} />}
            {empty &&
              (view.forkedFrom && workspaceId ? (
                <ForkStart workspaceId={workspaceId} worktree={view.forkedFrom.worktree} />
              ) : (
                <p className="text-muted-foreground py-10 text-center">No messages yet.</p>
              ))}
            {/* What is open in the history and the live turn that carries on it. */}
            <KeptStateContext.Provider value={kept}>
              <FoldAllContext.Provider value={foldAll}>
              {/* No row to go before or after: the apps still show. */}
              {turns.length === 0 && appRows.first}
              {turns.length > 0 && (
                <div
                  ref={list}
                  className="flex flex-col"
                  // The rows above and below the mounted ones, as space.
                  style={{
                    paddingTop: first ? first.start - listTop : 0,
                    paddingBottom: last ? total - (last.end - listTop) : total,
                  }}
                  data-testid="history"
                >
                  {shown.map(({ index: i, key }) => (
                    <HistoryRow
                      key={key}
                      index={i}
                      gap={rowGap(i === 0 ? null : turnKind(turns[i - 1]!), turnKind(turns[i]!))}
                      measure={rows.measureElement}
                      turn={turns[i]!}
                      group={i !== runningEnd ? footers.get(i) : undefined}
                      fork={forks.get(i)}
                      onRevert={removed || free ? undefined : askReset}
                      revertDisabled={running || !online}
                      background={view?.background ?? null}
                      ended={i !== runningEnd}
                      running={i === runningEnd && running}
                      live={lateTurns.has(i) ? view?.live : undefined}
                      carry={i === runningEnd && carried > 0 ? continues : undefined}
                      carried={i === runningEnd ? carried : 0}
                      card={i === firstUser ? firstCard : undefined}
                      plan={i === planAt ? planRow : undefined}
                      appsFirst={i === 0 ? appRows.first : undefined}
                      apps={appRows.after.get(i)}
                    />
                  ))}
                </div>
              )}
              {view?.settled && (
                <LiveTurnView
                  className={startsTurn(view.settled)}
                  turn={view.settled}
                  plan={livePlan && !running ? livePlanRow : undefined}
                  userCard={liveFirst && liveFirst === view.settled.userMessage ? firstCard : undefined}
                  background={view.background}
                  earlier={earlier}
                  from={continues === view.settled ? carried : 0}
                  keys={continues === view.settled ? keys : sentKeys(view.settled)}
                />
              )}
              {view && (
                <LiveTurnView
                  className={startsTurn(view.live)}
                  turn={view.live}
                  userCard={liveFirst && liveFirst === view.live.userMessage ? firstCard : undefined}
                  streaming={running}
                  reconnecting={view.reconnecting}
                  animate
                  plan={livePlan && running ? livePlanRow : undefined}
                  background={view.background}
                  earlier={earlier}
                  from={continues === view.live ? carried : 0}
                  keys={continues === view.live ? keys : sentKeys(view.live)}
                />
              )}
              {/* An Agent UI the running turn showed, under it until the history has that turn. */}
              {appRows.pending}
              {receipts.length > 0 && (
                <div className="flex flex-col" data-testid="approval-receipts">
                  {receipts.map((r) => (
                    <ReceiptLine key={r.id} receipt={r} className="animate-fade-in motion-reduce:animate-none" />
                  ))}
                </div>
              )}
              </FoldAllContext.Provider>
            </KeptStateContext.Provider>
            {/* A queue held after a stopped or failed turn waits for the person, as the chat's last line. */}
            {!running && queue.length > 0 && (
              <p className="text-muted-foreground text-xs" role="status" data-testid="queue-paused">
                Paused · Send one to carry on
              </p>
            )}
            {/* The turn is over but its background work is not: say so where the turn ended. */}
            <BackgroundWaiting background={view?.background} className="animate-fade-in motion-reduce:animate-none" />
            {stopped && (
              <p className="text-muted-foreground text-xs" data-testid="stop-reason">
                {stopped}
              </p>
            )}
            {view?.attach === "error" && (
              <p className="text-destructive text-xs" role="alert" data-testid="attach-error">
                {view.attachError?.message ?? "Could not open this session."}
              </p>
            )}
            {view?.lastError &&
              (unreachable ? (
                <UnreachableCard
                  key={view.errorSerial}
                  agentName={agentName ?? summary?.agent ?? "Agent"}
                  message={view.lastError.message}
                  sessionId={sessionId}
                  online={online}
                  onStarted={onSessionStarted}
                />
              ) : view.lastError.code === "turn_failed_auth_required" ? (
                <SignInNeededCard key={view.errorSerial} message={view.lastError.message} agent={summary?.agent ?? undefined} />
              ) : view.lastError.code === "turn_failed_clear_unsupported" ? (
                <NewChatCard
                  key={view.errorSerial}
                  message={view.lastError.message}
                  onNewChat={newChatAgent && onNewChat ? () => onNewChat(newChatAgent, {}) : undefined}
                />
              ) : (
                <p className="text-destructive text-xs" role="alert">
                  {view.lastError.message}
                </p>
              ))}
          </div>
        </div>
      </div>
      {root ? (
        <div className="shrink-0 px-6 pt-1 pb-4">
          <div className="mx-auto flex w-full max-w-chat flex-col gap-2">
            {jumpToLatest}
            {planNotice && (
              <p className="text-destructive text-xs" role="alert">
                {planNotice}
              </p>
            )}
            {requestCard}
            {strip}
            <div
              // In the composer's place, on the composer's surface.
              className="bg-card ring-border relative flex items-center gap-3 rounded-2xl px-4 py-3 text-ui ring-1"
              data-testid="root-continue"
            >
              <span className="text-muted-foreground min-w-0 flex-1">This session ran in the repository folder.</span>
              {tasks}
              <ContinueButton onContinue={onContinue} />
            </div>
          </div>
        </div>
      ) : (
        <Composer
          workspaceId={workspaceId}
          initialDraft={startingDraft}
          draftRef={composerDraft}
          putRef={composerPut}
          onOptionKey={optionKeys.onKey}
          docked={!!dock}
          lead={dock && workspaceId && <DockLead workspaceId={workspaceId} sessionId={sessionId} dock={dock} />}
          handoffChat={sessionId}
          arrived={arrivedNow}
          transcript={waitingTranscript(view)}
          onRemoveTranscript={() => controller.removeTranscript(sessionId)}
          top={jumpToLatest}
          placeholder={
            removed
              ? "This worktree was archived — the session is read-only"
              : offline
                ? offline
                : running
                ? canFollowUp
                  ? "Add a follow-up"
                  : "Draft your next message while the agent works"
                : "Send a message"
          }
          // A running turn only holds the send back: the next message can be
          // drafted, or with a host that keeps follow-ups, queued.
          disabled={removed}
          offline={!online}
          busy={running && !canFollowUp}
          queueing={canFollowUp && (running || followUps.length > 0)}
          steerable={canSteer && running}
          fullAccess={isFullAccess(options?.modes ?? null)}
          planning={isPlanning(options?.modes ?? null, options?.plan)}
          commands={view?.commands ?? agentCommands}
          canDelegate={view?.delegation !== false}
          terminal={running ? null : terminal}
          notice={
            <>
              {told && (
                <p className="text-muted-foreground text-xs" role="status" data-testid="session-notice">
                  {told}
                </p>
              )}
              {workspaceId && <AgentTerminalCard workspaceId={workspaceId} />}
              {steerQueued && (
                <p className="text-muted-foreground text-xs" role="status" data-testid="steer-queued">
                  The agent could not take it mid-turn, so it waits in the queue.
                </p>
              )}
              {resetNotes.map((note) => (
                <p key={note} className="text-muted-foreground text-xs" role="status" data-testid="reset-note">
                  {note}
                </p>
              ))}
              {optionsError && (
                <p className="text-destructive text-xs" role="alert" data-testid="options-error">
                  {optionsError}
                </p>
              )}
              {cancelError && (
                <p className="text-destructive text-xs" role="alert">
                  {cancelError}
                </p>
              )}
              {planNotice && (
                <p className="text-destructive text-xs" role="alert">
                  {planNotice}
                </p>
              )}
              {running && !removed && confirmCancel && (
                <div
                  className="bg-card animate-enter flex items-center gap-2 rounded-lg px-3 py-2 text-xs shadow-sm"
                  data-testid="confirm-cancel"
                  onKeyDown={(e) => {
                    if (e.key !== "Escape" || cancelling) return;
                    e.preventDefault();
                    const box = composerBox();
                    setConfirmCancel(false);
                    box?.focus({ preventScroll: true });
                  }}
                >
                  <span className="flex-1">Stop the agent's current turn?</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={cancelling}
                    onClick={() => {
                      const box = composerBox();
                      setConfirmCancel(false);
                      box?.focus({ preventScroll: true });
                    }}
                  >
                    Keep going
                  </Button>
                  <Button
                    ref={stopButton}
                    size="xs"
                    variant="destructive"
                    disabled={!online || cancelling}
                    onClick={cancel}
                  >
                    {cancelling && <Loader2 className="animate-spin" />}
                    Stop
                  </Button>
                </div>
              )}
            </>
          }
          dock={
            <>
              {requestCard}
              {strip}
            </>
          }
          queue={(put) => (
            <QueueChips sessionId={sessionId} items={queue} running={running} disabled={!online} onPull={put} />
          )}
          tools={
            <>
              {tasks}
              {(options || view?.usage) && <ContextRing view={view} agent={agentName ?? summary?.agent ?? null} />}
            </>
          }
          banner={
            options && (
              <>
                <FullAccessBanner
                  modes={options.modes ?? null}
                  disabled={optionsDisabled}
                  quiet={!!dock}
                  onChange={(req) => void changeOptions(req)}
                />
                <PlanBanner
                  modes={options.modes ?? null}
                  plan={options.plan}
                  disabled={optionsDisabled}
                  quiet={!!dock}
                  onChange={(req) => void changeOptions(req)}
                />
              </>
            )
          }
          controls={
            options && (
              <>
                <ModelPicker
                  agents={offered ? offeredAgents(offered) : []}
                  agent={summary?.agent ?? ""}
                  name={agentName ?? undefined}
                  options={options}
                  started={!agentOpen}
                  disabled={optionsDisabled}
                  disabledReason={optionsLock}
                  onChange={(req) => void changeOptions(req)}
                  onAgent={agentOpen ? (agent, req) => void changeAgent(agent as AgentType, req) : undefined}
                  onNewChat={agentOpen ? undefined : onNewChat}
                  contextSize={view?.usage?.size ?? null}
                  handle={optionKeys.handle}
                />
              </>
            )
          }
          action={
            running &&
            !removed && (
              <button
                type="button"
                className="bg-foreground text-background enabled:hover:bg-foreground/85 ease-std grid size-8 shrink-0 place-items-center rounded-full transition-[background-color,opacity,scale] duration-120 enabled:active:scale-[.96] disabled:opacity-50"
                aria-label="Stop agent"
                title="Stop the agent's current turn"
                data-testid="stop-agent"
                disabled={!online || confirmCancel}
                onClick={() => {
                  stopFrom.current = null;
                  setConfirmCancel(true);
                }}
              >
                <Square className="size-3 fill-current" />
              </button>
            )
          }
          onSend={async (blocks, client_message_id, steer) => {
            setResetNotes([]);
            setSteerQueued(false);
            const params = { session_id: sessionId, blocks, client_message_id };
            // No blocks: a fork's transcript alone, to an agent that is idle.
            if (!canFollowUp || blocks.length === 0) {
              await controller.sendMessage(params);
              return onSent?.();
            }
            const outcome = await controller.sendFollowUp(steer ? { ...params, steer } : params);
            onSent?.();
            setSteerQueued(steer && outcome === "queued");
          }}
        />
      )}
      {resetting && (
        <RevertDialog
          chat={resetting.chat}
          disabled={!online || running}
          onRevert={(choice) => reset(resetting.turnId, choice)}
          onClose={() => setResetting(null)}
        />
      )}
    </div>
  );
}

const NO_TURNS: readonly HistoryTurn[] = [];

const BLOCK_ICON = { file: FileText, terminal: SquareTerminal, note: StickyNote, lines: Code, page: SquareDashedMousePointer };

/** An element picked on a page, a file, a terminal's output or a note on lines, going with the next message. */
function PageBlockChip({ block, disabled, onRemove }: { block: PageBlock; disabled?: boolean; onRemove(): void }) {
  const Icon = BLOCK_ICON[block.kind ?? "page"];
  const whole = block.kind === "terminal" || block.kind === "note" || block.kind === "lines";
  // A terminal's output, a note or selected lines are read whole before it goes: its name opens it under the chips, scrollable.
  const [open, setOpen] = useState(false);
  const previewId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const label = <span className="text-foreground min-w-0 truncate px-2 font-mono">{block.label}</span>;
  return (
    <>
      <span
        className="bg-background border-border flex h-7 max-w-full min-w-0 items-center rounded-md border text-xs"
        title={
          block.kind === "file"
            ? "From the workspace: goes with this message"
            : whole
              ? undefined
              : "Picked on a page: goes with this message as page content"
        }
        data-testid={block.kind === "lines" ? "selected-lines" : "pending-page-block"}
      >
        <span className="border-border flex h-full shrink-0 items-center border-r px-1.5">
          <Icon className="text-muted-foreground size-3.5" />
        </span>
        {whole ? (
          <button
            ref={toggle}
            type="button"
            className="hover:bg-muted min-w-0 truncate rounded-chip"
            aria-expanded={open}
            aria-controls={previewId}
            title={open ? "Hide what goes with this message" : "Show what goes with this message"}
            onClick={() => setOpen((o) => !o)}
          >
            {label}
          </button>
        ) : (
          label
        )}
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground mr-1.5 shrink-0 disabled:opacity-50"
          aria-label={`Remove ${block.label}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <X className="size-3" />
        </button>
      </span>
      {whole && open && (
        <pre
          id={previewId}
          tabIndex={0}
          aria-label={`${block.label}: what goes with this message`}
          className="bg-code border-border rounded-control max-h-60 basis-full overflow-auto border px-3 py-2 font-mono text-xs whitespace-pre-wrap"
          data-testid="terminal-block-text"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            setOpen(false);
            toggle.current?.focus();
          }}
        >
          {block.text}
        </pre>
      )}
    </>
  );
}

/** What a message's blocks say and attach, to match a sent message with its turn in the history. */
const sentKey = (blocks: readonly { type: string; text?: string; attachment_id?: string }[]) =>
  blocks.map((b) => (b.type === "text" ? (b.text ?? "") : b.type === "attachment" ? `\u0000${b.attachment_id ?? ""}` : "")).join("").trim();

/**
 * The history without the turns shown live. An agent writes its transcript
 * as it goes, so a history read during a turn can already hold the start of
 * the turn the live view is showing: cut it at that turn's message.
 */
export function historyBefore(history: readonly HistoryTurn[], sent: readonly (PendingUserMessage | null)[]): readonly HistoryTurn[] {
  let turns = history;
  for (const message of sent) {
    if (!message) continue;
    const key = sentKey(message.blocks);
    let at = turns.length - 1;
    while (at >= 0 && turns[at]!.role !== "user") at--;
    if (key && at >= 0 && sentKey(turns[at]!.blocks) === key) turns = turns.slice(0, at);
  }
  return turns;
}

/**
 * The history with each run of agent turns between two prompts as one turn,
 * so a reply folds under one line: an agent can record it as several turns
 * (Claude Code, one per message). The joined turn keeps its first reply's id,
 * which the live turn's open state moves to, and ends when its last does.
 * `rowOf` gives each recorded turn's row.
 */
export function joinReplies(turns: readonly HistoryTurn[]): { turns: readonly HistoryTurn[]; rowOf: readonly number[] } {
  const out: HistoryTurn[] = [];
  const rowOf: number[] = [];
  let run: HistoryTurn[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const last = run[run.length - 1]!;
    const first = run.find((t) => t.role === "assistant") ?? run[0]!;
    out.push(
      run.length === 1
        ? last
        : {
            ...first,
            fork_targets: undefined,
            blocks: run.flatMap((t) => t.blocks),
            completed_at: last.completed_at ?? last.timestamp,
            duration_ms: null,
          },
    );
    run = [];
  };
  for (const t of turns) {
    if (t.role === "user") {
      flush();
      out.push(t);
    } else run.push(t);
    rowOf.push(out.length - (t.role === "user" ? 1 : 0));
  }
  flush();
  return { turns: out.length === turns.length ? turns : out, rowOf };
}

/** Docked, what stands over the composer (a card, notices) leaves the code most of the window. */
const DOCKED_NOTICES = "max-h-[40vh]";

const NO_FOLLOW_UPS: readonly QueuedFollowUp[] = [];

/** A history row's height until it is measured, and the rows mounted past the view. Each row carries its own space above it (`rowGap`). */
const ROW_ESTIMATE_PX = 160;
const ROW_OVERSCAN = 4;
const estimateRow = () => ROW_ESTIMATE_PX;

const turnKind = (t: HistoryTurn): RowKind => (t.role === "user" ? "user" : "prose");
/** A live turn that opens with the user's message starts 24px down: the stack's 16 and 8 more. */
const startsTurn = (t: { userMessage: unknown }) => (t.userMessage ? "mt-2 first:mt-0" : undefined);

interface HistoryRowProps {
  index: number;
  /** The space above the row, from `rowGap`. */
  gap: string;
  measure(el: HTMLElement | null): void;
  turn: HistoryTurn;
  group: TurnGroup | undefined;
  fork: TurnFork | undefined;
  onRevert?(index: number): void;
  revertDisabled: boolean;
  background: SessionBackground | null;
  ended: boolean;
  /** The agent is still running this turn: its fold stays open. */
  running: boolean;
  /** Only for a turn whose sub-agent is still adding to the live turn, so the rest do not redraw as it streams. */
  live: LiveTurn | undefined;
  /** The live turn that carries on this one's run, running or just finished and not yet in the history. */
  carry: LiveTurn | undefined;
  /** How many of `carry`'s first blocks fold with this turn's last run. */
  carried: number;
  /** Shown in place of the user message: a continued plan's first message is a card. */
  card?: React.ReactNode;
  /** After the turn: the plan it made ("Made a plan · 6 tasks"). */
  plan?: React.ReactNode;
  /** Before the first turn: the MCP Apps older than every turn. */
  appsFirst?: React.ReactNode;
  /** After the turn: the MCP Apps shown in it. */
  apps?: React.ReactNode;
}

/**
 * The same history row: what it carries of the live turn is compared by what
 * the row draws from it (its first `carried` blocks, its calls, its
 * sub-agents), not by the live turn itself, which the session makes anew on
 * every streamed word of the answer that follows.
 */
function sameHistoryRow(a: HistoryRowProps, b: HistoryRowProps): boolean {
  for (const k of Object.keys({ ...a, ...b }) as (keyof HistoryRowProps)[])
    if (k !== "carry" && !Object.is(a[k], b[k])) return false;
  const [x, y] = [a.carry, b.carry];
  if (x === y) return true;
  if (!x || !y || x.toolCalls !== y.toolCalls || x.subagents !== y.subagents) return false;
  const [p, q] = [x.message?.content ?? [], y.message?.content ?? []];
  for (let i = 0; i < a.carried; i++) if (p[i] !== q[i]) return false;
  return true;
}

/**
 * One history turn and the row under it (how long it ran, what it changed),
 * measured where it sits. It redraws only when what it shows changes, not as
 * the live turn streams.
 */
const HistoryRow = memo(function HistoryRow({
  index,
  gap,
  measure,
  turn,
  group,
  fork,
  onRevert,
  revertDisabled,
  background,
  ended,
  running,
  live,
  carry,
  carried,
  card,
  plan,
  appsFirst,
  apps,
}: HistoryRowProps) {
  const revert = useCallback(() => onRevert?.(index), [onRevert, index]);
  return (
    // Padding, not margin, so the virtualizer's measure includes the space.
    <div ref={measure} data-index={index} className={cn("flex flex-col", gap.replace("mt-", "pt-"))}>
      {appsFirst}
      <HistoryTurnView
        turn={turn}
        onRevert={onRevert && revert}
        revertDisabled={revertDisabled}
        background={background}
        ended={ended}
        running={running}
        live={live}
        carry={carry}
        carried={carried}
        userCard={card}
      />
      {plan}
      {apps}
      {group && <TurnFooter group={group} stateKey={`${turn.turn_id}/footer`} fork={fork} />}
    </div>
  );
}, sameHistoryRow);

/**
 * Follow new content while the reader is at the bottom, gliding down to what
 * arrives; once they scroll up, stay put and offer a jump back.
 */
/**
 * How quickly the transcript follows what arrives: each frame it closes this
 * much of the distance left per 16ms, so a burst of updates is one steady
 * ease-out instead of a scroll restarted for each of them.
 */
const FOLLOW_RATE = 0.16;

function useStickToBottom(ref: React.RefObject<HTMLDivElement | null>, deps: unknown[], size: number) {
  const pinned = useRef(true);
  // Our own glide is under way: its scrolls are not the reader leaving.
  const gliding = useRef(false);
  const frame = useRef(0);
  // The transcript itself moved its end (it opened, or content arrived) since
  // the reader last did anything: rows measured now follow that end. A card
  // the reader opens grows a row as well, and must leave the view where it is.
  const settling = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  const stop = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    gliding.current = false;
  }, []);

  const glide = useCallback(
    (el: HTMLDivElement, smooth: boolean) => {
      const reduce = prefersReducedMotion();
      if (!smooth || reduce || typeof requestAnimationFrame !== "function") {
        stop();
        el.scrollTop = el.scrollHeight;
        return;
      }
      gliding.current = true;
      // One glide at a time; a running one already heads for the new bottom.
      if (frame.current) return;
      let last = performance.now();
      const step = (now: number) => {
        const target = Math.max(0, el.scrollHeight - el.clientHeight);
        const left = target - el.scrollTop;
        if (left <= 1 || !gliding.current) {
          if (left <= 1) el.scrollTop = target;
          frame.current = 0;
          gliding.current = false;
          return;
        }
        const t = 1 - Math.pow(1 - FOLLOW_RATE, (now - last) / 16);
        last = now;
        el.scrollTop += Math.max(1, left * t);
        frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [stop],
  );

  useEffect(() => stop, [stop]);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (gliding.current) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    pinned.current = bottom;
    setAtBottom(bottom);
  }, [ref]);

  // The reader takes over: the glide stops where it is, and what they open
  // or close does not move the view.
  const onIntent = useCallback(() => {
    settling.current = false;
    if (gliding.current) stop();
  }, [stop]);

  const jump = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    settling.current = true;
    glide(el, true);
    pinned.current = true;
    setAtBottom(true);
  }, [ref, glide]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    settling.current = true;
    if (!pinned.current) return;
    // A little more to show glides; a conversation just loaded is shown at once.
    const behind = el.scrollHeight - el.scrollTop - el.clientHeight;
    glide(el, behind > 1 && behind < el.clientHeight);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  // History rows measured while following (a session just opened, a turn just
  // added) move the end: back to it at once. A glide under way follows it. A
  // row the reader grew by opening something in it stays where it is.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !pinned.current || !settling.current || frame.current) return;
    el.scrollTop = el.scrollHeight;
  }, [ref, size]);

  /** The view follows the end, nobody having moved it since content arrived. */
  const following = useCallback(() => pinned.current && settling.current, []);

  return {
    atBottom,
    jump,
    following,
    scrollProps: { onScroll, onWheel: onIntent, onTouchMove: onIntent, onPointerDown: onIntent, onKeyDown: onIntent },
  };
}

const neverAdjust = () => false;

const COMPOSER_MAX_PX = 240;
/** The composer box's type and padding, shared with the colored copy drawn under it. */
const COMPOSER_TEXT = "text-body px-4 pt-3.5 pb-1";
/** Docked in the Editor the box starts one line tall, its controls on that line, and leaves the code its room. */
const DOCKED_MAX_PX = 120;
const DOCKED_TEXT = "text-body px-3 py-3";

/**
 * The control surface for the agent's next turn: the message, and in its
 * toolbar the agent's options and send (or stop while it works).
 */
function Composer(props: {
  /**
   * Where attached files are uploaded, and whose connectors show. Null: a free
   * session, whose files go into the session itself (`handoffChat`) once it
   * exists, and before its first send, on a landing, into a draft that
   * `onSend` is given.
   */
  workspaceId: string | null;
  placeholder: string;
  /** What the message and its files start as. */
  initialDraft?: ComposerDraft;
  /** The message box takes focus once shown (a task handed over from the palette). */
  autoFocus?: boolean;
  /** On a landing, in the middle of the page: the box is three lines tall to start. */
  landing?: boolean;
  /** At the Editor's foot: one row, a line tall to start, with its controls on that line. */
  docked?: boolean;
  /** Docked, what stands before the box on its row. */
  lead?: React.ReactNode;
  /** The thread was just opened by a landing's first message: the composer fades up into its dock and takes focus. */
  arrived?: boolean;
  /** Replaces the message with `text` and focuses the box; each new `n` does it again (a starter). */
  fill?: { text: string; n: number } | null;
  /** Kept up to date with the message and its files, for the panel to read. */
  draftRef?: React.RefObject<ComposerDraft>;
  /** Set to what adds text to the message, after what is written (an MCP App's message). */
  putRef?: React.RefObject<((text: string) => void) | null>;
  /** The chat whose page picks (browser design 10.6) go with the next message. */
  handoffChat?: string;
  /** A fork's transcript: goes with the next message, or as the message. */
  transcript?: AttachmentBlock | null;
  onRemoveTranscript?(): Promise<void>;
  disabled?: boolean;
  /** The Host can't be reached: the message can be written (the draft is kept) but not sent. */
  offline?: boolean;
  /** The agent is working: the message can be written but not sent. */
  busy?: boolean;
  /** Send queues the message behind the running turn or held follow-ups; send shows beside `action`. */
  queueing?: boolean;
  /**
   * The running turn can take the message: send steers or queues as the user
   * chose, and Mod+Shift+Enter does the other.
   */
  steerable?: boolean;
  /** The agent's full-access mode is on: the frame says so. */
  fullAccess?: boolean;
  /** The agent plans before it changes anything: the composer wears the plan colour. */
  planning?: boolean;
  /** First in the composer's top gutter: the way back down the chat. */
  top?: React.ReactNode;
  /** Above the composer: confirmations and errors. */
  notice?: React.ReactNode;
  /**
   * The agent being set up: a message sent now stays in the box and goes once
   * this clears, unless the composer is disabled by then.
   */
  waitingFor?: string | null;
  /**
   * Once `waitingFor` clears, whether a held message goes. Otherwise the hold
   * drops and the message stays in the box for the person to send.
   */
  heldGoes?: boolean;
  /** On the composer's top edge, below the notices: where a continued plan went. */
  dock?: React.ReactNode;
  /** Inside, above the message: mode warnings. */
  banner?: React.ReactNode;
  /** Inside, above the message: the queued follow-ups, given what puts one back in the box. */
  queue?(put: (text: string) => void): React.ReactNode;
  leading?: React.ReactNode;
  controls?: React.ReactNode;
  /** After the controls, before connectors and attach: the Tasks button and the context ring. */
  tools?: React.ReactNode;
  /** Sees every key pressed inside the composer, for the option shortcuts. */
  onOptionKey?(e: React.KeyboardEvent): void;
  /** Replaces send (the stop button while the agent works). */
  action?: React.ReactNode;
  /** The agent's slash commands, offered when a word starts with `/`. */
  commands?: readonly SessionCommand[] | null;
  /** False when the chat's agent launched without the delegation tools: `@` mentions no agent then. */
  canDelegate?: boolean;
  /** Where a command the agent does not run itself runs. */
  terminal?: AgentTerminal | null;
  /** `steer`: into the running turn rather than after it. `draftId`: where the files of a landing's first message went. */
  onSend(blocks: PromptBlock[], clientMessageId: string, steer: boolean, draftId?: string): Promise<void>;
}) {
  const docked = !!props.docked;
  const textClass = docked ? DOCKED_TEXT : COMPOSER_TEXT;
  const [text, setText] = useState(props.initialDraft?.text ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Sent while the agent sets up: waits, still editable, for `waitingFor` to clear.
  const [held, setHeld] = useState(false);
  const sendMode = usePref(sendKey);
  const steerFirst = usePref(followUpMode) === "steer";
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const attachments = usePendingAttachments(props.initialDraft?.files);
  const handed = useHandedBlocks(props.handoffChat);
  const selected = useSelected(props.workspaceId);
  const { draftRef } = props;
  useEffect(() => {
    if (draftRef) draftRef.current = { text, files: attachments.files };
  }, [draftRef, text, attachments.files]);
  const { putRef } = props;
  useEffect(() => {
    if (!putRef) return;
    putRef.current = (added) => {
      setText((t) => (t.trim() ? `${t}\n\n${added}` : added));
      area.current?.focus();
    };
    return () => {
      putRef.current = null;
    };
  }, [putRef]);
  const fillN = props.fill?.n ?? 0;
  useEffect(() => {
    const filled = props.fill?.text;
    if (!fillN || filled === undefined) return;
    setText(filled);
    // With the caret after it, once the box shows it.
    const frame = requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(filled.length, filled.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [fillN]);
  const uploadTo: AttachmentTarget | null =
    props.workspaceId ?? (props.handoffChat ? { session_id: props.handoffChat } : props.landing ? { draft: true } : null);
  const canAttach = attachments.enabled && uploadTo !== null && !props.disabled && !props.offline && !sending;
  const agentTerminal = props.terminal;
  const delegation = useDelegationAgents();
  const mentionable = props.canDelegate === false ? null : delegation.agents;
  const mention = useMentionMenu({ text, setText, area, agents: mentionable });
  const typed = mentionable ? typedMentionParts(text, mentionable) : null;
  const colored = typed?.some((p) => "mention" in p) ? typed : null;
  const layer = useRef<HTMLDivElement>(null);
  const slash = useSlashMenu({
    text,
    setText,
    area,
    commands: props.commands,
    terminal: agentTerminal && {
      agentName: agentTerminal.agentName,
      run(command) {
        setError(null);
        agentTerminal.run(command).catch((e) => setError(errorMessage(e)));
      },
    },
  });

  // Says `/` opens the menu while it has anything to offer.
  const placeholder =
    !props.disabled && (agentTerminal || props.commands?.length)
      ? `${props.placeholder}, or type / for commands`
      : props.placeholder;

  // Grow with the text up to a limit, then scroll.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, docked ? DOCKED_MAX_PX : COMPOSER_MAX_PX)}px`;
  }, [text, docked]);

  async function send(steer = !!props.steerable && steerFirst) {
    const trimmed = text.trim();
    const attaching = attachments.files.length > 0;
    const picks = handed;
    const lines = selected;
    if ((!trimmed && !attaching && !picks.length && !props.transcript) || sending || props.busy || props.offline) return;
    if (props.waitingFor) return setHeld(true);
    setSending(true);
    setError(null);
    try {
      // Files go first; one that does not upload holds the message back.
      const files = attaching && uploadTo ? await attachments.upload(uploadTo) : [];
      if (files === null) {
        setError(UPLOAD_FAILED_MESSAGE);
        return;
      }
      // Sent once, tagged so the host's echo of it can be recognised; on an
      // unknown outcome the text stays for the user to decide.
      // Page picks follow the message, each its own block.
      // Each `@Name` of an agent becomes the link the Host delegates by.
      const message = mentionable ? linkAgentMentions(trimmed, mentionable) : trimmed;
      const blocks: PromptBlock[] = [
        ...(message ? [{ type: "text" as const, text: message }] : []),
        ...(lines ? [{ type: "text" as const, text: linesText(lines) }] : []),
        ...picks.map((b) => ({ type: "text" as const, text: b.text })),
        ...files,
      ];
      await props.onSend(blocks, crypto.randomUUID(), steer, attachments.draft.current ?? undefined);
      setText("");
      attachments.clear();
      if (props.handoffChat) sentToChat(props.handoffChat, picks);
      if (lines && props.workspaceId) letLinesGo(props.workspaceId);
    } catch (e) {
      // The Host lost the draft the start named (`not_found`) or a start already took it (`invalid_input`, say
      // one it finished after the client gave up): the files go up again, to a new draft.
      const draftGone = attachments.draft.current && (isClientError(e, "not_found") || isClientError(e, "invalid_input"));
      if (isClientError(e, "attachment_not_found") || draftGone) attachments.forgetUploads();
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  // Once, with what the box holds then; an agent that did not set up, or one
  // the person did not pick, leaves it there.
  useEffect(() => {
    if (!held || props.waitingFor) return;
    setHeld(false);
    if (!props.disabled && props.heldGoes) void send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held, props.waitingFor, props.disabled, props.heldGoes]);

  const steering = !!props.steerable && steerFirst;
  const sendLabel = steering ? "Steer" : props.queueing ? "Queue message" : "Send";
  const sendTitle =
    `${sendLabel} (${sendShortcut(sendMode)})` +
    (props.steerable ? ` · ${steering ? "Queue" : "Steer"} (${formatShortcut("Mod+Shift+Enter")})` : "");

  async function removeTranscript() {
    setError(null);
    try {
      await props.onRemoveTranscript?.();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function attach(files: Iterable<File>) {
    if (!canAttach) return;
    setError(null);
    attachments.add(files);
  }

  return (
    <div className={cn("shrink-0", docked ? "bg-sidebar @container/row relative z-20 px-2 py-2" : "px-6 pt-1 pb-4", props.arrived && "animate-dock-in")}>
      <div className={cn("mx-auto flex w-full flex-col gap-2", !docked && "max-w-chat")}>
        {/* Docked, what is said over the box scrolls rather than pushing the code out of view. */}
        <div className={docked ? cn("flex flex-col gap-2 overflow-y-auto empty:hidden", DOCKED_NOTICES) : "contents"}>
        {props.top}
        <HostDownloads />
        {props.notice}
        {held && props.waitingFor && (
          <p className="text-muted-foreground text-xs" role="status">{`Sends when ${props.waitingFor} is ready`}</p>
        )}
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        {props.dock}
        </div>
        <div className={docked ? "flex items-end gap-2" : "contents"}>
        {docked && props.lead}
        <div
          className={cn(
            "bg-card ease-std relative ring-1 transition-shadow duration-120",
            // Measured docked: what the row has no room for goes. Its menus still open over the conversation.
            docked ? "@container/foot z-20 flex min-w-0 flex-1 flex-wrap items-end rounded-xl" : "rounded-2xl shadow-lg",
            props.fullAccess ? "ring-brand/50" : props.planning ? "ring-plan/50" : "ring-border focus-within:ring-ring/60",
          )}
          data-testid="composer"
          onKeyDown={props.onOptionKey}
          onClick={(e) => {
            if (e.target === e.currentTarget) area.current?.focus();
          }}
          onDragOver={(e) => {
            if (canAttach && e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            if (!canAttach || e.dataTransfer.files.length === 0) return;
            e.preventDefault();
            attach(e.dataTransfer.files);
          }}
        >
          {slash.menu}
          {mention.menu}
          <div className={docked ? "w-full empty:hidden" : "contents"}>
          {props.banner}
          {props.queue?.((pulled) => {
            // A draft already in the box stays, after the message taken back.
            setText((t) => (t.trim() ? `${pulled}\n\n${t}` : pulled));
            area.current?.focus();
          })}
          <PendingAttachments
            className="px-4 pt-3"
            leading={
              (props.transcript || handed.length > 0 || selected) && (
                <>
                  {props.transcript && (
                    <TranscriptChip
                      block={props.transcript}
                      disabled={props.disabled || sending}
                      onRemove={() => void removeTranscript()}
                    />
                  )}
                  {selected && (
                    <PageBlockChip
                      block={{ id: "lines", kind: "lines", label: reference(selected), text: linesText(selected) }}
                      disabled={sending}
                      onRemove={() => props.workspaceId && letLinesGo(props.workspaceId)}
                    />
                  )}
                  {handed.map((b) => (
                    <PageBlockChip
                      key={b.id}
                      block={b}
                      disabled={sending}
                      onRemove={() => props.handoffChat && removeFromChat(props.handoffChat, b.id)}
                    />
                  ))}
                </>
              )
            }
            files={attachments.files}
            errors={attachments.errors}
            disabled={sending}
            onRemove={attachments.remove}
          />
          </div>
          <div className={cn("relative", docked && "min-w-40 flex-1 basis-40")}>
          {colored && <TypedMentions parts={colored} className={textClass} layer={layer} />}
          <textarea
            ref={area}
            autoFocus={props.autoFocus || props.arrived}
            // The composer's ring shows its focus.
            className={cn(
              "placeholder:text-muted-foreground relative block max-h-60 w-full resize-none bg-transparent outline-none disabled:cursor-not-allowed",
              docked ? "min-h-11" : props.landing ? "min-h-16" : "min-h-12",
              textClass,
              colored && "caret-foreground text-transparent",
            )}
            onScroll={(e) => {
              if (layer.current) layer.current.scrollTop = e.currentTarget.scrollTop;
            }}
            placeholder={placeholder}
            value={text}
            rows={1}
            // Read-only while sending, not disabled: the caret stays for the next message.
            readOnly={sending}
            disabled={props.disabled}
            onChange={(e) => {
              setText(e.target.value);
              slash.track(e);
              mention.track(e);
            }}
            onSelect={(e) => {
              slash.track(e);
              mention.track(e);
            }}
            onFocus={delegation.refresh}
            onPaste={(e) => {
              if (!canAttach) return;
              const files = pastedFiles(e.clipboardData, autoConvertLongText());
              if (!files) return;
              e.preventDefault();
              attach(files);
            }}
            onKeyDown={(e) => {
              if (slash.onKeyDown(e) || mention.onKeyDown(e)) return;
              if (isSendKey(e, sendMode)) {
                e.preventDefault();
                void send();
              } else if (props.steerable && isOtherSendKey(e)) {
                e.preventDefault();
                void send(!steerFirst);
              } else if (canAttach && matches(e, shortcut("attach").combo)) {
                e.preventDefault();
                fileInput.current?.click();
              }
            }}
          />
          </div>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-testid="attachment-input"
            onChange={(e) => {
              if (e.target.files) attach(e.target.files);
              e.target.value = "";
            }}
          />
          <div className={cn("flex items-center gap-1 px-2 pb-2", docked && "ml-auto min-w-0 pb-1.5")}>
            {!docked && props.leading}
            {/* Measured, so a narrow column drops whole words from the model's chip. Its picker still opens over the
                conversation. Docked, it has a width of its own, since the message has what is left. */}
            <div
              className={cn(
                "@container/controls z-20 flex min-w-0 items-center gap-0.5",
                docked ? "w-28 justify-end @min-[520px]/foot:w-44 @min-[680px]/foot:w-72" : "flex-1",
              )}
            >
              {props.controls}
            </div>
            {props.tools}
            <div className={docked ? "@max-[480px]/foot:hidden" : "contents"}>
              <ConnectorsButton workspaceId={props.workspaceId} />
            </div>
            {attachments.enabled && (
              <Button
                size="icon-sm"
                variant="ghost"
                title={uploadTo ? `Attach files (${hint("attach")})` : "Files can be attached after the first message"}
                aria-label="Attach files"
                disabled={!canAttach || sending}
                onClick={() => fileInput.current?.click()}
              >
                <Paperclip />
              </Button>
            )}
            <div className={docked ? "@max-[480px]/foot:hidden" : "contents"}>
              <Dictation area={area} value={text} onChange={setText} disabled={props.disabled || sending} />
            </div>
            {props.action}
            {(!props.action || props.queueing) && (
              <button
                type="button"
                className="bg-brand text-brand-foreground enabled:hover:bg-brand/88 disabled:bg-muted disabled:text-muted-foreground ease-std grid size-8 shrink-0 place-items-center rounded-full transition-[background-color,color,scale] duration-120 enabled:active:scale-[.96]"
                onClick={() => void send()}
                disabled={
                  props.disabled ||
                  props.offline ||
                  props.busy ||
                  sending ||
                  (!text.trim() && attachments.files.length === 0 && handed.length === 0 && !props.transcript)
                }
                title={sendTitle}
                aria-label={sendLabel}
              >
                {sending ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
              </button>
            )}
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}

/** The words a polite live region says when a session's state changes: working, needs you, failed, done. */
function useStateAnnouncement(state: SessionState, attached: boolean): string {
  const [said, setSaid] = useState("");
  // What the session was when last seen attached; none until it is, so what a session opens with is not announced.
  const before = useRef<SessionState | null>(null);
  useEffect(() => {
    if (!attached) {
      before.current = null;
      return setSaid("");
    }
    const prev = before.current;
    before.current = state;
    if (prev === null || prev === state) return;
    setSaid(
      state === "working"
        ? "Working"
        : state === "needs you"
          ? "Needs your input"
          : state === "failed"
            ? "Failed"
            : prev === "working" || prev === "needs you"
              ? "Done"
              : "",
    );
  }, [state, attached]);
  return said;
}
