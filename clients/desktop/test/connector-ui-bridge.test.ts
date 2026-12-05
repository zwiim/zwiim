import { describe, expect, it, vi } from "vitest";
import { appBridge, type AppBridgeHost } from "@/panels/connector-ui/bridge";

const opened = {
  tool_name: "draw",
  input: { text: "a box" },
  result: { content: [{ type: "text", text: "drawn" }] },
};

function rig(call: AppBridgeHost["call"] = async () => ({ content: [] })) {
  const sent: unknown[] = [];
  const host: AppBridgeHost = {
    send: (m) => sent.push(m),
    call: vi.fn(call),
    resize: vi.fn(),
    openLink: vi.fn(async (url: string) => url.includes("yes")),
    draft: vi.fn((text: string) => !text.includes("nowhere")),
    blocked: vi.fn(),
    // Takes fullscreen; anything else stays inline.
    displayMode: vi.fn((mode: string) => (mode === "fullscreen" ? "fullscreen" : "inline")),
  };
  const bridge = appBridge(opened, host, { theme: "dark" });
  return { sent, host, post: bridge.receive, bridge };
}

const request = (id: number, method: string, params: unknown = {}) => ({ jsonrpc: "2.0", id, method, params });
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("appBridge", () => {
  it("answers initialize, then sends what the tool was given and returned once the app is ready", async () => {
    const { sent, post } = rig();
    post(request(1, "ui/initialize", { protocolVersion: "2026-01-26" }));
    expect(sent).toEqual([
      expect.objectContaining({
        jsonrpc: "2.0",
        id: 1,
        result: expect.objectContaining({
          protocolVersion: "2026-01-26",
          hostInfo: expect.objectContaining({ name: "Zwiim" }),
          hostCapabilities: { serverTools: {}, serverResources: {}, openLinks: {} },
          hostContext: expect.objectContaining({
            theme: "dark",
            displayMode: "inline",
            availableDisplayModes: ["inline", "fullscreen"],
            platform: "desktop",
          }),
        }),
      }),
    ]);
    // Nothing more until the app says it is initialized, and only once.
    post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    expect(sent.slice(1)).toEqual([
      { jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { text: "a box" } } },
      { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: opened.result },
    ]);
  });

  it("takes the app's tool calls and reads to its connector and answers with the result", async () => {
    const { sent, host, post } = rig(async () => ({ content: [{ type: "text", text: "saved" }] }));
    post(request(7, "tools/call", { name: "save", arguments: { scene: 1 } }));
    post(request(8, "resources/read", { uri: "ui://draw/shapes" }));
    await settle();
    expect(host.call).toHaveBeenCalledWith("tools/call", { name: "save", arguments: { scene: 1 } });
    expect(host.call).toHaveBeenCalledWith("resources/read", { uri: "ui://draw/shapes" });
    expect(sent).toContainEqual({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "saved" }] } });
  });

  it("answers a call the Host refused with an error the app can show", async () => {
    const { sent, post } = rig(async () => {
      throw Object.assign(new Error("The session has no running agent"), { code: "session_not_live" });
    });
    post(request(3, "tools/call", { name: "save" }));
    await settle();
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 3, error: { code: -32000, message: "Start this chat's agent to use this app." } },
    ]);
  });

  it("refuses malformed calls and methods it doesn't offer, without asking the Host", async () => {
    const { sent, host, post } = rig();
    post(request(1, "tools/call", { arguments: {} }));
    post(request(2, "resources/read", { uri: 5 }));
    post(request(3, "ui/update-model-context", {}));
    await settle();
    expect(host.call).not.toHaveBeenCalled();
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid params" } },
      { jsonrpc: "2.0", id: 2, error: { code: -32602, message: "Invalid params" } },
      { jsonrpc: "2.0", id: 3, error: { code: -32601, message: "Method not found" } },
    ]);
  });

  it("follows the app's size and ignores what isn't JSON-RPC", () => {
    const { sent, host, post } = rig();
    post({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width: 600, height: 480 } });
    post({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: "tall" } });
    post("hello");
    post({ id: 1, method: "ping" });
    expect(host.resize).toHaveBeenCalledTimes(1);
    expect(host.resize).toHaveBeenCalledWith(480);
    expect(sent).toEqual([]);
  });

  it("answers ping, and a display mode with the one the app is in now", () => {
    const { sent, host, post } = rig();
    post(request(1, "ping"));
    post(request(2, "ui/request-display-mode", { mode: "fullscreen" }));
    post(request(3, "ui/request-display-mode", { mode: "pip" }));
    post(request(4, "ui/request-display-mode", {}));
    expect(host.displayMode).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: 2, result: { mode: "fullscreen" } },
      { jsonrpc: "2.0", id: 3, result: { mode: "inline" } },
      { jsonrpc: "2.0", id: 4, error: { code: -32602, message: "Invalid params" } },
    ]);
  });

  it("tells a ready app when its display mode changes, and nothing before", () => {
    const { sent, post, bridge } = rig();
    bridge.displayModeChanged("fullscreen");
    expect(sent).toEqual([]);
    post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    sent.length = 0;
    bridge.displayModeChanged("fullscreen");
    expect(sent).toEqual([
      { jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "fullscreen" } },
    ]);
  });

  it("opens a web link the person agrees to, and tells the app when they don't", async () => {
    const { sent, host, post } = rig();
    post(request(1, "ui/open-link", { url: "https://example.com/yes" }));
    post(request(2, "ui/open-link", { url: "https://example.com/no" }));
    await settle();
    expect(host.openLink).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: 2, error: { code: -32000, message: "Link opening denied by user" } },
    ]);
  });

  it("asks nothing about a link that isn't a web or mail link", async () => {
    const { sent, host, post } = rig();
    post(request(1, "ui/open-link", { url: "file:///etc/passwd" }));
    post(request(2, "ui/open-link", { url: 5 }));
    await settle();
    expect(host.openLink).not.toHaveBeenCalled();
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "Invalid URL" } },
      { jsonrpc: "2.0", id: 2, error: { code: -32602, message: "Invalid params" } },
    ]);
  });

  it("puts the app's message in the composer as a draft for the person to send", () => {
    const { sent, host, post } = rig();
    post(request(1, "ui/message", { role: "user", content: { type: "text", text: "Explain this box" } }));
    post(request(2, "ui/message", { role: "user", content: [{ type: "text", text: "Two" }, { type: "text", text: "parts" }] }));
    post(request(3, "ui/message", { role: "user", content: { type: "text", text: "nowhere to go" } }));
    expect(host.draft).toHaveBeenNthCalledWith(1, "Explain this box");
    expect(host.draft).toHaveBeenNthCalledWith(2, "Two\n\nparts");
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: 2, result: {} },
      { jsonrpc: "2.0", id: 3, error: { code: -32000, message: "Message sending denied" } },
    ]);
  });

  it("drafts nothing from a message that isn't the person's text", () => {
    const { sent, host, post } = rig();
    post(request(1, "ui/message", { role: "assistant", content: { type: "text", text: "hi" } }));
    post(request(2, "ui/message", { role: "user", content: { type: "image", data: "x" } }));
    post(request(3, "ui/message", { role: "user", content: { type: "text", text: "   " } }));
    expect(host.draft).not.toHaveBeenCalled();
    expect(sent.map((m) => (m as { error?: unknown }).error)).toEqual([
      { code: -32000, message: "Invalid message format" },
      { code: -32000, message: "Invalid message format" },
      { code: -32000, message: "Invalid message format" },
    ]);
  });

  it("asks a ready app to tear down and waits for its answer, or a while", async () => {
    vi.useFakeTimers();
    try {
      const { sent, post, bridge } = rig();
      post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
      sent.length = 0;
      let done = false;
      void bridge.teardown("closed").then(() => (done = true));
      const ask = sent[0] as { id: string };
      expect(sent).toEqual([{ jsonrpc: "2.0", id: ask.id, method: "ui/resource-teardown", params: { reason: "closed" } }]);
      await vi.advanceTimersByTimeAsync(100);
      expect(done).toBe(false);
      post({ jsonrpc: "2.0", id: ask.id, result: {} });
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(true);

      // An app that never answers is closed anyway.
      let late = false;
      void bridge.teardown("closed").then(() => (late = true));
      await vi.advanceTimersByTimeAsync(2000);
      expect(late).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes an app that never said it was ready without asking it", async () => {
    const { sent, bridge } = rig();
    await bridge.teardown("closed");
    expect(sent).toEqual([]);
  });

  it("passes on each origin the app's CSP refused, as Zwiim's page script tells it", () => {
    const { sent, host, post } = rig();
    post({ jsonrpc: "2.0", method: "zwiim/blocked", params: { origin: "https://cdn.example" } });
    post({ jsonrpc: "2.0", method: "zwiim/blocked", params: { origin: 5 } });
    expect(host.blocked).toHaveBeenCalledTimes(1);
    expect(host.blocked).toHaveBeenCalledWith("https://cdn.example");
    expect(sent).toEqual([]);
  });
});
