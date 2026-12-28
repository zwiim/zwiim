import { useLayoutEffect, useRef } from "react";
import { MessageSquare } from "lucide-react";
import type { AgentRequest, SessionView } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { popupOpen } from "@/components/ui/drawer";
import { Tooltip } from "@/components/ui/tooltip";
import { useHost } from "@/lib/host-context";
import { sessionState } from "@/lib/session-state";
import { cn } from "@/lib/utils";
import { currentPlan } from "@/panels/tasks/plan";

/** The conversation while it has no column: at the foot of the Editor one row has its session, the way to it and the composer. */
export interface ConvoDock {
  open: boolean;
  onOpen(open: boolean): void;
  /** There is room for its column, which the person put away: the way to it is to put it back. */
  onShowBeside?(): void;
  /** The worktree's sessions, at the start of the row. */
  sessions: React.ReactNode;
}

/** Where the opened conversation shows: in place of the code, down to the composer's row. Closed it stays laid out, so its scroll stays. */
export const convoLayer = (open: boolean) =>
  cn("bg-background absolute inset-x-0 bottom-full z-10 flex h-[calc(100vh-4rem-var(--foot,3.75rem))] flex-col overflow-hidden border-b", !open && "invisible");

/** The foot is as tall as what is in it (a long message, an approval): the conversation over it ends under the title row, whatever that is. */
export function measureFoot(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return;
  const sized = new ResizeObserver(() => el.style.setProperty("--foot", `${el.offsetHeight}px`));
  sized.observe(el);
  return () => sized.disconnect();
}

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

/** Before the docked composer, on its row: the session, and the button that shows the conversation and says how it stands. */
export function DockLead({ workspaceId, sessionId, dock }: { workspaceId: string; sessionId: string | null; dock: ConvoDock }) {
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  // The conversation went with focus in it: focus comes to the button that opens it.
  useLayoutEffect(() => {
    if (!dock.open && root.current?.closest("[data-convo]")?.querySelector("[data-convo-layer]")?.contains(document.activeElement)) toggle.current?.focus();
  }, [dock.open]);
  const summary = useHost((s) => s.sessionsByWorkspace[workspaceId]?.find((x) => x.session_id === sessionId));
  const view = useHost((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const agent = useHost((s) => s.agents?.find((a) => a.agent === summary?.agent)?.name ?? "The agent");
  const state = sessionState(summary, view);
  const stands = ((): string | null => {
    if (!sessionId) return null;
    if (view?.pendingRequest) return `Needs you: ${oneLine(asked(view.pendingRequest))}`;
    if (state === "working") {
      const plan = currentPlan(view);
      const step = plan?.state === "working" && plan.at !== null ? plan.steps[plan.at] : undefined;
      return step ? `Step ${plan!.at! + 1} of ${plan!.steps.length}: ${step.title}` : "Working";
    }
    if (view?.lastError) return `Failed: ${oneLine(view.lastError.message)}`;
    const said = view && lastSaid(view);
    return said ? `${said.by === "agent" ? agent : "You"}: ${said.text}` : null;
  })();
  const label = `${dock.open ? "Hide" : "Show"} conversation`;
  return (
    <div ref={root} className="flex h-11 min-w-0 shrink-0 items-center gap-1" data-testid="dock-strip">
      {dock.sessions}
      <Tooltip content={<span className="line-clamp-3 max-w-72">{stands ?? label}</span>} side="top">
        <Button
          ref={toggle}
          size="sm"
          variant="outline"
          className="h-7 shrink-0 gap-1.5 px-2 text-xs"
          aria-label={stands ? `${label}. ${stands}` : label}
          aria-expanded={dock.onShowBeside ? undefined : dock.open}
          onClick={() => (dock.onShowBeside && !dock.open ? dock.onShowBeside() : dock.onOpen(!dock.open))}
        >
          <MessageSquare />
          <span aria-hidden>
            {dock.open ? "Hide" : "Show"}
            <span className="@max-[960px]/row:hidden"> conversation</span>
          </span>
        </Button>
      </Tooltip>
    </div>
  );
}
