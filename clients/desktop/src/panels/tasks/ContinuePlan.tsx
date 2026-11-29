import { useRef, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { ZwiimClientError, type AgentType, type SessionView } from "@zwiim/sdk";

import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { errorMessage, useController, useHost, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";

import { offeredAgents } from "../SessionPanel";

export const ROOT_REASON = "Continue needs a worktree. Start a new session from a worktree.";
export const ARCHIVED_REASON = "This worktree was archived. Its tasks can't be continued here.";

/**
 * "Continue with <agent> ▾": a new session, with the session's agent or another, gets the tasks a stopped
 * plan left and the full history (`session.continue_plan`).
 */
export function ContinuePlan({
  view,
  reason,
  onOpenSession,
  onNotice,
  onGone,
}: {
  view: SessionView;
  /** Why Continue cannot run here at all; null when it can. */
  reason: string | null;
  onOpenSession(id: string): void;
  /** What a refused Continue says, for the composer's notice slot; null clears it. */
  onNotice(message: string | null): void;
  /** The Host had nothing to continue: the plan goes until the history says otherwise. */
  onGone(): void;
}) {
  const controller = useController();
  const online = useOnline();
  const plan = view.savedPlan!;
  const own = useHost(
    (s) => Object.values(s.sessionsByWorkspace).flat().find((x) => x.session_id === view.session_id)?.agent ?? plan.agent,
  );
  const agents = useHost((s) => s.agents);
  const ownName = agents?.find((a) => a.agent === own)?.name ?? own;
  const others = offeredAgents(agents ?? []).filter((a) => a.agent !== own && a.available);
  const [pending, setPending] = useState(false);
  const [menu, setMenu] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const busy = pending || !online || reason !== null;

  async function go(agent: AgentType | null) {
    if (pending) return;
    setMenu(false);
    setPending(true);
    onNotice(null);
    let started: string | null = null;
    try {
      const params = agent ? { session_id: view.session_id, agent } : { session_id: view.session_id };
      started = (await controller.client.request("session.continue_plan", params)).session_id;
    } catch (e) {
      setPending(false);
      const code = e instanceof ZwiimClientError ? (e.code as string) : null;
      if (code === "nothing_to_continue") {
        // Another device may have continued it: what the Host holds now
        // decides what shows, and until then the plan stays away.
        onGone();
        controller.openSession(view.session_id);
      } else if (code === "turn_in_progress") {
        // A turn runs: the history read brings the working list, and
        // Continue back once the turn stops short again.
        controller.openSession(view.session_id);
      } else {
        onNotice(
          code === "root_workspace" ? ROOT_REASON : code === "workspace_removed" ? ARCHIVED_REASON : errorMessage(e),
        );
      }
    }
    // On success the button stays busy until the new session opens.
    // Outside the try: a throwing callback is not the Host refusing.
    if (started) onOpenSession(started);
  }

  return (
    <div className="relative flex shrink-0">
      <Button
        size="xs"
        variant="brand"
        className={cn(others.length > 0 && "rounded-r-none")}
        disabled={busy}
        title={reason ?? (online ? "A new session gets the tasks and full history" : "The Host is offline")}
        onClick={() => void go(null)}
      >
        {pending && <Loader2 className="animate-spin" />}
        {`Continue with ${ownName}`}
      </Button>
      {others.length > 0 && (
        <>
          <Button
            ref={trigger}
            size="xs"
            variant="brand"
            className="border-l-brand-foreground/20 rounded-l-none px-1"
            aria-label="Continue with another agent"
            aria-haspopup="menu"
            aria-expanded={menu}
            disabled={busy}
            onClick={() => setMenu((m) => !m)}
          >
            <ChevronDown />
          </Button>
          <Menu open={menu} anchor={trigger} side="top" align="end" label="Continue with" onClose={() => setMenu(false)}>
            {others.map((a) => (
              <MenuItem key={a.agent} onSelect={() => void go(a.agent)}>
                {a.name}
              </MenuItem>
            ))}
          </Menu>
        </>
      )}
    </div>
  );
}
