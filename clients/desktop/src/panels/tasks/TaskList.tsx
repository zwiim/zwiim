import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { turnDuration, type StepStatus } from "@zwiim/sdk";

import { cn } from "@/lib/utils";

import { addedTasks, taskStart, type PlanList } from "./plan";

type Mark = "done" | "now" | "stop" | "todo";

const SPOKEN: Record<Mark, string> = { done: "done", now: "in progress", stop: "stopped here", todo: "not started" };

function markOf(plan: PlanList, status: StepStatus, i: number): Mark {
  if (plan.state === "done" || status === "completed") return "done";
  if (i === plan.at) return plan.state === "stopped" ? "stop" : "now";
  return "todo";
}

/**
 * The task list: "Tasks · 2 of 6 done · 4 left", a thin progress bar, then every task. Done is a green ✓
 * with muted text, the current one a spinner on a raised row with its time, where it stopped a brand
 * ring, the rest an empty circle. The current task is scrolled into view.
 */
export function TaskPanel({ plan, footer }: { plan: PlanList; footer?: React.ReactNode }) {
  const total = plan.steps.length;
  const done = plan.state === "done" ? total : Math.min(total, plan.steps.filter((s) => s.status === "completed").length);
  const added = addedTasks(plan);
  const list = useRef<HTMLOListElement>(null);
  // Each task's status at the last render: one finished since the list opened plays its ✓ in.
  const before = useRef<Map<string, StepStatus> | null>(null);
  const ticked = useRef(new Set<string>());
  for (const s of plan.steps)
    if (s.status === "completed" && before.current?.has(s.title) && before.current.get(s.title) !== "completed")
      ticked.current.add(s.title);
  useEffect(() => {
    before.current = new Map(plan.steps.map((s) => [s.title, s.status]));
  });
  useLayoutEffect(() => {
    const box = list.current;
    const row = plan.at === null ? null : box?.children[plan.at];
    if (box && row instanceof HTMLElement) box.scrollTop = Math.max(0, row.offsetTop - box.clientHeight / 2);
  }, [plan.at]);

  return (
    <>
      <p className="text-ui px-3.5 pt-3 pb-1.5" data-testid="tasks-header">
        <span className="font-semibold">Tasks</span>
        <span className="text-muted-foreground text-xs">{` · ${done} of ${total} done · ${total - done} left`}</span>
      </p>
      <div className="bg-muted mx-3.5 mb-1 h-1 overflow-hidden rounded-full" aria-hidden>
        <div
          className={cn("ease-std h-full rounded-full transition-[width] duration-300", plan.state === "done" ? "bg-done" : "bg-brand")}
          style={{ width: `${total ? (100 * done) / total : 0}%` }}
        />
      </div>
      <ol ref={list} className="relative flex max-h-75 flex-col gap-0.5 overflow-y-auto px-1.5 pt-1 pb-1.5" data-testid="plan-steps">
        {plan.steps.map((s, i) => {
          const mark = markOf(plan, s.status, i);
          const raised = mark === "now" || mark === "stop";
          return (
            <li
              key={i}
              className={cn(
                "text-ui flex min-h-8 items-center gap-2.5 rounded-control px-2 py-1",
                raised && "bg-background ring-border ring-1",
              )}
              data-mark={mark}
            >
              <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
                <TaskMark mark={mark} fresh={mark === "done" && ticked.current.has(s.title)} />
              </span>
              <span className={cn("min-w-0 flex-1", mark === "done" && "text-muted-foreground", mark === "now" && "font-medium")}>
                {s.title}
                {added.has(i) && (
                  <span className="text-brand bg-brand-soft text-2xs ml-2 rounded-full px-1.5 py-px font-medium">added</span>
                )}
                <span className="sr-only">{`, ${SPOKEN[mark]}`}</span>
              </span>
              {mark === "now" && <TaskClock since={taskStart(plan, s.title)} />}
            </li>
          );
        })}
      </ol>
      {footer}
    </>
  );
}

function TaskMark({ mark, fresh }: { mark: Mark; fresh: boolean }) {
  if (mark === "done")
    return (
      <span
        className={cn("bg-done text-done-foreground grid size-4 place-items-center rounded-full", fresh && "animate-tick-in")}
        data-testid={fresh ? "task-ticked" : undefined}
      >
        <Check className="size-2.5" strokeWidth={3} />
      </span>
    );
  if (mark === "now") return <span className="border-brand-soft border-t-brand size-3.5 animate-spin rounded-full border-2" />;
  return <span className={cn("size-3.5 rounded-full border-[1.5px]", mark === "stop" ? "border-brand" : "border-faint")} />;
}

/** How long the current task has run, counting each second. */
function TaskClock({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="text-muted-foreground shrink-0 font-mono text-2xs tabular-nums" data-testid="task-elapsed">
      {turnDuration(Math.max(0, now - since))}
    </span>
  );
}
