import { derivePlanUi, hasCapability, type SessionView } from "@zwiim/sdk";

import { useHost } from "@/lib/host-context";

import { ContinuedInRow } from "./ContinuedCard";

/**
 * Where the session's plan went once another session took it over, on the
 * composer's top edge. A plan the session still has is the composer's Tasks
 * button. Nothing on a Host without `agent.progress`.
 */
export function PlanStrip({ view, onOpenSession }: { view: SessionView; onOpenSession(id: string): void }) {
  const progress = useHost((s) => hasCapability(s.connection.compat, "agent.progress"));
  if (!progress) return null;
  const ui = derivePlanUi(view);
  return ui.kind === "continued" ? <ContinuedInRow sessionId={ui.sessionId} onOpenSession={onOpenSession} /> : null;
}
