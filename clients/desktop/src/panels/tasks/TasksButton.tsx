import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { hasCapability, type SessionView } from "@zwiim/sdk";

import { Popover } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { useHost } from "@/lib/host-context";
import { hint, useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

import { ARCHIVED_REASON, ContinuePlan, ROOT_REASON } from "./ContinuePlan";
import { planCount, shownPlan } from "./plan";
import { ProgressRing } from "./ProgressRing";
import { TaskPanel } from "./TaskList";

/**
 * The Tasks button in the composer row, only while the session has a plan: a ring that fills with the
 * tasks done and tasks left of the total ("4/6"). Stopped part way it is brand-tinted, "Stopped · 3/6";
 * all done it is green, "All 6 done", until the next message is sent. It (or ⌘⇧L) opens the task list
 * above it; Esc or a click outside closes it and focus goes back to the button.
 */
export function TasksButton({
  view,
  root,
  archived,
  cardShown,
  free = false,
  onOpenSession,
  onNotice,
}: {
  view: SessionView;
  /** The session ran in the repository folder, which takes no new work. */
  root: boolean;
  /** Its worktree was archived. */
  archived: boolean;
  /** The can't-reach card shows: it offers what to do, so the list holds no Continue. */
  cardShown: boolean;
  /** A free session: it has no workspace, so the Host cannot continue its plan in a new session. */
  free?: boolean;
  /** A session the plan was continued in, in this workspace. */
  onOpenSession(id: string): void;
  /** What a refused Continue says, for the composer's notice slot; null clears it. */
  onNotice(message: string | null): void;
}) {
  const progress = useHost((s) => hasCapability(s.connection.compat, "agent.progress"));
  const canContinue = useHost((s) => hasCapability(s.connection.compat, "session.continue_plan"));
  // A plan the Host said there is nothing to continue for, until history says otherwise.
  const [hidden, setHidden] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const found = progress ? shownPlan(view) : null;
  const plan = found && found.key !== hidden ? found : null;
  const count = plan ? planCount(view) : null;
  const stoppedId = plan?.state === "stopped" ? plan.key : null;
  // What a refused Continue said goes with that plan: another plan, or none, has its own.
  useEffect(() => () => onNotice(null), [onNotice, stoppedId]);
  const shown = plan !== null && count !== null;
  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  useShortcut(
    "task-list",
    () => {
      // Closed from inside the list, focus goes back to the button rather than to nothing.
      if (open && pop.current?.contains(document.activeElement)) button.current?.focus();
      setOpen((o) => !o);
    },
    shown,
  );

  if (!plan || !count) return null;
  const { left, total } = count;
  const label = count.done
    ? `Tasks, all ${total} done`
    : `Tasks, ${left} of ${total} left${count.stopped ? ", stopped" : ""}`;
  const reason = root ? ROOT_REASON : archived ? ARCHIVED_REASON : null;
  const footer = count.stopped && canContinue && !cardShown && !free && (
    <div className="border-t px-3.5 py-2.5 text-xs" data-testid="tasks-footer">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground min-w-0 flex-1">A new chat gets the tasks left and the full history.</span>
        <ContinuePlan
          view={view}
          reason={reason}
          onOpenSession={onOpenSession}
          onNotice={onNotice}
          onGone={() => {
            setOpen(false);
            setHidden(plan.key);
          }}
        />
      </div>
      {reason && <p className="text-muted-foreground mt-1.5">{reason}</p>}
    </div>
  );

  return (
    <span className="relative flex shrink-0">
      <Tooltip content={`Tasks (${hint("task-list")})`}>
        <button
          ref={button}
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn(
            "focus-visible:ring-ring/50 rounded-control flex h-7 items-center gap-1.5 pr-2 pl-1.5 text-xs ring-1 transition-[background-color,color] duration-120 outline-none ring-inset focus-visible:ring-2",
            count.stopped
              ? "bg-brand-soft text-brand ring-brand/40"
              : count.done
                ? "bg-done/10 text-done ring-transparent"
                : "bg-background text-foreground ring-border hover:bg-secondary aria-expanded:bg-secondary",
          )}
          data-testid="tasks-button"
          data-state={count.done ? "done" : count.stopped ? "stopped" : "working"}
        >
          {count.done ? (
            <span className="bg-done text-done-foreground grid size-3.5 place-items-center rounded-full" aria-hidden>
              <Check className="size-2.5" strokeWidth={3} />
            </span>
          ) : (
            <ProgressRing done={total - left} total={total} />
          )}
          {count.done ? (
            `All ${total} done`
          ) : (
            <span>
              {count.stopped && "Stopped · "}
              <span className="font-mono tabular-nums">{`${left}/${total}`}</span>
            </span>
          )}
        </button>
      </Tooltip>
      <Popover
        ref={pop}
        open={open}
        anchor={button}
        side="top"
        align="end"
        label="Tasks"
        onClose={() => setOpen(false)}
        className="w-100 max-w-[calc(100vw-2rem)]"
        data-testid="tasks-popover"
      >
        <TaskPanel plan={plan} footer={footer} />
      </Popover>
    </span>
  );
}
