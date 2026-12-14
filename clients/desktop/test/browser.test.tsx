import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostClient,
  HostController,
  type BrowserInput,
  type BrowserStreamHandlers,
  type BrowserTab,
  type BrowserUiRequest,
  ZwiimClientError,
} from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { addressUrl, browserShortcut, fitFrame, fromPage, keyInput, modifiersOf, searchEngineOf, toPage } from "@/lib/browser-input";
import { fileDragProps } from "@/lib/file-drag";
import { useShortcut } from "@/lib/shortcuts";
import { BrowserPanel, GhostCursor } from "@/panels/BrowserPanel";
import { RecordingProvider } from "@/panels/automations/recording";
import { DatePicker, FindBar, PageMenu, SelectPicker } from "@/panels/BrowserPageUi";
import { FakeTransport, tick } from "./fakes";

afterEach(cleanup);

const automations = vi.hoisted(() => ({ shown: true }));
vi.mock("@/panels/automations/shown", () => ({
  get AUTOMATIONS_SHOWN() {
    return automations.shown;
  },
}));

const key =(key: string, more: Partial<KeyboardEvent> = {}) => ({
  key,
  code: more.code ?? "",
  keyCode: more.keyCode ?? 0,
  altKey: more.altKey ?? false,
  ctrlKey: more.ctrlKey ?? false,
  metaKey: more.metaKey ?? false,
  shiftKey: more.shiftKey ?? false,
});

describe("browser input", () => {
  it("counts modifiers as CDP does", () => {
    expect(modifiersOf(key("a", { altKey: true, shiftKey: true }))).toBe(9);
    expect(modifiersOf(key("a", { ctrlKey: true, metaKey: true }))).toBe(6);
  });

  it("shows where the agent acts, then fades", () => {
    vi.useFakeTimers();
    try {
      const action = { tab_id: "t", kind: "type" as const, x: 50, y: 20, box: { x: 10, y: 10, width: 80, height: 20 } };
      const half = (p: { x: number; y: number }) => ({ x: p.x / 2, y: p.y / 2 });
      render(<GhostCursor action={action} seq={1} place={half} />);
      const ghost = screen.getByTestId("ghost-cursor");
      expect(ghost.className).toContain("opacity-100");
      const ring = ghost.firstElementChild as HTMLElement;
      expect([ring.style.left, ring.style.top, ring.style.width, ring.style.height]).toEqual(["5px", "5px", "40px", "10px"]);
      act(() => vi.advanceTimersByTime(1500));
      expect(ghost.className).toContain("opacity-0");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fits a frame in its box and maps the pointer back to the page", () => {
    const fit = fitFrame({ width: 400, height: 400 }, { width: 800, height: 600 });
    expect(fit).toEqual({ x: 0, y: 50, width: 400, height: 300 });
    expect(toPage({ x: 200, y: 200 }, fit, { width: 800, height: 600 })).toEqual({ x: 400, y: 300 });
    expect(toPage({ x: 200, y: 20 }, fit, { width: 800, height: 600 })).toBeNull();
    expect(fromPage({ x: 400, y: 300 }, fit, { width: 800, height: 600 })).toEqual({ x: 200, y: 200 });
    expect(toPage({ x: 1, y: 1 }, fitFrame({ width: 10, height: 10 }, { width: 0, height: 0 }), { width: 0, height: 0 })).toBeNull();
  });

  it("gives typing keys their text, and others none", () => {
    expect(keyInput(key("a", { code: "KeyA", keyCode: 65 }), "down")).toEqual({
      type: "key",
      action: "down",
      key: "a",
      code: "KeyA",
      modifiers: 0,
      text: "a",
      key_code: 65,
    });
    expect(keyInput(key("a", { code: "KeyA" }), "up")).not.toHaveProperty("text");
    expect(keyInput(key("Enter", { code: "Enter", keyCode: 13 }), "down")).not.toHaveProperty("text");
    expect(keyInput(key("a", { metaKey: true }), "down")).not.toHaveProperty("text");
    expect(keyInput(key("é"), "down")).toHaveProperty("text", "é");
  });

  it("keeps the panel's shortcuts and lets other keys through", () => {
    expect(browserShortcut(key("l", { metaKey: true }), "macos")).toBe("address");
    expect(browserShortcut(key("t", { metaKey: true }), "macos")).toBe("new_tab");
    expect(browserShortcut(key("w", { metaKey: true }), "macos")).toBe("close_tab");
    expect(browserShortcut(key("r", { metaKey: true }), "macos")).toBe("reload");
    // ⌘⇧R is the app's Show review.
    expect(browserShortcut(key("R", { metaKey: true, shiftKey: true }), "macos")).toBeNull();
    expect(browserShortcut(key("[", { metaKey: true }), "macos")).toBe("back");
    expect(browserShortcut(key("]", { metaKey: true }), "macos")).toBe("forward");
    expect(browserShortcut(key("p", { metaKey: true }), "macos")).toBe("print");
    expect(browserShortcut(key("l", { ctrlKey: true }), "macos")).toBeNull();
    expect(browserShortcut(key("l", { ctrlKey: true }), "windows")).toBe("address");
    expect(browserShortcut(key("a", { metaKey: true }), "macos")).toBeNull();
  });

  it("reads an address bar entry", () => {
    expect(addressUrl("  ")).toBeNull();
    expect(addressUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(addressUrl("about:blank")).toBe("about:blank");
    expect(addressUrl("example.com")).toBe("https://example.com");
    expect(addressUrl("localhost:5173/app")).toBe("http://localhost:5173/app");
    expect(addressUrl("127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
    expect(addressUrl("example.com:8080")).toBe("https://example.com:8080");
  });

  it("searches for what is no address, with the chosen engine", () => {
    expect(addressUrl("best pizza")).toBe("https://www.google.com/search?q=best%20pizza");
    expect(addressUrl("pizza", "duckduckgo")).toBe("https://duckduckgo.com/?q=pizza");
    expect(addressUrl("note: c++ & rust", "brave")).toBe("https://search.brave.com/search?q=note%3A%20c%2B%2B%20%26%20rust");
    expect(addressUrl("example.com/a b")).toBe("https://www.google.com/search?q=example.com%2Fa%20b");
    expect(addressUrl("intranet:8080/x")).toBe("https://intranet:8080/x");
    expect(searchEngineOf("brave")).toBe("brave");
    expect(searchEngineOf(null)).toBe("google");
    expect(searchEngineOf("bing")).toBe("google");
  });
});

const tab = (tab_id: string, more: Partial<BrowserTab> = {}): BrowserTab => ({
  tab_id,
  owner: { kind: "session", session_id: "s1" },
  url: "https://example.com/",
  title: "Example",
  position: 0,
  loading: false,
  discarded: false,
  crashed: false,
  ...more,
});

class StreamingTransport extends FakeTransport {
  streams: { id: string; handlers: BrowserStreamHandlers; sent: BrowserInput[]; closed: boolean }[] = [];
  openBrowserStream(id: string, handlers: BrowserStreamHandlers) {
    const s = { id, handlers, sent: [] as BrowserInput[], closed: false };
    this.streams.push(s);
    return { send: (i: BrowserInput) => void s.sent.push(i), close: () => void (s.closed = true) };
  }
}

describe("what the page does not paint", () => {
  const same = (p: { x: number; y: number }) => p;

  it("offers the menu for what was right-clicked, and the page's history", () => {
    const onAction = vi.fn();
    const onClose = vi.fn();
    const menu = { tab_id: "a", x: 30, y: 40, link_url: "https://a.test/docs", selection: "hello", editable: false };
    render(<PageMenu menu={menu} place={same} view={null} onAction={onAction} onClose={onClose} />);
    const items = screen.getAllByRole("menuitem").map((i) => i.textContent);
    expect(items).toEqual(["Open link in new tab", "Copy link address", "Copy", "Back", "Forward", "Reload"]);
    fireEvent.click(screen.getByText("Copy link address"));
    expect(onAction).toHaveBeenCalledWith({ kind: "copy", text: "https://a.test/docs" });
    expect(onClose).toHaveBeenCalled();
  });

  it("lists a select's options and picks one by click or keys", () => {
    const onAnswer = vi.fn();
    const request = {
      request_id: "ui-1",
      tab_id: "a",
      owner: { kind: "personal" as const },
      kind: "select" as const,
      x: 0,
      y: 0,
      width: 200,
      height: 30,
      options: [
        { index: 0, label: "Apple", disabled: false, selected: true },
        { index: 1, label: "Banana", disabled: false, selected: false, group: "More" },
        { index: 2, label: "Cherry", disabled: true, selected: false, group: "More" },
      ],
    };
    render(<SelectPicker request={request} place={same} view={null} onAnswer={onAnswer} />);
    expect(screen.getByText("More")).toBeTruthy();
    expect((screen.getByRole("option", { name: "Cherry" }) as HTMLButtonElement).disabled).toBe(true);
    const list = screen.getByRole("listbox");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "select", accept: true, index: 1 });
    fireEvent.click(screen.getByRole("option", { name: "Apple" }));
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "select", accept: true, index: 0 });
    fireEvent.keyDown(list, { key: "Escape" });
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "select", accept: false });
  });

  it("picks a date, or clears it", () => {
    const onAnswer = vi.fn();
    const request = {
      request_id: "ui-2",
      tab_id: "a",
      owner: { kind: "personal" as const },
      kind: "date" as const,
      input_type: "date" as const,
      value: "2026-11-13",
      x: 0,
      y: 0,
      width: 200,
      height: 30,
    };
    render(<DatePicker request={request} place={same} view={null} onAnswer={onAnswer} />);
    const input = screen.getByLabelText("Value") as HTMLInputElement;
    expect(input.value).toBe("2026-11-13");
    fireEvent.change(input, { target: { value: "2026-12-25" } });
    fireEvent.click(screen.getByText("Done"));
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "date", accept: true, value: "2026-12-25" });
    fireEvent.click(screen.getByText("Clear"));
    expect(onAnswer).toHaveBeenLastCalledWith({ kind: "date", accept: true, value: "" });
  });

  it("finds as the person types and steps through the matches", async () => {
    vi.useFakeTimers();
    try {
      const find = vi.fn(async () => ({ matches: 3, current: 1 }));
      const onClose = vi.fn();
      render(<FindBar find={find} onClose={onClose} />);
      const input = screen.getByLabelText("Find in page");
      // The global focus ring shows: nothing hides the outline.
      expect(input.className).not.toContain("outline-none");
      fireEvent.change(input, { target: { value: "apple" } });
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(find).toHaveBeenCalledWith("apple", false);
      expect(screen.getByText("1/3")).toBeTruthy();
      fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
      expect(find).toHaveBeenLastCalledWith("apple", true);
      fireEvent.keyDown(input, { key: "Escape" });
      expect(onClose).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** A browser tab's title, without its mark or whose it is. */
const tabName = (b: HTMLElement) => b.getAttribute("aria-label")!.replace(/, (agent's|your) tab$/, "");
/** Opens the address row's ⋯ menu. */
const more = () => fireEvent.click(screen.getByRole("button", { name: "More browser actions" }));

describe("browser panel", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  async function mount(
    t: StreamingTransport,
    tabs: BrowserTab[],
    engine: object = { state: "running", version: "157" },
    wide?: { wide: boolean; onWide(): void },
  ) {
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <BrowserPanel workspaceId="w1" sessionId="s1" active {...wide} />
      </HostProvider>,
    );
    await tick();
    expect(t.sent).toContainEqual({ op: "browser.subscribe" });
    await act(async () => t.frame({ type: "browser.snapshot", tabs, engine } as never));
    await tick();
    return controller;
  }

  it("scrolls the tab row with a mouse wheel, and the shown tab into view", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    const into = vi.fn();
    HTMLElement.prototype.scrollIntoView = into;
    await mount(t, [tab("a"), tab("b", { title: "Second" })]);
    expect(into.mock.contexts.at(-1)).toBe(screen.getAllByRole("tab")[0]);
    const row = screen.getByRole("tablist").parentElement!;
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 600 });
    Object.defineProperty(row, "clientWidth", { configurable: true, value: 200 });
    const down = new WheelEvent("wheel", { deltaY: 80, cancelable: true });
    row.dispatchEvent(down);
    expect(row.scrollLeft).toBe(80);
    expect(down.defaultPrevented).toBe(true);
    // A sideways swipe is the trackpad's own.
    const side = new WheelEvent("wheel", { deltaX: 40, deltaY: 5, cancelable: true });
    row.dispatchEvent(side);
    expect(side.defaultPrevented).toBe(false);
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("lists the session's tabs and the person's, and opens a new one for the session", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.open"] = (p) => tab("n", { owner: p.owner, url: "about:blank", title: "", position: 1 });
    await mount(t, [tab("a"), tab("p", { owner: { kind: "personal" }, title: "Mine" }), tab("other", { owner: { kind: "session", session_id: "s2" } })]);
    const tabs = screen.getAllByRole("tab").map(tabName);
    expect(tabs).toEqual(["Example", "Mine"]);
    // Agent tabs first, a divider, then the person's own; each says whose it is.
    expect(screen.getAllByRole("tab").map((b) => b.getAttribute("aria-label"))).toEqual(["Example, agent's tab", "Mine, your tab"]);
    expect(within(screen.getByRole("tablist")).getAllByRole("separator", { hidden: true })).toHaveLength(1);
    // The tab list holds tabs: + sits outside it, the closes are out of the Tab order, and ← → rove.
    expect(within(screen.getByRole("tablist")).queryByRole("button", { name: "New tab" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close Mine" }).tabIndex).toBe(-1);
    const [first, second] = screen.getAllByRole("tab");
    expect([first!.tabIndex, second!.tabIndex]).toEqual([0, -1]);
    act(() => first!.focus());
    fireEvent.keyDown(first!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(first);

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.tab.open")!.params).toEqual({ owner: { kind: "session", session_id: "s1" } });
    expect(screen.getAllByRole("tab").map(tabName)).toContain("New tab");
  });

  it("closes the focused tab with Delete, as its × does", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.close"] = () => ({});
    await mount(t, [tab("a")]);
    const only = screen.getByRole("tab");
    expect(only.getAttribute("aria-keyshortcuts")).toBe("Delete");
    fireEvent.keyDown(only, { key: "Delete" });
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.tab.close").map((c) => c.params)).toEqual([{ tab_id: "a" }]);
  });

  it("announces the Host's refusal when a new tab is past the cap", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    const message = "This chat has 20 browser tabs open, its most. Close one to open another.";
    t.handlers["browser.tab.open"] = () => {
      throw new ZwiimClientError("too_many_tabs", message);
    };
    await mount(t, [tab("a")]);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await tick();
    expect(screen.getByRole("alert").textContent).toBe(message);
  });

  it("with no tab open, says so and offers a new one", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.tab.open"] = (p) => tab("n", { owner: p.owner, url: "about:blank", title: "", position: 1 });
    await mount(t, []);
    expect(screen.getByRole("heading", { name: "No page open" })).toBeTruthy();
    fireEvent.click(screen.getByText("New tab", { selector: "button" }));
    await tick();
    expect(t.calls.some((c) => c.op === "browser.tab.open")).toBe(true);
  });

  it("follows the agent to the tab it opens and the tab it acts on", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    await mount(t, [tab("a"), tab("b", { title: "Bee", position: 1 }), tab("p", { owner: { kind: "personal" }, title: "Mine" })]);
    const selected = () => tabName(screen.getByRole("tab", { selected: true }));
    const acts = (tab_id: string) =>
      act(async () => t.frame({ type: "browser.agent.action", action: { tab_id, kind: "click", x: 1, y: 1 } } as never));
    expect(selected()).toBe("Example");

    await act(async () => t.frame({ type: "browser.tab.state", tab: tab("n", { title: "Opened", position: 2 }) } as never));
    expect(selected()).toBe("Opened");
    await acts("b");
    expect(selected()).toBe("Bee");
    // Reading or loading a page, not only acting on it.
    await act(async () => t.frame({ type: "browser.agent.working", tab_id: "a" } as never));
    expect(selected()).toBe("Example");
    await acts("b");
    expect(selected()).toBe("Bee");

    // Not into another session's tab, and not away from the person's own.
    await act(async () => t.frame({ type: "browser.tab.state", tab: tab("o", { owner: { kind: "session", session_id: "s2" } }) } as never));
    await acts("o");
    expect(selected()).toBe("Bee");
    fireEvent.click(screen.getAllByRole("tab").find((b) => tabName(b) === "Mine")!);
    await acts("a");
    await act(async () => t.frame({ type: "browser.tab.state", tab: tab("m", { title: "Later", position: 3 }) } as never));
    expect(selected()).toBe("Mine");
  });

  it("goes to what the address bar says, and steps through history", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.navigate"] = (p) => tab("a", { url: p.url ?? "https://example.com/" });
    await mount(t, [tab("a")]);
    const address = screen.getByLabelText("Address") as HTMLInputElement;
    expect(address.value).toBe("https://example.com/");
    fireEvent.change(address, { target: { value: "localhost:5173" } });
    fireEvent.submit(address.closest("form")!);
    await tick();
    expect(t.calls.find((c) => c.op === "browser.tab.navigate")!.params).toEqual({ tab_id: "a", url: "http://localhost:5173" });
    expect(address.value).toBe("http://localhost:5173");

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.tab.navigate").at(-1)!.params).toEqual({ tab_id: "a", action: "back" });
  });

  it("streams the selected tab, sends it keys and keeps the shortcuts", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.navigate"] = () => tab("a");
    await mount(t, [tab("a")]);
    expect(t.calls.find((c) => c.op === "browser.view.open")!.params).toMatchObject({ tab_id: "a", viewport: { width: 100, height: 100 } });
    expect(t.streams.map((s) => s.id)).toEqual(["st1"]);

    const page = screen.getByLabelText("Page: Example");
    fireEvent.keyDown(page, { key: "a", code: "KeyA", keyCode: 65 });
    fireEvent.keyUp(page, { key: "a", code: "KeyA", keyCode: 65 });
    expect(t.streams[0]!.sent).toEqual([
      { type: "key", action: "down", key: "a", code: "KeyA", modifiers: 0, text: "a", key_code: 65 },
      { type: "key", action: "up", key: "a", code: "KeyA", modifiers: 0, key_code: 65 },
    ]);

    const mod = navigator.userAgent.includes("Mac") ? { metaKey: true } : { ctrlKey: true };
    fireEvent.keyDown(page, { key: "r", code: "KeyR", ...mod });
    await tick();
    expect(t.streams[0]!.sent).toHaveLength(2);
    expect(t.calls.find((c) => c.op === "browser.tab.navigate")!.params).toEqual({ tab_id: "a", action: "reload" });

    cleanup();
    await tick();
    expect(t.streams[0]!.closed).toBe(true);
    expect(t.calls.find((c) => c.op === "browser.view.close")!.params).toEqual({ stream_id: "st1" });
  });

  it("opens find in page with the shortcut and clears it on close", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.find"] = (p) => (p.query ? { matches: 2, current: 1 } : { matches: 0, current: 0 });
    await mount(t, [tab("a")]);
    const mod = navigator.userAgent.includes("Mac") ? { metaKey: true } : { ctrlKey: true };
    fireEvent.keyDown(screen.getByLabelText("Page: Example"), { key: "f", code: "KeyF", ...mod });
    const input = screen.getByLabelText("Find in page");
    fireEvent.change(input, { target: { value: "apple" } });
    await act(async () => new Promise((r) => setTimeout(r, 200)));
    expect(t.calls.find((c) => c.op === "browser.tab.find")!.params).toEqual({ tab_id: "a", query: "apple", backwards: false });
    expect(screen.getByText("1/2")).toBeTruthy();
    fireEvent.click(screen.getByTitle("Close"));
    await tick();
    expect(screen.queryByLabelText("Find in page")).toBeNull();
    expect(t.calls.filter((c) => c.op === "browser.tab.find").at(-1)!.params).toEqual({ tab_id: "a", query: "", backwards: false });
  });

  it("keeps ⌘T and ⌘W for the page and lets the app's other shortcuts through, typing staying with the page", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.close"] = () => ({});
    await mount(t, [tab("a")]);
    const app = { close: vi.fn(), chat: vi.fn(), sidebar: vi.fn(), files: vi.fn(), review: vi.fn(), tab: vi.fn() };
    function Shell() {
      useShortcut("close-tab", app.close);
      useShortcut("new-chat", app.chat);
      useShortcut("toggle-sidebar", app.sidebar);
      useShortcut("show-files", app.files);
      useShortcut("show-review", app.review);
      useShortcut("tab-1", app.tab);
      return null;
    }
    render(<Shell />);
    const mod = navigator.userAgent.includes("Mac") ? { metaKey: true } : { ctrlKey: true };
    const page = screen.getByLabelText("Page: Example");
    const sent = () => t.streams[0]!.sent.filter((i) => i.type === "key");

    // The browser's own: its tab closes, the app's tab does not.
    fireEvent.keyDown(page, { key: "w", code: "KeyW", ...mod });
    fireEvent.keyDown(page, { key: "t", code: "KeyT", ...mod });
    await tick();
    expect(app.close).not.toHaveBeenCalled();
    expect(app.chat).not.toHaveBeenCalled();
    expect(t.calls.filter((c) => c.op === "browser.tab.close").map((c) => c.params)).toEqual([{ tab_id: "a" }]);

    // The app's: they reach it, and the page gets nothing of them.
    for (const k of [
      { key: "b", code: "KeyB", ...mod },
      { key: "E", code: "KeyE", shiftKey: true, ...mod },
      { key: "R", code: "KeyR", shiftKey: true, ...mod },
      { key: "1", code: "Digit1", ...mod },
    ]) {
      fireEvent.keyDown(page, k);
      fireEvent.keyUp(page, k);
    }
    expect([app.sidebar, app.files, app.review, app.tab].map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 1]);
    expect(sent()).toEqual([]);

    // Typing, and the page's own ⌘ keys, stay with the page.
    fireEvent.keyDown(page, { key: "b", code: "KeyB", keyCode: 66 });
    fireEvent.keyDown(page, { key: "a", code: "KeyA", keyCode: 65, ...mod });
    expect(sent().map((i) => (i as { key: string }).key)).toEqual(["b", "a"]);
    expect(app.sidebar).toHaveBeenCalledTimes(1);
  });

  it("saves the page as a PDF from the button or the shortcut", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.print"] = () => ({ name: "Example.pdf" });
    await mount(t, [tab("a")]);
    more();
    fireEvent.click(screen.getByRole("menuitem", { name: /^Save as PDF/ }));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.tab.print")!.params).toEqual({ tab_id: "a" });
    expect(screen.getByRole("status").textContent).toBe("Saved Example.pdf to this chat's downloads.");

    const mod = navigator.userAgent.includes("Mac") ? { metaKey: true } : { ctrlKey: true };
    fireEvent.keyDown(screen.getByLabelText("Page: Example"), { key: "p", code: "KeyP", ...mod });
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.tab.print")).toHaveLength(2);
    expect(t.streams[0]!.sent).toEqual([]);
  });

  it("picks an element for the chat's next message, or stops picking", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.pick"] = () => ({});
    t.handlers["browser.tab.pick_cancel"] = () => ({});
    const handed: unknown[] = [];
    const { useHandedBlocks } = await import("@/lib/page-handoff");
    function Chat() {
      handed.push(useHandedBlocks("s1"));
      return null;
    }
    render(<Chat />);
    await mount(t, [tab("a")]);
    const owner = { kind: "session", session_id: "s1" };

    fireEvent.click(screen.getByRole("button", { name: "Pick an element for the chat" }));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.tab.pick")!.params).toEqual({ tab_id: "a" });
    expect(screen.getByText(/Click an element on the page/)).toBeTruthy();
    const pick = { label: "button#go", text: "page content block", url: "https://example.com/" };
    await act(async () => t.frame({ type: "browser.tab.picked", tab_id: "a", owner, pick } as never));
    expect(screen.queryByText(/Click an element on the page/)).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Added button#go to your next message.");
    expect(handed.at(-1)).toMatchObject([{ label: "button#go", text: "page content block" }]);

    // Pressed again while picking, it stops; nothing more is handed over.
    fireEvent.click(screen.getByRole("button", { name: "Pick an element for the chat" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Stop picking" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.tab.pick_cancel").map((c) => c.params)).toEqual([{ tab_id: "a" }]);
    await act(async () => t.frame({ type: "browser.tab.picked", tab_id: "a", owner, pick: null } as never));
    expect(handed.at(-1)).toHaveLength(1);
  });

  it("turns reload on save on and off for a chat's tab", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.reload_on_save"] = (p) => tab("a", { reload_on_save: p.on });
    await mount(t, [tab("a", { reload_on_save: false })]);
    more();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reload when files change, off" }));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.tab.reload_on_save")!.params).toEqual({ tab_id: "a", on: true });
    await act(async () => t.frame({ type: "browser.tab.state", tab: tab("a", { reload_on_save: true }) } as never));
    more();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reload when files change, on" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.tab.reload_on_save").at(-1)!.params).toEqual({ tab_id: "a", on: false });
  });

  it("expands beside the chat and shrinks back", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    const onWide = vi.fn();
    await mount(t, [tab("a")], undefined, { wide: false, onWide });
    fireEvent.click(screen.getByRole("button", { name: "Expand the browser beside the chat" }));
    expect(onWide).toHaveBeenCalledTimes(1);
  });

  it("previews a tab as a phone and back as a desktop page", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.preview"] = (p) => tab("a", p.preview ? { preview: p.preview } : {});
    await mount(t, [tab("a")]);
    more();
    expect(screen.getByRole("menuitemradio", { name: "Desktop" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "iPhone" }));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.tab.preview")!.params).toEqual({ tab_id: "a", preview: "iphone" });
    await act(async () => t.frame({ type: "browser.tab.state", tab: tab("a", { preview: "iphone" }) } as never));
    // The address says which device the page is shown as.
    expect(screen.getByText("iPhone · 393")).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "iPhone" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Desktop" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.tab.preview").at(-1)!.params).toEqual({ tab_id: "a", preview: null });
  });

  it("zooms the page from the ⋯ menu by laying it out narrower and drawing it denser", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    await mount(t, [tab("a")]);
    const opened = t.calls.find((c) => c.op === "browser.view.open")!.params.viewport;
    more();
    fireEvent.click(screen.getByRole("menuitem", { name: "Zoom in" }));
    expect(screen.getByRole("menuitem", { name: "Zoom 110%, reset" })).toBeTruthy();
    const sent = t.streams[0]!.sent.at(-1) as { type: string; width: number; scale: number };
    expect(sent.type).toBe("viewport");
    expect(sent.width).toBe(Math.max(100, Math.round(opened.width / 1.1)));
    expect(sent.scale).toBeCloseTo(opened.scale * 1.1);
    fireEvent.click(screen.getByRole("menuitem", { name: "Zoom 110%, reset" }));
    expect((t.streams[0]!.sent.at(-1) as { scale: number }).scale).toBeCloseTo(opened.scale);
    // At the limit a step keeps the keyboard's focus: it is only marked off, and does nothing.
    const out = screen.getByRole("menuitem", { name: "Zoom out" });
    for (let i = 0; i < 20; i++) fireEvent.click(out);
    expect(out.getAttribute("aria-disabled")).toBe("true");
    expect((out as HTMLButtonElement).disabled).toBe(false);
    const sends = t.streams[0]!.sent.length;
    fireEvent.click(out);
    expect(t.streams[0]!.sent.length).toBe(sends);
  });

  it("offers no reload on save for the person's tabs, or an older host", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    await mount(t, [tab("a")]);
    more();
    expect(screen.queryByRole("menuitem", { name: /Reload when files change/ })).toBeNull();
  });

  it("uploads files dropped on the page, then drops them where they fell", async () => {
    const size = (v: number) => ({ configurable: true, get: () => v });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", size(200));
    Object.defineProperty(HTMLElement.prototype, "clientHeight", size(200));
    vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
    try {
      const t = new StreamingTransport();
      t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
      t.handlers["browser.view.close"] = () => ({});
      t.handlers["attachments.upload"] = (p) => ({ attachment_id: `id-${p.name}`, name: p.name, size: 3, mime_type: "image/png" });
      t.handlers["browser.tab.drop"] = () => ({});
      await mount(t, [tab("a")]);
      await act(async () => {
        t.streams[0]!.handlers.onFrame?.({
          number: 1,
          host_ms: 0,
          css_width: 100,
          css_height: 100,
          scale: 1,
          scroll_x: 0,
          scroll_y: 0,
          jpeg: new Uint8Array(),
        } as never);
        await new Promise((r) => setTimeout(r, 0));
      });
      const file = new File(["png"], "shot.png", { type: "image/png" });
      const box = screen.getByLabelText("Page: Example").parentElement!;
      // jsdom has no DragEvent: a mouse event carries the point.
      const drop = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 100, clientY: 50 });
      Object.defineProperty(drop, "dataTransfer", { value: { files: [file], types: ["Files"] } });
      fireEvent(box, drop);
      await act(async () => new Promise((r) => setTimeout(r, 20)));
      expect(t.calls.find((c) => c.op === "attachments.upload")!.params).toMatchObject({ workspace_id: "w1", name: "shot.png" });
      expect(t.calls.find((c) => c.op === "browser.tab.drop")!.params).toEqual({
        tab_id: "a",
        x: 50,
        y: 25,
        workspace_id: "w1",
        attachment_ids: ["id-shot.png"],
      });
    } finally {
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });

  it("drops a file dragged from the Files panel by its workspace path", async () => {
    const size = (v: number) => ({ configurable: true, get: () => v });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", size(200));
    Object.defineProperty(HTMLElement.prototype, "clientHeight", size(200));
    vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
    const drag = fileDragProps("w1", "docs/report.pdf");
    try {
      const t = new StreamingTransport();
      t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
      t.handlers["browser.view.close"] = () => ({});
      t.handlers["browser.tab.drop"] = () => ({});
      await mount(t, [tab("a")]);
      await act(async () => {
        t.streams[0]!.handlers.onFrame?.({
          number: 1,
          host_ms: 0,
          css_width: 100,
          css_height: 100,
          scale: 1,
          scroll_x: 0,
          scroll_y: 0,
          jpeg: new Uint8Array(),
        } as never);
        await new Promise((r) => setTimeout(r, 0));
      });
      drag.onDragStart({ dataTransfer: { setData() {}, effectAllowed: "" } } as never);
      const box = screen.getByLabelText("Page: Example").parentElement!;
      const drop = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 100, clientY: 50 });
      Object.defineProperty(drop, "dataTransfer", { value: { files: [], types: ["text/plain"] } });
      fireEvent(box, drop);
      await act(async () => new Promise((r) => setTimeout(r, 20)));
      expect(t.calls.some((c) => c.op === "attachments.upload")).toBe(false);
      expect(t.calls.find((c) => c.op === "browser.tab.drop")!.params).toEqual({
        tab_id: "a",
        x: 50,
        y: 25,
        workspace_id: "w1",
        paths: ["docs/report.pdf"],
      });
    } finally {
      drag.onDragEnd();
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });

  it("sends a frame's wheel events as one, their deltas summed", async () => {
    const size = (v: number) => ({ configurable: true, get: () => v });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", size(200));
    Object.defineProperty(HTMLElement.prototype, "clientHeight", size(200));
    vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    try {
      const t = new StreamingTransport();
      t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
      t.handlers["browser.view.close"] = () => ({});
      await mount(t, [tab("a")]);
      await act(async () => {
        t.streams[0]!.handlers.onFrame?.({
          number: 1,
          host_ms: 0,
          css_width: 100,
          css_height: 100,
          scale: 1,
          scroll_x: 0,
          scroll_y: 0,
          jpeg: new Uint8Array(),
        } as never);
        await new Promise((r) => setTimeout(r, 0));
      });
      const page = screen.getByLabelText("Page: Example");
      for (const dy of [10, 20, 30]) fireEvent.wheel(page, { clientX: 100, clientY: 50, deltaY: dy, deltaX: 1 });
      const wheels = () => t.streams[0]!.sent.filter((i) => i.type === "mouse" && i.action === "wheel");
      expect(wheels()).toEqual([]);
      act(() => frames.splice(0).forEach((cb) => cb(0)));
      expect(wheels()).toEqual([{ type: "mouse", action: "wheel", x: 50, y: 25, delta_x: 3, delta_y: 60, modifiers: 0 }]);
    } finally {
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });

  it("draws a select's list over the page, not as a sheet", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    await mount(t, [tab("a")]);
    const request = {
      request_id: "ui-9",
      tab_id: "a",
      owner: { kind: "session", session_id: "s1" },
      kind: "select",
      x: 0,
      y: 0,
      width: 100,
      height: 20,
      options: [{ index: 0, label: "One", disabled: false, selected: true }],
    };
    await act(async () => t.frame({ type: "browser.ui.request", request } as never));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("opens a sign-in window for the tab's site, says so while it is open, and says when it is signed in", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["repository.settings.get"] = () => ({ values: { "browser.profile": null } });
    t.handlers["browser.signin.open"] = () => ({});
    t.handlers["browser.signin.cancel"] = () => ({});
    await mount(t, [tab("a")]);
    more();
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign in to this site…" }));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.signin.open")!.params).toEqual({ tab_id: "a" });
    t.handlers["browser.signin.done"] = () => ({});
    await act(async () => t.frame({ type: "browser.signin.state", open: true, site: "x.com", browser: "Brave", auto: true } as never));
    expect(
      screen.getByText("Log in to x.com in the Brave window. Zwiim finishes by itself on x.com, or click Done when you're logged in."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await tick();
    expect(t.calls.some((c) => c.op === "browser.signin.done")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await tick();
    expect(t.calls.some((c) => c.op === "browser.signin.cancel")).toBe(true);
    await act(async () => t.frame({ type: "browser.signin.state", open: false, error: "Signing in to x.com could not be brought into the browser: x" } as never));
    expect(screen.queryByText(/in the window that opened/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("could not be brought into the browser");
    await act(async () => t.frame({ type: "browser.signin.state", open: true, site: "x.com" } as never));
    await act(async () => t.frame({ type: "browser.signin.state", open: false, site: "x.com", note: "Signed in to x.com." } as never));
    expect(screen.getByText("Signed in to x.com.")).toBeTruthy();
    await act(async () => t.frame({ type: "browser.signin.state", open: true, site: "app.example", browser: "Brave", auto: false } as never));
    expect(screen.getByText("Log in to app.example in the Brave window, then click Done.")).toBeTruthy();
    await act(async () => t.frame({ type: "browser.signin.state", open: false, note: "Nothing to import from app.example." } as never));
    expect(screen.getByText("Nothing to import from app.example.")).toBeTruthy();
  });

  it("offers no sign-in window to a chat in a repository with its own profile", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["repository.settings.get"] = () => ({ values: { "browser.profile": "own" } });
    await mount(t, [tab("a")]);
    more();
    expect(screen.queryByRole("menuitem", { name: "Sign in to this site…" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Clear Google cookies…" })).toBeTruthy();
  });

  it("explains an engine that could not start, and tries again", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.engine.reset"] = () => ({ engine: { state: "stopped" } });
    await mount(t, [tab("a")], { state: "failed", code: "download_offline", message: "No connection." });
    expect(screen.getByText("The browser could not start.")).toBeTruthy();
    expect(screen.getByText("No connection.")).toBeTruthy();
    expect(t.calls.some((c) => c.op === "browser.view.open")).toBe(false);
    fireEvent.click(screen.getByText("Try again"));
    await tick();
    expect(t.calls.some((c) => c.op === "browser.engine.reset")).toBe(true);
  });

  const dialog = (more: Partial<Extract<BrowserUiRequest, { kind: "dialog" }>> = {}): BrowserUiRequest => ({
    request_id: "ui-1",
    tab_id: "a",
    owner: { kind: "session", session_id: "s1" },
    kind: "dialog",
    dialog: "prompt",
    message: "Your name?",
    default_text: "Ann",
    url: "https://example.com/form",
    ...more,
  });

  it("shows a page's dialog over its tab and sends the answer", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.ui.answer"] = () => ({});
    await mount(t, [tab("a"), tab("b", { title: "Other", position: 1 })]);
    await act(async () => t.frame({ type: "browser.ui.request", request: dialog() } as never));
    expect(screen.getByRole("alertdialog", { name: "example.com says" })).toBeTruthy();
    expect(screen.getByText("Your name?")).toBeTruthy();
    const answer = screen.getByLabelText("Answer") as HTMLInputElement;
    expect(answer.value).toBe("Ann");
    fireEvent.change(answer, { target: { value: "Bo" } });
    fireEvent.submit(answer.closest("form")!);
    await tick();
    expect(t.calls.find((c) => c.op === "browser.ui.answer")!.params).toEqual({
      request_id: "ui-1",
      answer: { kind: "dialog", accept: true, text: "Bo" },
    });
    await act(async () => t.frame({ type: "browser.ui.done", request_id: "ui-1", tab_id: "a" } as never));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    // A dialog in a tab not on screen marks that tab; Escape cancels one on screen.
    await act(async () =>
      t.frame({ type: "browser.ui.request", request: dialog({ request_id: "ui-2", tab_id: "b", dialog: "beforeunload" }) } as never),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByTitle("This page is asking something")).toBeTruthy();
    fireEvent.click(screen.getByText("Other"));
    const leave = screen.getByRole("alertdialog", { name: "Leave this page?" });
    fireEvent.keyDown(leave, { key: "Escape" });
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.ui.answer").at(-1)!.params).toEqual({
      request_id: "ui-2",
      answer: { kind: "dialog", accept: false },
    });
  });

  it("says nothing when another client answered the dialog first", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.ui.answer"] = () => {
      throw new ZwiimClientError("request_not_found", "That request was already answered or has expired");
    };
    await mount(t, [tab("a")]);
    await act(async () => t.frame({ type: "browser.ui.request", request: dialog({ dialog: "alert", message: "Saved" }) } as never));
    fireEvent.click(screen.getByText("OK"));
    await tick();
    expect(t.calls.some((c) => c.op === "browser.ui.answer")).toBe(true);
    expect(screen.queryByText(/already answered/)).toBeNull();
  });

  it("asks for a site's sign-in and sends it, or cancels", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.ui.answer"] = () => ({});
    await mount(t, [tab("a")]);
    const auth = (request_id: string): BrowserUiRequest => ({
      request_id,
      tab_id: "a",
      owner: { kind: "session", session_id: "s1" },
      kind: "auth",
      origin: "http://localhost:8080",
      scheme: "basic",
      realm: "Staging",
      proxy: false,
      url: "http://localhost:8080/admin",
    });
    await act(async () => t.frame({ type: "browser.ui.request", request: auth("ui-1") } as never));
    expect(screen.getByRole("alertdialog", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByText(/http:\/\/localhost:8080 asks for a username and password for “Staging”/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ann" } });
    const password = screen.getByLabelText("Password") as HTMLInputElement;
    expect(password.type).toBe("password");
    fireEvent.change(password, { target: { value: "pw" } });
    fireEvent.submit(password.closest("form")!);
    await tick();
    expect(t.calls.find((c) => c.op === "browser.ui.answer")!.params).toEqual({
      request_id: "ui-1",
      answer: { kind: "auth", accept: true, username: "ann", password: "pw" },
    });
    await act(async () => t.frame({ type: "browser.ui.done", request_id: "ui-1", tab_id: "a" } as never));

    await act(async () => t.frame({ type: "browser.ui.request", request: { ...auth("ui-2"), proxy: true } } as never));
    fireEvent.click(screen.getByText("Cancel"));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.ui.answer").at(-1)!.params).toEqual({
      request_id: "ui-2",
      answer: { kind: "auth", accept: false },
    });
    expect(screen.getByRole("alertdialog", { name: "Sign in to the proxy" })).toBeTruthy();
  });

  it("asks whether the agent may open a site, and sends the answer", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.ui.answer"] = () => ({});
    await mount(t, [tab("a")]);
    const site = (request_id: string, local = false): BrowserUiRequest => ({
      request_id,
      tab_id: "a",
      owner: { kind: "session", session_id: "s1" },
      kind: "site",
      site: local ? "127.0.0.1:9000" : "docs.example.com:443",
      url: local ? "http://127.0.0.1:9000/admin" : "https://docs.example.com/guide",
      local,
    });
    const answers = () => t.calls.filter((c) => c.op === "browser.ui.answer").map((c) => c.params);

    await act(async () => t.frame({ type: "browser.ui.request", request: site("ui-1") } as never));
    expect(screen.getByRole("alertdialog", { name: "Let the agent open docs.example.com?" })).toBeTruthy();
    expect(screen.getByText("https://docs.example.com/guide")).toBeTruthy();
    expect(screen.queryByText(/your computer or local network/)).toBeNull();
    fireEvent.click(screen.getByText("Always allow"));
    await tick();
    await act(async () => t.frame({ type: "browser.ui.done", request_id: "ui-1", tab_id: "a" } as never));

    await act(async () => t.frame({ type: "browser.ui.request", request: site("ui-2", true) } as never));
    expect(screen.getByRole("alertdialog", { name: "Let the agent open 127.0.0.1:9000?" })).toBeTruthy();
    expect(screen.getByText(/your computer or local network/)).toBeTruthy();
    fireEvent.click(screen.getByText("Deny"));
    await tick();
    expect(answers()).toEqual([
      { request_id: "ui-1", answer: { kind: "site", allow: true, always: true } },
      { request_id: "ui-2", answer: { kind: "site", allow: false } },
    ]);
  });

  const shield = () => screen.getByRole("button", { name: "Sign-ins and site access" });

  it("keeps the shield's popover inside the panel, narrower where the panel is", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.login.get"] = () => ({ available: [], saved: [] });
    t.handlers["browser.sites.get"] = () => ({ sites: [] });
    await mount(t, [tab("a")]);
    const panel = shield().parentElement!.parentElement!;
    panel.style.overflowX = "hidden";
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return (this === panel ? new DOMRect(0, 0, 360, 600) : new DOMRect(104, 10, 22, 22)) as DOMRect;
    });
    fireEvent.click(shield());
    await tick();
    expect(screen.getByRole("dialog", { name: "Sign-ins and site access" }).style.maxWidth).toBe("248px");
    rects.mockRestore();
  });

  it("keeps the session's agent to the sites the person lists, behind the shield", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.login.get"] = () => ({ available: [], saved: [] });
    t.handlers["browser.sites.get"] = () => ({ sites: ["github.com"] });
    t.handlers["browser.sites.set"] = (p) => {
      if (p.sites.includes("bad site")) throw new ZwiimClientError("invalid_site", "\"bad site\" is not a site");
      return { sites: p.sites.map((s: string) => s.replace(/^https:\/\/|\/.*$/g, "")) };
    };
    await mount(t, [tab("a")]);
    expect(t.calls.find((c) => c.op === "browser.sites.get")!.params).toEqual({ session_id: "s1" });
    fireEvent.click(shield());
    await tick();
    const dialog = screen.getByRole("dialog", { name: "Sign-ins and site access" });
    expect(within(dialog).getByRole("radio", { name: "Only listed" }).getAttribute("aria-checked")).toBe("true");
    const input = screen.getByLabelText("Add a site") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "https://docs.rs/serde" } });
    fireEvent.submit(input.closest("form")!);
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.sites.set").at(-1)!.params).toEqual({
      session_id: "s1",
      sites: ["github.com", "https://docs.rs/serde"],
    });
    expect(screen.getByText("docs.rs")).toBeTruthy();
    expect(input.value).toBe("");

    fireEvent.change(input, { target: { value: "bad site" } });
    fireEvent.submit(input.closest("form")!);
    await tick();
    expect(within(dialog).getByRole("alert").textContent).toContain("is not a site");
    expect(input.value).toBe("bad site");

    fireEvent.click(screen.getByLabelText("Remove github.com"));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.sites.set").at(-1)!.params).toEqual({ session_id: "s1", sites: ["docs.rs"] });
    expect(screen.queryByText("github.com")).toBeNull();

    // Removing the last listed site widens access, and the dialog says so.
    fireEvent.click(screen.getByLabelText("Remove docs.rs"));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.sites.set").at(-1)!.params).toEqual({ session_id: "s1", sites: [] });
    expect(within(dialog).getByRole("status").textContent).toBe("No site listed: the agent may open any site until you add one.");
    fireEvent.change(input, { target: { value: "docs.rs" } });
    fireEvent.submit(input.closest("form")!);
    await tick();

    // Any site clears the list.
    fireEvent.click(within(dialog).getByRole("radio", { name: "Any site" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.sites.set").at(-1)!.params).toEqual({ session_id: "s1", sites: [] });
    expect(screen.queryByLabelText("Add a site")).toBeNull();
  });

  it("keeps the sites the person switches on signed in for the workspace", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.sites.get"] = () => ({ sites: [] });
    let saved = ["github.com"];
    t.handlers["browser.login.get"] = () => ({ available: ["app.example", "github.com"], saved });
    t.handlers["browser.login.save"] = (p) => {
      saved = [...saved, ...p.sites].sort();
      return { saved };
    };
    t.handlers["browser.login.forget"] = (p) => {
      saved = saved.filter((s) => !p.sites.includes(s));
      return { saved };
    };
    // Saved sign-ins are a workspace's own profile's.
    t.handlers["repository.settings.get"] = () => ({ values: { "browser.profile": "own" } });
    await mount(t, [tab("a")]);
    fireEvent.click(shield());
    await tick();
    const dialog = screen.getByRole("dialog", { name: "Sign-ins and site access" });
    expect(dialog.textContent).toContain("Signed in · kept for new chats");
    const keep = (site: string) => within(dialog).getByRole("switch", { name: `Keep ${site} signed in` });
    expect(keep("github.com").getAttribute("aria-checked")).toBe("true");
    expect(keep("app.example").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(keep("app.example"));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.login.save")!.params).toEqual({ session_id: "s1", sites: ["app.example"] });
    expect(keep("app.example").getAttribute("aria-checked")).toBe("true");

    fireEvent.click(keep("github.com"));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.login.forget")!.params).toEqual({ session_id: "s1", sites: ["github.com"] });
    expect(keep("github.com").getAttribute("aria-checked")).toBe("false");
  });

  it("offers no saved sign-ins to a chat in the shared profile, which keeps them by itself", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.sites.get"] = () => ({ sites: [] });
    t.handlers["browser.login.get"] = () => ({ available: ["github.com"], saved: [] });
    t.handlers["repository.settings.get"] = () => ({ values: { "browser.profile": null } });
    await mount(t, [tab("a")]);
    fireEvent.click(shield());
    await tick();
    const dialog = screen.getByRole("dialog", { name: "Sign-ins and site access" });
    expect(within(dialog).queryByRole("switch", { name: "Keep github.com signed in" })).toBeNull();
    expect(t.calls.some((c) => c.op === "browser.login.get")).toBe(false);
  });

  const step = (seq: number, action: string, at = seq * 1000) => ({ seq, at, tab_id: "a", action, url: "https://example.com/", bytes: 9 });
  const stepLabels = () => screen.getAllByRole("option").map((o) => o.getAttribute("aria-label"));

  it("lays the agent's steps along the bottom, oldest first, and shows a card's moment", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.timeline.list"] = () => ({
      steps: [step(3, "Clicked “Create pull request”", 18000), step(2, "Typed the title", 9000), step(1, "Opened the repository", 0)],
    });
    t.handlers["browser.timeline.image"] = () => ({ jpeg: "ZmFrZQ==" });
    await mount(t, [tab("a")]);
    expect(t.calls.find((c) => c.op === "browser.timeline.list")!.params).toEqual({ session_id: "s1" });
    expect(stepLabels()).toEqual(["Opened the repository, 0:00", "Typed the title, 0:09", "Clicked “Create pull request”, 0:18"]);
    const strip = within(screen.getByRole("region", { name: "Agent steps" }));
    expect(strip.getByText("3 steps")).toBeTruthy();
    expect(strip.getByText("Live")).toBeTruthy();
    expect(screen.getAllByRole("option")[2]!.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTitle("What the agent did")).toBeNull();

    fireEvent.click(screen.getAllByRole("option")[1]!);
    await tick();
    expect(strip.getByText("Step 2 of 3")).toBeTruthy();
    const replay = screen.getByTestId("step-replay");
    expect(within(replay).getByText("Replay · 0:09")).toBeTruthy();
    expect((replay.querySelector("img") as HTMLImageElement).src).toBe("data:image/jpeg;base64,ZmFrZQ==");
    // The live page is out of reach under a replay: no input reaches it.
    expect(screen.getByLabelText("Page: Example").closest("[inert]")).not.toBeNull();

    // Arrow keys move the selected card.
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Steps" }), { key: "ArrowLeft" });
    expect(strip.getByText("Step 1 of 3")).toBeTruthy();
    fireEvent.click(strip.getByText("Back to live"));
    expect(screen.queryByTestId("step-replay")).toBeNull();
    expect(screen.getByLabelText("Page: Example").closest("[inert]")).toBeNull();
    expect(strip.getByText("Live")).toBeTruthy();
  });

  it("plays the steps back a step at a time, through new ones, and returns to live", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    let listed = [step(2, "Typed the title"), step(1, "Opened the repository")];
    t.handlers["browser.timeline.list"] = () => ({ steps: listed });
    t.handlers["browser.timeline.image"] = () => ({ jpeg: "ZmFrZQ==" });
    await mount(t, [tab("a")]);
    const strip = within(screen.getByRole("region", { name: "Agent steps" }));
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText("Play the steps"));
      expect(strip.getByText("Step 1 of 2")).toBeTruthy();
      expect(screen.getByLabelText("Pause")).toBeTruthy();
      // A new step lands mid-replay: the replay goes on through it.
      listed = [step(3, "Clicked"), ...listed];
      await act(async () => t.frame({ type: "browser.agent.action", action: { tab_id: "a", kind: "click", x: 1, y: 1 } } as never));
      await act(async () => vi.advanceTimersByTime(1000));
      await tick();
      expect(strip.getByText("Step 1 of 3")).toBeTruthy();
      await act(async () => vi.advanceTimersByTime(1100));
      expect(strip.getByText("Step 2 of 3")).toBeTruthy();
      // Each step is not read out as it plays; a pause is.
      expect(strip.getByRole("status").textContent).toBe("");
      fireEvent.click(screen.getByLabelText("Pause"));
      await act(async () => vi.advanceTimersByTime(3000));
      expect(strip.getByText("Step 2 of 3")).toBeTruthy();
      expect(strip.getByRole("status").textContent).toBe("Paused, Step 2 of 3");
      fireEvent.click(screen.getByLabelText("Play the steps"));
      await act(async () => vi.advanceTimersByTime(1100));
      expect(strip.getByText("Step 3 of 3")).toBeTruthy();
      await act(async () => vi.advanceTimersByTime(1100));
      expect(strip.getByText("3 steps")).toBeTruthy();
      expect(strip.getByRole("status").textContent).toBe("Replay over, 3 steps");
      expect(screen.queryByTestId("step-replay")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a replay for the live page before acting on it, and on leaving the chat's tab", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.tab.navigate"] = () => tab("a");
    t.handlers["browser.timeline.list"] = () => ({ steps: [step(2, "Typed the title"), step(1, "Opened the repository")] });
    t.handlers["browser.timeline.image"] = () => ({ jpeg: "ZmFrZQ==" });
    await mount(t, [tab("a"), tab("p", { owner: { kind: "personal" }, title: "Mine", position: 1 })]);
    const replayOf = (i: number) => fireEvent.click(screen.getAllByRole("option")[i]!);
    const mod = navigator.userAgent.includes("Mac") ? { metaKey: true } : { ctrlKey: true };

    replayOf(0);
    expect(screen.getByTestId("step-replay")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await tick();
    expect(screen.queryByTestId("step-replay")).toBeNull();
    expect(t.calls.find((c) => c.op === "browser.tab.navigate")!.params).toEqual({ tab_id: "a", action: "reload" });

    // A browser shortcut from anywhere in the panel, the address bar say.
    replayOf(0);
    fireEvent.keyDown(screen.getByLabelText("Address"), { key: "[", code: "BracketLeft", ...mod });
    await tick();
    expect(screen.queryByTestId("step-replay")).toBeNull();

    replayOf(0);
    fireEvent.click(screen.getAllByRole("tab").find((b) => tabName(b) === "Mine")!);
    fireEvent.click(screen.getAllByRole("tab").find((b) => tabName(b) === "Example")!);
    expect(screen.queryByTestId("step-replay")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Agent steps" })).getByText("Live")).toBeTruthy();
  });

  it("reads the steps and their pictures only while the Browser shows", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    // A step no other test has, so its picture is not in the shared cache.
    t.handlers["browser.timeline.list"] = () => ({ steps: [step(77, "Opened the repository")] });
    t.handlers["browser.timeline.image"] = () => ({ jpeg: "ZmFrZQ==" });
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    const panel = (active: boolean) => (
      <HostProvider value={controller}>
        <BrowserPanel workspaceId="w1" sessionId="s1" active={active} />
      </HostProvider>
    );
    const { rerender } = render(panel(false));
    controller.watchBrowser();
    await tick();
    await act(async () => t.frame({ type: "browser.snapshot", tabs: [tab("a")], engine: { state: "running", version: "1" } } as never));
    vi.useFakeTimers();
    try {
      await act(async () => t.frame({ type: "browser.agent.action", action: { tab_id: "a", kind: "click", x: 1, y: 1 } } as never));
      await act(async () => vi.advanceTimersByTime(5000));
      const reads = () => t.calls.filter((c) => c.op === "browser.timeline.list" || c.op === "browser.timeline.image").map((c) => c.op);
      expect(reads()).toEqual([]);
      expect(screen.queryByRole("region", { name: "Agent steps" })).toBeNull();
      rerender(panel(true));
      await tick();
      expect(reads()).toEqual(["browser.timeline.list", "browser.timeline.image"]);
      expect(screen.getByRole("region", { name: "Agent steps" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no strip under the person's own tab", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.timeline.list"] = () => ({ steps: [step(1, "Opened the repository")] });
    t.handlers["browser.timeline.image"] = () => ({ jpeg: "ZmFrZQ==" });
    await mount(t, [tab("a"), tab("p", { owner: { kind: "personal" }, title: "Mine", position: 1 })]);
    expect(screen.getByRole("region", { name: "Agent steps" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("tab").find((b) => tabName(b) === "Mine")!);
    expect(screen.queryByRole("region", { name: "Agent steps" })).toBeNull();
  });

  it("picks workspace files for a page's file input", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.ui.answer"] = () => ({});
    t.handlers["workspace.tree"] = (p) =>
      p.path === "assets"
        ? [{ kind: "file", name: "logo.png", path: "assets/logo.png" }]
        : [
            { kind: "file", name: "README.md", path: "README.md" },
            { kind: "dir", name: "assets", path: "assets", children: [] },
          ];
    await mount(t, [tab("a")]);
    await act(async () =>
      t.frame({
        type: "browser.ui.request",
        request: {
          request_id: "ui-1",
          tab_id: "a",
          owner: { kind: "session", session_id: "s1" },
          kind: "file_chooser",
          multiple: true,
          url: "https://example.com/upload",
        },
      } as never),
    );
    await tick();
    expect(screen.getByRole("alertdialog", { name: "Choose files" })).toBeTruthy();
    // Folders first.
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["assets", "README.md"]);
    expect((screen.getByText("Choose") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("README.md"));
    fireEvent.click(screen.getByText("assets"));
    await tick();
    expect(t.calls.filter((c) => c.op === "workspace.tree").at(-1)!.params).toEqual({ workspace_id: "w1", path: "assets", max_depth: 1 });
    fireEvent.click(screen.getByText("logo.png"));
    expect(screen.getByText("2 files")).toBeTruthy();
    fireEvent.click(screen.getByText("Choose"));
    await tick();
    expect(t.calls.find((c) => c.op === "browser.ui.answer")!.params).toEqual({
      request_id: "ui-1",
      answer: { kind: "file_chooser", accept: true, workspace_id: "w1", paths: ["README.md", "assets/logo.png"] },
    });
  });

  it("keeps one of each session control after switching sessions", async () => {
    const t = new StreamingTransport();
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    const panel = (sessionId: string) => (
      <HostProvider value={controller}>
        <BrowserPanel workspaceId="w1" sessionId={sessionId} active />
      </HostProvider>
    );
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    const { rerender } = render(panel("s1"));
    await tick();
    await act(async () => t.frame({ type: "browser.snapshot", tabs: [tab("p", { owner: { kind: "personal" } })], engine: { state: "running", version: "157" } } as never));
    for (const id of ["s2", "s3", "s1"]) {
      rerender(panel(id));
      await tick();
    }
    expect(screen.getAllByRole("button", { name: "Sign-ins and site access" })).toHaveLength(1);
  });

  it("says when the host refuses the browser", async () => {
    const t = new StreamingTransport();
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <BrowserPanel workspaceId="w1" sessionId={null} active />
      </HostProvider>,
    );
    await tick();
    await act(async () => t.frame({ type: "browser.error", error: { code: "permission_denied", message: "Host only" } }));
    expect(screen.getByText(/only available on the host's own computer/)).toBeTruthy();
  });
});

describe("recording in the browser panel", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("records in a tab of one's own and shows the bar over it", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    t.handlers["browser.record.start"] = () => ({});
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <RecordingProvider canShowBrowser onShowBrowser={() => {}} onReview={() => {}}>
          <BrowserPanel workspaceId="w1" sessionId={null} active />
        </RecordingProvider>
      </HostProvider>,
    );
    await tick();
    const mine = tab("p", { owner: { kind: "personal" } });
    await act(async () =>
      t.frame({ type: "browser.snapshot", tabs: [mine], engine: { state: "running", version: "157" } } as never),
    );
    await tick();
    expect(screen.queryByTestId("recording-bar")).toBeNull();
    more();
    fireEvent.click(screen.getByRole("menuitem", { name: "Record as playbook" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "browser.record.start").map((c) => c.params)).toEqual([{ tab_id: "p" }]);
    expect(screen.getByTestId("recording-bar")).toBeTruthy();
    controller.dispose();
  });

  it("a chat's tab cannot record", async () => {
    const t = new StreamingTransport();
    t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
    t.handlers["browser.view.close"] = () => ({});
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <RecordingProvider canShowBrowser onShowBrowser={() => {}} onReview={() => {}}>
          <BrowserPanel workspaceId="w1" sessionId="s1" active />
        </RecordingProvider>
      </HostProvider>,
    );
    await tick();
    await act(async () =>
      t.frame({ type: "browser.snapshot", tabs: [tab("a")], engine: { state: "running", version: "157" } } as never),
    );
    await tick();
    more();
    expect(screen.queryByRole("menuitem", { name: "Record as playbook" })).toBeNull();
    controller.dispose();
  });

  it("a release without Automations shows no Record button", async () => {
    automations.shown = false;
    try {
      const t = new StreamingTransport();
      t.handlers["browser.view.open"] = () => ({ stream_id: "st1" });
      t.handlers["browser.view.close"] = () => ({});
      const client = new HostClient({ transport: t });
      const controller = new HostController(client);
      client.start();
      await tick();
      render(
        <HostProvider value={controller}>
          <RecordingProvider canShowBrowser onShowBrowser={() => {}} onReview={() => {}}>
            <BrowserPanel workspaceId="w1" sessionId={null} active />
          </RecordingProvider>
        </HostProvider>,
      );
      await tick();
      const mine = tab("p", { owner: { kind: "personal" } });
      await act(async () =>
        t.frame({ type: "browser.snapshot", tabs: [mine], engine: { state: "running", version: "157" } } as never),
      );
      await tick();
      more();
    expect(screen.queryByRole("menuitem", { name: "Record as playbook" })).toBeNull();
      controller.dispose();
    } finally {
      automations.shown = true;
    }
  });
});
