import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type SessionSnapshot } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { SessionPanel } from "@/panels/SessionPanel";
import { FakeTransport, tick } from "./fakes";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(cleanup);

const snapshot: SessionSnapshot = {
  status: "connected",
  live_message: null,
  tool_calls: [],
  pending_request: null,
  pending_user_message: null,
  last_error: null,
  usage: null,
  options: null,
  commands: [{ name: "review", description: "Review a pull request", hint: null }],
};

const agent = (id: string, name: string, available: boolean) => ({
  agent: id,
  name,
  available,
  reason: available ? null : "not_installed",
  support: "supported",
  options: null,
});

/** A Host with delegation on or off, Claude Code and Codex ready and OpenCode not. */
function host(delegation: boolean) {
  const t = new FakeTransport();
  t.handlers["settings.get"] = () => ({ values: { "delegation.enabled": delegation } });
  t.handlers["agent.list"] = () => [
    agent("claude_code", "Claude Code", true),
    agent("codex", "Codex", true),
    agent("open_code", "OpenCode", false),
  ];
  t.handlers["session.follow_up"] = () => ({ outcome: "sent" });
  return t;
}

async function open(t: FakeTransport, launched: Partial<SessionSnapshot> = {}) {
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
  await act(async () =>
    t.frame({
      subscription_id: "sub-1",
      session_id: "s1",
      type: "snapshot",
      epoch: "e",
      event_seq: 1,
      snapshot: { ...snapshot, ...launched },
    } as never),
  );
  const box = screen.getByPlaceholderText(/^Send a message/) as HTMLTextAreaElement;
  fireEvent.focus(box);
  await tick();
  return { controller, box };
}

const type = (box: HTMLTextAreaElement, value: string) => fireEvent.change(box, { target: { value } });
const agentsMenu = () => screen.queryByRole("listbox", { name: "Agents" });
const sent = (t: FakeTransport) => t.calls.filter((c) => c.op === "session.follow_up").map((c) => c.params.blocks);

describe("agent mentions", () => {
  it("offers the ready agents after @", async () => {
    const { controller, box } = await open(host(true));
    type(box, "@");
    expect(agentsMenu()).toBeTruthy();
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      expect.stringContaining("Claude Code"),
      expect.stringContaining("Codex"),
    ]);
    controller.dispose();
  });

  it("picking an agent writes its name", async () => {
    const t = host(true);
    const { controller, box } = await open(t);
    type(box, "@co");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("@Codex ");
    expect(agentsMenu()).toBeNull();
    expect(sent(t)).toEqual([]);
    controller.dispose();
  });

  it("sends the mention as a delegation link", async () => {
    const t = host(true);
    const { controller, box } = await open(t);
    type(box, "@Codex run the tests");
    fireEvent.keyDown(box, { key: "Enter" });
    await tick();
    expect(sent(t)).toEqual([[{ type: "text", text: "[@Codex](zwiim://agent/codex) run the tests" }]]);
    controller.dispose();
  });

  it("stays plain text while delegation is off", async () => {
    const t = host(false);
    const { controller, box } = await open(t);
    type(box, "@");
    expect(agentsMenu()).toBeNull();
    type(box, "@Codex run the tests");
    fireEvent.keyDown(box, { key: "Enter" });
    await tick();
    expect(sent(t)).toEqual([[{ type: "text", text: "@Codex run the tests" }]]);
    controller.dispose();
  });

  it("stays plain text in a chat that launched without delegation", async () => {
    const t = host(true);
    const { controller, box } = await open(t, { delegation: false });
    type(box, "@");
    expect(agentsMenu()).toBeNull();
    type(box, "@Codex run the tests");
    fireEvent.keyDown(box, { key: "Enter" });
    await tick();
    expect(sent(t)).toEqual([[{ type: "text", text: "@Codex run the tests" }]]);
    controller.dispose();
  });

  it("follows the launch when the chat was opened while its agent launched", async () => {
    const t = host(true);
    const { controller, box } = await open(t, { delegation: null });
    type(box, "@");
    expect(agentsMenu()).toBeTruthy();
    const decided = (delegation: boolean, seq: number) =>
      act(async () =>
        t.frame({
          type: "event",
          subscription_id: "sub-1",
          event: { session_id: "s1", seq, type: "session.delegation", payload: { delegation } },
        } as never),
      );
    await decided(false, 2);
    expect(agentsMenu()).toBeNull();
    await decided(true, 3);
    type(box, "@ ");
    type(box, "@");
    expect(agentsMenu()).toBeTruthy();
    controller.dispose();
  });

  it("colors a typed mention in the box", async () => {
    const { controller, box } = await open(host(true));
    type(box, "@codex run it");
    const mention = document.querySelector('[data-typed-agent="codex"]');
    expect(mention?.textContent).toBe("@codex");
    expect(mention?.classList.contains("text-brand")).toBe(true);
    // The box's own text goes clear so the colored copy under it shows; the caret stays.
    expect(box.classList.contains("text-transparent")).toBe(true);
    type(box, "run it");
    expect(document.querySelector("[data-typed-agent]")).toBeNull();
    expect(box.classList.contains("text-transparent")).toBe(false);
    controller.dispose();
  });

  it("does not color mentions while delegation is off", async () => {
    const { controller, box } = await open(host(false));
    type(box, "@Codex run it");
    expect(document.querySelector("[data-typed-agent]")).toBeNull();
    controller.dispose();
  });

  it("does not open inside a word", async () => {
    const { controller, box } = await open(host(true));
    type(box, "me@co");
    expect(agentsMenu()).toBeNull();
    controller.dispose();
  });

  it("Escape dismisses, Enter then sends", async () => {
    const t = host(true);
    const { controller, box } = await open(t);
    type(box, "@co");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(agentsMenu()).toBeNull();
    fireEvent.keyDown(box, { key: "Enter" });
    await tick();
    expect(sent(t)).toEqual([[{ type: "text", text: "@co" }]]);
    controller.dispose();
  });

  it("leaves / to the slash menu", async () => {
    const { controller, box } = await open(host(true));
    type(box, "/");
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
    expect(agentsMenu()).toBeNull();
    controller.dispose();
  });

  it("a sent mention shows as its name", async () => {
    const t = host(true);
    t.handlers["session.history"] = (p) => ({
      session_id: p.session_id,
      turns: [
        {
          turn_id: "turn-0",
          role: "user",
          blocks: [{ type: "text", text: "[@Codex](zwiim://agent/codex) run it" }],
          timestamp: "2026-12-09T10:00:00Z",
        },
      ],
    });
    const { controller } = await open(t);
    await tick();
    const mention = document.querySelector('[data-agent="codex"]');
    expect(mention?.textContent).toBe("@Codex");
    // Mentions are brand blue (DESIGN.md "Color meaning"); `accent` is a hover tint.
    expect(mention?.classList.contains("text-brand")).toBe(true);
    expect(mention?.parentElement?.textContent).toContain("@Codex run it");
    expect(screen.queryByText(/zwiim:\/\/agent/)).toBeNull();
    controller.dispose();
  });
});
