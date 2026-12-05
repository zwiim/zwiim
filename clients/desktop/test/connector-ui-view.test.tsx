// An MCP App's card opens the app's own webview on the Host's computer, and
// says why not anywhere else.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { AppCard, AppCards } from "@/panels/connector-ui/AppCard";
import { FakeTransport, tick } from "./fakes";

const shell = vi.hoisted(() => ({ tauri: true, openLink: vi.fn(async (_url: string) => {}) }));
vi.mock("@/lib/bridge", async (o) => ({
  ...(await o<typeof import("@/lib/bridge")>()),
  isTauri: () => shell.tauri,
  openLink: shell.openLink,
}));
const views = vi.hoisted(() => ({
  appViewSupported: vi.fn(async () => true),
  appViewOpen: vi.fn(async (_id: string, _html: string, _proxy: string, _onMessage: (m: unknown) => void) => {}),
  appViewPlace: vi.fn(async () => {}),
  appViewSend: vi.fn(async () => {}),
  appViewClose: vi.fn(async () => {}),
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
const opened = (proxy: string | null) => ({
  instance_id: "app-1",
  session_id: "s1",
  connector_id: "c1",
  tool_name: "create_view",
  resource_uri: "ui://draw/app",
  html: "<html>draw</html>",
  input: {},
  result: { content: [] },
  proxy,
});

/** The card, opened. */
async function show(t: FakeTransport) {
  const view = await folded(t);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Draw" }));
    await tick();
  });
  return view;
}

/** The card as it first shows: folded. */
async function folded(t: FakeTransport) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  const view = render(
    <HostProvider value={controller}>
      <AppCard card={card} onDraft={() => true} />
    </HostProvider>,
  );
  await act(() => tick());
  return view;
}

describe("an MCP App's card", () => {
  it("opens the app's webview with its page and proxy, and closes both when it goes", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = () => opened("http://127.0.0.1:53111");
    t.handlers["connector.ui.close"] = () => ({});
    const view = await show(t);
    expect(views.appViewOpen).toHaveBeenCalledWith(
      "app-1",
      "<html>draw</html>",
      "http://127.0.0.1:53111",
      expect.any(Function),
    );

    view.unmount();
    await act(() => tick());
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
    expect(t.calls.some((c) => c.op === "connector.ui.close" && c.params.instance_id === "app-1")).toBe(true);
  });

  it("shows folded and opens nothing until opened; folding it closes the app", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = () => opened("http://127.0.0.1:53111");
    t.handlers["connector.ui.close"] = () => ({});
    await folded(t);
    const header = screen.getByRole("button", { name: "Draw" });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(t.calls.some((c) => c.op === "connector.ui.open")).toBe(false);

    await act(async () => {
      fireEvent.click(header);
      await tick();
    });
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(views.appViewOpen).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(header);
      await tick();
    });
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
    expect(t.calls.some((c) => c.op === "connector.ui.close")).toBe(true);
  });

  it("relays the app: its calls go to its connector, the answers back, and its size to the slot", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = () => opened("http://127.0.0.1:53111");
    t.handlers["connector.ui.close"] = () => ({});
    t.handlers["connector.ui.call"] = () => ({ result: { content: [{ type: "text", text: "saved" }] } });
    await show(t);
    const post = views.appViewOpen.mock.calls[0][3];

    await act(async () => {
      post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "save", arguments: { a: 1 } } });
      post({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width: 500, height: 2000 } });
      await tick();
    });
    const call = t.calls.find((c) => c.op === "connector.ui.call");
    expect(call?.params).toEqual({
      instance_id: "app-1",
      method: "tools/call",
      params: { name: "save", arguments: { a: 1 } },
    });
    expect(views.appViewSend).toHaveBeenCalledWith("app-1", {
      jsonrpc: "2.0",
      id: 4,
      result: { content: [{ type: "text", text: "saved" }] },
    });
    // As tall as the app asks, within bounds.
    expect(screen.getByTestId("app-card").querySelector("[data-app-slot]")?.getAttribute("style")).toContain(
      "height: 720px",
    );
  });

  it("asks the person before opening a link the app asks for, and tells the app what they chose", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = () => opened("http://127.0.0.1:53111");
    t.handlers["connector.ui.close"] = () => ({});
    await show(t);
    const post = views.appViewOpen.mock.calls[0][3];

    await act(async () => {
      post({ jsonrpc: "2.0", id: 1, method: "ui/open-link", params: { url: "https://example.com/a" } });
      await tick();
    });
    expect(screen.getByText("https://example.com/a")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open link" }));
      await tick();
    });
    expect(shell.openLink).toHaveBeenCalledWith("https://example.com/a");
    expect(views.appViewSend).toHaveBeenCalledWith("app-1", { jsonrpc: "2.0", id: 1, result: {} });
    expect(screen.queryByText("https://example.com/a")).toBeNull();

    await act(async () => {
      post({ jsonrpc: "2.0", id: 2, method: "ui/open-link", params: { url: "https://example.com/b" } });
      await tick();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Don't open" }));
      await tick();
    });
    expect(shell.openLink).toHaveBeenCalledTimes(1);
    expect(views.appViewSend).toHaveBeenCalledWith("app-1", {
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32000, message: "Link opening denied by user" },
    });
  });

  it("lets the app finish before it closes, and opens it again only once it has", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = () => opened("http://127.0.0.1:53111");
    t.handlers["connector.ui.close"] = () => ({});
    await show(t);
    const post = views.appViewOpen.mock.calls[0][3];
    post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    const header = screen.getByRole("button", { name: "Draw" });

    // Folded, then opened again before the app answers.
    await act(async () => {
      fireEvent.click(header);
      await tick();
      fireEvent.click(header);
      await tick();
    });
    const ask = (views.appViewSend.mock.calls as unknown as [string, { id?: string; method?: string }][])
      .map((c) => c[1])
      .find((m) => m.method === "ui/resource-teardown");
    expect(ask).toEqual(expect.objectContaining({ params: { reason: "closed" } }));
    expect(views.appViewClose).not.toHaveBeenCalled();
    expect(views.appViewOpen).toHaveBeenCalledTimes(1);

    await act(async () => {
      post({ jsonrpc: "2.0", id: ask!.id, result: {} });
      await tick();
    });
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
    expect(views.appViewOpen).toHaveBeenCalledTimes(2);
    expect(views.appViewClose.mock.invocationCallOrder[0]).toBeLessThan(views.appViewOpen.mock.invocationCallOrder[1]);
  });

  it("keeps three apps open at most: opening a fourth folds the one open longest", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = (p) => ({ ...opened("http://127.0.0.1:53111"), instance_id: p.instance_id });
    t.handlers["connector.ui.close"] = () => ({});
    const client = new HostClient({ transport: t });
    client.start();
    await tick();
    const cards = [1, 2, 3, 4].map((n) => ({ ...card, instance_id: `app-${n}`, title: `Draw ${n}` }));
    render(
      <HostProvider value={new HostController(client)}>
        <AppCards cards={cards} onDraft={() => true} />
      </HostProvider>,
    );
    for (const n of [1, 2, 3, 4]) {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: `Draw ${n}` }));
        await tick();
      });
    }
    const expanded = (n: number) => screen.getByRole("button", { name: `Draw ${n}` }).getAttribute("aria-expanded");
    expect([1, 2, 3, 4].map(expanded)).toEqual(["false", "true", "true", "true"]);
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
  });

  it("scrolls the chat by what the app passes on, as the person's own scroll", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = () => opened("http://127.0.0.1:53111");
    t.handlers["connector.ui.close"] = () => ({});
    const client = new HostClient({ transport: t });
    client.start();
    await tick();
    render(
      <HostProvider value={new HostController(client)}>
        <div data-transcript-viewport="" data-testid="chat">
          <AppCard card={card} onDraft={() => true} />
        </div>
      </HostProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Draw" }));
      await tick();
    });
    const chat = screen.getByTestId("chat");
    const scrollBy = vi.fn();
    chat.scrollBy = scrollBy as never;
    const wheels: number[] = [];
    chat.addEventListener("wheel", (e) => wheels.push(e.deltaY));
    const post = views.appViewOpen.mock.calls[0][3];
    post({ jsonrpc: "2.0", method: "zwiim/wheel", params: { dy: 90 } });
    expect(scrollBy).toHaveBeenCalledWith({ top: 90 });
    expect(wheels).toEqual([90]);
  });

  it("folds when the person starts scrolling the chat, not when the chat scrolls itself", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = () => opened("http://127.0.0.1:53111");
    t.handlers["connector.ui.close"] = () => ({});
    const client = new HostClient({ transport: t });
    client.start();
    await tick();
    render(
      <HostProvider value={new HostController(client)}>
        <div data-transcript-viewport="" data-testid="chat">
          <textarea aria-label="note" />
          <AppCard card={card} onDraft={() => true} />
        </div>
      </HostProvider>,
    );
    const header = screen.getByRole("button", { name: "Draw" });
    await act(async () => {
      fireEvent.click(header);
      await tick();
    });
    const chat = screen.getByTestId("chat");
    await act(async () => {
      fireEvent.scroll(chat);
      fireEvent.keyDown(screen.getByRole("textbox", { name: "note" }), { key: "ArrowDown" });
      fireEvent.keyDown(header, { key: " " });
      await tick();
    });
    expect(header.getAttribute("aria-expanded")).toBe("true");

    views.appViewPlace.mockClear();
    fireEvent.wheel(chat, { deltaY: 40 });
    // Out of sight at once, not left where it was while it closes.
    expect(views.appViewPlace).toHaveBeenCalledWith("app-1", null);
    await act(() => tick());
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(views.appViewClose).toHaveBeenCalledWith("app-1");
  });

  it("says to open it on the Host's computer when the Host gives no proxy", async () => {
    const t = new FakeTransport();
    t.handlers["connector.ui.open"] = () => opened(null);
    t.handlers["connector.ui.close"] = () => ({});
    await show(t);
    expect(views.appViewOpen).not.toHaveBeenCalled();
    expect(screen.getByTestId("app-card").textContent).toContain("Host's computer");
  });

  it("says what it needs on a Mac before macOS 14, and asks the Host nothing", async () => {
    views.appViewSupported.mockResolvedValueOnce(false);
    const t = new FakeTransport();
    await show(t);
    expect(t.calls.some((c) => c.op === "connector.ui.open")).toBe(false);
    expect(screen.getByTestId("app-card").textContent).toContain("macOS 14");
  });
});
