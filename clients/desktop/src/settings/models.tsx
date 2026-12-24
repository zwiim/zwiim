// What a new chat starts with on the host, on the Agents & models page — which agent, and
// each agent's model, effort and mode. The host keeps these, so a chat started
// from a phone starts the same way as one started here.

import { useEffect } from "react";
import { effortFor, MODE_KIND, modeOfKind, type AgentSummary, type AgentType, type HostSettingKey } from "@zwiim/sdk";
import { useController, useHost, useOnline } from "@/lib/host-context";
import { LoadError, useHostSettings, type HostValues } from "@/settings/host-settings";
import { SelectRow, SettingGroup, SettingRow } from "@/settings/rows";

/**
 * The agents whose model, effort and mode the host keeps a default for. `asksFirst`: unset, a new chat
 * starts on the agent's first ask-first mode (Claude Code's Manual), so that is what unset shows.
 */
const PER_AGENT: { agent: AgentType; effortLabel: string; asksFirst: boolean }[] = [
  { agent: "claude_code", effortLabel: "Effort", asksFirst: true },
  { agent: "codex", effortLabel: "Thinking level", asksFirst: false },
];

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
      {PER_AGENT.map(({ agent, effortLabel, asksFirst }) => {
        const summary = agents?.find((a) => a.agent === agent);
        return summary ? (
          <AgentDefaultsRows
            key={agent}
            summary={summary}
            effortLabel={effortLabel}
            asksFirst={asksFirst}
            model={text(values[`defaults.${agent}.model` as HostSettingKey])}
            effort={text(values[`defaults.${agent}.effort` as HostSettingKey])}
            mode={text(values[`defaults.${agent}.mode` as HostSettingKey])}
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
 * One agent's model, effort and mode, from what the agent offers on the host.
 * The host reads that before the agent's first chat; until it has, or while
 * the agent cannot run, there is nothing to choose from. Effort is the
 * chosen model's own, so a model without the chosen effort clears it. The
 * mode is one of the agent's own; unset, a new chat starts in the agent's own
 * start mode, which for `asksFirst` is its first ask-first mode, shown as such
 * (choosing it again writes nothing).
 */
function AgentDefaultsRows({
  summary,
  effortLabel,
  asksFirst,
  model,
  effort,
  mode,
  disabled,
  onChange,
}: {
  summary: AgentSummary;
  effortLabel: string;
  asksFirst: boolean;
  model: string | null;
  effort: string | null;
  mode: string | null;
  disabled: boolean;
  onChange(patch: { model?: string | null; effort?: string | null; mode?: string | null }): Promise<unknown>;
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
  const modes = summary.options.modes ?? null;
  // Unset shows as the agent's first ask-first mode where a new chat starts there.
  const startMode = asksFirst ? (modeOfKind(modes, MODE_KIND.standard)?.value ?? null) : null;
  const unset = startMode ?? UNSET;
  const shownMode = mode && modes?.values.some((v) => v.value === mode) ? mode : unset;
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
      {modes && (
        <SelectRow
          setting={{ id: `${summary.agent}-mode`, title: `${summary.name} mode` }}
          value={shownMode}
          disabled={disabled}
          onChange={(v) => onChange({ mode: v === unset ? null : v })}
          options={[
            ...(startMode === null ? [{ value: UNSET, label: "Agent's default" }] : []),
            ...modes.values.map((v) => ({ value: v.value, label: v.label, title: v.description ?? undefined })),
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
