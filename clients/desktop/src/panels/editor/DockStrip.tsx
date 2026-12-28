import { useLayoutEffect, useRef } from "react";
import { ChevronUp, PanelRightOpen } from "lucide-react";
import type { AgentRequest, SessionView } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { popupOpen } from "@/components/ui/drawer";
import { Tooltip } from "@/components/ui/tooltip";
import { useHost } from "@/lib/host-context";
import { sessionState } from "@/lib/session-state";
import { cn } from "@/lib/utils";
import { currentPlan } from "@/panels/tasks/plan";

/** The conversation while only its composer docks under the code: a line over the composer opens it over the code. */
export interface ConvoDock {
  open: boolean;
  onOpen(open: boolean): void;
  /** Give the conversation its own column again; absent where there is no room for one. */
  onShowBeside?(): void;
  /** The worktree's sessions, at the start of the line. */
  sessions: React.ReactNode;
}

/** Where the opened conversation shows: over the code, down to the composer. Closed it stays laid out, so its scroll stays. */
export const convoLayer = (open: boolean) =>
  cn(
    "bg-popover shadow-pop rounded-t-card absolute inset-x-3 bottom-full z-10 flex h-[min(640px,calc(100vh-14rem))] flex-col overflow-hidden border border-b-0",
    !open && "invisible",
  );

/**
 * Esc anywhere in the session closes its opened conversation, once nothing in it wanted the key. It is always used up
 * here: an approval card under the conversation reads Esc as its refusal.
 */
export const closeOnEscape = (dock: ConvoDock) => (e: React.KeyboardEvent) => {
  if (e.key !== "Escape" || e.defaultPrevented || !dock.open) return;
  e.preventDefault();
  // A menu or the delete question over it closes by itself.
  if (!popupOpen(e.currentTarget)) dock.onOpen(false);
};

const BESIDE = "Show conversation beside the code";

/** What a waiting request asks, in a line. */
function asked(request: AgentRequest): string {
  switch (request.kind) {
    case "permission":
      return request.title ?? request.tool?.command ?? "Allow a tool call";
    case "question":
      return request.questions[0]?.question ?? "A question";
    case "plan_approval":
      return "Approve the plan";
    case "connector_approval":
      return `${request.connector.label}: ${request.tool.title ?? request.tool.name}`;
  }
}

/** A message as one line, without the Markdown that would only be noise in it. */
const oneLine = (text: string) =>
  text
    .replace(/^\s*(#{1,6}|>|[-*])\s+/gm, "")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

const lastText = (blocks: readonly { type: string }[] | undefined): string | null => {
  const text = blocks?.filter((b): b is { type: "text"; text: string } => b.type === "text").at(-1)?.text;
  return text ? oneLine(text) || null : null;
};

/** The conversation's last words and whose they are: the turn on screen's, else the history's. */
function lastSaid(view: SessionView): { by: "agent" | "person"; text: string } | null {
  for (const turn of [view.live, view.settled]) {
    const reply = lastText(turn?.message?.content);
    if (reply) return { by: "agent", text: reply };
    const sent = lastText(turn?.userMessage?.blocks);
    if (sent) return { by: "person", text: sent };
  }
  for (let i = (view.history?.length ?? 0) - 1; i >= 0; i--) {
    const turn = view.history![i]!;
    const text = lastText(turn.blocks);
    if (text) return { by: turn.role === "user" ? "person" : "agent", text };
  }
  return null;
}

/** The one line over the docked composer: what the agent asks or is doing, else what was said last. It opens the conversation. */
export function DockStrip({ workspaceId, sessionId, dock }: { workspaceId: string; sessionId: string | null; dock: ConvoDock }) {
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  // The conversation went with focus in it: focus comes to the line that opens it.
  useLayoutEffect(() => {
    if (!dock.open && root.current?.previousElementSibling?.contains(document.activeElement)) toggle.current?.focus();
  }, [dock.open]);
  const summary = useHost((s) => s.sessionsByWorkspace[workspaceId]?.find((x) => x.session_id === sessionId));
  const view = useHost((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const agent = useHost((s) => s.agents?.find((a) => a.agent === summary?.agent)?.name ?? "The agent");
  const state = sessionState(summary, view);
  const { who, text } = ((): { who: string; text: string } => {
    if (!sessionId) return { who: "", text: "Write below to start" };
    if (view?.pendingRequest) return { who: "Needs you", text: oneLine(asked(view.pendingRequest)) };
    if (state === "working") {
      const plan = currentPlan(view);
      const step = plan?.state === "working" && plan.at !== null ? plan.steps[plan.at] : undefined;
      return step ? { who: `Step ${plan!.at! + 1} of ${plan!.steps.length}`, text: step.title } : { who: "Working", text: "" };
    }
    if (view?.lastError) return { who: "Failed", text: oneLine(view.lastError.message) };
    const said = view && lastSaid(view);
    if (said) return { who: said.by === "agent" ? agent : "You", text: said.text };
    return { who: "", text: "No messages yet" };
  })();
  return (
    <div ref={root} className="@container/strip relative z-20 flex items-center gap-1 px-3 pt-1.5" data-testid="dock-strip">
      {dock.sessions}
      <button
        ref={toggle}
        type="button"
        className="text-muted-foreground hover:bg-muted hover:text-foreground flex h-7 min-w-0 flex-1 items-center gap-2 rounded-control pr-0.5 pl-2 text-left text-xs transition-colors"
        aria-expanded={dock.open}
        onClick={() => dock.onOpen(!dock.open)}
      >
        {who && <span className="text-foreground shrink-0 font-medium">{who}</span>}{" "}
        <span className="min-w-0 flex-1 truncate">{text}</span>{" "}
        {/* Drawn as the button it is: it is the way to the conversation. Short of room it says less, never nothing. */}
        <span className="text-foreground border-border bg-input/30 flex h-6 shrink-0 items-center gap-1 rounded-control border px-2 font-medium">
          <span>
            {dock.open ? "Hide" : "Show"} <span className="@max-[640px]/strip:sr-only">conversation</span>
          </span>
          <ChevronUp className={cn("size-3.5 transition-transform duration-200", dock.open && "rotate-180")} aria-hidden />
        </span>
      </button>
      {dock.onShowBeside && (
        <Tooltip content={BESIDE}>
          <Button className="text-muted-foreground" size="icon-sm" variant="ghost" aria-label={BESIDE} onClick={dock.onShowBeside}>
            <PanelRightOpen />
          </Button>
        </Tooltip>
      )}
    </div>
  );
}
