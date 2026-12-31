// The Agents & models page (spec §9.1): which of the host's agents are ready,
// "Manage agents…" for the Agents library (setting up, signing in, keys and
// adding agents), whether agents may delegate, whether they explain their changes, and what a new chat starts with.

import { useEffect } from "react";
import { AgentIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { useController, useHost, useOnline } from "@/lib/host-context";
import { useOpenAgents } from "@/panels/agents/open";
import { ModelsSettings } from "@/settings/models";
import { LoadError, useHostSettings } from "@/settings/host-settings";
import { SettingGroup, SwitchRow } from "@/settings/rows";

/** The setting id of "Manage agents…", where sign-in and keys are now: a link to it marks the button. */
export const AGENT_SIGN_IN = "agent-sign-in";

export const DELEGATION_DESCRIPTION =
  "An agent can hand a task to another agent on this Mac, such as Codex to Claude. Each runs in its own chat and " +
  "uses its own account. Applies to chats started after you change it.";

export const EXPLAIN_CHANGES_TITLE = "Explain each change";
export const EXPLAIN_CHANGES_DESCRIPTION =
  "The agent says what each change does and why, beside it in the Editor. Uses more tokens: a few hundred on every " +
  "turn that changes files. Turning it on applies to chats started after.";

export function AgentsPage({
  hostSettings,
  delegation,
  explainChanges,
}: {
  hostSettings: boolean;
  delegation: boolean;
  explainChanges: boolean;
}) {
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
      {delegation && <DelegationSwitch />}
      {explainChanges && <ExplainChangesSwitch />}
      {hostSettings && <ModelsSettings />}
    </>
  );
}

/** Whether an agent may hand a task to another agent (`delegation.enabled`, unset is off). */
function DelegationSwitch() {
  const online = useOnline();
  const { values, error, update } = useHostSettings();
  return (
    <>
      <SettingGroup title="Delegation" />
      {values ? (
        <SwitchRow
          setting={{ id: "delegation", title: "Let agents delegate", description: DELEGATION_DESCRIPTION }}
          testId="delegation"
          checked={values["delegation.enabled"] === true}
          disabled={!online}
          onChange={(on) => update({ "delegation.enabled": on })}
        />
      ) : (
        <LoadError error={error} />
      )}
    </>
  );
}

/** Whether agents explain their changes (`review.explain_changes`, unset is off). */
function ExplainChangesSwitch() {
  const online = useOnline();
  const { values, error, update } = useHostSettings();
  return (
    <>
      <SettingGroup title="Review" />
      {values ? (
        <SwitchRow
          setting={{ id: "explain-changes", title: EXPLAIN_CHANGES_TITLE, description: EXPLAIN_CHANGES_DESCRIPTION }}
          testId="explain-changes"
          checked={values["review.explain_changes"] === true}
          disabled={!online}
          onChange={(on) => update({ "review.explain_changes": on })}
        />
      ) : (
        <LoadError error={error} />
      )}
    </>
  );
}

/** "Claude Code and Codex are ready", or that none is. */
function readyLine(names: string[]): string {
  if (names.length === 0) return "No agent is ready yet";
  if (names.length === 1) return `${names[0]} is ready`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are ready`;
}
