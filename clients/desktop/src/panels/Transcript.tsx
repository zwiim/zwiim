import { cloneElement, isValidElement, memo, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  FileText,
  GitFork,
  RotateCcw,
  X,
} from "lucide-react";
import {
  clockTime,
  firstSeen,
  FORK_LABELS,
  FORK_OLDER_TURN_NOTE,
  historySubagentCards,
  isLaunch,
  lateSubagentBlocks,
  liveSubagentCards,
  turnDuration,
  workspaceFile,
  type ChangedFile,
  type ForkTarget,
  type HistoryBlock,
  type HistoryTurn,
  type LiveBlock,
  type LiveTurn,
  type SessionBackground,
  type SubagentCard,
  type ToolCall,
  type ToolCallStatus,
  type TurnGroup,
  waitingText,
} from "@zwiim/sdk";
import { opensInPreview } from "@zwiim/preview";
import { AgentImageChip } from "@/attachments/AgentImageChip";
import { WorkingMark } from "@/components/WorkingMark";
import { SentAttachments } from "@/attachments/AttachmentChip";
import { FileLinksContext, Markdown } from "@/components/Markdown";
import { basename } from "@/lib/diff";
import {
  delegationOf,
  delegationReports,
  delegationStarted,
  historyTool,
  isDelegationStatus,
  liveTool,
  wordsFor,
  type ActivityKind,
  type DelegationReport,
  type ToolSummary,
} from "@/lib/tools";
import { usePresence } from "@/lib/presence";
import { Counts } from "./activity/ActivityRow";
import { useKeptState } from "./activity/kept";
import { Output, statusLabel, Thought, ToolCallView } from "./activity/ToolRow";
import { TurnFold, type FoldCounts } from "./activity/TurnFold";
import { SubagentAnswer, SubagentRow } from "./activity/SubagentRow";
import { cn } from "@/lib/utils";

/** How an item that just arrived comes in (DESIGN.md, Motion: medium, ease-out). */
const ENTER = "animate-rise motion-reduce:animate-none";

export function UserBubble({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "bg-card text-body max-w-[85%] self-end rounded-2xl rounded-br-sm px-3.5 py-2.5 break-words whitespace-pre-wrap",
        className,
      )}
    >
      {children}
    </div>
  );
}

export { KeptStateContext, moveKept, type KeptState } from "./activity/kept";

/** One row of a reply; a tool call's or sub-agent's says what its turn's fold line counts. */
interface ReplyRow {
  node: React.ReactNode;
  tool?: { failed: boolean; running: boolean; subagent?: boolean; kind: ActivityKind };
  /** Thinking: it sits close to the tool rows around it, as they do to each other. */
  thought?: boolean;
  /** A message the agent wrote: counted when it falls between the turn's steps. */
  message?: boolean;
}

/** What a transcript row is, for the space before it. */
export type RowKind = "user" | "prose" | "tool" | "thought";

/**
 * The top margin of a row from what comes before it: a turn starts 24px
 * down, blocks within a turn sit 16px apart, and consecutive tool and
 * thinking rows 2px. The first row has none.
 */
export function rowGap(prev: RowKind | null, row: RowKind): string {
  if (prev === null) return "";
  if (row === "user") return "mt-6";
  const step = (k: RowKind) => k === "tool" || k === "thought";
  return step(prev) && step(row) ? "mt-0.5" : "mt-4";
}

/** Inside a fold, or a sub-agent's body: steps 2px apart, a message 8px clear of them. */
function foldGap(prev: RowKind | null, row: RowKind): string {
  if (prev === null) return "";
  return prev === "prose" || row === "prose" ? "mt-2" : "mt-0.5";
}

const rowKind = (r: ReplyRow): RowKind => (r.tool ? "tool" : r.thought ? "thought" : "prose");

/** `node` with `gap` added to its classes (a row's nodes all take a className). */
const spaced = (node: React.ReactNode, gap: string): React.ReactNode =>
  gap && isValidElement<{ className?: string }>(node)
    ? cloneElement(node, { className: cn(node.props.className, gap) })
    : node;

/** A sub-agent card's row: the fold line counts it as an agent. */
const cardRow = (node: React.ReactNode, card: SubagentCard<unknown>): ReplyRow => ({
  node,
  tool: {
    failed: card.status === "failed",
    running: card.status === "in_progress" || card.status === "pending",
    subagent: true,
    kind: "agent",
  },
});

/** A tool call's row, by its words' kind. */
const toolRow = (node: React.ReactNode, tool: ToolSummary, status: ToolCallStatus | null, images = 0): ReplyRow => ({
  node,
  tool: {
    failed: status === "failed",
    running: status === "in_progress" || status === "pending",
    kind: wordsFor(tool, images).kind,
  },
});

/** Rows one after another, each spaced from the one before by `gap`. */
function listed(rows: readonly ReplyRow[], gap: (prev: RowKind | null, row: RowKind) => string, after: RowKind | null) {
  return rows.map((r, i) => spaced(r.node, gap(i === 0 ? after : rowKind(rows[i - 1]!), rowKind(r))));
}

/** What a fold holds, for its line. */
function foldCounts(rows: readonly ReplyRow[]): FoldCounts {
  const counts: FoldCounts = { tools: 0, agents: 0, messages: 0, kinds: {} };
  for (const r of rows) {
    if (r.message) counts.messages++;
    if (!r.tool) continue;
    if (r.tool.subagent) counts.agents++;
    else counts.tools++;
    counts.kinds[r.tool.kind] = (counts.kinds[r.tool.kind] ?? 0) + 1;
  }
  return counts;
}

/** "3 agents in parallel" over each run of two or more sub-agents side by side. */
function withParallel(rows: readonly ReplyRow[]): ReplyRow[] {
  const out: ReplyRow[] = [];
  rows.forEach((r, i) => {
    const agent = (x: ReplyRow | undefined) => !!x?.tool?.subagent;
    if (agent(r) && !agent(rows[i - 1])) {
      let n = 0;
      while (agent(rows[i + n])) n++;
      if (n > 1)
        out.push({
          node: (
            <p key={`parallel:${i}`} className="text-faint text-2xs font-medium" data-testid="parallel-caption">
              {n} agents in parallel
            </p>
          ),
        });
    }
    out.push(r);
  });
  return out;
}

/** Where a list's last step (thinking, a tool call, a sub-agent) is; -1 with none. */
function lastStep(rows: readonly ReplyRow[]): number {
  let last = -1;
  rows.forEach((r, i) => {
    if (r.tool || r.thought) last = i;
  });
  return last;
}

/**
 * A reply's rows. A turn's fold everything from its start to its last step
 * (thinking, a tool call, a sub-agent), the messages between them included,
 * under one line kept under `scope`; what follows is the answer. A
 * sub-agent's (`nested`) list under a guide line; once it is over, what
 * follows its last step is its answer, in its own box.
 */
function turnRows(
  all: readonly (ReplyRow | null)[],
  {
    nested,
    running,
    scope,
    className,
    after = null,
  }: {
    nested?: boolean;
    /** The turn (or the sub-agent) is still running: its fold stays open, and it has no answer yet. */
    running: boolean;
    scope?: string;
    className?: string;
    /** What comes right before the first row (the user's message), for its space. */
    after?: RowKind | null;
  },
): React.ReactNode {
  const rows = all.filter((r): r is ReplyRow => r !== null);
  const last = lastStep(rows);
  if (nested) {
    const split = running ? rows.length : last + 1;
    const steps = rows.slice(0, split);
    const answer = rows.slice(split);
    return (
      <>
        {steps.length > 0 && (
          <div className="border-border flex min-w-0 flex-col border-l pl-3" data-testid="subagent-rows">
            {listed(withParallel(steps), foldGap, null)}
          </div>
        )}
        {answer.length > 0 && <SubagentAnswer>{listed(answer, foldGap, null)}</SubagentAnswer>}
      </>
    );
  }
  if (last < 0) return listed(rows, rowGap, after);
  const folded = rows.slice(0, last + 1);
  const answer = rows.slice(last + 1);
  return (
    <>
      <TurnFold
        key="fold"
        counts={foldCounts(folded)}
        // A sub-agent still at work (in the background, after its turn) keeps its turn open.
        running={running || folded.some((r) => r.tool?.subagent && r.tool.running)}
        stateKey={scope}
        className={cn(className, rowGap(after, "tool"))}
      >
        {listed(withParallel(folded), foldGap, null)}
      </TurnFold>
      {listed(answer, rowGap, "tool")}
    </>
  );
}

/** A line of markdown as words: no fence, heading, list marker, checkbox, emphasis or code ticks. */
function plainLine(line: string): string {
  return line
    .replace(/^\s*(?:#+\s+|>\s*|[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?/, "")
    .replace(/\*\*|__|`/g, "")
    .trim();
}

/** What a running sub-agent is doing now: its latest step in words, or the last line it wrote. */
function nowText(last: { tool: ToolSummary } | { text: string } | { thought: true } | null): string | null {
  if (!last) return null;
  if ("thought" in last) return "Thinking";
  if ("text" in last) {
    // The last line that is words, outside any code block.
    let code = false;
    let said: string | null = null;
    for (const line of last.text.split("\n")) {
      if (/^\s*(```|~~~)/.test(line)) code = !code;
      else if (!code && plainLine(line)) said = plainLine(line);
    }
    return said;
  }
  const w = wordsFor(last.tool);
  return [w.verb, w.target || w.chip].filter(Boolean).join(" ");
}

const runningStatus = (s: ToolCallStatus | null | undefined) => s === "in_progress" || s === "pending";

/** What a sub-agent (its history blocks) is doing now: a call still running, else its last block that says. */
function historyNow(blocks: readonly HistoryBlock[]) {
  const running = [...blocks].reverse().find((b) => b.type === "tool_call" && runningStatus(b.status));
  if (running?.type === "tool_call") return { tool: historyTool(running.title, running.input_preview) };
  for (const b of [...blocks].reverse()) {
    if (b.type === "tool_call") return { tool: historyTool(b.title, b.input_preview) };
    if (b.type === "thought") return { thought: true as const };
    if (b.type === "text" && b.text.trim()) return { text: b.text };
  }
  return null;
}

/** What a sub-agent (its live blocks) is doing now: a call still running, else its last block that says. */
function liveNow(turn: LiveTurn, blocks: readonly LiveBlock[]) {
  const tool = (id: string) => {
    const tc = turn.toolCalls[id];
    return { tool: liveTool(tc?.title ?? null, tc?.kind, tc?.input) };
  };
  const running = [...blocks]
    .reverse()
    .find((b) => b.type === "tool_call" && runningStatus(turn.toolCalls[b.tool_call_id]?.status));
  if (running?.type === "tool_call") return tool(running.tool_call_id);
  for (const b of [...blocks].reverse()) {
    if (b.type === "tool_call") return tool(b.tool_call_id);
    if (b.type === "thought") return { thought: true as const };
    if (b.type === "text" && b.text.trim()) return { text: b.text };
  }
  return null;
}

/** What a delegation's row shows: its card, its answer, and a note while all it has is its start. */
interface Delegated {
  card: SubagentCard<never>;
  answer: string | null;
  note: string | null;
}

const REPORTED: Record<DelegationReport["status"], SubagentCard<never>["status"]> = {
  running: "in_progress",
  completed: "completed",
  failed: "failed",
  canceled: "interrupted",
  unknown: null,
};

/**
 * A delegation's row, from its call and reply and any status check in the
 * same reply that reported on its task. A reply that only says it started
 * (the delegated agent runs in the background) is no answer, and the row
 * says so rather than "done": the Host does not list delegations as
 * background work, so whether it still runs is not known.
 */
function delegated(
  parent_id: string,
  task: string,
  status: ToolCallStatus | null,
  output: string | null | undefined,
  reports: ReadonlyMap<string, DelegationReport>,
  ended: boolean,
): Delegated {
  const started = delegationStarted(output);
  const report = started ? reports.get(started) : undefined;
  let shown: SubagentCard<never>["status"] = status;
  if (report) shown = REPORTED[report.status];
  else if (started) shown = null;
  // Left running when its turn ended: it stopped unfinished.
  else if (ended && (status === "in_progress" || status === "pending" || status === null)) shown = "interrupted";
  const answer = report
    ? report.status === "completed"
      ? report.text
      : null
    : !started && status === "completed" && output?.trim()
      ? output
      : null;
  return {
    card: {
      parent_id,
      description: task.trim().split("\n")[0] || null,
      model: null,
      prompt: task || null,
      status: shown,
      duration_ms: null,
      started_at: null,
      tokens: null,
      tool_count: 0,
      blocks: [],
    },
    answer,
    note: started && !report ? "running in background" : null,
  };
}

const userText = (blocks: { type: string; text?: string }[]) =>
  blocks
    .map((b) => (b.type === "text" ? (b.text ?? "") : ""))
    .join("")
    .trim();

/** What the user sent: the files it carried, then its text. */
function UserMessage({
  text,
  blocks,
  className,
}: {
  text: string;
  blocks: readonly { type: string }[];
  className?: string;
}) {
  if (!text) return <SentAttachments blocks={blocks} className={className} />;
  if (!blocks.some((b) => b.type === "attachment")) return <UserBubble className={className}>{text}</UserBubble>;
  return (
    <div className={cn("flex flex-col gap-2.5", className)}>
      <SentAttachments blocks={blocks} />
      <UserBubble>{text}</UserBubble>
    </div>
  );
}

export const HistoryTurnView = memo(function HistoryTurnView({
  turn,
  onRevert,
  revertDisabled,
  background,
  ended = true,
  running,
  live,
  carry,
  carried,
  userCard,
}: {
  turn: HistoryTurn;
  /** Offered on a message the Host can put the session back to. */
  onRevert?(): void;
  revertDisabled?: boolean;
  /** The session's background work: a sub-agent still at it reads running. */
  background?: SessionBackground | null;
  /** False while the turn may still be running: an unfinished sub-agent is not yet interrupted. */
  ended?: boolean;
  /** The agent is still at it: its fold stays open. Unended turns are, unless this says otherwise. */
  running?: boolean;
  /** The live turn, when a sub-agent this turn launched is still adding to it. */
  live?: LiveTurn;
  /** The live turn that carries on this turn's run, running or just finished. */
  carry?: LiveTurn;
  /** How many of `carry`'s first blocks show here, folding with this turn's last run. */
  carried?: number;
  /** Shown in place of a user message: a continued plan's first message is a card. */
  userCard?: React.ReactNode;
}) {
  if (turn.role === "user") {
    const message = userCard ?? <UserMessage text={userText(turn.blocks)} blocks={turn.blocks} />;
    if (!turn.revertible || !onRevert) return message;
    return (
      <div className="group/reset flex flex-col gap-2.5">
        {message}
        <button
          type="button"
          className="text-muted-foreground enabled:hover:text-foreground enabled:hover:bg-accent ease-std -mt-1 flex items-center gap-1 self-end rounded-md px-1.5 py-0.5 text-xs opacity-0 transition-[opacity,color,background-color] duration-120 group-focus-within/reset:opacity-100 group-hover/reset:opacity-100 focus-visible:opacity-100 disabled:opacity-0 disabled:group-hover/reset:opacity-50"
          aria-label="Reset to here"
          title="Reset the session to before this message"
          disabled={revertDisabled}
          onClick={onRevert}
        >
          <RotateCcw className="size-3" />
          Reset to here
        </button>
      </div>
    );
  }
  return (
    <div className="text-body flex flex-col">
      <HistoryBlocks
        blocks={turn.blocks}
        background={background ?? null}
        scope={turn.turn_id}
        ended={ended}
        running={running ?? !ended}
        live={live}
        carry={carry}
        carried={carried}
      />
    </div>
  );
});

/**
 * Whether a result shows on its own row: one with a call is shown with it,
 * and one without shows only its images or error.
 */
function shownResult(b: Extract<HistoryBlock, { type: "tool_result" }>, called: ReadonlySet<string>): boolean {
  if (b.tool_call_id && called.has(b.tool_call_id)) return false;
  return !!b.images?.length || !!(b.is_error && b.output_preview);
}

/**
 * A reply's blocks as the transcript shows them, or a sub-agent's: its
 * launches (the tool calls that started a sub-agent) as sub-agent cards. A
 * card ends with what its sub-agent did since the transcript was loaded.
 * The first `carried` blocks of `carry`, the live reply, follow, folding
 * with its last run.
 */
function HistoryBlocks({
  blocks,
  background,
  scope,
  ended,
  live,
  carry,
  carried = 0,
  running = !ended,
  nested,
}: {
  blocks: readonly HistoryBlock[];
  background: SessionBackground | null;
  /** The turn's id, or the card's place under it: what open state is kept under. */
  scope: string;
  ended: boolean;
  live: LiveTurn | undefined;
  carry?: LiveTurn;
  carried?: number;
  /** The agent is still at the turn: its fold stays open. */
  running?: boolean;
  /** A sub-agent's: its rows list as they are, with no fold of their own. */
  nested?: boolean;
}) {
  // A result is shown with its call; one without a call stands alone.
  const results = new Map<string, Extract<HistoryBlock, { type: "tool_result" }>>();
  for (const b of blocks) if (b.type === "tool_result" && b.tool_call_id) results.set(b.tool_call_id, b);
  const called = new Set(blocks.flatMap((b) => (b.type === "tool_call" && b.tool_call_id ? [b.tool_call_id] : [])));
  const cards = new Map(historySubagentCards(blocks, background, ended).map((c) => [c.parent_id, c]));
  // What status checks in this reply said of the tasks it delegated.
  const reports = delegationReports(
    blocks.flatMap((b) =>
      b.type === "tool_call" && b.tool_call_id && isDelegationStatus(b.title)
        ? [results.get(b.tool_call_id)?.output_preview]
        : [],
    ),
  );
  // Calls and cards keep their open state by order within the turn, never by
  // id, so one opened live stays open once the history has it.
  let tools = 0;
  let launches = 0;
  let thoughts = 0;
  const rows = blocks.map((b, i): ReplyRow | null => {
    switch (b.type) {
      case "text":
        // A blank one would split a run of tool calls for nothing.
        return b.text.trim() ? { node: <Markdown key={i} text={b.text} />, message: true } : null;
      case "thought":
        return {
          node: <Thought key={i} text={b.text} stateKey={`${scope}/thought:${thoughts++}`} />,
          thought: true,
        };
      case "tool_call": {
        const card = b.tool_call_id ? cards.get(b.tool_call_id) : undefined;
        if (card) {
          // Its result's text repeats the sub-agent's last reply (its answer, from what it did); its images do not.
          const images = results.get(card.parent_id)?.images;
          const key = `agent:${launches++}`;
          const stateKey = `${scope}/${key}`;
          const running = card.status === "in_progress" || card.status === "pending";
          const late = live ? lateSubagentBlocks(card, live) : [];
          const now = running ? nowText(live && late.length ? liveNow(live, late) : historyNow(card.blocks)) : null;
          return cardRow(
            <SubagentRow
              key={key}
              card={card}
              title={b.title}
              images={images}
              stateKey={stateKey}
              now={now}
              deps={[background, ended, live]}
            >
              {() => (
                <>
                  <HistoryBlocks
                    blocks={card.blocks}
                    background={background}
                    scope={stateKey}
                    ended={ended && card.status !== "in_progress"}
                    running={running}
                    live={live}
                    nested
                  />
                  {live && late.length > 0 && (
                    <LiveBlocks turn={live} blocks={late} background={background} running={running} />
                  )}
                </>
              )}
            </SubagentRow>,
            card,
          );
        }
        const r = b.tool_call_id ? results.get(b.tool_call_id) : undefined;
        // Agents' transcripts often omit the status; a result means it ran.
        const status = r?.is_error ? "failed" : (b.status ?? (r ? "completed" : null));
        const delegation = delegationOf(b.title, b.input_preview);
        if (delegation) {
          const id = b.tool_call_id ?? `delegation:${i}`;
          const d = delegated(id, delegation.task, status, r?.output_preview, reports, ended);
          return cardRow(
            <SubagentRow
              key={i}
              card={d.card}
              delegate={delegation.agent}
              answer={d.answer}
              note={d.note}
              stateKey={`${scope}/tool:${tools++}`}
            />,
            d.card,
          );
        }
        const tool = historyTool(b.title, b.input_preview);
        return toolRow(
          <ToolCallView
            key={i}
            tool={tool}
            status={status}
            output={r?.output_preview}
            isError={r?.is_error}
            images={r?.images}
            stateKey={`${scope}/tool:${tools++}`}
          />,
          tool,
          status,
          r?.images?.length,
        );
      }
      case "tool_result":
        if (!shownResult(b, called)) return null;
        return {
          node: (
            <div key={i} className="flex flex-col gap-2.5">
              {b.is_error && b.output_preview && <Output text={b.output_preview} error />}
              {!!b.images?.length && (
                <div className="flex flex-wrap gap-1.5">
                  {b.images.map((img, j) => (
                    <AgentImageChip key={j} path={img.path} name={img.name} />
                  ))}
                </div>
              )}
            </div>
          ),
        };
      case "agent_image":
        return { node: <AgentImageChip key={i} path={b.path} name={b.name} /> };
      case "image":
        return null; // older Hosts' inline bytes; agent images now arrive as files
      default:
        return null;
    }
  });
  if (carry && carried > 0) {
    const more = carry.message?.content.slice(0, carried) ?? [];
    const keys = { scope, tools, launches, thoughts };
    const cardView = liveCardView(carry, background, ENTER, keys);
    const moreRows = liveRows(carry, more, liveSubagentCards(carry, more, background), cardView, ENTER, keys);
    // Keyed apart from the history's own rows.
    for (const [i, r] of moreRows.entries())
      rows.push(r && { ...r, node: isValidElement(r.node) ? cloneElement(r.node, { key: `live:${i}` }) : r.node });
  }
  return <>{turnRows(rows, { nested, running, scope })}</>;
}

/**
 * The turn in progress (or one just finished). With `animate`, what arrives
 * eases in; a finished turn shows without it, so it does not arrive twice.
 */
export function LiveTurnView({
  turn,
  streaming,
  reconnecting,
  animate,
  background,
  earlier,
  from,
  keys,
  userCard,
  plan,
  className,
}: {
  turn: LiveTurn;
  streaming?: boolean;
  /** The agent lost its server and is reconnecting: the working row says so. */
  reconnecting?: boolean;
  animate?: boolean;
  /** The session's background work: a sub-agent still at it reads running. */
  background?: SessionBackground | null;
  /** Launches in the history: their sub-agents' live work shows under their cards there. */
  earlier?: ReadonlySet<string>;
  /** How many of its first blocks show in the history, folded with the run the turn there ends with. */
  from?: number;
  /** Where it keeps what is open, as the history will key it. */
  keys?: LiveKeys;
  /** Shown in place of its message: a continued plan's first message is a card. */
  userCard?: React.ReactNode;
  /** The plan the turn made, after what it has done so far ("Made a plan · 6 tasks"), carrying its own space. */
  plan?: React.ReactNode;
  /** The space before the turn. */
  className?: string;
}) {
  const text = turn.userMessage ? userText(turn.userMessage.blocks) : "";
  const enter = animate ? ENTER : undefined;
  if (!turn.userMessage && !turn.message && !streaming) return null;
  return (
    <div className={cn("text-body flex flex-col", className)} data-testid="live-turn">
      {turn.userMessage && (userCard ?? <UserMessage text={text} blocks={turn.userMessage.blocks} className={enter} />)}
      <LiveBlocks
        turn={turn}
        background={background ?? null}
        enter={enter}
        earlier={earlier}
        from={from}
        keys={keys}
        after={turn.userMessage ? "user" : null}
        running={!!streaming}
      />
      {plan}
      {streaming && <Working className={cn(enter, "mt-4 first:mt-0")} turnId={turn.userMessage?.message_id} reconnecting={reconnecting} />}
    </div>
  );
}

/**
 * The live reply's blocks, or (given `blocks`) a sub-agent's: its launches
 * as sub-agent cards. The reply's also ends with any sub-agent whose launch
 * it does not hold, so nothing a sub-agent did is hidden, unless its launch
 * is in `earlier`; that card folds with a run it follows, as on the phone.
 * Its first `from` blocks show in the history instead.
 */
function LiveBlocks({
  turn,
  blocks,
  background,
  enter,
  earlier,
  from = 0,
  keys,
  after,
  running = false,
}: {
  turn: LiveTurn;
  blocks?: readonly LiveBlock[];
  background: SessionBackground | null;
  enter?: string;
  earlier?: ReadonlySet<string>;
  from?: number;
  keys?: LiveKeys;
  /** What comes right before its first row, for the space there. */
  after?: RowKind | null;
  /** The turn is still running: its fold stays open. */
  running?: boolean;
}) {
  const scope = blocks ?? turn.message?.content ?? [];
  const all = liveSubagentCards(turn, blocks, background, earlier);
  const inScope = new Set(scope.flatMap((b) => (b.type === "tool_call" ? [b.tool_call_id] : [])));
  const orphans = all.filter((c) => !inScope.has(c.parent_id));
  const cardView = liveCardView(turn, background, enter, keys);
  const rows = liveRows(turn, scope, all, cardView, enter, keys).map((r, i) => (i < from ? null : r));
  rows.push(...orphans.map((c) => cardRow(cardView(c), c)));
  return <>{turnRows(rows, { nested: blocks !== undefined, running, scope: keys?.scope, className: enter, after })}</>;
}

/**
 * Where a live reply keeps what is open, as the history keys its turn: the
 * turn's id, and how many calls and sub-agents come before the reply's in it.
 */
export type LiveKeys = { scope: string; tools: number; launches: number; thoughts: number };

/** Draws a live turn's sub-agent cards; they keep their open state by launch order within the turn, never by id. */
function liveCardView(turn: LiveTurn, background: SessionBackground | null, enter?: string, keys?: LiveKeys) {
  let launches = keys?.launches ?? 0;
  return (card: SubagentCard<LiveBlock>) => {
    const key = `agent:${launches++}`;
    const stateKey = keys && `${keys.scope}/${key}`;
    const running = card.status === "in_progress" || card.status === "pending";
    return (
      <SubagentRow
        key={key}
        className={enter}
        card={card}
        title={turn.toolCalls[card.parent_id]?.title}
        images={turn.toolCalls[card.parent_id]?.images}
        stateKey={stateKey}
        now={running ? nowText(liveNow(turn, card.blocks)) : null}
        deps={[turn.toolCalls, turn.subagents, background]}
      >
        {() => (
          <LiveBlocks
            turn={turn}
            blocks={card.blocks}
            background={background}
            keys={stateKey ? { scope: stateKey, tools: 0, launches: 0, thoughts: 0 } : undefined}
            running={running}
          />
        )}
      </SubagentRow>
    );
  };
}

/** The rows of a live turn's `scope`, its launches drawn by `cardView`; its calls keep what is open under `keys`. */
function liveRows(
  turn: LiveTurn,
  scope: readonly LiveBlock[],
  all: readonly SubagentCard<LiveBlock>[],
  cardView: (card: SubagentCard<LiveBlock>) => React.ReactNode,
  enter?: string,
  keys?: LiveKeys,
): (ReplyRow | null)[] {
  const cards = new Map(all.map((c) => [c.parent_id, c]));
  let tools = keys?.tools ?? 0;
  let thoughts = keys?.thoughts ?? 0;
  const reports = delegationReports(
    scope.flatMap((b) => {
      const tc = b.type === "tool_call" ? turn.toolCalls[b.tool_call_id] : undefined;
      return tc && isDelegationStatus(tc.title) && typeof tc.content === "string" ? [tc.content] : [];
    }),
  );
  return scope.map((b, i): ReplyRow | null => {
    if (b.type === "text")
      return b.text.trim() ? { node: <Markdown key={i} className={enter} text={b.text} />, message: true } : null;
    if (b.type === "thought")
      return {
        node: <Thought key={i} className={enter} text={b.text} stateKey={keys && `${keys.scope}/thought:${thoughts++}`} />,
        thought: true,
      };
    if (b.type === "agent_image") return { node: <AgentImageChip key={i} path={b.path} name={b.name} /> };
    const card = cards.get(b.tool_call_id);
    if (card) return cardRow(cardView(card), card);
    const tc: ToolCall | undefined = turn.toolCalls[b.tool_call_id];
    const status = tc?.status ?? null;
    const n = tools++;
    const delegation = delegationOf(tc?.title, tc?.input);
    if (delegation) {
      const output = typeof tc?.content === "string" ? tc.content : null;
      const d = delegated(b.tool_call_id, delegation.task, status, output, reports, false);
      return cardRow(
        <SubagentRow
          key={i}
          className={enter}
          card={d.card}
          delegate={delegation.agent}
          answer={d.answer}
          note={d.note}
          stateKey={keys && `${keys.scope}/tool:${n}`}
        />,
        d.card,
      );
    }
    const tool = liveTool(tc?.title ?? null, tc?.kind, tc?.input);
    return toolRow(
      <ToolCallView
        key={i}
        className={enter}
        tool={tool}
        status={status}
        output={typeof tc?.content === "string" ? tc.content : null}
        images={tc?.images}
        stateKey={keys && `${keys.scope}/tool:${n}`}
      />,
      tool,
      status,
      tc?.images?.length,
    );
  });
}

/**
 * How many of the live reply's first blocks carry on `turn`, the history's
 * turn the agent is still running (or just ended, until the history has the
 * rest): through its last thought or tool call, so the turn's work folds
 * under its one line there. What follows (the answer as it streams) shows in
 * the live turn, and the history row does not redraw for it. None after a
 * user's message.
 */
export function carriedBlocks(turn: HistoryTurn, live: LiveTurn): number {
  if (turn.role === "user") return 0;
  let n = 0;
  for (const [i, b] of (live.message?.content ?? []).entries())
    if (b.type === "tool_call" || b.type === "thought") n = i + 1;
  return n;
}

/** Where the live reply that carries on `turn` keeps what is open: after the turn's own calls and sub-agents. */
export function continuedKeys(turn: HistoryTurn): LiveKeys | undefined {
  if (turn.role === "user") return undefined;
  const launches = turn.blocks.filter(isLaunch).length;
  const calls = turn.blocks.filter((b) => b.type === "tool_call").length;
  const thoughts = turn.blocks.filter((b) => b.type === "thought").length;
  return { scope: turn.turn_id, tools: calls - launches, launches, thoughts };
}

/** Where a new turn's live reply keeps what is open until the history has the turn: under the message it answers. */
export function sentKeys(turn: LiveTurn): LiveKeys | undefined {
  return turn.userMessage
    ? { scope: `live:${turn.userMessage.message_id}`, tools: 0, launches: 0, thoughts: 0 }
    : undefined;
}

/** When each live turn was first seen, so its timer survives a remount (switching sessions). */
const turnStarts = new Map<string, number>();

/** When the live turn for `id` began, as its working line counts. */
function turnStart(id: string | undefined): number {
  return id ? firstSeen(turnStarts, id) : Date.now();
}

/** While the agent works, the chat's last line: the working mark and "Working · 3m 40s". */
function Working({ className, turnId, reconnecting }: { className?: string; turnId?: string; reconnecting?: boolean }) {
  const [since] = useState(() => turnStart(turnId));
  const [now, setNow] = useState(since);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className={cn("text-muted-foreground flex items-center gap-2 text-xs", className)} data-testid="working">
      <WorkingMark />
      <span>
        {reconnecting ? "Reconnecting… · " : "Working · "}
        <span className="font-mono tabular-nums">{turnDuration(Math.max(0, now - since))}</span>
      </span>
    </span>
  );
}

/**
 * The agent has nothing left to do but wait for its background work: how
 * many tasks and since when, counting each second. Nothing otherwise.
 */
export function BackgroundWaiting({
  background,
  className,
}: {
  background: SessionBackground | null | undefined;
  className?: string;
}) {
  const parsed =
    background && background.outstanding > 0 && background.waiting_since
      ? Date.parse(background.waiting_since)
      : NaN;
  // A time it cannot read counts as not waiting, as on Mobile.
  const since = Number.isNaN(parsed) ? null : parsed;
  const [now, setNow] = useState(() => Date.now());
  const shown = since !== null;
  useEffect(() => {
    if (!shown) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [shown]);
  if (!background || since === null) return null;
  return (
    <p
      className={cn("text-muted-foreground flex items-center gap-2 text-xs", className)}
      role="status"
      data-testid="background-waiting"
    >
      <WorkingMark />
      {waitingText(background.outstanding)}
      {/* Hidden from screen readers: a live region must not announce every second. */}
      <span className="font-mono tabular-nums" aria-hidden="true" data-testid="background-waiting-time">
        {turnDuration(now - since)}
      </span>
    </p>
  );
}

/** Files a turn's row shows at first, and how many more each click reveals. */
const FOOTER_FILES = 2;

/** A turn's fork actions, as the Host offers them. */
export interface TurnFork {
  turnId: string;
  targets: readonly ForkTarget[];
  /** Whether a later turn follows this one. */
  older: boolean;
  disabledReason: string | null;
  /** Why the Host refused this turn's last fork. */
  error: string | null;
  onFork(turnId: string, target: ForkTarget): void;
}

/** Under a finished turn: how long it ran, when it ended, the files it changed, and how to fork it. */
export const TurnFooter = memo(function TurnFooter({
  group,
  stateKey,
  fork,
}: {
  group: TurnGroup;
  /** Where how many files it shows is kept. */
  stateKey?: string;
  fork?: TurnFork;
}) {
  const [shown, setShown] = useKeptState(stateKey, FOOTER_FILES);
  const time = [
    group.durationMs !== null ? turnDuration(group.durationMs) : "",
    group.completedAt ? clockTime(group.completedAt) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const files = group.files;
  const rest = files.slice(shown);
  if (!time && files.length === 0 && !fork) return null;
  const more =
    "bg-muted hover:bg-accent hover:text-foreground flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors";
  return (
    <div
      className="text-muted-foreground mt-3 flex flex-wrap items-center gap-1.5 font-mono text-xs"
      data-testid="turn-footer"
    >
      {time && (
        <span className="mr-1" data-testid="turn-time">
          {time}
        </span>
      )}
      {fork && <ForkMenu fork={fork} />}
      {files.slice(0, shown).map((f) => (
        <FileChip key={f.path} file={f} />
      ))}
      {rest.length > 0 ? (
        <button
          type="button"
          className={more}
          onClick={() => setShown((n) => n + FOOTER_FILES)}
          title={rest.map((f) => f.path).join("\n")}
        >
          +{rest.length} more
          <Counts diffs={rest} testId="file-counts" />
        </button>
      ) : (
        files.length > FOOTER_FILES && (
          <button type="button" className={more} onClick={() => setShown(() => FOOTER_FILES)}>
            Show less
          </button>
        )
      )}
      {fork?.error && (
        <p className="text-destructive basis-full" role="alert">
          {fork.error}
        </p>
      )}
    </div>
  );
});

/** A turn's fork icon. A click shows the options the Host offers, until a second click, Escape, a click elsewhere or a pick. */
function ForkMenu({ fork }: { fork: TurnFork }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const presence = usePresence(open);
  /** Opens below the icon: above it, the transcript's scrolled edge would cut it off. */
  const [below, setBelow] = useState(false);

  useLayoutEffect(() => {
    if (!open) return;
    const box = menu.current;
    const icon = root.current;
    if (!box || !icon) return;
    let edge = 0;
    for (let el = icon.parentElement; el; el = el.parentElement) {
      const y = getComputedStyle(el).overflowY;
      if (y === "auto" || y === "scroll" || y === "hidden") {
        edge = el.getBoundingClientRect().top;
        break;
      }
    }
    setBelow(icon.getBoundingClientRect().top - box.offsetHeight - 4 < edge);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // On the document, ahead of everything else: the focus may be anywhere.
  useEffect(() => {
    if (!open) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label="Fork"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="hover:text-foreground hover:bg-muted focus-visible:ring-ring/50 flex size-6 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2"
      >
        <GitFork className="size-3.5" />
      </button>
      {presence.mounted && (
        <div
          ref={menu}
          className={cn(
            "bg-card text-card-foreground presence-pop shadow-pop absolute left-0 z-20 flex w-max flex-col rounded-lg border p-1 font-sans",
            below ? "top-full mt-1 origin-top-left" : "bottom-full mb-1 origin-bottom-left",
          )}
          data-state={presence.state}
          aria-hidden={!open || undefined}
          inert={!open}
        >
          {fork.targets.map((target) => (
            <button
              key={target}
              type="button"
              className="hover:bg-muted rounded-sm px-2 py-1 text-left text-xs disabled:opacity-60 disabled:hover:bg-transparent"
              disabled={fork.disabledReason !== null}
              title={fork.disabledReason ?? (fork.older && target === "current" ? FORK_OLDER_TURN_NOTE : undefined)}
              onClick={() => {
                setOpen(false);
                fork.onFork(fork.turnId, target);
              }}
            >
              {FORK_LABELS[target]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A file a turn changed; opens it whole when it is inside the workspace. */
function FileChip({ file }: { file: ChangedFile }) {
  const links = useContext(FileLinksContext);
  const path = links && workspaceFile(file.path, links.workspace);
  const chip = "bg-muted flex max-w-56 min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5";
  const content = (
    <>
      <FileText className="size-3 shrink-0" />
      <span className="text-foreground/90 min-w-0 truncate">{basename(file.path)}</span>
      <Counts diffs={[file]} testId="file-counts" />
    </>
  );
  return path ? (
    <button
      type="button"
      className={cn(chip, "hover:bg-accent hover:text-foreground transition-colors")}
      title={file.path}
      onClick={() => (opensInPreview(path) ? links.open(path) : links.openDiff(path))}
      data-testid="turn-file"
    >
      {content}
    </button>
  ) : (
    <span className={chip} title={file.path} data-testid="turn-file">
      {content}
    </span>
  );
}

const STOP_REASONS: Record<string, string> = {
  cancelled: "Stopped — the turn was cancelled.",
  max_tokens: "Stopped — the reply reached the agent's length limit.",
  max_turn_requests: "Stopped — the agent reached its limit of steps for one turn.",
  refusal: "The agent declined to continue.",
};

/** Why the last turn ended, when it did not simply finish. */
export function stopReasonText(reason: string | null): string | null {
  if (reason === null || reason === "end_turn") return null;
  return STOP_REASONS[reason] ?? `Stopped (${reason.replace(/_/g, " ")}).`;
}
