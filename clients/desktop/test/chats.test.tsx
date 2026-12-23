import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, type SessionSummary, type WorkspaceInfo } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { pinnedChats, sidebarView } from "@/lib/prefs";
import { chatTime, groupChats } from "@/panels/chats/groups";
import { FakeTransport, hostHello, tick } from "./fakes";

// jsdom cannot render xterm; only the terminal list matters here.
vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
// The shortcut map is Mac-only; jsdom is not a Mac, so these tests are.
vi.mock("@/lib/platform", async (original) => {
  const real = await original<typeof import("@/lib/platform")>();
  return { ...real, platform: () => "macos" as const };
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const bridge = (): NativeBridge =>
  ({
    discover: vi.fn(),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: false, account: null })),
    signIn: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
  }) as unknown as NativeBridge;

const repo: WorkspaceInfo = {
  workspace_id: "w1",
  name: "repo",
  alias: null,
  kind: "root",
  parent_workspace_id: null,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  is_git_repo: true,
  display_path: null,
};

const chat = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: id,
  workspace_id: null,
  title: `chat ${id}`,
  agent: "claude_code",
  status: "pending_review",
  live: false,
  created_at: "2026-12-24T08:00:00Z",
  updated_at: "2026-12-24T08:00:00Z",
  ...extra,
});

/** A Host with one workspace; `free` is whether it starts sessions with no workspace. */
async function mount(options: { free?: boolean } = {}) {
  const t = new FakeTransport();
  const capabilities = CLIENT_CAPABILITIES.filter((c) => options.free !== false || c !== "session.free");
  t.handlers["host.hello"] = () => hostHello({ capabilities });
  t.handlers["workspace.list"] = () => [repo];
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <Workbench bridge={bridge()} />
    </HostProvider>,
  );
  await tick();
  return { t, controller };
}

const radio = (name: RegExp | string) => screen.getByRole("radio", { name });
const MOD_ALT = { metaKey: true, altKey: true };

describe("the sidebar's Workspaces | Chats switch", () => {
  it("is a radiogroup under the header, on Workspaces first, with the workspace tree shown", async () => {
    const { controller } = await mount();
    expect(screen.getByRole("radiogroup", { name: "Show" })).toBeTruthy();
    expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true");
    expect(radio("Chats").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("workspace-tree")).toBeTruthy();
    controller.dispose();
  });

  it("is not there when the Host cannot start a session with no workspace", async () => {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const { controller } = await mount({ free: false });
    expect(screen.queryByRole("radiogroup", { name: "Show" })).toBeNull();
    expect(screen.getByTestId("workspace-tree")).toBeTruthy();
    // And its keys do nothing there.
    fireEvent.keyDown(window, { key: "™", code: "Digit2", ...MOD_ALT });
    expect(screen.getByTestId("workspace-tree")).toBeTruthy();
    controller.dispose();
  });

  it("shows Chats, remembers it on this computer, and says so politely", async () => {
    const { controller } = await mount();
    fireEvent.click(radio("Chats"));
    expect(radio("Chats").getAttribute("aria-checked")).toBe("true");
    expect(sidebarView()).toBe("chats");
    // The tree stays mounted behind the chats, out of reach.
    expect(screen.getByTestId("workspace-tree").closest(".hidden")).not.toBeNull();
    expect(screen.getByTestId("view-announcement").textContent).toBe("Showing Chats");
    fireEvent.click(radio("Workspaces"));
    expect(sidebarView()).toBe("workspaces");
    expect(screen.getByTestId("workspace-tree").closest(".hidden")).toBeNull();
    expect(screen.getByTestId("view-announcement").textContent).toBe("Showing Workspaces");
    controller.dispose();
  });

  it("opens on the view it was left on", async () => {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const { controller } = await mount();
    expect(radio("Chats").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("view-announcement").textContent).toBe("");
    controller.dispose();
  });

  it("switches with ⌥⌘1 and ⌥⌘2", async () => {
    const { controller } = await mount();
    fireEvent.keyDown(window, { key: "™", code: "Digit2", ...MOD_ALT });
    expect(radio("Chats").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(window, { key: "¡", code: "Digit1", ...MOD_ALT });
    expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true");
    controller.dispose();
  });

  it("counts the chats that wait on you on Chats, and reads the count", async () => {
    const { t, controller } = await mount();
    expect(radio(/^Chats/).textContent).toBe("Chats");
    await t.feedEvent("session.changed", { session: chat("c1", { attention: "needs_you" }) });
    await t.feedEvent("session.changed", { session: chat("c2", { attention: "needs_you" }) });
    await t.feedEvent("session.changed", { session: chat("c3") });
    expect(screen.getByRole("radio", { name: "Chats, 2 waiting on you" })).toBeTruthy();
    await act(async () => {});
    controller.dispose();
  });
});

const NOW = new Date("2026-12-24T12:00:00");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe("grouping the chats", () => {
  const list = [
    chat("a", { updated_at: ago(30) }),
    chat("b", { updated_at: ago(5) }),
    chat("c", { updated_at: ago(60 * 24 * 3) }),
    chat("d", { updated_at: ago(60 * 24 * 40) }),
  ];

  it("lists Pinned in pin order, then Today and Earlier newest first, leaving out an empty group", () => {
    const groups = groupChats(list, ["c", "gone", "a"], NOW);
    expect(groups.map((g) => [g.label, g.chats.map((x) => x.session_id)])).toEqual([
      ["Pinned", ["c", "a"]],
      ["Today", ["b"]],
      ["Earlier", ["d"]],
    ]);
    expect(groupChats(list.slice(0, 2), [], NOW).map((g) => g.label)).toEqual(["Today"]);
  });

  it("shortens a row's time", () => {
    expect(chatTime(ago(0), NOW)).toBe("now");
    expect(chatTime(ago(5), NOW)).toBe("5m");
    expect(chatTime(ago(150), NOW)).toBe("2h");
    expect(chatTime(ago(60 * 24 * 3), NOW)).toBe("Mon");
    expect(chatTime(ago(60 * 24 * 40), NOW)).toBe("Nov 14");
  });
});

describe("the sidebar's chat list", () => {
  const today = () => new Date().toISOString();
  const earlier = () => new Date(Date.now() - 3 * 24 * 3600_000).toISOString();

  async function chats(extra: SessionSummary[] = []) {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const m = await mount();
    await m.t.feedEvent("session.changed", { session: chat("c1", { title: "Regex for logs", updated_at: today() }) });
    await m.t.feedEvent("session.changed", { session: chat("c2", { title: "Trip budget", updated_at: earlier() }) });
    for (const s of extra) await m.t.feedEvent("session.changed", { session: s });
    return m;
  }
  const row = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title}`) });
  const more = (title: string) => screen.getByRole("button", { name: `More for ${title}` });

  it("groups the chats and keeps the workspace tree behind them", async () => {
    const { controller } = await chats();
    const list = screen.getByRole("navigation", { name: "Chats" });
    expect(within(list).getByRole("group", { name: "Today" })).toBeTruthy();
    expect(within(list).getByRole("group", { name: "Earlier" })).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Today" })).getByText("Regex for logs")).toBeTruthy();
    expect(screen.getByTestId("workspace-tree").closest(".hidden")).not.toBeNull();
    controller.dispose();
  });

  it("says there is nothing yet", async () => {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const { controller } = await mount();
    expect(screen.getByText("No chats yet. Start one with New chat.")).toBeTruthy();
    controller.dispose();
  });

  it("is a main button beside a ⋯ button, never one control inside another", async () => {
    const { controller } = await chats();
    expect(row("Regex for logs").querySelector("button")).toBeNull();
    expect(more("Regex for logs").closest("button")).toBe(more("Regex for logs"));
    expect(row("Regex for logs").contains(more("Regex for logs"))).toBe(false);
    controller.dispose();
  });

  it("marks the chat shown, and opens a chat from its row", async () => {
    const { controller } = await chats();
    expect(row("Trip budget").getAttribute("aria-current")).toBeNull();
    fireEvent.click(row("Trip budget"));
    expect(row("Trip budget").getAttribute("aria-current")).toBe("true");
    controller.dispose();
  });

  it("says what a chat is doing with a shape and a word, not colour alone", async () => {
    const { controller } = await chats([
      chat("c3", { title: "Needs an answer", attention: "needs_you", updated_at: today() }),
      chat("c4", { title: "On it", live: true, status: "in_progress", updated_at: today() }),
    ]);
    expect(within(row("Needs an answer")).getByText("Waiting on you")).toBeTruthy();
    expect(within(row("On it")).getByText("Working")).toBeTruthy();
    // An idle chat shows when it was last touched instead.
    expect(within(row("Trip budget")).queryByText("Working")).toBeNull();
    expect(row("Trip budget").textContent).toMatch(/Claude Code|claude_code/);
    controller.dispose();
  });

  it("opens the row menu from ⋯, a right-click and ⇧F10", async () => {
    const { controller } = await chats();
    fireEvent.click(more("Trip budget"));
    expect(screen.getByRole("menu", { name: "Trip budget" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Pin" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete…" })).toBeTruthy();
    // No Rename: the Host has no operation for it.
    expect(screen.queryByRole("menuitem", { name: /Rename/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.contextMenu(row("Regex for logs"));
    expect(screen.getByRole("menu", { name: "Regex for logs" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.keyDown(row("Trip budget"), { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Trip budget" })).toBeTruthy();
    controller.dispose();
  });

  it("pins a chat on this computer, under Pinned, and unpins it", async () => {
    const { controller } = await chats();
    fireEvent.click(more("Trip budget"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    await waitFor(() => expect(within(screen.getByRole("group", { name: "Pinned" })).getByText("Trip budget")).toBeTruthy());
    expect(pinnedChats("h1")).toEqual(["c2"]);
    fireEvent.click(more("Trip budget"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Pinned" })).toBeNull());
    expect(pinnedChats("h1")).toEqual([]);
    controller.dispose();
  });

  it("asks before it deletes, then deletes the chat and forgets its pin", async () => {
    const { t, controller } = await chats();
    t.handlers["session.delete"] = () => ({});
    fireEvent.click(more("Trip budget"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    fireEvent.click(more("Trip budget"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(t.calls.some((c) => c.op === "session.delete")).toBe(false);
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "Delete session" })).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(t.calls.find((c) => c.op === "session.delete")?.params).toEqual({ session_id: "c2" }));
    await waitFor(() => expect(pinnedChats("h1")).toEqual([]));
    controller.dispose();
  });
});
