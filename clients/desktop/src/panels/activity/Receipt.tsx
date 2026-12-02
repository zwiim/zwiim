import { Check, X } from "lucide-react";
import { clockTime, type AgentRequest, type RequestAnswer } from "@zwiim/sdk";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** What an answered approval leaves in the live chat: what was decided, and on what. */
export interface Receipt {
  id: string;
  /** Allowed (or answered); false for a denial, a skip, an abandoned plan. */
  ok: boolean;
  /** "Allowed", "Denied", "Answered", "Approved the plan". */
  said: string;
  /** What it was about: the command, the connector's tool, the answer picked. */
  about?: string;
  /** Whether `about` is code (a command, a tool) rather than words. */
  code?: boolean;
  /** When it was answered (ISO). */
  at: string;
}

const CONNECTOR: Record<string, [string, boolean]> = {
  once: ["Allowed once", true],
  session: ["Allowed for this chat", true],
  always: ["Always allowed", true],
  deny: ["Denied", false],
  always_deny: ["Always denied", false],
};

const PLAN: Record<string, [string, boolean]> = {
  approve: ["Approved the plan", true],
  request_changes: ["Sent changes to the plan", true],
  hand_off: ["Handed off to a new session", true],
  abandon: ["Abandoned the plan", false],
};

/** The receipt `answer` to `request` leaves; null when there is nothing to say. */
export function receiptOf(request: AgentRequest, answer: RequestAnswer, at = new Date().toISOString()): Receipt | null {
  const id = request.request_id;
  if (request.kind === "permission" && answer.kind === "permission") {
    const option = request.options.find((o) => o.option_id === answer.answer.option_id);
    if (!option) return null;
    const ok = option.kind.startsWith("allow");
    if (request.plan_markdown || request.tool?.kind === "switch_mode")
      return { id, ok, said: ok ? "Approved the plan" : "Kept planning", at };
    const about = request.tool?.command?.trim() || request.title?.trim() || undefined;
    const said = ok ? (option.kind === "allow_always" ? "Always allowed" : "Allowed") : "Denied";
    return { id, ok, said, about, code: true, at };
  }
  if (request.kind === "question" && answer.kind === "question") {
    if (answer.answer.declined) return { id, ok: false, said: "Skipped the question", at };
    const picked = answer.answer.answers.flatMap((a) => a.labels).join(", ");
    return { id, ok: true, said: "Answered", about: picked || undefined, at };
  }
  if (request.kind === "plan_approval" && answer.kind === "plan_approval") {
    const [said, ok] = PLAN[answer.answer.decision] ?? ["Answered the plan", true];
    return { id, ok, said, at };
  }
  if (request.kind === "connector_approval" && answer.kind === "connector_approval") {
    const [said, ok] = CONNECTOR[answer.answer.decision] ?? ["Answered", true];
    return { id, ok, said, about: `${request.connector.label} · ${request.tool.name}`, code: true, at };
  }
  return null;
}

/** One answered approval, as a line in the live chat: a check or a cross, what was decided, when. */
export function ReceiptLine({ receipt, className }: { receipt: Receipt; className?: string }) {
  const Icon = receipt.ok ? Check : X;
  return (
    <p
      className={cn("text-muted-foreground flex h-7 max-w-full min-w-0 items-center gap-2 text-xs", className)}
      role="status"
      data-testid="approval-receipt"
    >
      <Icon className={cn("size-3.5 shrink-0", receipt.ok ? "text-done" : "text-destructive")} aria-hidden />
      <span className="shrink-0">
        {receipt.said}
        {receipt.about && ":"}
      </span>
      {receipt.about &&
        (receipt.code ? (
          <Tooltip content={receipt.about} className="min-w-0">
            <code className="bg-muted rounded-chip min-w-0 truncate px-1.5 font-mono">{receipt.about}</code>
          </Tooltip>
        ) : (
          <span className="text-foreground/90 min-w-0 truncate">{receipt.about}</span>
        ))}
      <span className="text-muted-foreground shrink-0">{clockTime(receipt.at)}</span>
    </p>
  );
}
