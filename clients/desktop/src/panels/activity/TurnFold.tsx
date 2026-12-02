import { createContext, useContext, useEffect, useId } from "react";
import { ChevronDown } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { foldFinishedTurns } from "@/lib/prefs";
import type { ActivityKind } from "@/lib/tools";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { KIND_ICONS } from "./ActivityRow";
import { Collapse } from "./Collapse";
import { useKeptState } from "./kept";

/** What a turn's fold holds, for its line. */
export interface FoldCounts {
  tools: number;
  agents: number;
  messages: number;
  /** Tool calls and sub-agents by kind, in the order the line shows them. */
  kinds: Partial<Record<ActivityKind, number>>;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "10 tool calls · 2 messages", "12 tool calls · 3 agents · 3 messages": the parts there are; a sub-agent counts as an agent, never as a tool call. */
export function foldText({ tools, agents, messages }: Pick<FoldCounts, "tools" | "agents" | "messages">): string {
  const parts = [
    tools > 0 && plural(tools, "tool call", "tool calls"),
    agents > 0 && plural(agents, "agent", "agents"),
    messages > 0 && plural(messages, "message", "messages"),
  ].filter(Boolean);
  // Only thinking: the line says so.
  return parts.length > 0 ? parts.join(" · ") : "Thinking";
}

/** Each kind's count as said aloud, the order the folded line shows them in. */
const KIND_WORDS: [ActivityKind, string, string][] = [
  ["read", "file read", "files read"],
  ["edit", "file edited", "files edited"],
  ["run", "command", "commands"],
  ["search", "search", "searches"],
  ["web", "page", "pages"],
  ["image", "image", "images"],
  ["connector", "connector call", "connector calls"],
  ["agent", "agent", "agents"],
  ["other", "other tool", "other tools"],
];

/**
 * Folding every turn at once (⌥-click on any turn's line): each turn reads
 * the last such choice, until it is toggled on its own after it.
 */
export interface FoldAll {
  state: { folded: boolean; serial: number } | null;
  set(folded: boolean): void;
}
export const FoldAllContext = createContext<FoldAll | null>(null);

/**
 * A turn's own choice (null: none, it follows running and the setting), and
 * the fold-all it was made after.
 */
type Kept = { open: boolean | null; serial: number } | null;

/**
 * One turn's work (thinking, tool calls, sub-agents, the messages between
 * them) under one line: "10 tool calls · 2 messages", with each kind's icon
 * and count while folded. A running turn stays open; once it finishes it
 * folds, unless Settings › General says otherwise or the reader toggled it.
 * ⌥-click folds or opens every turn.
 */
export function TurnFold({
  counts,
  running,
  stateKey,
  className,
  children,
}: {
  counts: FoldCounts;
  running: boolean;
  /** Where its open state is kept: under the turn. */
  stateKey?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const startFolded = usePref(foldFinishedTurns);
  const all = useContext(FoldAllContext);
  const serial = all?.state?.serial ?? 0;
  const [kept, setKept] = useKeptState<Kept>(stateKey && `${stateKey}/fold`, null);
  // Seen running, a turn is past any fold-all made before: a fold-all made
  // while it ran does not reach it. It keeps the reader's own choice, if any.
  useEffect(() => {
    if (running) setKept((k) => (k && k.serial === serial ? k : { open: k?.open ?? null, serial }));
  }, [running, serial, setKept]);
  // The reader's own choice since the last fold-all; else a running turn is
  // open; else the last fold-all it ran before; else the setting.
  const own = kept && kept.serial === serial ? kept : null;
  const open = own?.open ?? (running || (!own && all?.state ? !all.state.folded : !startFolded));
  const id = useId();
  const text = foldText(counts);
  const kinds = KIND_WORDS.filter(([k]) => (counts.kinds[k] ?? 0) > 0);
  return (
    <div className={cn("text-ui flex flex-col", className)} data-testid="turn-fold" data-open={open}>
      {/* The wrapper takes the line's outdent, not the button: a button pulled out by its own margin is
          wider than the wrapper sized to it, and its words were cut ("1 a…"). */}
      <Tooltip content="⌥-click folds or opens every turn" className="-mx-2 max-w-[calc(100%+1rem)] self-start">
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground hover:bg-muted rounded-control inline-flex h-8 max-w-full min-w-0 items-center gap-2 px-2 text-left transition-colors duration-120"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={(e) => {
            if (e.altKey && all) return all.set(open);
            setKept(() => ({ open: !open, serial }));
          }}
        >
          <ChevronDown
            className={cn("size-3.5 shrink-0 transition-[rotate] duration-200", !open && "-rotate-90")}
            aria-hidden
          />
          <span className="truncate" data-testid="fold-text">
            {text}
          </span>
          {!open && kinds.length > 0 && (
            <span className="ml-1 flex shrink-0 items-center gap-2.5" data-testid="fold-kinds">
              {kinds.map(([kind, one, many]) => {
                const n = counts.kinds[kind]!;
                const Icon = KIND_ICONS[kind];
                return (
                  <span key={kind} className="text-muted-foreground flex items-center gap-0.5 text-xs tabular-nums">
                    <Icon className="text-muted-foreground size-3.5" aria-hidden />
                    {n > 1 && <span aria-hidden>{n}</span>}
                    <span className="sr-only">, {plural(n, one, many)}</span>
                  </span>
                );
              })}
            </span>
          )}
        </button>
      </Tooltip>
      <Collapse open={open} id={id}>
        <div className="flex flex-col pt-1">{children}</div>
      </Collapse>
    </div>
  );
}
