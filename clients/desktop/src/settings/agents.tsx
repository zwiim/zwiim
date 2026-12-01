// The Agents & models page (spec §9.1): which of the host's agents are ready,
// "Manage agents…" for the Agents library (setting up, signing in, keys and
// adding agents), and what a new chat starts with.

import { useEffect } from "react";
import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { useController, useHost } from "@/lib/host-context";
import { useOpenAgents } from "@/panels/agents/open";
import { ModelsSettings } from "@/settings/models";
import { SettingGroup } from "@/settings/rows";

/** The setting id of "Manage agents…", where sign-in and keys are now: a link to it marks the button. */
export const AGENT_SIGN_IN = "agent-sign-in";

export function AgentsPage({ hostSettings }: { hostSettings: boolean }) {
  const controller = useController();
  const agents = useHost((s) => s.agents);
  const openAgents = useOpenAgents();

  useEffect(() => {
    controller.refreshAgents().catch(() => {});
  }, [controller]);

  const ready = (agents ?? []).filter((a) => a.available);
  const others = (agents ?? []).length - ready.length;

  return (
    <>
      <SettingGroup title="Your agents" />
      <section className="flex flex-col gap-3 py-3" data-setting-id="agents-summary" tabIndex={-1}>
        <div className="bg-card flex items-center gap-3 rounded-card border p-3">
          {ready.length > 0 && (
            <div className="flex shrink-0 -space-x-1.5" aria-hidden>
              {ready.slice(0, 4).map((a) => (
                <AgentIcon key={a.agent} agent={a.agent} name={a.name} />
              ))}
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-ui font-medium" data-testid="agents-ready">
              {agents === null ? "Looking for agents…" : readyLine(ready.map((a) => a.name))}
            </span>
            {others > 0 && (
              <span className="text-muted-foreground text-xs">
                {others === 1 ? "1 more works" : `${others} more work`} with Zwiim: set up, sign in or add a key in one
                place.
              </span>
            )}
          </div>
          {openAgents && (
            <div className="shrink-0" data-setting-id={AGENT_SIGN_IN} tabIndex={-1}>
              <Button size="sm" variant="brand" aria-haspopup="dialog" onClick={() => openAgents()}>
                Manage agents…
              </Button>
            </div>
          )}
        </div>
      </section>
      {hostSettings && <ModelsSettings />}
    </>
  );
}

/** "Claude Code and Codex are ready", or that none is. */
function readyLine(names: string[]): string {
  if (names.length === 0) return "No agent is ready yet";
  if (names.length === 1) return `${names[0]} is ready`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are ready`;
}
