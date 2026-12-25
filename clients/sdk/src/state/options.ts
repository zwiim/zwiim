import { hasCapability, type Compatibility } from "../client/compat";
import { MODE_KIND, type AgentSummary, type ChoiceOption, type ModesOption, type ModeValue, type SessionOptions } from "../types/protocol";

/**
 * The effort a new session of `agent` can choose on `model`; null when that
 * model offers none. Effort belongs to the model (Claude has none on Haiku),
 * so the Host keeps each model's own once it has run there; for a model that
 * hasn't, the agent-wide effort is the best guess.
 */
export function effortFor(agent: AgentSummary, model: string | null | undefined): ChoiceOption | null {
  const known = agent.effort_by_model ?? {};
  if (model != null && Object.prototype.hasOwnProperty.call(known, model)) return known[model] ?? null;
  return agent.options?.effort ?? null;
}

/**
 * The speeds a new session of `agent` can choose on `model`; null when that
 * model offers none. Like effort, it belongs to the model, but unlike effort
 * there is no guess for a model that hasn't run here: its speeds are unknown,
 * and a speed it lacks would do nothing. No model given: the agent's own.
 */
export function speedFor(agent: AgentSummary, model: string | null | undefined): ChoiceOption | null {
  if (model == null) return agent.options?.speed ?? null;
  return agent.speed_by_model?.[model] ?? null;
}

/**
 * Whether a new session of `agent` can turn on fast mode on `model`. Like
 * effort, it belongs to the model; for a model that hasn't run here, the
 * agent-wide option is the best guess.
 */
export function fastFor(agent: AgentSummary, model: string | null | undefined): boolean {
  const known = agent.fast_by_model ?? {};
  if (model != null && Object.prototype.hasOwnProperty.call(known, model)) return known[model] === true;
  return agent.options?.fast != null;
}

/**
 * The agent's own modes in `options`; null when it offers none or the Host
 * predates them (capability `session.native_modes`).
 */
export function modesOf(options: SessionOptions | null | undefined, compat: Compatibility | null): ModesOption | null {
  if (!hasCapability(compat, "session.native_modes")) return null;
  return options?.modes ?? null;
}

/** The mode in effect; null when `modes` does not list it. */
export function currentMode(modes: ModesOption | null): ModeValue | null {
  return modes?.values.find((v) => v.value === modes.current) ?? null;
}

/** The mode that asks before acting (`modes.ask_first`); null when the agent has none. */
export function askFirstMode(modes: ModesOption | null): ModeValue | null {
  return modes?.values.find((v) => v.value === modes.ask_first) ?? null;
}

/** The agent's first mode tagged `kind`; null when none is. */
export function modeOfKind(modes: ModesOption | null, kind: string): ModeValue | null {
  return modes?.values.find((v) => v.kind === kind) ?? null;
}

/**
 * Whether `value` (the current mode by default) is the agent's full-access
 * mode, by the agent's own tag: an untagged mode is never one.
 */
export function isFullAccess(modes: ModesOption | null, value?: string): boolean {
  if (!modes) return false;
  const id = value ?? modes.current;
  return modes.values.some((v) => v.value === id && v.kind === MODE_KIND.fullAccess);
}
