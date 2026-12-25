import { WAITING_LABEL } from "@/constants";
import { cn } from "@/lib/utils";
import type { SessionState } from "@/lib/session-state";
import { WorkingMark } from "./WorkingMark";

/** A chat's state is shape, colour and a word, never colour alone: an amber diamond waits on you, a red dot failed, the snake works. */
const STATES: Record<Exclude<SessionState, "idle">, { label: string; mark: string | null }> = {
  working: { label: "Working", mark: null },
  "needs you": { label: WAITING_LABEL, mark: "bg-warn rotate-45" },
  failed: { label: "Failed", mark: "bg-destructive rounded-full" },
};

/** The word for a session state that needs showing; none while it is idle. */
export function statusLabel(state: SessionState): string | null {
  return state === "idle" ? null : STATES[state].label;
}

/** The mark for a session state that needs showing; nothing while it is idle. The word reads to a screen reader and shows as the tooltip. */
export function StatusMark({ state, className }: { state: SessionState; className?: string }) {
  if (state === "idle") return null;
  const { label, mark } = STATES[state];
  return (
    <span className={cn("inline-grid shrink-0 place-items-center", className)} title={label}>
      {mark === null ? <WorkingMark /> : <span className={cn("size-2", mark)} aria-hidden />}
      <span className="sr-only">{label}</span>
    </span>
  );
}
