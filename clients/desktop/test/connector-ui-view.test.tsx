// An MCP App's card runs the app in a sandboxed frame, talks to it over
// postMessage, and says why not outside the desktop app.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController } from "@zwiim/sdk";
import { HostProvider, RemoteHostContext } from "@/lib/host-context";
import { AppCard, AppCards } from "@/panels/connector-ui/AppCard";
import { FakeTransport, tick } from "./fakes";

const shell = vi.hoisted(() => ({ tauri: true, openLink: vi.fn(async (_url: string) => {}) }));
vi.mock("@/lib/bridge", async (o) => ({
  ...(await o<typeof import("@/lib/bridge")>()),
  isTauri: () => shell.tauri,
  openLink: shell.openLink,
}));
const views = vi.hoisted(() => ({
  appViewOpen: vi.fn(async (_id: string, _html: string, _csp: unknown) => {}),
  appViewClose: vi.fn(async (_id: string) => {}),
}));
vi.mock("@/lib/app-view-host", () => views);

afterEach(async () => {
  cleanup();
  // A closing app finishes closing before the next test.
  await new Promise((r) => setTimeout(r, 0));
  vi.clearAllMocks();
  shell.tauri = true;
});

const card = { instance_id: "app-1", connector_id: "c1", tool_name: "create_view", title: "Draw", after_turn: null };
const opened = {
  instance_id: "app-1",
  session_id: "s1",
  connector_id: "c1",
  tool_name: "create_view",
  resource_uri: "ui://draw/app",
  html: "<html>draw</html>",
  input: {},
  result: { content: [] },
  csp: { connect_domains: ["https://api.draw.example"], resource_domains: [], frame_domains: [], base_uri_domains: [] },
};

function transport() {
  const t = new FakeTransport();
  t.handlers["connector.ui.open"] = (p) => ({ ...opened, instance_id: p.instance_id });
  return t;
}

async function mount(t: FakeTransport, ui: React.ReactNode) {
  const client = new HostClient({ transport: t });
  client.start();
  await tick();
  const view = render(<HostProvider value={new HostController(client)}>{ui}</HostProvider>);
  await act(() => tick());
  return view;
}

const header = (name = "Draw") => screen.getByRole("button", { name });

async function click(el: HTMLElement) {
  await act(async () => {
    fireEvent.click(el);
    await tick();
  });
}

/** The open app's frame: what it is sent, and a way to post as the app. */
function app(name = "Draw") {
  const frame = screen.getByTitle(name) as HTMLIFrameElement;
  const win = frame.contentWindow!;
  const sent = vi.spyOn(win, "postMessage").mockImplementation(() => {});
  const post = (data: unknown, source: Window = win) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent("message", { data, source }));
      await tick();
    });
  const got = () => sent.mock.calls.map((c) => c[0]);
  return { frame, post, got };
}

describe("an MCP App's card", () => {
  it("runs the app's page in a sandboxed frame, and drops it when it goes", async () => {
    const t = transport();
    const view = await mount(t, <AppCard card={card} onDraft={() => true} />);
    await click(header());
    expect(views.appViewOpen).toHaveBeenCalledWith("app-1", "<html>draw</html>", opened.csp);
    const { frame } = app();
    expect(frame.getAttribute("src")).toBe("zwiim-app://app-1/");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");

    view.unmount();
    await act(() => tick());
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
  });

  it("shows folded and opens nothing until opened; folding it closes the app", async () => {
    const t = transport();
    await mount(t, <AppCard card={card} onDraft={() => true} />);
    expect(header().getAttribute("aria-expanded")).toBe("false");
    expect(t.calls.some((c) => c.op === "connector.ui.open")).toBe(false);

    await click(header());
    expect(header().getAttribute("aria-expanded")).toBe("true");
    await click(header());
    expect(header().getAttribute("aria-expanded")).toBe("false");
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
  });

  it("relays its own frame only: calls go to its connector, answers back, its size to the slot", async () => {
    const t = transport();
    t.handlers["connector.ui.call"] = () => ({ result: { content: [{ type: "text", text: "saved" }] } });
    await mount(t, <AppCard card={card} onDraft={() => true} />);
    await click(header());
    const { post, got } = app();

    await post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "evil" } }, window);
    expect(t.calls.some((c) => c.op === "connector.ui.call")).toBe(false);

    await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "save", arguments: { a: 1 } } });
    await post({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width: 500, height: 2000 } });
    expect(t.calls.find((c) => c.op === "connector.ui.call")?.params).toEqual({
      instance_id: "app-1",
      method: "tools/call",
      params: { name: "save", arguments: { a: 1 } },
    });
    expect(got()).toContainEqual({ jsonrpc: "2.0", id: 4, result: { content: [{ type: "text", text: "saved" }] } });
    // As tall as the app asks, within bounds.
    expect(screen.getByTestId("app-card").querySelector("[data-app-slot]")?.getAttribute("style")).toContain(
      "height: 720px",
    );
  });

  it("closes an app whose frame loads another page, and relays nothing from it", async () => {
    const t = transport();
    await mount(t, <AppCard card={card} onDraft={() => true} />);
    await click(header());
    const { frame, post } = app();
    await act(async () => {
      fireEvent.load(frame);
      await tick();
    });
    expect(frame.isConnected).toBe(true);

    await act(async () => {
      fireEvent.load(frame);
      await tick();
    });
    await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "save" } });
    expect(t.calls.some((c) => c.op === "connector.ui.call")).toBe(false);
    expect(frame.isConnected).toBe(false);
    expect(screen.getByTestId("app-card").textContent).toContain("tried to load another page");
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
  });

  it("asks the person before opening a link the app asks for, and tells the app what they chose", async () => {
    await mount(transport(), <AppCard card={card} onDraft={() => true} />);
    await click(header());
    const { post, got } = app();

    await post({ jsonrpc: "2.0", id: 1, method: "ui/open-link", params: { url: "https://example.com/a" } });
    expect(screen.getByText("https://example.com/a")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Open link" }));
    expect(shell.openLink).toHaveBeenCalledWith("https://example.com/a");
    expect(got()).toContainEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(screen.queryByText("https://example.com/a")).toBeNull();

    await post({ jsonrpc: "2.0", id: 2, method: "ui/open-link", params: { url: "https://example.com/b" } });
    await click(screen.getByRole("button", { name: "Don't open" }));
    expect(shell.openLink).toHaveBeenCalledTimes(1);
    expect(got()).toContainEqual({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32000, message: "Link opening denied by user" },
    });
  });

  it("folds at once and lets a ready app finish out of sight before it closes", async () => {
    await mount(transport(), <AppCard card={card} onDraft={() => true} />);
    await click(header());
    const { frame, post, got } = app();
    await post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });

    await click(header());
    const ask = got().find((m) => (m as { method?: string }).method === "ui/resource-teardown") as { id: string };
    expect(ask).toEqual(expect.objectContaining({ params: { reason: "closed" } }));
    expect(header().getAttribute("aria-expanded")).toBe("false");
    expect(frame.isConnected).toBe(true);
    expect(frame.closest("[hidden]")).not.toBeNull();
    expect(views.appViewClose).not.toHaveBeenCalled();

    await post({ jsonrpc: "2.0", id: ask.id, result: {} });
    expect(frame.isConnected).toBe(false);
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
  });

  it("opens a fresh app when opened again while the last one finishes", async () => {
    await mount(transport(), <AppCard card={card} onDraft={() => true} />);
    await click(header());
    const first = app();
    await first.post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });

    await click(header());
    await click(header());
    expect(header().getAttribute("aria-expanded")).toBe("true");
    expect(first.frame.isConnected).toBe(false);
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
    await act(() => tick());
    expect(views.appViewOpen).toHaveBeenCalledTimes(2);
    expect(screen.getByTitle("Draw")).not.toBe(first.frame);
  });

  it("expands over the window without reloading the app, and Esc or Collapse brings it back", async () => {
    await mount(transport(), <AppCard card={card} onDraft={() => true} />);
    await click(header());
    const { frame, post, got } = app();
    await post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    const box = () => screen.getByTestId("app-card").querySelector("[data-app-slot]")!;

    await click(screen.getByRole("button", { name: "Expand Draw" }));
    expect(box().getAttribute("data-expanded")).toBe("true");
    // The same frame, so the app keeps what it drew.
    expect(screen.getByTitle("Draw")).toBe(frame);
    expect(got()).toContainEqual({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { displayMode: "fullscreen" },
    });

    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
      await tick();
    });
    expect(box().getAttribute("data-expanded")).toBe("false");
    expect(got()).toContainEqual({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { displayMode: "inline" },
    });

    await click(screen.getByRole("button", { name: "Expand Draw" }));
    await click(screen.getByRole("button", { name: "Collapse" }));
    expect(box().getAttribute("data-expanded")).toBe("false");
    expect(screen.getByTitle("Draw")).toBe(frame);
  });

  it("expands when the app asks, and says which mode it is in", async () => {
    await mount(transport(), <AppCard card={card} onDraft={() => true} />);
    await click(header());
    const { post, got } = app();
    await post({ jsonrpc: "2.0", id: 5, method: "ui/request-display-mode", params: { mode: "fullscreen" } });
    expect(got()).toContainEqual({ jsonrpc: "2.0", id: 5, result: { mode: "fullscreen" } });
    expect(screen.getByTestId("app-card").querySelector("[data-app-slot]")!.getAttribute("data-expanded")).toBe("true");
    await post({ jsonrpc: "2.0", id: 6, method: "ui/request-display-mode", params: { mode: "pip" } });
    expect(got()).toContainEqual({ jsonrpc: "2.0", id: 6, result: { mode: "fullscreen" } });
  });

  /** Puts the open apps' frames at `indexes` on screen; the rest stay at 0,0, out of view. */
  function onScreen(indexes: number[]) {
    const frames = screen.getAllByTestId("app-card").map((c) => c.querySelector("iframe"));
    for (const i of indexes) vi.spyOn(frames[i]!, "getBoundingClientRect").mockReturnValue({ top: 100, bottom: 400 } as DOMRect);
  }

  it("keeps three apps open at most: a fourth folds the one open longest that is out of view", async () => {
    const cards = [1, 2, 3, 4].map((n) => ({ ...card, instance_id: `app-${n}`, title: `Draw ${n}` }));
    await mount(transport(), <AppCards cards={cards} onDraft={() => true} />);
    for (const n of [1, 2, 3]) await click(header(`Draw ${n}`));
    // The first is on screen; the second and third are scrolled away (jsdom puts every frame at 0,0).
    onScreen([0]);
    await click(header("Draw 4"));
    const expanded = (n: number) => header(`Draw ${n}`).getAttribute("aria-expanded");
    expect([1, 2, 3, 4].map(expanded)).toEqual(["true", "false", "true", "true"]);
    expect(views.appViewClose).toHaveBeenCalledWith("app-2");
  });

  it("keeps three apps open at most: with every one in view, a fourth folds the one open longest", async () => {
    const cards = [1, 2, 3, 4].map((n) => ({ ...card, instance_id: `app-${n}`, title: `Draw ${n}` }));
    await mount(transport(), <AppCards cards={cards} onDraft={() => true} />);
    for (const n of [1, 2, 3]) await click(header(`Draw ${n}`));
    onScreen([0, 1, 2]);
    await click(header("Draw 4"));
    const expanded = (n: number) => header(`Draw ${n}`).getAttribute("aria-expanded");
    expect([1, 2, 3, 4].map(expanded)).toEqual(["false", "true", "true", "true"]);
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
  });

  it("says it shows on the Host's computer on a remote Host, and asks the Host nothing", async () => {
    const t = transport();
    await mount(
      t,
      <RemoteHostContext.Provider value={true}>
        <AppCard card={card} onDraft={() => true} />
      </RemoteHostContext.Provider>,
    );
    await click(header());
    expect(screen.getByTestId("app-card").textContent).toContain("This app shows on the Host's computer.");
    expect(t.calls.some((c) => c.op === "connector.ui.open")).toBe(false);
  });

  it("says it shows in the desktop app anywhere else, and asks the Host nothing", async () => {
    shell.tauri = false;
    const t = transport();
    await mount(t, <AppCard card={card} onDraft={() => true} />);
    await click(header());
    expect(screen.getByTestId("app-card").textContent).toContain("Zwiim desktop app");
    expect(t.calls.some((c) => c.op === "connector.ui.open")).toBe(false);
  });
});
