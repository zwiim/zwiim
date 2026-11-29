import { cloneElement, isValidElement, memo, useContext, useEffect, useId, useRef, useState } from "react";
import {
  Bot,
  ChevronRight,
  FileText,
  GitFork,
  Layers,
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
  launchFirstSeen,
  liveSubagentCards,
  modelShortName,
  runText,
  subagentDescription,
  tokensText,
  turnDuration,
  workspaceFile,
  type AgentImage,
  type ChangedFile,
  type ForkTarget,
  type HistoryBlock,
  type HistoryTurn,
  type LiveBlock,
  type LiveTurn,
  type SessionBackground,
  type SubagentCard,
  type ToolCall,
  type TurnGroup,
  waitingText,
} from "@zwiim/sdk";
import { opensInPreview } from "@zwiim/preview";
import { AgentImageChip } from "@/attachments/AgentImageChip";
import { WorkingMark } from "@/components/WorkingMark";
import { SentAttachments } from "@/attachments/AttachmentChip";
import { FileLinksContext, Markdown } from "@/components/Markdown";
import { basename } from "@/lib/diff";
import { clipToolText, historyTool, liveTool } from "@/lib/tools";
import { usePresence } from "@/lib/presence";
import { Counts } from "./activity/ActivityRow";
import { useKeptState } from "./activity/kept";
import { Output, statusLabel, Thought, ToolCallView } from "./activity/ToolRow";
import { expandToolCalls } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";

/** How an item that just arrived comes in (DESIGN.md, Motion: medium, ease-out). */
const ENTER = "animate-rise motion-reduce:animate-none";

export function UserBubble({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "bg-card text-body max-w-[85%] self-end rounded-2xl rounded-br-sm px-3.5 py-2.5 whitespace-pre-wrap",
        className,
      )}
    >
      {children}
    </div>
  );
}

export { KeptStateContext, moveKept, type KeptState } from "./activity/kept";

/** A row that opens to show more, easing its height open and shut. */
function Disclosure({
  summary,
  children,
  label,
  stateKey,
  initiallyOpen = false,
}: {
  /** The row; given whether it is open when it shows something else then. */
  summary: React.ReactNode | ((open: boolean) => React.ReactNode);
  children?: React.ReactNode;
  label?: string;
  /** Where its open state is kept, for a history row. */
  stateKey?: string;
  /** Open until it is toggled. */
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useKeptState(stateKey, initiallyOpen);
  const id = useId();
  const expandable = Boolean(children);
  const content = typeof summary === "function" ? summary(open) : summary;
  const rowClass = "-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left";
  // Nothing to open: a plain row, so what is inside it can be its own control.
  if (!expandable) return <div className={rowClass}>{content}</div>;
  return (
    <>
      <button
        type="button"
        className={cn("group/row hover:bg-muted cursor-pointer transition-colors", rowClass)}
        aria-expanded={open}
        aria-controls={id}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
      >
        {content}
        <ChevronRight
          className={cn(
            "text-muted-foreground ml-auto size-3 shrink-0 opacity-0 transition-[rotate,opacity] duration-180 ease-in-out group-hover/row:opacity-100",
            open && "rotate-90 opacity-100",
          )}
        />
      </button>
      <div
        id={id}
        className={cn(
          // What opens is bigger than a row: the medium duration (DESIGN.md, Motion).
          "grid transition-[grid-template-rows,opacity] duration-280 ease-in-out motion-reduce:transition-none",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
        inert={!open}
      >
        <div className="min-h-0 overflow-hidden">{children}</div>
      </div>
    </>
  );
}

/** One row of a reply; a tool call's or sub-agent's says what its run's summary counts. */
interface ReplyRow {
  node: React.ReactNode;
  tool?: { failed: boolean; running: boolean; subagent?: boolean };
  /** Thinking: it sits close to the tool rows around it, as they do to each other. */
  thought?: boolean;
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

const rowKind = (r: ReplyRow): RowKind => (r.tool ? "tool" : r.thought ? "thought" : "prose");

/** `node` with `gap` added to its classes (a row's nodes all take a className). */
const spaced = (node: React.ReactNode, gap: string): React.ReactNode =>
  gap && isValidElement<{ className?: string }>(node)
    ? cloneElement(node, { className: cn(node.props.className, gap) })
    : node;

/** Consecutive tool calls and sub-agents fold into one row from this many, as on the phone. */
export const FOLD_AT = 3;

/** A sub-agent card's row: it folds into a run as a tool call does. */
const cardRow = (node: React.ReactNode, card: SubagentCard<unknown>): ReplyRow => ({
  node,
  tool: {
    failed: card.status === "failed",
    running: card.status === "in_progress" || card.status === "pending",
    subagent: true,
  },
});

/**
 * A reply's rows, each run of `FOLD_AT` or more tool calls and sub-agents
 * folded into one row unless `expand`. A run's open state is kept under
 * `scope` and its first row's place.
 */
function foldRuns(
  rows: readonly (ReplyRow | null)[],
  expand: boolean,
  scope?: string,
  className?: string,
  /** What comes right before the first row (the user's message), for its space. */
  after: RowKind | null = null,
): React.ReactNode[] {
  const out: { node: (gap: string) => React.ReactNode; kind: RowKind }[] = [];
  let run: { row: ReplyRow; at: number }[] = [];
  const flush = () => {
    if (!expand && run.length >= FOLD_AT) {
      const key = `run:${run[0]!.at}`;
      const rows = run.map((r) => r.row);
      out.push({
        kind: "tool",
        node: (gap) => (
          <ToolRun key={key} rows={rows} stateKey={scope && `${scope}/${key}`} className={cn(className, gap)} />
        ),
      });
    } else out.push(...run.map((r) => ({ kind: rowKind(r.row), node: (gap: string) => spaced(r.row.node, gap) })));
    run = [];
  };
  rows.forEach((row, at) => {
    if (!row) return;
    if (row.tool) run.push({ row, at });
    else {
      flush();
      out.push({ kind: rowKind(row), node: (gap) => spaced(row.node, gap) });
    }
  });
  flush();
  return out.map((r, i) => r.node(rowGap(i === 0 ? after : out[i - 1]!.kind, r.kind)));
}

/** A run of tool calls and sub-agents: how many of each and how many failed, open to list them. */
function ToolRun({ rows, stateKey, className }: { rows: readonly ReplyRow[]; stateKey?: string; className?: string }) {
  const agents = rows.filter((r) => r.tool?.subagent).length;
  const failed = rows.filter((r) => r.tool?.failed).length;
  const running = rows.some((r) => r.tool?.running);
  return (
    <div className={cn("text-ui", className)} data-testid="tool-run">
      <Disclosure
        stateKey={stateKey}
        summary={
          <>
            <Layers className="text-muted-foreground size-3.5 shrink-0" />
            {/* One of them running: the count shimmers, as a running row's verb does. */}
            <span
              className={cn("text-foreground/90 shrink-0", running && "animate-shimmer motion-reduce:animate-none")}
            >
              {runText(rows.length - agents, agents)}
            </span>
            {failed > 0 && (
              <span className="text-destructive flex shrink-0 items-center gap-0.5 text-xs">
                <X className="size-3" /> {failed} failed
              </span>
            )}
          </>
        }
      >
        <div className="border-border mt-1 mb-2 ml-1.5 flex flex-col gap-0.5 border-l-2 pl-3">
          {rows.map((r) => r.node)}
        </div>
      </Disclosure>
    </div>
  );
}

/**
 * One sub-agent, at its launch's place: "Agent • Sonnet 5", what it was sent
 * to do, how long it ran. It opens to the prompt it was given (behind its own
 * toggle) and what it did, drawn as the transcript draws a reply; its own
 * sub-agents nest as cards. What it did mounts only while it is open.
 */
function SubagentCardView({
  card,
  title,
  images,
  className,
  stateKey,
  children,
}: {
  card: SubagentCard<unknown>;
  /** The launch's title, for a sub-agent that says nothing of what it does. */
  title?: string | null;
  /** Images its launch returned; shown after what it did. */
  images?: readonly AgentImage[];
  className?: string;
  /** Where its open state (and its prompt's) is kept, for a history row. */
  stateKey?: string;
  /** What it did; rendered only while open. */
  children: () => React.ReactNode;
}) {
  const [open, setOpen] = useKeptState(stateKey, false);
  const [promptOpen, setPromptOpen] = useKeptState(stateKey && `${stateKey}/prompt`, false);
  const id = useId();
  const model = modelShortName(card.model);
  const description = subagentDescription(card.description, title);
  const running = card.status === "in_progress" || card.status === "pending";
  const failed = card.status === "failed";
  const interrupted = card.status === "interrupted";
  const tools = card.tool_count === 1 ? "1 tool" : `${card.tool_count} tools`;
  const prompt = card.prompt?.trim();
  return (
    <div
      className={cn("text-ui relative", className)}
      data-testid="subagent-card"
      data-status={card.status ?? ""}
    >
      <button
        type="button"
        className="group/row hover:bg-muted -mx-2 flex w-[calc(100%+1rem)] min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left transition-colors"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <Bot className="text-muted-foreground size-3.5 shrink-0" />
        {/* Running: the name shimmers, as a running tool's verb does. */}
        <span
          className={cn("text-foreground/90 shrink-0", running && "animate-shimmer motion-reduce:animate-none")}
          data-testid="subagent-name"
        >
          Agent
          {model && (
            <>
              <span className="text-muted-foreground"> • </span>
              {model}
            </>
          )}
        </span>
        {description && (
          <span
            className="text-muted-foreground min-w-0 truncate font-mono text-xs"
            title={description}
            data-testid="subagent-description"
          >
            {description}
          </span>
        )}
        <span className="text-muted-foreground ml-auto flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
          {card.tool_count > 0 && <span data-testid="subagent-tools">{tools}</span>}
          {card.tokens !== null && <span data-testid="subagent-tokens">{tokensText(card.tokens)}</span>}
          {running ? (
            <>
              <WorkingMark />
              <SubagentClock card={card} />
            </>
          ) : (
            card.duration_ms !== null && <span data-testid="subagent-duration">{turnDuration(card.duration_ms)}</span>
          )}
        </span>
        {failed && (
          <span className="text-destructive flex shrink-0 items-center gap-0.5 text-xs">
            <X className="size-3" /> failed
          </span>
        )}
        {/* Stopped unfinished: said plainly, muted, since nothing went wrong in it. */}
        {interrupted && (
          <span className="text-muted-foreground shrink-0 text-xs" data-testid="subagent-interrupted">
            interrupted
          </span>
        )}
        {card.status && !failed && !interrupted && (
          <span className="sr-only">{statusLabel(card.status)}</span>
        )}
        <ChevronRight
          className={cn(
            "text-muted-foreground size-3 shrink-0 opacity-0 transition-[rotate,opacity] duration-180 ease-in-out group-hover/row:opacity-100",
            open && "rotate-90 opacity-100",
          )}
        />
      </button>
      {open && (
        <div
          id={id}
          className="border-border animate-fade-in mt-1 mb-2 ml-1.5 flex flex-col border-l-2 pl-3 motion-reduce:animate-none"
          data-testid="subagent-body"
        >
          {prompt && (
            <div className="mb-4">
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-1 text-xs transition-colors"
                aria-expanded={promptOpen}
                onClick={() => setPromptOpen((o) => !o)}
              >
                <ChevronRight
                  className={cn("size-3 transition-[rotate] duration-180 ease-in-out", promptOpen && "rotate-90")}
                />
                Prompt
              </button>
              {promptOpen && (
                <p
                  className="text-muted-foreground bg-code mt-1 max-h-72 overflow-auto rounded-lg p-3 font-mono text-xs leading-5 whitespace-pre-wrap"
                  data-testid="subagent-prompt"
                >
                  {clipToolText(prompt)}
                </p>
              )}
            </div>
          )}
          {children()}
          {!!images?.length && (
            <div className="mt-4 flex flex-wrap gap-1.5" data-testid="subagent-images">
              {images.map((img, j) => (
                <AgentImageChip key={j} path={img.path} name={img.name} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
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
}: {
  blocks: readonly HistoryBlock[];
  background: SessionBackground | null;
  /** The turn's id, or the card's place under it: what open state is kept under. */
  scope: string;
  ended: boolean;
  live: LiveTurn | undefined;
  carry?: LiveTurn;
  carried?: number;
}) {
  const expand = usePref(expandToolCalls);
  // A result is shown with its call; one without a call stands alone.
  const results = new Map<string, Extract<HistoryBlock, { type: "tool_result" }>>();
  for (const b of blocks) if (b.type === "tool_result" && b.tool_call_id) results.set(b.tool_call_id, b);
  const called = new Set(blocks.flatMap((b) => (b.type === "tool_call" && b.tool_call_id ? [b.tool_call_id] : [])));
  const cards = new Map(historySubagentCards(blocks, background, ended).map((c) => [c.parent_id, c]));
  // Calls and cards keep their open state by order within the turn, never by
  // id, so one opened live stays open once the history has it.
  let tools = 0;
  let launches = 0;
  const rows = blocks.map((b, i): ReplyRow | null => {
    switch (b.type) {
      case "text":
        // A blank one would split a run of tool calls for nothing.
        return b.text.trim() ? { node: <Markdown key={i} text={b.text} /> } : null;
      case "thought":
        return {
          node: <Thought key={i} text={b.text} stateKey={`${scope}/${i}`} />,
          thought: true,
        };
      case "tool_call": {
        const card = b.tool_call_id ? cards.get(b.tool_call_id) : undefined;
        if (card) {
          // Its result's text repeats the sub-agent's last reply; its images do not.
          const images = results.get(card.parent_id)?.images;
          const key = `agent:${launches++}`;
          const stateKey = `${scope}/${key}`;
          return cardRow(
            <SubagentCardView key={key} card={card} title={b.title} images={images} stateKey={stateKey}>
              {() => {
                const late = live ? lateSubagentBlocks(card, live) : [];
                return (
                  <>
                    <HistoryBlocks
                      blocks={card.blocks}
                      background={background}
                      scope={stateKey}
                      ended={ended && card.status !== "in_progress"}
                      live={live}
                    />
                    {live && late.length > 0 && <LiveBlocks turn={live} blocks={late} background={background} />}
                  </>
                );
              }}
            </SubagentCardView>,
            card,
          );
        }
        const r = b.tool_call_id ? results.get(b.tool_call_id) : undefined;
        // Agents' transcripts often omit the status; a result means it ran.
        const status = r?.is_error ? "failed" : (b.status ?? (r ? "completed" : null));
        return {
          node: (
            <ToolCallView
              key={i}
              tool={historyTool(b.title, b.input_preview)}
              status={status}
              output={r?.output_preview}
              isError={r?.is_error}
              images={r?.images}
              stateKey={`${scope}/tool:${tools++}`}
            />
          ),
          tool: {
            failed: status === "failed",
            running: status === "in_progress" || status === "pending",
          },
        };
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
    const keys = { scope, tools, launches };
    const cardView = liveCardView(carry, background, ENTER, keys);
    const moreRows = liveRows(carry, more, liveSubagentCards(carry, more, background), cardView, ENTER, keys);
    // Keyed apart from the history's own rows.
    for (const [i, r] of moreRows.entries())
      rows.push(r && { ...r, node: isValidElement(r.node) ? cloneElement(r.node, { key: `live:${i}` }) : r.node });
  }
  return <>{foldRuns(rows, expand, scope)}</>;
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
}) {
  const expand = usePref(expandToolCalls);
  const scope = blocks ?? turn.message?.content ?? [];
  const all = liveSubagentCards(turn, blocks, background, earlier);
  const inScope = new Set(scope.flatMap((b) => (b.type === "tool_call" ? [b.tool_call_id] : [])));
  const orphans = all.filter((c) => !inScope.has(c.parent_id));
  const cardView = liveCardView(turn, background, enter, keys);
  const rows = liveRows(turn, scope, all, cardView, enter, keys).map((r, i) => (i < from ? null : r));
  rows.push(...orphans.map((c) => cardRow(cardView(c), c)));
  return <>{foldRuns(rows, expand, undefined, enter, after)}</>;
}

/**
 * Where a live reply keeps what is open, as the history keys its turn: the
 * turn's id, and how many calls and sub-agents come before the reply's in it.
 */
export type LiveKeys = { scope: string; tools: number; launches: number };

/** Draws a live turn's sub-agent cards; they keep their open state by launch order within the turn, never by id. */
function liveCardView(turn: LiveTurn, background: SessionBackground | null, enter?: string, keys?: LiveKeys) {
  let launches = keys?.launches ?? 0;
  return (card: SubagentCard<LiveBlock>) => {
    const key = `agent:${launches++}`;
    const stateKey = keys && `${keys.scope}/${key}`;
    return (
      <SubagentCardView
        key={key}
        className={enter}
        card={card}
        title={turn.toolCalls[card.parent_id]?.title}
        images={turn.toolCalls[card.parent_id]?.images}
        stateKey={stateKey}
      >
        {() => (
          <LiveBlocks
            turn={turn}
            blocks={card.blocks}
            background={background}
            keys={stateKey ? { scope: stateKey, tools: 0, launches: 0 } : undefined}
          />
        )}
      </SubagentCardView>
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
  return scope.map((b, i): ReplyRow | null => {
    if (b.type === "text") return b.text.trim() ? { node: <Markdown key={i} className={enter} text={b.text} /> } : null;
    if (b.type === "thought") return { node: <Thought key={i} className={enter} text={b.text} />, thought: true };
    if (b.type === "agent_image") return { node: <AgentImageChip key={i} path={b.path} name={b.name} /> };
    const card = cards.get(b.tool_call_id);
    if (card) return cardRow(cardView(card), card);
    const tc: ToolCall | undefined = turn.toolCalls[b.tool_call_id];
    const status = tc?.status ?? null;
    const n = tools++;
    return {
      node: (
        <ToolCallView
          key={i}
          className={enter}
          tool={liveTool(tc?.title ?? null, tc?.kind, tc?.input)}
          status={status}
          output={typeof tc?.content === "string" ? tc.content : null}
          images={tc?.images}
          stateKey={keys && `${keys.scope}/tool:${n}`}
        />
      ),
      tool: {
        failed: status === "failed",
        running: status === "in_progress" || status === "pending",
      },
    };
  });
}

/**
 * How many of the live reply's first blocks carry on the run of tool calls
 * and sub-agents `turn` ends with: the history's turn the agent is still
 * running, and those blocks fold with its run there. None when it ends
 * otherwise.
 */
export function carriedBlocks(turn: HistoryTurn, live: LiveTurn): number {
  if (turn.role === "user") return 0;
  const called = new Set(
    turn.blocks.flatMap((b) => (b.type === "tool_call" && b.tool_call_id ? [b.tool_call_id] : [])),
  );
  // Its last block that shows as a row, as HistoryBlocks draws them.
  const last = [...turn.blocks].reverse().find((b) => {
    if (b.type === "text") return !!b.text.trim();
    if (b.type === "tool_result") return shownResult(b, called);
    return b.type === "thought" || b.type === "tool_call" || b.type === "agent_image";
  });
  if (last?.type !== "tool_call") return 0;
  let n = 0;
  for (const [i, b] of (live.message?.content ?? []).entries()) {
    if (b.type === "tool_call") n = i + 1;
    else if (b.type !== "text" || b.text.trim()) break;
  }
  return n;
}

/** Where the live reply that carries on `turn` keeps what is open: after the turn's own calls and sub-agents. */
export function continuedKeys(turn: HistoryTurn): LiveKeys | undefined {
  if (turn.role === "user") return undefined;
  const launches = turn.blocks.filter(isLaunch).length;
  const calls = turn.blocks.filter((b) => b.type === "tool_call").length;
  return { scope: turn.turn_id, tools: calls - launches, launches };
}

/** Where a new turn's live reply keeps what is open until the history has the turn: under the message it answers. */
export function sentKeys(turn: LiveTurn): LiveKeys | undefined {
  return turn.userMessage ? { scope: `live:${turn.userMessage.message_id}`, tools: 0, launches: 0 } : undefined;
}

/** When each live turn was first seen, so its timer survives a remount (switching sessions). */
const turnStarts = new Map<string, number>();

/** When the live turn for `id` began, as its working line counts. */
function turnStart(id: string | undefined): number {
  return id ? firstSeen(turnStarts, id) : Date.now();
}

/**
 * How long a running sub-agent has been at it, counting each second: from
 * when the Host says it started, else from when its launch was first seen.
 */
function SubagentClock({ card }: { card: SubagentCard<unknown> }) {
  const since = card.started_at ?? launchFirstSeen(card.parent_id);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span data-testid="subagent-elapsed">{turnDuration(Math.max(0, now - since))}</span>;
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
  const presence = usePresence(open);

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
          className="bg-card text-card-foreground presence-pop shadow-pop absolute bottom-full left-0 z-20 mb-1 flex w-max origin-bottom-left flex-col rounded-lg border p-1 font-sans"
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
