// A session's controls on the phone (DESIGN.md, Screen 5): the model, effort
// and mode the Host reports for it, changed one at a time between turns the
// way Desktop changes them, and the context figures the agent reported. Nothing
// here knows which agent runs: every choice, label and number is the Host's,
// and a figure the agent didn't report says so instead of being estimated.

import {
  contextFraction,
  contextLeft,
  currentMode,
  isClientError,
  isFullAccess,
  type AgentSummary,
  type ChoiceOption,
  type ModesOption,
  type OptionValue,
  type OptionsRequest,
  type SessionOptions,
  type SessionView,
} from "@zwiim/sdk";
import { COPY } from "../constants";
import { choiceLabel } from "./start";

/** The agent's own name for a session's agent (`claude_code` → "Claude Code"). */
export function agentName(agents: readonly AgentSummary[] | null, agent: string | null | undefined): string | null {
  if (!agent) return null;
  return agents?.find((a) => a.agent === agent)?.name ?? agent;
}

/** One option changed on its own, as Desktop sends it: a new model never carries the old model's effort. */
export type OptionChange =
  | { model: string }
  | { effort: string }
  | { speed: string }
  | { mode_id: string }
  | { plan: boolean }
  | { fast: boolean };

export function changeRequest(change: OptionChange): OptionsRequest {
  return { ...change };
}

/** Whether the options can change now, and why not. */
export type Editable = { ok: true } | { ok: false; reason: string };

export function optionsEditable({
  options,
  connected,
  running,
  changing,
  hostName,
}: {
  options: SessionOptions | null;
  connected: boolean;
  running: boolean;
  changing: boolean;
  hostName: string;
}): Editable {
  if (!connected) return { ok: false, reason: `Not connected to ${hostName}.` };
  if (!options) return { ok: false, reason: "The agent's options show once it reports them." };
  if (running) return { ok: false, reason: "Change these when the agent finishes its turn." };
  if (changing) return { ok: false, reason: "Changing…" };
  return { ok: true };
}

/** Why a change failed, and what to do. The options shown are the Host's either way. */
export function optionsError(e: unknown, hostName: string): string {
  if (isClientError(e, "turn_in_progress")) return "The agent is still working. Change this when it finishes.";
  if (isClientError(e, "option_unavailable")) return "The agent doesn't offer that now. Choose again.";
  if (isClientError(e, "session_not_live")) return "The agent stopped. Send a message to start it again.";
  if (isClientError(e, "unknown_outcome")) return "Not sure that changed. Refreshed from your Mac.";
  if (isClientError(e, "network") || isClientError(e, "timeout")) return `Not connected to ${hostName}. Try again when it's back.`;
  return "Couldn't change that. Try again.";
}

/** The composer's one options chip: the agent's mode (needs-you color in its full-access mode) and its text. */
export interface OptionChips {
  mode: { label: string; fullAccess: boolean } | null;
  /** `Manual · Opus 5 · High`; effort only while the model offers one. */
  text: string | null;
}

/** A model or effort as shown: the agent's label, the raw value it no longer lists, or "Default". */
function shownValue(option: ChoiceOption): string {
  return option.current === "" ? "Default" : choiceLabel(option, option.current);
}

/** The chip for `options`, with `modes` the agent's own (null on a Host that doesn't report them). */
export function optionChips(options: SessionOptions | null, modes: ModesOption | null): OptionChips {
  const current = currentMode(modes);
  const mode = current ? { label: current.label, fullAccess: isFullAccess(modes) } : null;
  const parts: string[] = [];
  if (mode) parts.push(mode.label);
  if (options?.model) parts.push(shownValue(options.model));
  if (options?.effort) parts.push(shownValue(options.effort));
  // The agent's own speed, only when not its default (its first).
  const speed = options?.speed;
  if (speed && speed.current !== speed.values[0]?.value) parts.push(shownValue(speed));
  return { mode, text: parts.length > 0 ? parts.join(" · ") : null };
}

/** Whether the agent offers its own speeds on the session's model: more than one to choose from. */
export function speedChoosable(options: SessionOptions | null): boolean {
  return (options?.speed?.values.length ?? 0) > 1;
}

/** The agent's full-access mode turns approvals off, so the phone asks first; by the agent's own tag only. */
export function needsConfirm(change: OptionChange, modes: ModesOption | null): boolean {
  return "mode_id" in change && isFullAccess(modes, change.mode_id);
}

/** The question before turning on the agent's full-access mode `label`. */
export function confirmTitle(label: string): string {
  return `${COPY.turnOn} ${label}?`;
}

/** The values matching a search by name, id or description, in the agent's order. */
export function filterChoices(values: readonly OptionValue[], query: string): OptionValue[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...values];
  return values.filter((v) => [v.label, v.value, v.description ?? ""].some((s) => s.toLowerCase().includes(q)));
}

/** What a model search with no results says. */
export function noModelMatch(query: string): string {
  return `No models match “${query.trim()}”.`;
}

/**
 * The composer's round buttons: stop while a turn runs, and send beside it
 * once there is something to send (a steer), else send alone.
 */
export function composerButtons({ canSend, canStop }: { canSend: boolean; canStop: boolean }): { stop: boolean; send: boolean } {
  return { stop: canStop, send: canSend || !canStop };
}

/** The composer's line while a turn runs: the options wait for it to end. */
export function lockedNote(options: SessionOptions | null, running: boolean): string | null {
  return running && options ? "Options change when the turn ends" : null;
}

/** A token count in full, grouped: `46,210`. */
export function tokens(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** A token count in short: `950`, `200K`, `1.5M`. */
export function compactTokens(n: number): string {
  if (n < 1_000) return String(Math.round(n));
  if (n < 1_000_000) return `${Math.round(n / 1_000)}K`;
  return `${Number((n / 1_000_000).toFixed(1))}M`;
}

/** The context line under the summary rows: `23% of 200K context`, naming what the agent didn't report. */
export function contextLine(view: Pick<SessionView, "usage"> | undefined): string {
  const used = view?.usage?.used ?? null;
  const size = view?.usage?.size ?? null;
  const fraction = contextFraction(view?.usage);
  if (fraction !== null && size !== null) return `${Math.round(fraction * 100)}% of ${compactTokens(size)} context`;
  if (used !== null) return `${tokens(used)} in use`;
  if (size !== null) return `${compactTokens(size)} window`;
  return "Context not reported";
}

/** The context chip: the share in use, or a dash while the agent hasn't reported both figures. */
export function contextChip(view: Pick<SessionView, "usage"> | undefined): string {
  const fraction = contextFraction(view?.usage);
  return fraction === null ? "—" : `${Math.round(fraction * 100)}%`;
}

/**
 * The Context line in Session options: `37,738 of 1,000,000` and `962,262 left`,
 * naming whichever figure the agent didn't report; null while it reported neither.
 */
export function contextSummary(view: Pick<SessionView, "usage"> | undefined): { main: string; aside: string } | null {
  const used = view?.usage?.used ?? null;
  const size = view?.usage?.size ?? null;
  const left = contextLeft(view?.usage ?? null);
  if (used !== null && size !== null) {
    return { main: `${tokens(used)} of ${tokens(size)}`, aside: left === null ? "left not reported" : `${tokens(left)} left` };
  }
  if (used !== null) return { main: `${tokens(used)} in use`, aside: "window not reported" };
  if (size !== null) return { main: `${tokens(size)} window`, aside: "in use not reported" };
  return null;
}

/** One figure in the Context sheet; `value` null: the agent didn't report it. */
export interface ContextRow {
  key: string;
  label: string;
  value: string | null;
}

export interface ContextFigures {
  /** 0–1 when the agent reported both used and size. */
  fraction: number | null;
  window: ContextRow[];
  /** Null until the agent reports a finished turn's tokens. */
  lastTurn: ContextRow[] | null;
}

export function contextFigures(view: Pick<SessionView, "usage" | "turnUsage"> | undefined): ContextFigures {
  const usage = view?.usage ?? null;
  const n = (v: number | null | undefined) => (v == null ? null : tokens(v));
  const left = contextLeft(usage);
  const window: ContextRow[] = [
    { key: "used", label: "In use", value: n(usage?.used) },
    { key: "size", label: "Window", value: n(usage?.size) },
    { key: "left", label: "Left", value: n(left) },
  ];
  const t = view?.turnUsage ?? null;
  const lastTurn = t
    ? [
        { key: "input", label: "Input", value: n(t.input_tokens) },
        { key: "output", label: "Output", value: n(t.output_tokens) },
        { key: "cached_read", label: "Cache read", value: n(t.cached_read_tokens) },
        { key: "cached_write", label: "Cache write", value: n(t.cached_write_tokens) },
        { key: "thought", label: "Reasoning", value: n(t.thought_tokens) },
        { key: "total", label: "Total", value: n(t.total_tokens) },
      ]
    : null;
  return { fraction: contextFraction(usage), window, lastTurn };
}
