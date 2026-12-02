import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CLIENT_CAPABILITIES } from "@zwiim/sdk";

import { FakeTransport, hostHello } from "./fakes";
import { mountPlan, stopped, turn } from "./plan-harness";

afterEach(cleanup);

// Where a plan went once another session took it over, and the card a continuing session opens with.
describe("PlanStrip", () => {
  it("shows Continued in row instead of the Tasks button", async () => {
    const t = new FakeTransport();
    const { controller, onSessionStarted } = await mountPlan(t, {
      history: { progress: { ...stopped, resumable: false }, continued_in: { session_id: "s2" } },
    });
    expect(screen.queryByTestId("tasks-button")).toBeNull();
    const row = screen.getByRole("button", { name: "Continued in Fix LAN reconnect (continued) →" });
    fireEvent.click(row);
    expect(onSessionStarted).toHaveBeenCalledWith("s2");
    controller.dispose();
  });

  it("reads Continued in new session when the new one is not listed", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, { history: { continued_in: { session_id: "s9" } } });
    expect(screen.getByRole("button", { name: "Continued in new session →" })).toBeTruthy();
    controller.dispose();
  });

  it("puts Continued in below the can't-reach card", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, {
      lastError: { message: "provider unreachable", code: "agent_unreachable" },
      history: { progress: { ...stopped, resumable: false }, continued_in: { session_id: "s2" } },
    });
    const card = screen.getByTestId("unreachable-card");
    expect(card.textContent).toContain("Claude Code error: provider unreachable");
    const row = screen.getByTestId("continued-in");
    expect(card.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId("tasks-button")).toBeNull();
    controller.dispose();
  });

  it("renders the first message as a card", async () => {
    const t = new FakeTransport();
    const attachment = (attachment_id: string, name: string) => ({
      type: "attachment" as const,
      attachment_id,
      name,
      mime_type: "text/markdown",
      size: 1200,
      path: `.zwiim/attachments/${attachment_id}/${name}`,
    });
    const { controller, onSessionStarted } = await mountPlan(t, {
      sessionId: "s2",
      history: {
        turns: [
          turn("u1", "user", [
            { type: "text", text: "Carry on with the generated plan prompt" },
            attachment("a1", "tasks.md"),
            attachment("a2", "previous-session.md"),
          ]),
          turn("r1", "assistant", [{ type: "text", text: "On it." }]),
        ],
        continues: { session_id: "s1", plan_id: "p1", agent: "claude_code", completed: 2, total: 5, title: "Fix LAN reconnect" },
      },
    });
    const card = screen.getByTestId("continued-card");
    expect(card.textContent).toContain("Continuing Claude Code's tasks · 2 of 5 done");
    const chips = [...card.querySelectorAll("[data-testid=sent-attachment]")].map((c) => c.textContent);
    expect(chips.some((c) => c?.includes("tasks.md"))).toBe(true);
    expect(chips.some((c) => c?.includes("previous-session.md"))).toBe(true);
    expect(screen.queryByText(/generated plan prompt/)).toBeNull();
    expect(screen.getByText("On it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "From Fix LAN reconnect" }));
    expect(onSessionStarted).toHaveBeenCalledWith("s1");
    controller.dispose();
  });

  it("shows From without a link when the old session is gone", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, {
      sessionId: "s2",
      history: {
        turns: [turn("u1", "user", [{ type: "text", text: "prompt" }])],
        continues: { session_id: "s0", plan_id: "p1", agent: "claude_code", completed: 2, total: 5, title: "Old work" },
      },
    });
    expect(screen.getByTestId("continued-card").textContent).toContain("From Old work");
    expect(screen.queryByRole("button", { name: "From Old work" })).toBeNull();
    controller.dispose();
  });

  it("keeps Reset to here on a continued plan's first message", async () => {
    const t = new FakeTransport();
    const { controller } = await mountPlan(t, {
      sessionId: "s2",
      history: {
        turns: [
          { ...turn("u1", "user", [{ type: "text", text: "prompt" }]), revertible: true },
          turn("r1", "assistant", [{ type: "text", text: "On it." }]),
        ],
        continues: { session_id: "s1", plan_id: "p1", agent: "claude_code", completed: 2, total: 5, title: "Fix LAN reconnect" },
      },
    });
    const card = screen.getByTestId("continued-card");
    const reset = screen.getByRole("button", { name: "Reset to here" });
    expect(card.parentElement?.contains(reset)).toBe(true);
    controller.dispose();
  });

  it("shows no Continued in row without the capability", async () => {
    const t = new FakeTransport();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "agent.progress" && x !== "session.continue_plan") });
    const { controller } = await mountPlan(t, { history: { continued_in: { session_id: "s2" } } });
    expect(screen.queryByTestId("continued-in")).toBeNull();
    controller.dispose();
  });
});
