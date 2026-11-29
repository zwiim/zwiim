// The agent's task list as the composer's Tasks button, its popover, the
// transcript's plan row and the chat tab read it: all from the session view
// (`agent.progress`, the saved plan), worked out the same way everywhere.

import { derivePlanUi, firstSeen, type HistoryTurn, type ProgressStep, type SessionView } from "@zwiim/sdk";

/**
 * working: a turn runs through it; stopped: it ended part way and can be continued; done: every task is
 * done; ended: a saved plan that is none of these (taken over, or left), shown only as the history's.
 */
export type PlanState = "working" | "stopped" | "done" | "ended";

export interface PlanList {
  state: PlanState;
  steps: readonly ProgressStep[];
  /** The task in progress (working) or the first one not done (stopped); null when there is none. */
  at: number | null;
  /** What the list is kept under: the running turn, or the saved plan's id. */
  key: string;
}

/** What the button and the tab show: tasks left of the total, and whether the plan stopped or is all done. */
export interface PlanCount {
  left: number;
  total: number;
  done: boolean;
  stopped: boolean;
}

/** The running turn the steps belong to, so what was first seen in it and when stays put across a remount. */
function turnKey(view: SessionView): string {
  return `${view.session_id}/${view.live.userMessage?.message_id ?? "live"}`;
}

/**
 * The plan the session has now, whatever the next message did to it: the running turn's steps, else the
 * saved plan when it stopped part way or every task is done. Null for none, a plan another session took
 * over, and one that ended with tasks left that cannot be continued.
 */
export function currentPlan(view: SessionView | undefined): PlanList | null {
  if (!view) return null;
  const ui = derivePlanUi(view);
  if (ui.kind === "working") {
    const plan: PlanList = { state: "working", steps: ui.progress.steps, at: ui.current, key: turnKey(view) };
    // The turn's first list, from the first render that sees it (the button's, the tab's), list open or not.
    addedTasks(plan);
    remember(lastWorking, view.session_id, { turn: view.live.userMessage?.message_id ?? "", plan });
    return plan;
  }
  // The turn just ended and the history that holds its saved plan is on its way: the list it ran
  // stays rather than going and coming back.
  const kept = lastWorking.get(view.session_id);
  if (kept && view.agentStatus !== "prompting" && view.settled && (view.settled.userMessage?.message_id ?? "") === kept.turn)
    return kept.plan;
  if (ui.kind === "stopped") {
    const { steps } = ui.plan;
    return { state: "stopped", steps, at: ui.stoppedAt < steps.length ? ui.stoppedAt : null, key: ui.plan.plan_id };
  }
  const plan = view.savedPlan;
  if (ui.kind === "done" && plan && plan.steps.length > 0 && plan.steps.every((s) => s.status === "completed"))
    return { state: "done", steps: plan.steps, at: null, key: plan.plan_id };
  return null;
}

/** Each session's last running list and the message of its turn, kept until that turn's history is read. */
const lastWorking = new Map<string, { turn: string; plan: PlanList }>();

/** The plan the history's "Made a plan" row opens: the current one, else the newest saved one as it ended. */
export function madePlan(view: SessionView | undefined): PlanList | null {
  const plan = currentPlan(view);
  if (plan || !view?.savedPlan?.steps.length) return plan;
  return { state: "ended", steps: view.savedPlan.steps, at: null, key: view.savedPlan.plan_id };
}

/**
 * The plan the button shows: the current one, except that an all-done plan goes once the next message
 * is sent (a later message in the history, or one sent since it was read).
 */
export function shownPlan(view: SessionView | undefined): PlanList | null {
  const plan = currentPlan(view);
  if (!view || plan?.state !== "done") return plan;
  if (view.live.userMessage || view.settled?.userMessage) return null;
  const history = view.history ?? [];
  const { at, found } = planAnchor(view);
  // Where the plan was made is only a guess: not knowing whether a message came since, it says nothing.
  if (!found) return null;
  return history.some((t, i) => i > at && t.role === "user") ? null : plan;
}

/** Tasks left of the total for the button and the tab; never below zero, nor more done than there are. */
export function planCount(view: SessionView | undefined): PlanCount | null {
  const plan = shownPlan(view);
  if (!plan || plan.steps.length === 0) return null;
  const total = plan.steps.length;
  const finished = plan.state === "done" ? total : Math.min(total, plan.steps.filter((s) => s.status === "completed").length);
  return { left: total - finished, total, done: plan.state === "done", stopped: plan.state === "stopped" };
}

/** Each saved plan's turn in the history, once found: a later read does not move its row. */
const anchors = new Map<string, { turn: string; found: boolean }>();

/**
 * Where in the history the saved plan was made: the agent turn with a tool call carrying every one of
 * its tasks (an agent's to-do tool; `found`), else, as a guess, the latest agent turn when it was first
 * seen. -1 with no saved plan or history.
 */
export function planAnchor(view: SessionView): { at: number; found: boolean } {
  const history = view.history;
  const plan = view.savedPlan;
  if (!history?.length || !plan) return { at: -1, found: false };
  const known = anchors.get(plan.plan_id);
  const kept = known ? history.findIndex((t) => t.turn_id === known.turn) : -1;
  if (kept >= 0) return { at: kept, found: known!.found };
  const titles = plan.steps.map((s) => JSON.stringify(s.title).slice(1, -1)).filter(Boolean);
  let at = -1;
  for (let i = history.length - 1; i >= 0 && at < 0; i--) if (carriesTasks(history[i]!, titles)) at = i;
  const found = at >= 0;
  if (!found) for (let i = history.length - 1; i >= 0 && at < 0; i--) if (history[i]!.role !== "user") at = i;
  // A plan still running may yet move to a later turn.
  if (at >= 0 && plan.state !== "running") remember(anchors, plan.plan_id, { turn: history[at]!.turn_id, found });
  return { at, found };
}

/** The history turn the "Made a plan" row goes on; see `planAnchor`. */
export function planTurn(view: SessionView): number {
  return planAnchor(view).at;
}

/** One of the turn's tool calls carries every task title (as its input writes them). */
function carriesTasks(turn: HistoryTurn, titles: string[]): boolean {
  if (turn.role === "user" || titles.length === 0) return false;
  return turn.blocks.some((b) => b.type === "tool_call" && titles.every((t) => b.input_preview?.includes(t)));
}

/** The titles each running turn's list first had: a task not among them was added during the turn. */
const baselines = new Map<string, Set<string>>();

/** The tasks the agent added to a working list since the turn's first list; none for a saved plan. */
export function addedTasks(plan: PlanList): ReadonlySet<number> {
  if (plan.state !== "working" || plan.steps.length === 0) return NONE;
  let first = baselines.get(plan.key);
  if (!first) remember(baselines, plan.key, (first = new Set(plan.steps.map((s) => s.title))));
  const added = new Set<number>();
  plan.steps.forEach((s, i) => !first.has(s.title) && added.add(i));
  return added;
}
const NONE: ReadonlySet<number> = new Set();

/** When each running task was first seen in progress, so its clock survives a remount. */
const stepStarts = new Map<string, number>();

/** When the task `title` of the running list `plan` started, as its clock counts. */
export function taskStart(plan: PlanList, title: string): number {
  return firstSeen(stepStarts, `${plan.key}/${title}`);
}

function remember<V>(map: Map<string, V>, key: string, value: V) {
  map.set(key, value);
  if (map.size > 64) map.delete(map.keys().next().value!);
}
