// The Agents & models page: which of the host's agents are ready, setting up
// the others (`agent.setup`, with progress per agent), "Manage agents…" for
// signing in and keys (today's agents UI, until the Agents library ships), and
// what a new chat starts with.

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { useController, useHost } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { AgentSetupRow, AgentsSettings } from "@/panels/Agents";
import { ModelsSettings } from "@/settings/models";
import { SettingGroup } from "@/settings/rows";

export function AgentsPage({ remote, hostSettings }: { remote: boolean; hostSettings: boolean }) {
  const controller = useController();
  const agents = useHost((s) => s.agents);
  const [manage, setManage] = useState(false);

  useEffect(() => {
    controller.refreshAgents().catch(() => {});
  }, [controller]);

  const ready = (agents ?? []).filter((a) => a.available);
  const notDownloaded = (agents ?? []).filter((a) => a.adapter && !a.adapter.installed);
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
          <Button
            size="sm"
            variant={manage ? "outline" : "brand"}
            aria-expanded={manage}
            aria-controls="settings-manage-agents"
            onClick={() => setManage((m) => !m)}
          >
            Manage agents…
            <ChevronDown className={cn("transition-transform duration-200 ease-std", manage && "rotate-180")} />
          </Button>
        </div>
        {notDownloaded.length > 0 && (
          <div className="flex flex-col">
            {notDownloaded.map((a) => (
              <AgentSetupRow key={a.agent} summary={a} remote={remote} />
            ))}
          </div>
        )}
        {manage && (
          <div id="settings-manage-agents" className="flex flex-col gap-3 rounded-card border p-3">
            <AgentsSettings remote={remote} />
          </div>
        )}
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
