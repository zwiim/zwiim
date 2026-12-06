// An MCP App a connector showed sits in the chat after the reply it came in,
// as a card, also when the chat is opened again.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type SessionSnapshot } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, tick } from "./fakes";

vi.mock("@/lib/bridge", async (o) => ({ ...(await o<typeof import("@/lib/bridge")>()), isTauri: () => true }));
const views = vi.hoisted(() => ({
  appViewOpen: vi.fn(async (_id: string, _html: string, _csp: unknown) => {}),
  appViewClose: vi.fn(async (_id: string) => {}),
}));
vi.mock("@/lib/app-view-host", () => views);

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

const turns = [text("turn-0", "user", "draw a box"), text("turn-1", "assistant", "Here it is."), text("turn-2", "user", "thanks")];

/** The chat with one app shown after its reply (or `history`'s turns). */
async function chat(history = turns) {
  const t = new FakeTransport();
  t.handlers["session.history"] = () => ({
    session_id: "s1",
    turns: history,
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
  return { t, controller };
}

describe("MCP App cards", () => {
  it("show after the reply they came in", async () => {
    const { controller } = await chat();
    const card = screen.getByTestId("app-card");
    expect(card.textContent).toContain("Draw");
    const page = screen.getByTestId("history").textContent ?? "";
    expect(page.indexOf("Here it is.")).toBeLessThan(page.indexOf("Draw"));
    expect(page.indexOf("Draw")).toBeLessThan(page.indexOf("thanks"));
    controller.dispose();
  });

  it("show with no history rows to sit after", async () => {
    const { controller } = await chat([]);
    expect(screen.getByTestId("app-card").textContent).toContain("Draw");
    controller.dispose();
  });

  it("put the app's message in the composer, after what the person was writing", async () => {
    const { t, controller } = await chat();
    t.handlers["connector.ui.open"] = () => ({
      instance_id: "app-1",
      session_id: "s1",
      connector_id: "c1",
      tool_name: "create_view",
      resource_uri: "ui://draw/app",
      html: "<html></html>",
      input: {},
      result: { content: [] },
    });
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Also:" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Draw" }));
      await tick();
    });
    const app = (screen.getByTitle("Draw") as HTMLIFrameElement).contentWindow!;
    const sent = vi.spyOn(app, "postMessage").mockImplementation(() => {});
    await act(async () => {
      const data = { jsonrpc: "2.0", id: 1, method: "ui/message", params: { role: "user", content: { type: "text", text: "Make it red" } } };
      window.dispatchEvent(new MessageEvent("message", { data, source: app }));
      await tick();
    });
    expect(box.value).toBe("Also:\n\nMake it red");
    expect(sent).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 1, result: {} }, "*");
    controller.dispose();
  });
});
