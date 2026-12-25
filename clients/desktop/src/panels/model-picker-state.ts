import {
  effortFor,
  fastFor,
  speedFor,
  type AgentSummary,
  type ChoiceOption,
  type ModesOption,
  type OptionsRequest,
  type OptionValue,
  type SessionOptions,
} from "@zwiim/sdk";
import { modelEffort, modelFast } from "../lib/prefs";

export interface ModelRow {
  value: string;
  label: string;
  description: string | null;
  effort: string | null;
  fast: boolean | null;
}

function models(agent: AgentSummary): OptionValue[] {
  return agent.options?.model?.values ?? [];
}

function resolveEffort(agent: AgentSummary, model: string, remembered: string | null): string | null {
  const effort = effortFor(agent, model);
  return remembered && effort?.values.some((v) => v.value === remembered) ? remembered : (effort?.current ?? null);
}

function resolveFast(agent: AgentSummary, model: string): boolean | null {
  return fastFor(agent, model) ? modelFast({ agent: agent.agent, model }) : null;
}

function matches(model: OptionValue, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [model.label, model.value, model.description ?? ""].some((s) => s.toLowerCase().includes(q));
}

/** The agent's models that match `query` (all of them for none), each with the effort and fast mode a pick runs at. */
export function modelRows(agent: AgentSummary, query: string): ModelRow[] {
  return models(agent)
    .filter((m) => matches(m, query))
    .map((m): ModelRow => {
      const effort = resolveEffort(agent, m.value, modelEffort({ agent: agent.agent, model: m.value }));
      return { value: m.value, label: m.label, description: m.description, effort, fast: resolveFast(agent, m.value) };
    });
}

/** A context window in tokens, short: `1M`, `200K`. */
export function contextText(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

/** Where `query` first occurs in `text`, case-insensitively: `[start, end)`, or null. */
export function matchRange(text: string, query: string): [number, number] | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const at = text.toLowerCase().indexOf(q);
  return at < 0 ? null : [at, at + q.length];
}

export interface SearchGroup {
  agent: AgentSummary;
  /** Empty for an agent whose models are not known yet (its name matched). */
  rows: ModelRow[];
}

/**
 * Search results by agent, the one in use first: the models whose name, id or
 * purpose match, or all of an agent's models when its name matches.
 * Unavailable agents have none.
 */
export function searchGroups(agents: AgentSummary[], inUse: string, query: string): SearchGroup[] {
  if (!query.trim()) return [];
  const groups = agents
    .filter((a) => a.available)
    .flatMap((a): SearchGroup[] => {
      const named = matchRange(a.name, query) !== null;
      const rows = modelRows(a, named ? "" : query);
      return rows.length || (named && !a.options) ? [{ agent: a, rows }] : [];
    });
  return [...groups.filter((g) => g.agent.agent === inUse), ...groups.filter((g) => g.agent.agent !== inUse)];
}

export interface SettingRow {
  /** `plan` is Codex's plan switch: its value is what a pick turns it to (`true` / `false`). */
  kind: "mode" | "plan" | "effort" | "fast";
  value: string;
  label: string;
  description: string | null;
}

/** The settings of the chat in use that match `query`: the agent's own modes, its plan switch, the thinking levels its model offers, Fast. */
export function settingRows(options: SessionOptions, query: string): SettingRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hit = (...texts: string[]) => texts.some((t) => t.toLowerCase().includes(q));
  const rows: SettingRow[] = [];
  for (const m of options.modes?.values ?? []) {
    if (hit(`${m.label} mode`, m.description ?? "")) rows.push({ kind: "mode", value: m.value, label: m.label, description: m.description });
  }
  if (options.plan != null && hit("Plan")) rows.push({ kind: "plan", value: String(!options.plan), label: "Plan", description: null });
  for (const v of options.effort?.values ?? []) {
    if (hit(`${v.label} thinking`)) rows.push({ kind: "effort", value: v.value, label: v.label, description: null });
  }
  if (options.fast != null && hit("Fast speed")) rows.push({ kind: "fast", value: "fast", label: "Fast", description: null });
  return rows;
}

/** Every level in `lists`, each list's order kept: a level one list has between two others goes there. */
export function mergeLevels(lists: OptionValue[][]): OptionValue[] {
  const out: OptionValue[] = [];
  for (const list of lists) {
    let at = -1;
    for (const v of list) {
      const found = out.findIndex((o) => o.value === v.value);
      if (found >= 0) at = found;
      else out.splice(++at, 0, v);
    }
  }
  return out;
}

export interface ThinkingLevel {
  value: string;
  label: string;
  /** Why the model can't use it; null where it can. */
  reason: string | null;
}

/** The Thinking control: the levels on offer, or a line saying why there are none. */
export type Thinking = { levels: ThinkingLevel[]; note: string | null } | { levels: null; note: string };

/**
 * The thinking levels to offer on `model`. `own` is the model's own list where it is known (null: it has
 * none), undefined where it is not (it has not run here): then the agent-wide list stands in, all of it
 * open and with no "tops out" note. A known list shows every level the agent offers on any model, with
 * the ones this model lacks closed and the reason given.
 */
export function thinkingFor(
  agent: AgentSummary,
  agentName: string,
  model: { value: string; label: string } | null,
  own: { values: OptionValue[] } | null | undefined,
): Thinking {
  const byModel = Object.values(agent.effort_by_model ?? {}).flatMap((o) => (o ? [o.values] : []));
  const all = mergeLevels([...(own ? [own.values] : []), agent.options?.effort?.values ?? [], ...byModel]);
  if (!all.length) return { levels: null, note: `Set by ${agentName}` };
  if (own === undefined) {
    const guess = agent.options?.effort?.values ?? [];
    return guess.length
      ? { levels: guess.map((v) => ({ value: v.value, label: v.label, reason: null })), note: null }
      : { levels: null, note: `Set by ${agentName}` };
  }
  const name = model?.label ?? "This model";
  if (!own?.values.length) return { levels: null, note: `${name} has no thinking levels` };
  const offered = new Set(own.values.map((v) => v.value));
  const top = all.reduce((last, v, i) => (offered.has(v.value) ? i : last), -1);
  const levels = all.map((v, i) => ({
    value: v.value,
    label: v.label,
    reason: offered.has(v.value) ? null : i > top ? `${name} tops out at ${all[top]!.label}` : `${name} has no ${v.label}`,
  }));
  return { levels, note: levels.find((l) => l.reason)?.reason ?? null };
}

/**
 * A new chat's speed: the one picked while the model offers it, else the one the Host says a new chat
 * starts at (`current`: the agent's own config's, else its default). `send` is the pick, the only speed
 * a new chat asks for; the Host applies its own start speed.
 */
export function startSpeed(offered: ChoiceOption | null, pick: string | undefined): { shown: ChoiceOption | null; send?: string } {
  if (!offered?.values.length) return { shown: null };
  const send = offered.values.some((v) => v.value === pick) ? pick : undefined;
  return { shown: { ...offered, current: send ?? offered.current }, send };
}

/** What was picked for a new chat while viewing its agent; the rest comes from the agent and this client. */
export interface Draft {
  model?: string;
  effort?: string;
  /** One of the agent's own modes, by id. */
  mode_id?: string;
  /** Codex's plan switch. */
  plan?: boolean;
  fast?: boolean;
  /** One of the agent's own speeds. */
  speed?: string;
}

export interface NewChat {
  model: OptionValue | null;
  thinking: Thinking;
  effort: string | null;
  /** The agent's own modes, the picked one current. */
  modes: ModesOption | null;
  /** Codex's plan switch; null without one. */
  plan: boolean | null;
  fast: boolean | null;
  /** The model's own speeds, the one the chat starts at current; null without any. */
  speed: ChoiceOption | null;
  /** What the new chat starts with. */
  request: OptionsRequest;
}

/**
 * The settings a new chat with `target` starts with: the model picked (else the agent's own), the
 * thinking level picked if the model has it (else the one remembered for the model, else its own),
 * and Fast as picked (else as last chosen on the model) where the model has it. A mode is sent only
 * when one was picked; otherwise the agent's own shows and the Host's start defaults apply.
 */
export function newChatFor(target: AgentSummary, draft: Draft): NewChat {
  const value = draft.model ?? target.options?.model?.current ?? null;
  const model = value ? (target.options?.model?.values.find((m) => m.value === value) ?? { value, label: value, description: null }) : null;
  const byModel = target.effort_by_model ?? {};
  const own = model && Object.prototype.hasOwnProperty.call(byModel, model.value) ? byModel[model.value] : undefined;
  const thinking = thinkingFor(target, target.name, model, own);
  const open = thinking.levels?.filter((l) => !l.reason).map((l) => l.value) ?? [];
  const usual = model ? resolveEffort(target, model.value, modelEffort({ agent: target.agent, model: model.value })) : null;
  const effort = [draft.effort, usual].find((v): v is string => !!v && open.includes(v)) ?? open[0] ?? null;
  const offered = target.options?.modes ?? null;
  const picked = offered && draft.mode_id && offered.values.some((v) => v.value === draft.mode_id) ? draft.mode_id : undefined;
  const modes = offered?.values.length ? { ...offered, current: picked ?? offered.current } : null;
  const advertisedPlan = target.options?.plan ?? null;
  const plan = advertisedPlan === null ? null : (draft.plan ?? advertisedPlan);
  const fast = model && fastFor(target, model.value) ? (draft.fast ?? modelFast({ agent: target.agent, model: model.value })) : null;
  const request: OptionsRequest = {};
  if (model) request.model = model.value;
  if (model && effort) request.effort = effort;
  if (picked && picked !== offered?.current) request.mode_id = picked;
  if (advertisedPlan !== null && draft.plan !== undefined) request.plan = draft.plan;
  if (fast != null) request.fast = fast;
  const speed = startSpeed(model ? speedFor(target, model.value) : (target.options?.speed ?? null), draft.speed);
  if (speed.send) request.speed = speed.send;
  return { model, thinking, effort, modes, plan, fast, speed: speed.shown, request };
}
