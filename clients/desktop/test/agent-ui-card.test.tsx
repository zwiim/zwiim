// An Agent UI surface an agent showed sits in the chat after the reply it
// came in, works on its own, keeps the person's values through the agent's
// updates, and sends its button clicks to the agent.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type SessionSnapshot } from "@zwiim/sdk";
import { HostProvider, RemoteHostContext } from "@/lib/host-context";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, tick } from "./fakes";

const desktop = vi.hoisted(() => ({ tauri: true }));
vi.mock("@/lib/bridge", async (o) => ({ ...(await o<typeof import("@/lib/bridge")>()), isTauri: () => desktop.tauri }));

// Reads with node fs, as design-lint.test.ts does; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
const sip = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "../../runtime/host/src/agent_ui/fixtures/sip.json"), "utf8"),
);
const created = sip.messages[0].createSurface;

// Money is written in the person's locale.
beforeEach(() => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en-IN");
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  window.localStorage.clear();
  desktop.tauri = true;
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
  timestamp: "2026-12-06T10:00:00Z",
});
const turns = [text("turn-0", "user", "show me a SIP calculator"), text("turn-1", "assistant", "Here it is."), text("turn-2", "user", "thanks")];

/** The chat with the SIP calculator shown after its reply. */
async function chat(remote = false) {
  const t = new FakeTransport();
  // Each chat its own surface: the person's copies outlive a card.
  history.shownAt = new Date(Date.UTC(2026, 11, 6, 10, 0, ++history.chats)).toISOString();
  t.handlers["session.history"] = () => ({
    session_id: "s1",
    turns,
    agent_ui: [{ surface_id: "sip", title: "SIP calculator", version: 1, after_turn: "turn-1", shown_at: history.shownAt }],
  });
  t.handlers["agent_ui.open"] = () => ({
    surface_id: "sip",
    title: "SIP calculator",
    version: 1,
    components: created.components,
    data_model: created.dataModel,
  });
  t.handlers["agent_ui.action"] = () => ({});
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <RemoteHostContext.Provider value={remote}>
        <SessionPanel workspaceId="w1" sessionId="s1" onSessionStarted={() => {}} />
      </RemoteHostContext.Provider>
    </HostProvider>,
  );
  await tick();
  await act(async () => t.frame({ subscription_id: "sub-1", session_id: "s1", type: "snapshot", epoch: "e", event_seq: 1, snapshot } as never));
  await act(() => tick());
  return { t, controller };
}

const history = { shownAt: "", chats: 0 };
const opens = (t: FakeTransport) => t.calls.filter((c) => c.op === "agent_ui.open").length;
const slider = (name: RegExp) => screen.getByRole("slider", { name }) as HTMLInputElement;

describe("Agent UI cards", () => {
  it("show after the reply they came in, open and working", async () => {
    const { controller } = await chat();
    const card = screen.getByTestId("agent-ui-card");
    expect(card.textContent).toContain("SIP calculator");
    expect(screen.getByTestId("stat-total").textContent).toContain("₹23,23,391");
    const page = screen.getByTestId("history").textContent ?? "";
    expect(page.indexOf("Here it is.")).toBeLessThan(page.indexOf("Total value"));
    expect(page.indexOf("Total value")).toBeLessThan(page.indexOf("thanks"));
    controller.dispose();
  });

  it("keep the person's values when the agent updates another one", async () => {
    const { t, controller } = await chat();
    fireEvent.change(slider(/Monthly investment/), { target: { value: "20000" } });
    await act(async () => {
      t.feedEvent("agent_ui", {
        session_id: "s1",
        surface_id: "sip",
        title: "SIP calculator",
        version: 2,
        change: "updated",
        messages: [{ version: "1.0", updateDataModel: { surfaceId: "sip", path: "/rate", value: 15 } }],
      });
      await tick();
    });
    expect(slider(/Monthly investment/).value).toBe("20000");
    expect(slider(/Expected return/).value).toBe("15");
    expect(opens(t)).toBe(1);
    controller.dispose();
  });

  it("read the surface again after missing a version", async () => {
    const { t, controller } = await chat();
    await act(async () => {
      t.feedEvent("agent_ui", { session_id: "s1", surface_id: "sip", title: "SIP calculator", version: 3, change: "updated", messages: [] });
      await tick();
    });
    expect(opens(t)).toBe(2);
    controller.dispose();
  });

  it("send a button's click to the agent with the values in it", async () => {
    const { t, controller } = await chat();
    fireEvent.change(slider(/Monthly investment/), { target: { value: "20000" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Explain these numbers" }));
      await tick();
    });
    const sent = t.calls.find((c) => c.op === "agent_ui.action");
    expect(sent?.params).toEqual({
      session_id: "s1",
      surface_id: "sip",
      name: "explain",
      context: { monthly: 20000, rate: 12, years: 10 },
      user_message: "Explain these numbers",
    });
    controller.dispose();
  });

  it("say where they show on a remote Host", async () => {
    const { t, controller } = await chat(true);
    expect(screen.getByTestId("agent-ui-card").textContent).toContain("This UI shows in the Zwiim desktop app.");
    expect(opens(t)).toBe(0);
    controller.dispose();
  });

  it("keep the person's values when folded and opened again", async () => {
    const { controller } = await chat();
    fireEvent.change(slider(/Monthly investment/), { target: { value: "20000" } });
    const header = screen.getByRole("button", { name: "SIP calculator" });
    fireEvent.click(header);
    expect(screen.queryByRole("slider", { name: /Monthly investment/ })).toBeNull();
    await act(async () => {
      fireEvent.click(header);
      await tick();
    });
    expect(slider(/Monthly investment/).value).toBe("20000");
    controller.dispose();
  });

  it("expand over the window keeping the person's values, and Esc or Collapse brings them back", async () => {
    const { controller } = await chat();
    fireEvent.change(slider(/Monthly investment/), { target: { value: "20000" } });
    const box = () => screen.getByTestId("agent-ui-card").querySelector("[data-surface-box]")!;
    expect(box().getAttribute("data-expanded")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Expand SIP calculator" }));
    expect(box().getAttribute("data-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "SIP calculator" })).toBe(box());
    expect(slider(/Monthly investment/).value).toBe("20000");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(box().getAttribute("data-expanded")).toBe("false");
    expect(slider(/Monthly investment/).value).toBe("20000");

    fireEvent.click(screen.getByRole("button", { name: "Expand SIP calculator" }));
    fireEvent.click(screen.getByRole("button", { name: "Collapse" }));
    expect(box().getAttribute("data-expanded")).toBe("false");
    controller.dispose();
  });

  it("show a surface the agent deleted and made again afresh", async () => {
    const { t, controller } = await chat();
    fireEvent.change(slider(/Monthly investment/), { target: { value: "20000" } });
    history.shownAt = "2026-12-06T10:05:00Z";
    t.handlers["agent_ui.open"] = () => ({
      surface_id: "sip",
      title: "SIP calculator",
      version: 1,
      components: created.components,
      data_model: { ...created.dataModel, monthly: 5000 },
    });
    await act(async () => {
      t.feedEvent("agent_ui", { session_id: "s1", surface_id: "sip", title: "SIP calculator", version: 2, change: "deleted" });
      t.feedEvent("agent_ui", { session_id: "s1", surface_id: "sip", title: "SIP calculator", version: 1, change: "shown" });
      await tick();
      await tick();
    });
    expect(slider(/Monthly investment/).value).toBe("5000");
    controller.dispose();
  });
});
