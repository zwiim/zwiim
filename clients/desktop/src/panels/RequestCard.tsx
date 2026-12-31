import { useEffect, useRef, useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import type { AgentRequest, ConnectorApprovalDecision, PermissionTool, RequestAnswer } from "@zwiim/sdk";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SHOW_THE_CHANGE } from "@/constants";
import { errorMessage } from "@/lib/host-context";
import { cn } from "@/lib/utils";

/**
 * A pending permission / question / plan-approval / connector-call request. Answers go to the
 * host; the card disappears when the host reports the request resolved.
 */
export function RequestCard({
  request,
  onAnswer,
  disabled = false,
  handOff = false,
  onShowChange,
  onCode = false,
  row = false,
}: {
  request: AgentRequest;
  onAnswer(answer: RequestAnswer): Promise<void>;
  /** Offline: the request stays visible but cannot be answered. */
  disabled?: boolean;
  /** The Host can continue a plan in a new session (`session.plan_hand_off`). */
  handOff?: boolean;
  /** Shows the files it would change on the code itself (the Editor); absent where that cannot be. */
  onShowChange?(): void;
  /** The change is on the code beside the card, so the card does not say it again. */
  onCode?: boolean;
  /** With the change on the code right over it, the card is one row: what is asked, and the answers. */
  row?: boolean;
}) {
  /** The answer being sent: its button shows a spinner. */
  const [sending, setSending] = useState<string | null>(null);
  const busy = sending !== null || disabled;
  const [error, setError] = useState<string | null>(null);
  const isPlan = request.kind === "permission" && (!!request.plan_markdown || request.tool?.kind === "switch_mode");
  const options = request.kind === "permission" ? request.options : [];
  const answerAt = (i: number) => {
    const o = options[i];
    if (o) void submit({ kind: "permission", answer: { option_id: o.option_id } }, o.option_id);
  };
  const reject = options.findIndex((o) => o.kind.startsWith("reject"));
  const ref = useAnswerKeys({
    count: options.length,
    pick: answerAt,
    escape: reject >= 0 ? () => answerAt(reject) : undefined,
    disabled: busy || request.kind !== "permission",
  });

  async function submit(answer: RequestAnswer, which: string) {
    setSending(which);
    setError(null);
    try {
      await onAnswer(answer);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(null);
    }
  }

  return (
    <div
      // "Needs you": the accent rule on the card's leading edge.
      className={cn(
        "bg-card animate-enter flex rounded-lg shadow-[inset_2px_0_0_var(--brand)] motion-reduce:animate-none",
        row && onCode ? "flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5" : "flex-col gap-3 p-4",
      )}
      data-testid="request-card"
      data-answer-keys
    >
      {request.kind === "permission" && (
        <>
          <p className={cn("font-medium", row && onCode && "sr-only")}>{isPlan ? "The agent has a plan" : "Permission requested"}</p>
          {/* A plan already in the transcript is only asked about here. */}
          {request.title && !request.plan_markdown && (
            <p className={cn("text-muted-foreground text-xs", !isPlan && "font-mono break-all", row && onCode && "min-w-0 flex-1 truncate")}>{request.title}</p>
          )}
          {request.plan_markdown ? (
            <PlanText text={request.plan_markdown} />
          ) : (
            request.tool &&
            (onCode ? <p className={cn("text-muted-foreground text-xs", row && "sr-only")}>The change is on the code.</p> : <ToolDetails tool={request.tool} />)
          )}
          <div className="flex flex-wrap gap-2">
            {request.options.map((o, i) => (
              <Button
                key={o.option_id}
                ref={ref(i)}
                size="sm"
                // One answer stands out: allowing this once, not allowing it for good.
                variant={o.kind === "allow_once" ? "brand" : "outline"}
                disabled={busy}
                onClick={() => answerAt(i)}
              >
                {sending === o.option_id ? <Loader2 className="animate-spin" /> : <Num n={i + 1} />}
                {o.name}
              </Button>
            ))}
            {onShowChange && !onCode && (
              <Button size="sm" variant="ghost" onClick={onShowChange}>
                {SHOW_THE_CHANGE}
              </Button>
            )}
          </div>
        </>
      )}
      {request.kind === "question" && (
        <QuestionForm request={request} busy={busy} sending={sending} onSubmit={submit} />
      )}
      {request.kind === "plan_approval" && (
        <PlanForm request={request} busy={busy} sending={sending} handOff={handOff} onSubmit={submit} />
      )}
      {request.kind === "connector_approval" && (
        <ConnectorForm request={request} busy={busy} sending={sending} onSubmit={submit} />
      )}
      {error && <p className="text-destructive text-xs">{error}</p>}
    </div>
  );
}

/**
 * The card's keys, from anywhere in its session (`data-answer-keys`) but a
 * box someone types in, so the composer still steers: the number of an answer picks it, ↑↓ move between
 * the answers, Enter picks the one focused (or `enter`, else the current
 * one), Esc does `escape`. A focused answer button's own Enter is taken
 * here, not clicked twice. Returns the ref setter for each answer's button.
 */
function useAnswerKeys({
  count,
  pick,
  enter,
  escape,
  disabled,
}: {
  count: number;
  pick(i: number): void;
  enter?(): void;
  escape?(): void;
  disabled: boolean;
}): (i: number) => (el: HTMLButtonElement | null) => void {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const cur = useRef(0);
  const latest = useRef({ count, pick, enter, escape });
  latest.current = { count, pick, enter, escape };
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
      // Only from the session the card asks in (or nothing focused): never from another panel.
      if (target && target !== document.body && !target.closest("[data-answer-keys]")) return;
      // Nor from a menu or a question open in the session: their keys are about something else.
      const popup = target?.closest('[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]');
      if (popup && !buttons.current.some((b) => b && popup.contains(b))) return;
      // In the Editor nothing focused is most often code that just went from under the caret: a key meant for it is no answer.
      if ((!target || target === document.body) && document.querySelector("[data-editor-area]")) return;
      const { count, pick, enter, escape } = latest.current;
      const at = buttons.current.findIndex((b) => b !== null && b === target);
      const n = Number(e.key);
      if (/^[1-9]$/.test(e.key) && n <= count) {
        e.preventDefault();
        pick(n - 1);
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && count > 0) {
        e.preventDefault();
        const from = at >= 0 ? at : cur.current;
        cur.current = (from + (e.key === "ArrowDown" ? 1 : -1) + count) % count;
        buttons.current[cur.current]?.focus();
      } else if (e.key === "Enter") {
        if (at >= 0) {
          e.preventDefault();
          pick(at);
        } else if (!target?.closest("button, a")) {
          e.preventDefault();
          if (enter) enter();
          else if (count > 0) pick(cur.current);
        }
      } else if (e.key === "Escape" && escape) {
        e.preventDefault();
        e.stopPropagation();
        escape();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [disabled]);
  return (i) => (el) => {
    buttons.current[i] = el;
  };
}

/** An answer's number, the key that picks it. */
function Num({ n }: { n: number }) {
  // Shown, not read out: the button's name stays its answer.
  return n <= 9 ? (
    <span aria-hidden className="contents">
      <Kbd keys={String(n)} />
    </span>
  ) : null;
}

/** A spinner on the button whose answer is being sent. */
function Sending({ on }: { on: boolean }) {
  return on ? <Loader2 className="animate-spin" /> : null;
}

function QuestionForm({
  request,
  busy,
  sending,
  onSubmit,
}: {
  request: Extract<AgentRequest, { kind: "question" }>;
  busy: boolean;
  sending: string | null;
  onSubmit(a: RequestAnswer, which: string): void;
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});

  const toggle = (qid: string, label: string, multi: boolean) =>
    setSelected((s) => {
      const cur = s[qid] ?? [];
      const next = multi
        ? cur.includes(label)
          ? cur.filter((l) => l !== label)
          : [...cur, label]
        : [label];
      return { ...s, [qid]: next };
    });

  const answers = request.questions.map((q) => ({
    question_id: q.question_id,
    labels: [...(selected[q.question_id] ?? []), ...(other[q.question_id]?.trim() ? [other[q.question_id]!.trim()] : [])],
  }));
  const ready = answers.every((a) => a.labels.length > 0);
  const first = request.questions[0];
  const answer = () => ready && onSubmit({ kind: "question", answer: { answers } }, "answer");
  const decline = () => onSubmit({ kind: "question", answer: { answers: [], declined: true } }, "decline");
  // The numbers pick among the first question's options.
  const ref = useAnswerKeys({
    count: first?.options.length ?? 0,
    pick: (i) => first?.options[i] && toggle(first.question_id, first.options[i]!.label, first.multi_select),
    enter: answer,
    escape: decline,
    disabled: busy,
  });

  return (
    <>
      <p className="font-medium">The agent has a question</p>
      {request.questions.map((q, qi) => (
        <div key={q.question_id} className="flex flex-col gap-2">
          {q.header && (
            <span className="text-muted-foreground text-2xs font-semibold tracking-wide uppercase">{q.header}</span>
          )}
          <p>{q.question}</p>
          <div className="flex flex-col gap-1">
            {q.options.map((o, oi) => {
              const on = selected[q.question_id]?.includes(o.label) ?? false;
              return (
                <button
                  key={o.label}
                  ref={qi === 0 ? ref(oi) : undefined}
                  type="button"
                  aria-pressed={on}
                  className={cn(
                    "ease-std rounded-md border px-3 py-2 text-left transition-colors duration-120",
                    on ? "border-brand bg-brand-soft" : "hover:bg-muted",
                  )}
                  onClick={() => toggle(q.question_id, o.label, q.multi_select)}
                >
                  <span className="flex items-center gap-2 font-medium">
                    {qi === 0 && <Num n={oi + 1} />}
                    {o.label}
                  </span>
                  {o.description && <span className="text-muted-foreground block text-xs">{o.description}</span>}
                </button>
              );
            })}
            <input
              className="bg-background rounded-md border px-3 py-2"
              placeholder="Other…"
              value={other[q.question_id] ?? ""}
              onChange={(e) => setOther((s) => ({ ...s, [q.question_id]: e.target.value }))}
            />
          </div>
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="brand"
          disabled={busy || !ready}
          onClick={answer}
        >
          <Sending on={sending === "answer"} />
          Answer
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={decline}
        >
          <Sending on={sending === "decline"} />
          Decline
        </Button>
      </div>
    </>
  );
}

function PlanForm({
  request,
  busy,
  sending,
  handOff,
  onSubmit,
}: {
  request: Extract<AgentRequest, { kind: "plan_approval" }>;
  busy: boolean;
  sending: string | null;
  handOff: boolean;
  onSubmit(a: RequestAnswer, which: string): void;
}) {
  const [feedback, setFeedback] = useState("");
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [copied, setCopied] = useState(false);
  const adjustments = feedback.trim();
  const plan = (answer: Extract<RequestAnswer, { kind: "plan_approval" }>["answer"]) =>
    onSubmit({ kind: "plan_approval", answer }, answer.decision);
  const approve = () =>
    plan(adjustments ? { decision: "request_changes", feedback: adjustments } : { decision: "approve" });
  // 1 approves (or sends the adjustments), then Hand off where offered, then Abandon (which asks first).
  const picks = [approve, ...(handOff ? [() => plan({ decision: "hand_off" })] : []), () => setConfirmAbandon(true)];
  const ref = useAnswerKeys({
    count: picks.length,
    pick: (i) => picks[i]?.(),
    escape: confirmAbandon ? () => setConfirmAbandon(false) : undefined,
    disabled: busy,
  });

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <>
      <p className="font-medium">Review the plan</p>
      <PlanText text={request.plan_markdown} />
      <textarea
        className="bg-background min-h-16 rounded-md border px-3 py-2"
        placeholder="Enter your plan adjustments here…"
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        {confirmAbandon ? (
          <span className="flex items-center gap-1.5 text-xs" data-testid="confirm-abandon">
            Discard this plan?
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => plan({ decision: "abandon" })}>
              <Sending on={sending === "abandon"} />
              Discard
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmAbandon(false)}>
              Keep
            </Button>
          </span>
        ) : (
          <Button
            ref={ref(picks.length - 1)}
            size="sm"
            variant="ghost"
            className="text-destructive enabled:hover:text-destructive"
            disabled={busy}
            onClick={() => setConfirmAbandon(true)}
          >
            <Num n={picks.length} />
            Abandon
          </Button>
        )}
        <span className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            void navigator.clipboard.writeText(request.plan_markdown).then(() => setCopied(true));
          }}
        >
          <Copy />
          {copied ? "Copied" : "Copy"}
        </Button>
        {handOff && (
          <Button
            ref={ref(1)}
            size="sm"
            variant="outline"
            disabled={busy}
            title="Continue this plan in a new session; this one stops"
            onClick={() => plan({ decision: "hand_off" })}
          >
            {sending === "hand_off" ? <Sending on /> : <Num n={2} />}
            Hand off
          </Button>
        )}
        <Button ref={ref(0)} size="sm" variant="brand" disabled={busy} onClick={approve}>
          {sending === "approve" || sending === "request_changes" ? <Sending on /> : <Num n={1} />}
          {adjustments ? "Send adjustments" : "Approve"}
        </Button>
      </div>
    </>
  );
}

/**
 * The answers a connector call card offers, in order. "Always deny" is left
 * out: turning a tool Off in the connectors dialog does that.
 */
const CONNECTOR_ANSWERS: { decision: ConnectorApprovalDecision; label: string }[] = [
  { decision: "once", label: "Allow once" },
  { decision: "session", label: "Allow for this chat" },
  { decision: "always", label: "Always allow" },
  { decision: "deny", label: "Deny" },
];

/** What the tool says it does, when it says. */
const RISK: Record<Extract<AgentRequest, { kind: "connector_approval" }>["risk"], string | null> = {
  read: "reads only",
  write: "makes changes",
  destructive: "deletes",
  unknown: null,
};

function ConnectorForm({
  request,
  busy,
  sending,
  onSubmit,
}: {
  request: Extract<AgentRequest, { kind: "connector_approval" }>;
  busy: boolean;
  sending: string | null;
  onSubmit(a: RequestAnswer, which: string): void;
}) {
  const risk = RISK[request.risk];
  const offered = CONNECTOR_ANSWERS.filter((a) => request.answers.includes(a.decision));
  const decide = (i: number) => {
    const a = offered[i];
    if (a) onSubmit({ kind: "connector_approval", answer: { decision: a.decision, binding_hash: request.binding_hash } }, a.decision);
  };
  const deny = offered.findIndex((a) => a.decision === "deny");
  const ref = useAnswerKeys({
    count: offered.length,
    pick: decide,
    escape: deny >= 0 ? () => decide(deny) : undefined,
    disabled: busy,
  });
  const until = new Date(request.expires_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return (
    <>
      <p className="font-medium">Allow {request.tool.title ?? request.tool.name}?</p>
      <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
        <span className="font-mono break-all">
          {request.connector.slug} · {request.tool.name}
        </span>
        {risk && (
          <span
            className={cn(
              "rounded px-1.5 py-0.5",
              request.risk === "destructive" ? "bg-destructive/10 text-destructive" : "bg-muted",
            )}
          >
            {risk}
          </span>
        )}
        <span>Waits until {until}</span>
      </p>
      {request.preview && (
        <pre className="bg-code max-h-60 overflow-auto rounded-lg px-3 py-2 font-mono text-xs whitespace-pre-wrap">
          {request.preview}
        </pre>
      )}
      <div className="flex flex-wrap gap-2">
        {offered.map(({ decision, label }, i) => (
          <Button
            key={decision}
            ref={ref(i)}
            size="sm"
            variant={decision === "once" ? "brand" : "outline"}
            disabled={busy}
            onClick={() => decide(i)}
          >
            {sending === decision ? <Sending on /> : <Num n={i + 1} />}
            {label}
          </Button>
        ))}
      </div>
    </>
  );
}

function PlanText({ text }: { text: string }) {
  return (
    <div className="bg-background/60 max-h-96 overflow-auto rounded-lg p-3" data-testid="plan">
      <Markdown text={text} />
    </div>
  );
}

/** What a permission would let the agent do: the command, the edits, or its description. */
function ToolDetails({ tool }: { tool: PermissionTool }) {
  return (
    <div className="flex flex-col gap-2" data-testid="permission-tool">
      {tool.command && (
        <pre className="bg-code overflow-x-auto rounded-lg px-3 py-2 font-mono text-xs whitespace-pre-wrap">
          $ {tool.command}
        </pre>
      )}
      {tool.diffs.map((d, i) => (
        <div key={i} className="bg-code overflow-hidden rounded-lg text-xs">
          <div className="text-muted-foreground border-b px-3 py-1.5 font-mono">{d.path ?? "file"}</div>
          <pre className="max-h-60 overflow-auto font-mono leading-5">
            {(d.old_text ?? "").split("\n").filter((l, j, a) => l !== "" || j < a.length - 1).map((l, j) => (
              <div key={`o${j}`} className="bg-del px-2">
                <span className="text-destructive select-none">-</span>
                {l}
              </div>
            ))}
            {(d.new_text ?? "").split("\n").filter((l, j, a) => l !== "" || j < a.length - 1).map((l, j) => (
              <div key={`n${j}`} className="bg-add px-2">
                <span className="text-done select-none">+</span>
                {l}
              </div>
            ))}
          </pre>
        </div>
      ))}
      {!tool.command && tool.diffs.length === 0 && tool.text && (
        <p className="text-muted-foreground text-xs whitespace-pre-wrap">{tool.text}</p>
      )}
    </div>
  );
}
