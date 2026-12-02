import { isSessionWorking, type SessionSummary, type SessionView } from "@zwiim/sdk";

/** What a session asks of the person right now: the one word its tab and its live announcement share. */
export type SessionState = "working" | "needs you" | "failed" | "idle";

/** A question or approval waits first, then work under way, then a failure; otherwise the session is idle. */
export function sessionState(summary: SessionSummary | undefined, view?: SessionView): SessionState {
  if (view?.pendingRequest) return "needs you";
  const working = summary ? isSessionWorking(summary, view) : view?.attach === "live" && view.agentStatus === "prompting";
  if (working) return "working";
  if (view?.lastError || view?.attach === "error") return "failed";
  return "idle";
}

/** The dot a session tab shows before its title; idle shows none. */
export const STATE_DOT: Record<SessionState, string | null> = {
  working: "bg-brand motion-safe:animate-pulse",
  "needs you": "bg-warn",
  failed: "bg-destructive",
  idle: null,
};
