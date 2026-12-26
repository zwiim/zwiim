import type { WorkspaceBusyDetails } from "@zwiim/sdk";
import { plural } from "@/lib/utils";

/** "2 agents running, 1 terminal open — stop them to archive." */
export function busyMessage(d: WorkspaceBusyDetails, verb = "archive"): string {
  const parts = [
    d.live_sessions > 0 && `${plural(d.live_sessions, "agent", "agents")} running`,
    d.terminals > 0 && `${plural(d.terminals, "terminal", "terminals")} open`,
  ].filter(Boolean);
  const one = d.live_sessions + d.terminals === 1;
  return `${parts.join(", ") || "Work is still running"} — stop ${one ? "it" : "them"} to ${verb}.`;
}
