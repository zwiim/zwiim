import { useRef, useState } from "react";
import { ListChecks } from "lucide-react";

import { Popover } from "@/components/ui/popover";
import { useHost } from "@/lib/host-context";

import { madePlan } from "./plan";
import { TaskPanel } from "./TaskList";

/**
 * "Made a plan · 6 tasks", kept in the transcript where the plan was made: it opens the same task list
 * the composer's Tasks button does, there in the chat. It reads the session itself, so the history row
 * that holds it does not redraw as the plan moves.
 */
export function PlanRow({
  sessionId,
  side = "bottom",
  className,
}: {
  sessionId: string;
  /** Under the running turn, at the chat's foot, it opens upward. */
  side?: "top" | "bottom";
  className?: string;
}) {
  const view = useHost((s) => s.sessions[sessionId]);
  const plan = madePlan(view);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!plan) return null;
  const n = plan.steps.length;
  return (
    <div className={className} data-testid="plan-row">
      <span className="relative inline-flex">
        <button
          ref={button}
          type="button"
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 rounded-control -mx-1 flex items-center gap-1.5 px-1 text-ui transition-colors duration-120 outline-none focus-visible:ring-2"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <ListChecks className="size-3.5 shrink-0" aria-hidden />
          {`Made a plan · ${n} ${n === 1 ? "task" : "tasks"}`}
        </button>
        <Popover
          open={open}
          anchor={button}
          side={side}
          align="start"
          label="Tasks"
          onClose={() => setOpen(false)}
          className="w-100 max-w-[calc(100vw-2rem)]"
        >
          <TaskPanel plan={plan} />
        </Popover>
      </span>
    </div>
  );
}
