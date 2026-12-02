import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CLIENT_CAPABILITIES, type Progress } from "@zwiim/sdk";
import { platform } from "@/lib/platform";
import { ARCHIVED_REASON, ROOT_REASON } from "@/panels/tasks/ContinuePlan";

import { FakeTransport, hostHello, tick } from "./fakes";
import { continueCalls, historyReads, mountPlan, refuse, stopped, titles, turn, working } from "./plan-harness";

afterEach(cleanup);

const tasksButton = () => screen.getByTestId("tasks-button") as HTMLButtonElement;
const continueButton = () => screen.getByRole("button", { name: "Continue with Claude Code" }) as HTMLButtonElement;
/** Opens the stopped plan's list: its footer holds Continue. */
const openList = () => {
  fireEvent.click(tasksButton());
  return screen.getByRole("dialog", { name: "Tasks" });
};
const progressEvent = (t: FakeTransport, seq: number, payload: Progress) =>
  act(async () =>
    t.frame({
      subscription_id: "sub-1",
      session_id: "s1",
      type: "event",
      event: { session_id: "s1", seq, type: "agent.progress", payload },
    } as never),
  );

describe("Tasks button", () => {
  it("shows tasks left of the total while the agent works, and opens the list above it", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { status: "prompting", progress: working });
    const button = screen.getByRole("button", { name: "Tasks, 3 of 5 left" });
    expect(button.textContent).toBe("3/5");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    // It sits in the composer row, left of attach.
    const composer = screen.getByTestId("composer");
    expect(composer.contains(button)).toBe(true);
    expect(screen.queryByRole("dialog", { name: "Tasks" })).toBeNull();

    fireEvent.click(button);
    const list = screen.getByRole("dialog", { name: "Tasks" });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(list.contains(document.activeElement)).toBe(true);
    expect(list.className).toMatch(/\banimate-popover-in\b/);
    expect(list.className).toMatch(/\bbottom-full\b/);
    expect(list.className).toMatch(/\bright-0\b/);
    expect(within(list).getByTestId("tasks-header").textContent).toBe("Tasks · 2 of 5 done · 3 left");
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.dataset.mark)).toEqual(["done", "done", "now", "todo", "todo"]);
    expect(rows[2]!.textContent).toContain("Run the LAN tests, in progress");
    expect(within(rows[2]!).getByTestId("task-elapsed").textContent).toMatch(/^\d+s$/);
    expect(within(list).queryByTestId("tasks-footer")).toBeNull();

    // Esc closes it and hands focus back to the button.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Tasks" })).toBeNull();
    expect(document.activeElement).toBe(button);
    // A click outside closes it too.
    fireEvent.click(button);
    expect(screen.getByRole("dialog", { name: "Tasks" })).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog", { name: "Tasks" })).toBeNull();
    controller.dispose();
  });

  it("counts down live, raises the total for an added task and tags it, and ticks a finished one", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { status: "prompting", progress: working });
    fireEvent.click(tasksButton());
    expect(screen.queryByText("added")).toBeNull();
    const steps = working.steps.map((s, i) => (i === 2 ? { ...s, status: "completed" as const } : i === 3 ? { ...s, status: "in_progress" as const } : s));
    steps.splice(4, 0, { title: "Fix the second race", status: "pending" });
    await progressEvent(t, 2, { steps, completed: 3, total: 6 });
    expect(tasksButton().getAttribute("aria-label")).toBe("Tasks, 3 of 6 left");
    expect(tasksButton().textContent).toBe("3/6");
    const rows = within(screen.getByRole("dialog", { name: "Tasks" })).getAllByRole("listitem");
    expect(rows).toHaveLength(6);
    expect(rows[4]!.textContent).toContain("Fix the second race");
    expect(within(rows[4]!).getByText("added")).toBeTruthy();
    expect(rows.filter((r) => within(r).queryByText("added"))).toHaveLength(1);
    // The task that just finished plays its ✓ in; the ones done before do not.
    expect(within(rows[2]!).getByTestId("task-ticked").className).toMatch(/\banimate-tick-in\b/);
    expect(within(rows[0]!).queryByTestId("task-ticked")).toBeNull();
    controller.dispose();
  });

  it("tags a task added before the list is first opened", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { status: "prompting", progress: working, sent: { message_id: "m-added", blocks: [] } });
    const steps = [...working.steps];
    steps.splice(4, 0, { title: "Fix the second race", status: "pending" });
    await progressEvent(t, 2, { steps, completed: 2, total: 6 });
    const rows = within(openList()).getAllByRole("listitem");
    expect(within(rows[4]!).getByText("added")).toBeTruthy();
    expect(rows.filter((r) => within(r).queryByText("added"))).toHaveLength(1);
    controller.dispose();
  });

  it("keeps the list through the end of a turn until the history that saves it arrives", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { status: "prompting", progress: working, sent: { message_id: "m-end", blocks: [{ type: "text", text: "go" }] } });
    expect(tasksButton().textContent).toBe("3/5");
    let read!: (v: unknown) => void;
    t.handlers["session.history"] = () => new Promise((r) => (read = r));
    await act(async () =>
      t.frame({
        subscription_id: "sub-1",
        session_id: "s1",
        type: "event",
        event: { session_id: "s1", seq: 2, type: "agent.turn_complete", payload: { stop_reason: "end_turn" } },
      } as never),
    );
    await tick();
    // No flicker: the button and the chat's row stay while the history is read.
    expect(tasksButton().textContent).toBe("3/5");
    expect(screen.getByTestId("plan-row")).toBeTruthy();
    const saved = { ...stopped, plan_id: "p-end", steps: titles.map((title) => ({ title, status: "completed" as const })), completed: 5, state: "completed" as const, resumable: false };
    const todo = { type: "tool_call" as const, tool_call_id: "t1", title: "TodoWrite", status: null, input_preview: JSON.stringify({ todos: titles.map((content) => ({ content })) }) };
    await act(async () =>
      read({
        session_id: "s1",
        turns: [turn("u1", "user", [{ type: "text", text: "go" }]), turn("a1", "assistant", [todo])],
        progress: saved,
      }),
    );
    await tick();
    expect(tasksButton().textContent).toBe("All 5 done");
    controller.dispose();
  });

  it("is brand-tinted when stopped, and its list continues as the resume bar did", async () => {
    const t = new FakeTransport();
    t.handlers["session.continue_plan"] = () => ({ session_id: "s3", plan_id: "p1" });
    const { controller, onSessionStarted } = await mountPlan(t, { history: { progress: stopped } });
    const button = screen.getByRole("button", { name: "Tasks, 3 of 5 left, stopped" });
    expect(button.textContent).toBe("Stopped · 3/5");
    expect(button.className).toMatch(/\bbg-brand-soft\b/);
    expect(button.className).toMatch(/\btext-brand\b/);
    expect(button.outerHTML).not.toMatch(/destructive/);
    fireEvent.click(button);
    const list = screen.getByRole("dialog", { name: "Tasks" });
    expect(within(list).getAllByRole("listitem").map((r) => r.dataset.mark)).toEqual(["done", "done", "stop", "todo", "todo"]);
    const footer = within(list).getByTestId("tasks-footer");
    expect(footer.textContent).toContain("A new chat gets the tasks left and the full history.");
    fireEvent.click(within(footer).getByRole("button", { name: "Continue with Claude Code" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "session.continue_plan").map((c) => c.params)).toEqual([{ session_id: "s1" }]);
    expect(onSessionStarted).toHaveBeenCalledWith("s3");
    controller.dispose();
  });

  it("turns green when all done", async () => {
    const t = new FakeTransport();
    const done = { ...stopped, steps: titles.map((title) => ({ title, status: "completed" as const })), completed: 5, state: "completed" as const, resumable: false };
    const todo = { type: "tool_call" as const, tool_call_id: "t1", title: "TodoWrite", status: null, input_preview: JSON.stringify({ todos: titles.map((content) => ({ content })) }) };
    const { controller } = await mountPlan(t, {
      history: { progress: done, turns: [turn("u1", "user", [{ type: "text", text: "go" }]), turn("a1", "assistant", [todo])] },
    });
    const button = screen.getByRole("button", { name: "Tasks, all 5 done" });
    expect(button.textContent).toBe("All 5 done");
    expect(button.className).toMatch(/\btext-done\b/);
    controller.dispose();
  });

  it("shows nothing without a plan or the capability", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { status: "prompting" });
    expect(screen.queryByTestId("tasks-button")).toBeNull();
    controller.dispose();
    cleanup();

    const t2 = new FakeTransport();
    t2.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "agent.progress") });
    const c2 = await mountPlan(t2, { status: "prompting", progress: working });
    expect(screen.queryByTestId("tasks-button")).toBeNull();
    c2.controller.dispose();
  });
});

// Continue, at the foot of a stopped plan's list: what the resume bar did.
describe("Continue in the task list", () => {
  it("continues with another agent from the menu, with focus in it and back on Esc", async () => {
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => [
      { agent: "claude_code", name: "Claude Code", available: true, reason: null, support: "supported", options: null },
      { agent: "codex", name: "Codex", available: true, reason: null, support: "supported", options: null },
    ];
    t.handlers["session.continue_plan"] = () => ({ session_id: "s3", plan_id: "p1" });
    const { controller, onSessionStarted } = await mountPlan(t, { history: { progress: stopped } });
    openList();
    const trigger = screen.getByRole("button", { name: "Continue with another agent" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "Continue with" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    // The list stays open behind the menu.
    expect(screen.getByRole("dialog", { name: "Tasks" })).toBeTruthy();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Codex" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "session.continue_plan").map((c) => c.params)).toEqual([
      { session_id: "s1", agent: "codex" },
    ]);
    expect(onSessionStarted).toHaveBeenCalledWith("s3");
    controller.dispose();
  });

  it("disables Continue in the root workspace", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { history: { progress: stopped }, parent: null });
    const list = openList();
    expect(continueButton().disabled).toBe(true);
    expect(within(list).getByTestId("tasks-footer").textContent).toContain(ROOT_REASON);
    controller.dispose();
  });

  it("disables Continue in an archived worktree", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { history: { progress: stopped }, removed: true });
    const list = openList();
    expect(continueButton().disabled).toBe(true);
    expect(within(list).getByTestId("tasks-footer").textContent).toContain(ARCHIVED_REASON);
    controller.dispose();
  });

  it("re-reads history on nothing_to_continue, and the plan goes", async () => {
    const t = new FakeTransport();
    refuse(t, "nothing_to_continue");
    const { controller, onSessionStarted } = await mountPlan(t, { history: { progress: stopped } });
    const before = historyReads(t);
    openList();
    fireEvent.click(continueButton());
    await tick();
    expect(historyReads(t)).toBeGreaterThan(before);
    expect(screen.queryByTestId("tasks-button")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onSessionStarted).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("shows the generic notice on other errors, ready to try again", async () => {
    const t = new FakeTransport();
    refuse(t, "agent_not_installed");
    const { controller, onSessionStarted } = await mountPlan(t, { history: { progress: stopped } });
    openList();
    fireEvent.click(continueButton());
    await tick();
    expect(screen.getByRole("alert").textContent).toBe("That agent is not installed on the host.");
    expect(continueButton().disabled).toBe(false);
    expect(onSessionStarted).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each([
    ["root_workspace", ROOT_REASON],
    ["workspace_removed", ARCHIVED_REASON],
  ])("says why when the Host refuses with %s", async (code, said) => {
    const t = new FakeTransport();
    refuse(t, code);
    const { controller } = await mountPlan(t, { history: { progress: stopped } });
    openList();
    fireEvent.click(continueButton());
    await tick();
    expect(screen.getByRole("alert").textContent).toBe(said);
    controller.dispose();
  });

  it("keeps Continue on turn_in_progress, once history says it stopped", async () => {
    const t = new FakeTransport();
    refuse(t, "turn_in_progress");
    const { controller, onSessionStarted } = await mountPlan(t, { history: { progress: stopped } });
    const before = historyReads(t);
    openList();
    fireEvent.click(continueButton());
    await tick();
    expect(historyReads(t)).toBeGreaterThan(before);
    expect(tasksButton().textContent).toBe("Stopped · 3/5");
    expect(continueButton().disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onSessionStarted).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("shows the loading state while Continue waits on the Host, and asks once", async () => {
    const t = new FakeTransport();
    let resolve!: (v: unknown) => void;
    t.handlers["session.continue_plan"] = () => new Promise((r) => (resolve = r));
    const { controller, onSessionStarted } = await mountPlan(t, { history: { progress: stopped } });
    openList();
    expect(continueButton().querySelector(".animate-spin")).toBeNull();
    fireEvent.click(continueButton());
    await tick();
    expect(continueButton().disabled).toBe(true);
    expect(continueButton().querySelector(".animate-spin")).not.toBeNull();
    fireEvent.click(continueButton());
    await tick();
    expect(continueCalls(t)).toBe(1);
    await act(async () => resolve({ session_id: "s3", plan_id: "p1" }));
    await tick();
    expect(onSessionStarted).toHaveBeenCalledWith("s3");
    controller.dispose();
  });

  it("holds no Continue while the can't-reach card shows", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, {
      lastError: { message: "provider unreachable", code: "agent_unreachable" },
      history: { progress: stopped },
    });
    expect(screen.getByTestId("unreachable-card")).toBeTruthy();
    const list = openList();
    expect(within(list).queryByTestId("tasks-footer")).toBeNull();
    controller.dispose();
  });

  it("clears a refused Continue's notice once the plan goes", async () => {
    const t = new FakeTransport();
    refuse(t, "agent_not_installed");
    const { controller } = await mountPlan(t, { history: { progress: stopped } });
    openList();
    fireEvent.click(continueButton());
    await tick();
    expect(screen.getByRole("alert")).toBeTruthy();
    t.handlers["session.history"] = (p) => ({
      session_id: p.session_id,
      turns: [],
      progress: { ...stopped, resumable: false },
      continued_in: { session_id: "s2" },
    });
    await act(async () => controller.openSession("s1"));
    await tick();
    expect(screen.queryByTestId("tasks-button")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    controller.dispose();
  });
});

describe("the turn strip's other parts", () => {
  it("puts the working time on the chat's last line and the context ring in the composer row", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { status: "prompting", progress: working, usage: { used: 380000, size: 1000000 } });
    expect(screen.queryByTestId("turn-rail")).toBeNull();
    expect(screen.queryByTestId("plan-strip")).toBeNull();
    const line = screen.getByTestId("working");
    expect(line.textContent).toMatch(/^Working · \d+s$/);
    expect(screen.getByTestId("transcript").contains(line)).toBe(true);
    // Status shows once.
    expect(document.body.textContent!.match(/Working · /g)).toHaveLength(1);
    const ring = screen.getByRole("button", { name: "Context: 38% in use" });
    expect(ring.textContent).toBe("38%");
    expect(screen.getByTestId("composer").contains(ring)).toBe(true);
    expect(ring.querySelector(".stroke-muted-foreground")).not.toBeNull();
    expect(ring.querySelector(".stroke-brand")).toBeNull();
    // Hover and click show what the agent reported.
    fireEvent.click(ring);
    expect(screen.getByRole("dialog", { name: "Context" }).textContent).toContain("380,000");
    controller.dispose();
  });
});

/** ⌘⇧L, or Ctrl+Shift+L off a Mac. */
const pressTaskList = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "L",
    code: "KeyL",
    shiftKey: true,
    metaKey: platform() === "macos",
    ctrlKey: platform() !== "macos",
  });

describe("plan history row and ⌘⇧L", () => {
  it("keeps a Made a plan row under the running turn, which opens the same list", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { status: "prompting", progress: working });
    const row = screen.getByTestId("plan-row");
    expect(screen.getByTestId("live-turn").contains(row)).toBe(true);
    const open = within(row).getByRole("button", { name: "Made a plan · 5 tasks" });
    fireEvent.click(open);
    const list = within(row).getByRole("dialog", { name: "Tasks" });
    // At the chat's foot it opens upward.
    expect(list.className).toMatch(/\bbottom-full\b/);
    expect(within(list).getByTestId("tasks-header").textContent).toBe("Tasks · 2 of 5 done · 3 left");
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(within(row).queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);
    controller.dispose();
  });

  it("keeps the row where a saved plan was made, after the next message too", async () => {
    const t = new FakeTransport();
    const done = { ...stopped, plan_id: "p-history", steps: titles.map((title) => ({ title, status: "completed" as const })), completed: 5, state: "completed" as const, resumable: false };
    const todo = { type: "tool_call" as const, tool_call_id: "t1", title: "TodoWrite", status: null, input_preview: JSON.stringify({ todos: titles.map((content) => ({ content })) }) };
    const { controller } = await mountPlan(t, {
      history: {
        progress: done,
        turns: [
          turn("u1", "user", [{ type: "text", text: "fix it" }]),
          turn("a1", "assistant", [todo, { type: "text", text: "Fixed." }]),
          turn("u2", "user", [{ type: "text", text: "thanks" }]),
          turn("a2", "assistant", [{ type: "text", text: "Any time." }]),
        ],
      },
    });
    const row = screen.getByTestId("plan-row");
    expect(row.closest("[data-index]")?.getAttribute("data-index")).toBe("1");
    expect(row.textContent).toBe("Made a plan · 5 tasks");
    // A message came after the plan: all done has gone from the composer.
    expect(screen.queryByTestId("tasks-button")).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Made a plan · 5 tasks" }));
    expect(within(row).getByTestId("tasks-header").textContent).toBe("Tasks · 5 of 5 done · 0 left");
    controller.dispose();
  });

  it("leaves no space on a turn when its plan has no row to show", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, {
      history: {
        progress: { ...stopped, plan_id: "p-empty", steps: [], completed: 0, total: 0, resumable: false },
        turns: [turn("u1", "user", [{ type: "text", text: "go" }]), turn("a1", "assistant", [{ type: "text", text: "Done." }])],
      },
    });
    expect(screen.queryByTestId("plan-row")).toBeNull();
    const row = screen.getByText("Done.").closest("[data-index]")!;
    expect([...row.querySelectorAll("div")].filter((d) => d.childNodes.length === 0)).toEqual([]);
    controller.dispose();
  });

  it("opens and closes the list with ⌘⇧L, focus inside and back on the button", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { history: { progress: stopped } });
    pressTaskList();
    const list = screen.getByRole("dialog", { name: "Tasks" });
    expect(list.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(tasksButton());
    pressTaskList();
    expect(screen.getByRole("dialog", { name: "Tasks" })).toBeTruthy();
    pressTaskList();
    expect(screen.queryByRole("dialog", { name: "Tasks" })).toBeNull();
    expect(document.activeElement).toBe(tasksButton());
    controller.dispose();
  });

  it("leaves ⌘⇧L alone without a plan", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, {});
    pressTaskList();
    expect(screen.queryByRole("dialog", { name: "Tasks" })).toBeNull();
    controller.dispose();
  });
});

