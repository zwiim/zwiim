import { describe, expect, it } from "vitest";
import { initialSessionView, type HistoryTurn, type Progress, type SavedPlan, type SessionView } from "@zwiim/sdk";
import { addedTasks, currentPlan, planAnchor, planCount, planTurn } from "@/panels/tasks/plan";

const steps = (done: number, total: number, running = true): Progress["steps"] =>
  Array.from({ length: total }, (_, i) => ({
    title: `Task ${i + 1}`,
    status: i < done ? "completed" : i === done && running ? "in_progress" : "pending",
  }));

const progress = (done: number, total: number): Progress => ({ steps: steps(done, total), completed: done, total });

const saved = (done: number, total: number, extra: Partial<SavedPlan> = {}): SavedPlan => ({
  steps: steps(done, total, false),
  completed: done,
  total,
  plan_id: "p1",
  agent: "claude_code",
  state: "interrupted",
  resumable: true,
  ...extra,
});

const turn = (turn_id: string, role: string, blocks: HistoryTurn["blocks"] = []): HistoryTurn => ({
  turn_id,
  role,
  blocks,
  timestamp: "",
  completed_at: null,
  duration_ms: null,
  model: null,
  usage: null,
});

/** A to-do tool call carrying the given task titles, as Claude's TodoWrite writes them. */
const todo = (titles: string[]) => ({
  type: "tool_call" as const,
  tool_call_id: "t",
  title: "TodoWrite",
  status: null,
  input_preview: JSON.stringify({ todos: titles.map((content) => ({ content })) }),
});
const allTitles = (n: number) => Array.from({ length: n }, (_, i) => `Task ${i + 1}`);

const view = (extra: Partial<SessionView>): SessionView => ({ ...initialSessionView("s1"), ...extra });

describe("planCount", () => {
  it("counts tasks left of the total while a turn works through them", () => {
    expect(planCount(view({ agentStatus: "prompting", progress: progress(2, 6) }))).toEqual({
      left: 4,
      total: 6,
      done: false,
      stopped: false,
    });
  });

  it("raises the total for a task added mid-turn, and tags it added for that turn", () => {
    const live = { userMessage: { message_id: "m1", blocks: [] }, message: null, toolCalls: {} } as SessionView["live"];
    // Only the count is read before the task is added (the list was never opened).
    const before = view({ agentStatus: "prompting", progress: progress(3, 6), live });
    expect(planCount(before)).toMatchObject({ left: 3, total: 6 });
    const more = progress(3, 6);
    more.steps.splice(4, 0, { title: "Fix the second race", status: "pending" });
    const after = view({ agentStatus: "prompting", progress: { ...more, total: 7 }, live });
    expect(planCount(after)).toMatchObject({ left: 4, total: 7 });
    expect([...addedTasks(currentPlan(after)!)]).toEqual([4]);
  });

  it("never goes below zero or shows more done than there are", () => {
    // What the agent reported disagrees with its steps: the steps win.
    const odd = { steps: steps(6, 6), completed: 9, total: 4 };
    expect(planCount(view({ agentStatus: "prompting", progress: odd }))).toMatchObject({ left: 0, total: 6 });
  });

  it("says stopped for a plan that can be continued", () => {
    expect(planCount(view({ savedPlan: saved(3, 6) }))).toEqual({ left: 3, total: 6, done: false, stopped: true });
  });

  it("says all done until the next message is sent", () => {
    const plan = saved(6, 6, { plan_id: "p-done", state: "completed", resumable: false });
    const history = [turn("u1", "user"), turn("a1", "assistant", [todo(allTitles(6))])];
    const finished = view({ savedPlan: plan, history });
    expect(planCount(finished)).toEqual({ left: 0, total: 6, done: true, stopped: false });
    // A re-read with the same history keeps it.
    expect(planCount({ ...finished, history: [...history] })?.done).toBe(true);
    // The next message goes out: it goes, and stays gone once the history has it.
    const live = { userMessage: { message_id: "m2", blocks: [] }, message: null, toolCalls: {} } as SessionView["live"];
    expect(planCount({ ...finished, live })).toBeNull();
    const later = [...history, turn("u2", "user"), turn("a2", "assistant")];
    expect(planCount({ ...finished, history: later })).toBeNull();
  });

  it("finds the turn the plan was made in from a call carrying every task", () => {
    const plan = saved(2, 3, { plan_id: "p-find" });
    const history = [turn("u1", "user"), turn("a1", "assistant", [todo(allTitles(3))]), turn("u2", "user"), turn("a2", "assistant")];
    expect(planAnchor(view({ savedPlan: plan, history }))).toEqual({ at: 1, found: true });
  });

  it("takes no call carrying only some of the tasks, and only guesses the latest agent turn", () => {
    const plan = saved(2, 3, { plan_id: "p-partial" });
    const history = [turn("u1", "user"), turn("a1", "assistant", [todo(["Task 1"])]), turn("u2", "user"), turn("a2", "assistant")];
    expect(planAnchor(view({ savedPlan: plan, history }))).toEqual({ at: 3, found: false });
    expect(planTurn(view({ savedPlan: plan, history }))).toBe(3);
  });

  it("says nothing about all done when where the plan was made is only a guess", () => {
    const plan = saved(4, 4, { plan_id: "p-guess", state: "completed", resumable: false });
    const history = [turn("u1", "user"), turn("a1", "assistant", [{ type: "text", text: "Done." }])];
    expect(planCount(view({ savedPlan: plan, history }))).toBeNull();
  });

  it("shows nothing for no plan, an incomplete plan that cannot continue, or one taken over", () => {
    expect(planCount(view({}))).toBeNull();
    expect(planCount(view({ savedPlan: saved(2, 6, { resumable: false }) }))).toBeNull();
    expect(planCount(view({ savedPlan: saved(2, 6), continuedIn: "s2" }))).toBeNull();
  });
});
