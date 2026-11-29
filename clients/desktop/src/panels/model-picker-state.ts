import { effortFor, fastFor, type AgentSummary, type OptionValue, type SessionMode, type SessionOptions } from "@zwiim/sdk";
import { modelEffort, modelFast, type ModelRef } from "../lib/prefs";
import { MODE_LABEL } from "./OptionsBar";

export interface QuickRow {
  ref: ModelRef;
  label: string;
  effort: string | null;
  /** Whether a pick turns fast mode on; null where the model offers none. */
  fast: boolean | null;
  favorite: boolean;
}

export interface ModelRow {
  value: string;
  label: string;
  description: string | null;
  effort: string | null;
  fast: boolean | null;
}

const COLLAPSED_ROWS = 5;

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

/** Favorites first, then the most recent models that are not favorites. */
export function quickRows(
  agents: AgentSummary[],
  favorites: ModelRef[],
  recents: (ModelRef & { effort: string | null })[],
  maxRecent = 2,
): QuickRow[] {
  const rowFor = (ref: ModelRef, effort: string | null, favorite: boolean): QuickRow[] => {
    const found = agents.find((a) => a.agent === ref.agent && models(a).some((m) => m.value === ref.model));
    const option = found && models(found).find((m) => m.value === ref.model);
    return found && option
      ? [{ ref: { agent: ref.agent, model: ref.model }, label: option.label, effort: resolveEffort(found, ref.model, effort), fast: resolveFast(found, ref.model), favorite }]
      : [];
  };
  const isFavorite = (ref: ModelRef) => favorites.some((f) => f.agent === ref.agent && f.model === ref.model);
  const favoriteRows = favorites.flatMap((f) => rowFor(f, modelEffort(f), true));
  const recentRows = recents.filter((r) => !isFavorite(r)).flatMap((r) => rowFor(r, r.effort, false));
  return [...favoriteRows, ...recentRows.slice(0, maxRecent)];
}

function matches(model: OptionValue, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [model.label, model.value, model.description ?? ""].some((s) => s.toLowerCase().includes(q));
}

export function matchCount(agent: AgentSummary, query: string): number {
  return models(agent).filter((m) => matches(m, query)).length;
}

export function modelRows(agent: AgentSummary, query: string, expanded: boolean): { rows: ModelRow[]; more: number } {
  const found = models(agent).filter((m) => matches(m, query));
  const capped = !query.trim() && !expanded && found.length > COLLAPSED_ROWS;
  const shown = capped ? found.slice(0, COLLAPSED_ROWS) : found;
  const rows = shown.map((m): ModelRow => {
    const effort = resolveEffort(agent, m.value, modelEffort({ agent: agent.agent, model: m.value }));
    return { value: m.value, label: m.label, description: m.description, effort, fast: resolveFast(agent, m.value) };
  });
  return { rows, more: found.length - shown.length };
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
      const rows = modelRows(a, named ? "" : query, true).rows;
      return rows.length || (named && !a.options) ? [{ agent: a, rows }] : [];
    });
  return [...groups.filter((g) => g.agent.agent === inUse), ...groups.filter((g) => g.agent.agent !== inUse)];
}

/** What each mode means, in a few words. */
export const MODE_MEANING: Record<SessionMode, string> = {
  normal: "Asks before edits",
  plan: "Plans, edits nothing",
  unattended: "Runs without asking",
};

export interface SettingRow {
  kind: "mode" | "effort" | "fast";
  value: string;
  label: string;
  description: string | null;
}

/** The settings of the chat in use that match `query`: its modes, the thinking levels its model offers, Fast. */
export function settingRows(options: SessionOptions, query: string): SettingRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hit = (...texts: string[]) => texts.some((t) => t.toLowerCase().includes(q));
  const rows: SettingRow[] = [];
  for (const m of options.mode?.available ?? []) {
    if (hit(`${MODE_LABEL[m]} mode`, MODE_MEANING[m])) rows.push({ kind: "mode", value: m, label: MODE_LABEL[m], description: MODE_MEANING[m] });
  }
  for (const v of options.effort?.values ?? []) {
    if (hit(`${v.label} thinking`)) rows.push({ kind: "effort", value: v.value, label: v.label, description: null });
  }
  if (options.fast != null && hit("Fast speed")) rows.push({ kind: "fast", value: "fast", label: "Fast", description: null });
  return rows;
}
