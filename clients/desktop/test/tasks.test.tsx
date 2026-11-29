import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CLIENT_CAPABILITIES, type Progress } from "@zwiim/sdk";

import { FakeTransport, hostHello, tick } from "./fakes";
import { mountPlan, stopped, titles, turn, working } from "./plan-harness";

afterEach(cleanup);

const tasksButton = () => screen.getByTestId("tasks-button") as HTMLButtonElement;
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
    const { controller } = await mountPlan(t, {
      history: { progress: done, turns: [turn("u1", "user", [{ type: "text", text: "go" }]), turn("a1", "assistant", [])] },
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
