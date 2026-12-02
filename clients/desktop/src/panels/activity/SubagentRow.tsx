import { memo, useEffect, useState } from "react";
import { Bot } from "lucide-react";
import {
  launchFirstSeen,
  modelShortName,
  subagentDescription,
  tokensText,
  turnDuration,
  type AgentImage,
  type SubagentCard,
} from "@zwiim/sdk";
import { AgentImageChip } from "@/attachments/AgentImageChip";
import { agentBrand, AgentIcon } from "@/components/AgentIcon";
import { WorkingMark } from "@/components/WorkingMark";
import { useHost } from "@/lib/host-context";
import { clipToolText } from "@/lib/tools";
import { cn } from "@/lib/utils";
import { ActivityRow, RowChip } from "./ActivityRow";
import { Collapse } from "./Collapse";
import { useKeptState } from "./kept";
import { Failed, statusLabel } from "./ToolRow";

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

/** The agent a delegation went to, by its name in this Host. */
function DelegateName({ agent }: { agent: string }) {
  const name = useHost((s) => s.agents?.find((a) => a.agent === agent)?.name);
  return <>{name ?? agentBrand(agent, agent || "Agent").short}</>;
}

/** "What it was asked": the prompt, behind its own toggle. */
function Asked({ prompt, stateKey }: { prompt: string; stateKey?: string }) {
  const [open, setOpen] = useKeptState(stateKey && `${stateKey}/prompt`, false);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        className="text-brand self-start text-xs hover:underline"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        What it was asked
      </button>
      <Collapse open={open}>
        <p
          className="text-muted-foreground bg-muted rounded-control mt-1 max-h-72 overflow-auto px-2.5 py-2 text-xs leading-5 whitespace-pre-wrap"
          data-testid="subagent-prompt"
        >
          {clipToolText(prompt)}
        </p>
      </Collapse>
    </div>
  );
}

/** A sub-agent's answer, in its own box under what it did. */
export function SubagentAnswer({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-border rounded-control flex flex-col border px-2.5 py-2" data-testid="subagent-answer">
      <span className="text-faint text-2xs">Its answer</span>
      <div className="text-ui mt-0.5">{children}</div>
    </div>
  );
}

interface SubagentRowProps {
  card: SubagentCard<unknown>;
  /** The launch's title, for a sub-agent that says nothing of what it does. */
  title?: string | null;
  /** Images its launch returned; shown after what it did. */
  images?: readonly AgentImage[];
  className?: string;
  /** Where its open state (and its prompt's) is kept, for a history row. */
  stateKey?: string;
  /** What it is doing now, while it runs. */
  now?: string | null;
  /** A Zwiim delegation: the agent it went to. */
  delegate?: string | null;
  /** Its answer, when what it did does not hold it (a delegation's). */
  answer?: string | null;
  /** Its state in words when no status says it ("running in background"). */
  note?: string | null;
  /** What it did, its answer last; rendered only while open. */
  children?: () => React.ReactNode;
  /** What `children` draws from besides `card` (the live turn's calls, the background work): it redraws when they change. */
  deps?: readonly unknown[];
}

const sameList = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i])));

/** The same sub-agent: its card is rebuilt on every render, so it is compared by what it holds. */
function sameSubagentRow(a: SubagentRowProps, b: SubagentRowProps): boolean {
  for (const k of Object.keys({ ...a, ...b }) as (keyof SubagentRowProps)[])
    if (k !== "card" && k !== "children" && k !== "deps" && k !== "images" && !Object.is(a[k], b[k])) return false;
  if (!sameList(a.deps, b.deps) || !sameList(a.images, b.images)) return false;
  const [x, y] = [a.card, b.card];
  for (const k of Object.keys({ ...x, ...y }) as (keyof SubagentCard<unknown>)[])
    if (k !== "blocks" && !Object.is(x[k], y[k])) return false;
  return sameList(x.blocks, y.blocks);
}

/**
 * One sub-agent, as a row in its turn's list: a robot (or the logo of the
 * agent Zwiim handed the work to), "Agent · Sonnet 5.5", its task in the
 * chip, then tools · tokens · time. Running, its name shimmers, its clock
 * ticks and a "Now:" line says what it is doing, folded or not. It opens to
 * what it was asked (behind its own toggle), what it did (its own rows under
 * a guide line, its sub-agents nesting the same way) and its answer. What it
 * did mounts only while it is open.
 */
export const SubagentRow = memo(function SubagentRow({
  card,
  title,
  images,
  className,
  stateKey,
  now,
  delegate,
  answer,
  note,
  children,
}: SubagentRowProps) {
  const [open, setOpen] = useKeptState(stateKey, false);
  const model = modelShortName(card.model);
  const description = subagentDescription(card.description, title);
  const running = card.status === "in_progress" || card.status === "pending";
  const failed = card.status === "failed";
  const interrupted = card.status === "interrupted";
  const prompt = card.prompt?.trim();
  const tools = card.tool_count === 1 ? "1 tool" : `${card.tool_count} tools`;
  const meta = [
    card.tool_count > 0 && <span data-testid="subagent-tools">{tools}</span>,
    card.tokens !== null && <span data-testid="subagent-tokens">{tokensText(card.tokens)}</span>,
    running ? (
      <span className="flex items-center gap-1.5">
        <WorkingMark />
        <SubagentClock card={card} />
      </span>
    ) : (
      card.duration_ms !== null && <span data-testid="subagent-duration">{turnDuration(card.duration_ms)}</span>
    ),
  ].filter(Boolean);
  const icon =
    delegate !== undefined && delegate !== null ? (
      <AgentIcon agent={delegate} name={delegate || "Agent"} size={16} />
    ) : (
      <Bot className="size-3.5" />
    );
  return (
    <div className={cn("text-ui relative", className)} data-testid="subagent-card" data-status={card.status ?? ""}>
      <ActivityRow
        icon={icon}
        words={
          <span data-testid="subagent-name">
            <span className="font-medium">{delegate !== undefined && delegate !== null ? <DelegateName agent={delegate} /> : "Agent"}</span>
            {model && <span className="text-muted-foreground"> · {model}</span>}
          </span>
        }
        running={running}
        open={open}
        onToggle={() => setOpen((o) => !o)}
        detailsClassName="mt-1 mb-2 ml-6 flex min-w-0 flex-col gap-2"
        details={
          <div className="flex min-w-0 flex-col gap-2" data-testid="subagent-body">
            {prompt && <Asked prompt={prompt} stateKey={stateKey} />}
            {children?.()}
            {!!images?.length && (
              <div className="flex flex-wrap gap-1.5" data-testid="subagent-images">
                {images.map((img, j) => (
                  <AgentImageChip key={j} path={img.path} name={img.name} />
                ))}
              </div>
            )}
            {answer && (
              <SubagentAnswer>
                <p className="whitespace-pre-wrap">{clipToolText(answer)}</p>
              </SubagentAnswer>
            )}
          </div>
        }
        after={
          running &&
          now && (
            <p className="text-muted-foreground ml-6 flex h-6 min-w-0 items-center text-xs" data-testid="subagent-now">
              <span className="truncate">Now: {now}</span>
            </p>
          )
        }
      >
        {description && <RowChip text={description} testId="subagent-description" />}
        {meta.length > 0 && (
          <span className="text-muted-foreground ml-auto flex shrink-0 items-center gap-1 pl-3 font-mono text-xs tabular-nums">
            {meta.map((m, i) => (
              <span key={i} className="flex items-center gap-1">
                {i > 0 && <span aria-hidden>·</span>}
                {m}
              </span>
            ))}
          </span>
        )}
        {failed && <Failed />}
        {/* Stopped unfinished: said plainly, muted, since nothing went wrong in it. */}
        {interrupted && (
          <span className="text-muted-foreground shrink-0 text-xs" data-testid="subagent-interrupted">
            interrupted
          </span>
        )}
        {note && (
          <span className="text-muted-foreground shrink-0 text-xs" data-testid="subagent-note">
            {note}
          </span>
        )}
        {card.status && !failed && !interrupted && <span className="sr-only">{statusLabel(card.status)}</span>}
      </ActivityRow>
    </div>
  );
}, sameSubagentRow);
