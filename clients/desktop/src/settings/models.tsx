// What a new chat starts with on the host, on the Agents & models page — which agent, in
// which mode, and each agent's model and effort. The host keeps these, so a
// chat started from a phone starts the same way as one started here.

import { useEffect } from "react";
import { effortFor, type AgentSummary, type AgentType, type HostSettingKey, type SessionMode } from "@zwiim/sdk";
import { useController, useHost, useOnline } from "@/lib/host-context";
import { LoadError, useHostSettings, type HostValues } from "@/settings/host-settings";
import { SegmentedRow, SelectRow, SettingGroup, SettingRow } from "@/settings/rows";

/** The agents whose model and effort the host keeps a default for. */
const PER_AGENT: { agent: AgentType; effortLabel: string }[] = [
  { agent: "claude_code", effortLabel: "Effort" },
  { agent: "codex", effortLabel: "Thinking level" },
];

const MODES: SessionMode[] = ["normal", "plan", "unattended"];

/** The Host-wide default mode's names, until per-agent modes replace it. */
const MODE_LABEL: Record<SessionMode, string> = { normal: "Ask", plan: "Plan", unattended: "Auto" };

/** The mode a new chat starts in while none is chosen. */
const DEFAULT_MODE: SessionMode = "unattended";

/** While the host reads an agent's models, how often to ask again. */
const LEARN_POLL_MS = 2000;

/** What an unset choice shows; the select's value for it is "". */
const UNSET = "";

type Values = HostValues;

export function ModelsSettings() {
  const controller = useController();
  const online = useOnline();
  const agents = useHost((s) => s.agents);
  const { values, error, update: save } = useHostSettings();

  useEffect(() => {
    // What each agent offers comes with the agent list.
    controller.refreshAgents().catch(() => {});
  }, [controller]);

  // An agent the host can run but has not read the models of yet: the host
  // is reading them now (asking for the agent list starts it), so ask again
  // until they arrive.
  const learning = PER_AGENT.some(({ agent }) => {
    const a = agents?.find((x) => x.agent === agent);
    return !!a?.available && !a.options;
  });
  useEffect(() => {
    if (!learning) return;
    const t = setInterval(() => void controller.refreshAgents().catch(() => {}), LEARN_POLL_MS);
    return () => clearInterval(t);
  }, [learning, controller]);

  // New chats read the defaults from the agent list.
  const update = (patch: Values) => save(patch).then(() => controller.refreshAgents());

  if (!values) return <LoadError error={error} />;
  const value = (key: HostSettingKey) => text(values[key]) ?? UNSET;
  const set = (key: HostSettingKey, v: string) => update({ [key]: v === UNSET ? null : v });
  const usable = (agents ?? []).filter((a) => a.available || a.agent === values["defaults.agent"]);
  // Unset is the host's default mode, Auto: choosing Auto keeps it unset.
  const mode = (text(values["defaults.mode"]) as SessionMode | null) ?? DEFAULT_MODE;

  return (
    <>
      <SettingGroup title="New chats start with" />
      <p className="text-muted-foreground text-xs">
        On the host, from this computer or any other device. A chat can still change them.
      </p>
      <SelectRow
        setting={{ id: "default-agent", title: "Agent" }}
        value={value("defaults.agent")}
        disabled={!online}
        onChange={(v) => set("defaults.agent", v)}
        options={[
          { value: UNSET, label: "First available" },
          ...usable.map((a) => ({ value: a.agent, label: a.name })),
        ]}
      />
      <SegmentedRow
        setting={{
          id: "default-mode",
          title: "Mode",
          description: "Plan has the agent propose a plan before it changes anything.",
        }}
        value={mode}
        disabled={!online}
        onChange={(m) => set("defaults.mode", m === DEFAULT_MODE ? UNSET : m)}
        options={MODES.map((m) => ({ value: m, label: MODE_LABEL[m] }))}
      />
      {PER_AGENT.map(({ agent, effortLabel }) => {
        const summary = agents?.find((a) => a.agent === agent);
        return summary ? (
          <AgentDefaultsRows
            key={agent}
            summary={summary}
            effortLabel={effortLabel}
            model={text(values[`defaults.${agent}.model` as HostSettingKey])}
            effort={text(values[`defaults.${agent}.effort` as HostSettingKey])}
            disabled={!online}
            onChange={(patch) =>
              update(
                Object.fromEntries(Object.entries(patch).map(([k, v]) => [`defaults.${agent}.${k}`, v])) as Values,
              )
            }
          />
        ) : null;
      })}
    </>
  );
}

/**
 * One agent's model and effort, from what the agent offers on the host. The
 * host reads that before the agent's first chat; until it has, or while the
 * agent cannot run, there is nothing to choose from. Effort is the
 * chosen model's own, so a model without the chosen effort clears it.
 */
function AgentDefaultsRows({
  summary,
  effortLabel,
  model,
  effort,
  disabled,
  onChange,
}: {
  summary: AgentSummary;
  effortLabel: string;
  model: string | null;
  effort: string | null;
  disabled: boolean;
  onChange(patch: { model?: string | null; effort?: string | null }): Promise<unknown>;
}) {
  const offered = summary.options?.model;
  if (!summary.options || !offered) {
    return (
      <SettingRow setting={{ id: `${summary.agent}-model`, title: `${summary.name} model` }}>
        <span className="text-muted-foreground text-xs">
          {summary.available ? `Reading ${summary.name}'s models…` : `Set up ${summary.name} to choose`}
        </span>
      </SettingRow>
    );
  }
  const efforts = (m: string | null) => effortFor(summary, m ?? offered.current);
  const shownEffort = efforts(model);
  return (
    <>
      <SelectRow
        setting={{ id: `${summary.agent}-model`, title: `${summary.name} model` }}
        value={model ?? UNSET}
        disabled={disabled}
        onChange={(v) => {
          const next = v === UNSET ? null : v;
          const keeps = !effort || !!efforts(next)?.values.some((o) => o.value === effort);
          return onChange(keeps ? { model: next } : { model: next, effort: null });
        }}
        options={[
          { value: UNSET, label: "Agent's default" },
          ...offered.values.map((v) => ({ value: v.value, label: v.label, title: v.description ?? undefined })),
        ]}
      />
      {shownEffort && (
        <SelectRow
          setting={{ id: `${summary.agent}-effort`, title: `${summary.name} ${effortLabel.toLowerCase()}` }}
          value={effort ?? UNSET}
          disabled={disabled}
          onChange={(v) => onChange({ effort: v === UNSET ? null : v })}
          options={[
            { value: UNSET, label: "Model's default" },
            ...shownEffort.values.map((v) => ({ value: v.value, label: v.label, title: v.description ?? undefined })),
          ]}
        />
      )}
    </>
  );
}

/** A setting the models page keeps as text; anything else reads as unset. */
function text(v: Values[string]): string | null {
  return typeof v === "string" ? v : null;
}
