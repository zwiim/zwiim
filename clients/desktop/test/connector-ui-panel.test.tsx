// An MCP App a connector showed sits in the chat after the reply it came in,
// as a card, also when the chat is opened again.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient, HostController, type SessionSnapshot } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, tick } from "./fakes";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const snapshot: SessionSnapshot = {
  status: "connected",
  live_message: null,
  tool_calls: [],
  pending_request: null,
  pending_user_message: null,
  last_error: null,
  usage: null,
  options: null,
  commands: [],
};

const text = (turn_id: string, role: "user" | "assistant", body: string) => ({
  turn_id,
  role,
  blocks: [{ type: "text", text: body }],
  timestamp: "2026-12-05T10:00:00Z",
});

describe("MCP App cards", () => {
  it("show after the reply they came in", async () => {
    const t = new FakeTransport();
    t.handlers["session.history"] = () => ({
      session_id: "s1",
      turns: [text("turn-0", "user", "draw a box"), text("turn-1", "assistant", "Here it is."), text("turn-2", "user", "thanks")],
      connector_ui: [{ instance_id: "app-1", connector_id: "c1", tool_name: "create_view", title: "Draw", after_turn: "turn-1" }],
    });
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <SessionPanel workspaceId="w1" sessionId="s1" onSessionStarted={() => {}} />
      </HostProvider>,
    );
    await tick();
    await act(async () => t.frame({ subscription_id: "sub-1", session_id: "s1", type: "snapshot", epoch: "e", event_seq: 1, snapshot } as never));
    await act(() => tick());

    const card = screen.getByTestId("app-card");
    expect(card.textContent).toContain("Draw");
    const page = screen.getByTestId("history").textContent ?? "";
    expect(page.indexOf("Here it is.")).toBeLessThan(page.indexOf("Draw"));
    expect(page.indexOf("Draw")).toBeLessThan(page.indexOf("thanks"));
    controller.dispose();
  });
});
