import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, type SessionSummary, type WorkspaceInfo } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { pinnedChats, sidebarView } from "@/lib/prefs";
import { commandEnabled } from "@/lib/shortcuts";
import { chatTime, groupChats } from "@/panels/chats/groups";
import { recentWorktrees } from "@/panels/Landing";
import type { HistoryTurn } from "@zwiim/sdk";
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
async function mount(options: { free?: boolean; legacy?: boolean; workspaces?: WorkspaceInfo[]; setup?(t: FakeTransport): void } = {}) {
  const t = new FakeTransport();
  // `legacy`: a Host from before publishing, which shows its first workspace as it is.
  const capabilities = CLIENT_CAPABILITIES.filter(
    (c) => (options.free !== false || c !== "session.free") && (!options.legacy || c !== "workspace.publish"),
  );
  t.handlers["host.hello"] = () => hostHello({ capabilities });
  t.handlers["workspace.list"] = () => options.workspaces ?? [repo];
  options.setup?.(t);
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
  const list = () => within(screen.getByRole("navigation", { name: "Chats" }));
  const row = (title: string) => list().getByRole("button", { name: new RegExp(`^${title}`) });
  const more = (title: string) => list().getByRole("button", { name: `More for ${title}` });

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
    // It stays mounted, closed, while its exit plays.
    expect(document.querySelector("[role=menu][aria-label='Trip budget']")?.getAttribute("data-state")).toBe("closed");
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
    // The row goes with the Host's word; focus lands on the chat tab strip, not on nothing or the hidden worktree's.
    await t.feedEvent("session.removed", { session_id: "c2", workspace_id: null });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(screen.getByRole("navigation", { name: "Open chats" })).getByRole("button", { name: "New chat", current: "page" }),
      ),
    );
    controller.dispose();
  });
});

describe("the chats in the middle", () => {
  const today = () => new Date().toISOString();
  const tabs = () => within(screen.getByRole("navigation", { name: "Open chats" }));
  const pick = (title: string) =>
    fireEvent.click(within(screen.getByRole("navigation", { name: "Chats" })).getByRole("button", { name: new RegExp(`^${title}`) }));

  async function inChats(options: { legacy?: boolean; workspaces?: WorkspaceInfo[] } = {}) {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const m = await mount(options);
    for (const [id, title] of [["c1", "Regex for logs"], ["c2", "Trip budget"]] as const)
      await m.t.feedEvent("session.changed", { session: chat(id, { title, updated_at: today() }) });
    m.t.handlers["session.history"] = (p) => ({ session_id: p.session_id, turns: [] });
    return m;
  }

  it("starts on a new chat, with no files, diff, git or terminal around it", async () => {
    const { controller } = await inChats();
    expect(tabs().getByRole("button", { name: "New chat", current: "page" })).toBeTruthy();
    expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Views" })).toBeNull();
    controller.dispose();
  });

  it("keeps the worktree behind the chats, out of view and with its keys off, and gives it back", async () => {
    const { controller } = await inChats({ legacy: true });
    expect(screen.getByTestId("workspace-panel").closest(".hidden")).not.toBeNull();
    expect(screen.getByRole("navigation", { name: "Open tabs" }).closest(".hidden")).not.toBeNull();
    // ⌘N is the chats': it makes a new chat, not a session in the hidden worktree.
    fireEvent.keyDown(window, { key: "n", code: "KeyN", metaKey: true });
    expect(tabs().getByRole("button", { name: "New chat", current: "page" })).toBeTruthy();
    fireEvent.click(radio("Workspaces"));
    expect(screen.getByTestId("workspace-panel").closest(".hidden")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Open tabs" }).closest(".hidden")).toBeNull();
    controller.dispose();
  });

  it("puts the cursor in the composer when New chat is asked for on the landing already shown", async () => {
    const { controller } = await inChats();
    const box = () =>
      screen.getAllByPlaceholderText(/^Describe the task/).find((el) => !el.closest(".hidden")) as HTMLTextAreaElement;
    box().blur();
    expect(document.activeElement).not.toBe(box());
    fireEvent.click(within(screen.getByRole("navigation", { name: "Open chats" })).getByRole("button", { name: "New chat", current: false }));
    await waitFor(() => expect(document.activeElement).toBe(box()));
    controller.dispose();
  });

  it("opens a chat from the list as a tab and shows it", async () => {
    const { t, controller } = await inChats();
    pick("Trip budget");
    await tick();
    expect(tabs().getByRole("button", { name: "Trip budget" }).getAttribute("aria-current")).toBe("page");
    expect(t.sent).toContainEqual(expect.objectContaining({ op: "session.subscribe", session_id: "c2" }));
    pick("Regex for logs");
    expect(tabs().getAllByRole("button", { name: /^(Trip budget|Regex for logs)$/ })).toHaveLength(2);
    // Picking a chat that is open shows it, adding nothing.
    pick("Trip budget");
    expect(tabs().getAllByRole("button", { name: /^(Trip budget|Regex for logs)$/ })).toHaveLength(2);
    controller.dispose();
  });

  it("closes a tab with its ×, which closes the tab and deletes nothing", async () => {
    const { t, controller } = await inChats();
    pick("Trip budget");
    pick("Regex for logs");
    fireEvent.click(tabs().getByRole("button", { name: "Close Regex for logs" }));
    expect(tabs().queryByRole("button", { name: "Regex for logs" })).toBeNull();
    // Its neighbour is shown.
    expect(tabs().getByRole("button", { name: "Trip budget" }).getAttribute("aria-current")).toBe("page");
    expect(t.calls.some((c) => c.op === "session.delete")).toBe(false);
    // The chat is still in the list.
    expect(screen.getByRole("button", { name: /^Regex for logs/ })).toBeTruthy();
    controller.dispose();
  });

  it("closes the tab of a chat deleted from the list, and of one deleted from another device", async () => {
    const { t, controller } = await inChats();
    pick("Trip budget");
    pick("Regex for logs");
    await t.feedEvent("session.removed", { session_id: "c2", workspace_id: null });
    expect(tabs().queryByRole("button", { name: "Trip budget" })).toBeNull();
    expect(tabs().getByRole("button", { name: "Regex for logs" }).getAttribute("aria-current")).toBe("page");
    await t.feedEvent("session.removed", { session_id: "c1", workspace_id: null });
    expect(tabs().getByRole("button", { name: "New chat", current: "page" })).toBeTruthy();
    controller.dispose();
  });

  it("starts a chat with no workspace, and opens it as a tab", async () => {
    const { t, controller } = await inChats();
    t.handlers["session.start"] = () => ({ session_id: "c9" });
    fireEvent.change(screen.getByPlaceholderText(/^Describe the task/), { target: { value: "Explain this" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await tick();
    expect(t.calls.find((c) => c.op === "session.start")!.params).not.toHaveProperty("workspace_id");
    await t.feedEvent("session.changed", { session: chat("c9", { title: "Explain this", updated_at: today() }) });
    // The landing fades out first; then the chat is a tab.
    await waitFor(() => expect(tabs().getByRole("button", { name: "Explain this" }).getAttribute("aria-current")).toBe("page"));
    controller.dispose();
  });

  it("has ⌘N for a new chat, ⌘W to close a tab and ⌘1 to go to the first", async () => {
    const { controller } = await inChats();
    pick("Trip budget");
    pick("Regex for logs");
    fireEvent.keyDown(window, { key: "1", code: "Digit1", metaKey: true });
    expect(tabs().getByRole("button", { name: "Trip budget" }).getAttribute("aria-current")).toBe("page");
    fireEvent.keyDown(window, { key: "n", code: "KeyN", metaKey: true });
    expect(tabs().getByRole("button", { name: "New chat", current: "page" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "2", code: "Digit2", metaKey: true });
    fireEvent.keyDown(window, { key: "w", code: "KeyW", metaKey: true });
    expect(tabs().queryByRole("button", { name: "Regex for logs" })).toBeNull();
    controller.dispose();
  });

  it("goes to the last tab with ⌘9, and leaves ⌘T (New tab) to the worktree: Chats has ⌘N", async () => {
    const { controller } = await inChats();
    pick("Trip budget");
    pick("Regex for logs");
    fireEvent.keyDown(window, { key: "1", code: "Digit1", metaKey: true });
    expect(tabs().getByRole("button", { name: "Trip budget" }).getAttribute("aria-current")).toBe("page");
    fireEvent.keyDown(window, { key: "9", code: "Digit9", metaKey: true });
    expect(tabs().getByRole("button", { name: "Regex for logs" }).getAttribute("aria-current")).toBe("page");
    expect(commandEnabled("new-chat")).toBe(false);
    expect(commandEnabled("new-session")).toBe(true);
    controller.dispose();
  });

  it("opens ⌥⌘N's new chat from Workspaces, in Chats", async () => {
    const { controller } = await mount();
    expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(window, { key: "˜", code: "KeyN", metaKey: true, altKey: true });
    expect(radio("Chats").getAttribute("aria-checked")).toBe("true");
    expect(tabs().getByRole("button", { name: "New chat", current: "page" })).toBeTruthy();
    controller.dispose();
  });

  it("shows the Browser from a button in the bar, as a column beside the chat", async () => {
    const { t, controller } = await inChats();
    t.handlers["browser.tabs.list"] = () => [];
    const button = tabs().getByRole("button", { name: /^Browser/ });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("complementary", { name: "Browser" })).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("complementary", { name: "Browser" })).toBeTruthy();
    // Docked, it has no header of its own: its tab strip is the top line, as in a worktree.
    expect(screen.queryByRole("button", { name: "Close browser" })).toBeNull();
    fireEvent.click(tabs().getByRole("button", { name: /^Browser/ }));
    expect(screen.queryByRole("complementary", { name: "Browser" })).toBeNull();
    controller.dispose();
  });

  it("expands the Browser beside a narrow chat and shrinks it back", async () => {
    const { t, controller } = await inChats();
    t.handlers["browser.tabs.list"] = () => [];
    fireEvent.click(tabs().getByRole("button", { name: /^Browser/ }));
    const aside = () => screen.getByRole("complementary", { name: "Browser" });
    const narrow = aside().style.width;
    fireEvent.click(screen.getByRole("button", { name: "Expand the browser beside the chat" }));
    expect(aside().style.width).toBe("calc(100% - 400px)");
    const shrink = screen.getByRole("button", { name: "Shrink the browser" });
    expect(shrink.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(shrink);
    expect(aside().style.width).toBe(narrow);
    // Closed while wide, it opens narrow again.
    fireEvent.click(screen.getByRole("button", { name: "Expand the browser beside the chat" }));
    fireEvent.click(tabs().getByRole("button", { name: /^Browser/ }));
    fireEvent.click(tabs().getByRole("button", { name: /^Browser/ }));
    expect(aside().style.width).toBe(narrow);
    controller.dispose();
  });
});

const worktree = (id: string, branch: string, extra: Partial<WorkspaceInfo> = {}): WorkspaceInfo => ({
  ...repo,
  workspace_id: id,
  name: `repo-${id}`,
  kind: "worktree",
  parent_workspace_id: "w1",
  branch,
  ...extra,
});

describe("the worktrees a new chat can run in", () => {
  const list = [repo, worktree("a", "zwiim/a"), worktree("b", "zwiim/b"), worktree("c", "zwiim/c"), worktree("x", "gone", { removed: true })];
  const sessions = {
    a: [chat("s1", { updated_at: "2026-12-20T00:00:00Z" })],
    b: [chat("s2", { updated_at: "2026-12-23T00:00:00Z" }), chat("s3", { updated_at: "2026-12-21T00:00:00Z" })],
  };

  it("lists those worked in last first, then those with no session, never a repository or an archived worktree", () => {
    expect(recentWorktrees(list, sessions).map((r) => r.label)).toEqual(["repo · zwiim/b", "repo · zwiim/a", "repo · zwiim/c"]);
    expect(recentWorktrees(list, sessions, 2).map((r) => r.workspace.workspace_id)).toEqual(["b", "a"]);
    expect(recentWorktrees(null, {})).toEqual([]);
  });
});

describe("a new chat's landing", () => {
  const worktrees = [repo, worktree("a", "zwiim/a"), worktree("b", "zwiim/b")];
  const tabs = () => within(screen.getByRole("navigation", { name: "Open chats" }));
  // The worktree shown before stays mounted, hidden, behind the chats: it has a composer of its own.
  const composer = () =>
    screen.getAllByPlaceholderText(/^Describe the task/).find((el) => !el.closest(".hidden")) as HTMLTextAreaElement;
  const shown = () => within(composer().closest<HTMLElement>("[data-testid=landing]")!);
  const where = () => screen.getByRole("button", { name: /^Runs in / });

  async function landing() {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const m = await mount({ workspaces: worktrees });
    m.t.handlers["session.list"] = (p) =>
      p.workspace_id === "a" ? [chat("s1", { workspace_id: "a", title: "In a", updated_at: "2026-12-20T00:00:00Z" })] : [];
    await m.controller.refreshSessions("a");
    await m.t.feedEvent("session.changed", { session: chat("c1", { title: "Regex for logs", updated_at: new Date().toISOString() }) });
    return m;
  }

  it("asks what to work on, and puts the cursor in the composer", async () => {
    const { controller } = await landing();
    expect(screen.getByRole("heading", { name: "What do you want to work on?" })).toBeTruthy();
    expect(screen.getByText("No project needed. Move it into a worktree any time.")).toBeTruthy();
    expect(document.activeElement).toBe(composer());
    controller.dispose();
  });

  it("fills the composer from a starter, and replaces what a second one wrote", async () => {
    const { controller } = await landing();
    const box = composer();
    const starters = within(shown().getByRole("group", { name: "Starters" }));
    expect(starters.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Explain an error",
      "Compare two options",
      "Write a shell command",
      "Summarize a page",
    ]);
    fireEvent.click(starters.getByRole("button", { name: "Write a shell command" }));
    await waitFor(() => expect(box.value).toBe("Write a shell command that "));
    await waitFor(() => expect(document.activeElement).toBe(box));
    fireEvent.click(starters.getByRole("button", { name: "Compare two options" }));
    await waitFor(() => expect(box.value).toBe("Compare these two options for me: "));
    controller.dispose();
  });

  it("starts with no workspace, and picks no worktree by itself", async () => {
    const { controller } = await landing();
    expect(where().textContent).toContain("No workspace");
    expect(where().getAttribute("aria-label")).toBe("Runs in no workspace. Change");
    controller.dispose();
  });

  it("offers No workspace and the recent worktrees, as radios", async () => {
    const { controller } = await landing();
    fireEvent.click(where());
    const menu = within(screen.getByRole("menu", { name: "Where it runs" }));
    expect(menu.getByRole("menuitemradio", { name: /^No workspace/ }).getAttribute("aria-checked")).toBe("true");
    const recent = within(menu.getByRole("group", { name: "Recent worktrees" })).getAllByRole("menuitemradio");
    // The worktree worked in last is first.
    expect(recent.map((r) => r.textContent)).toEqual(["repo · zwiim/a", "repo · zwiim/b"]);
    controller.dispose();
  });

  it("makes the chat a regular session when a worktree is picked, and shows it with the workspaces", async () => {
    const { t, controller } = await landing();
    t.handlers["session.start"] = () => ({ session_id: "n1" });
    fireEvent.click(where());
    fireEvent.click(screen.getByRole("menuitemradio", { name: "repo · zwiim/b" }));
    expect(where().getAttribute("aria-label")).toBe("Runs in repo · zwiim/b. Change");
    fireEvent.change(composer(), { target: { value: "Fix it" } });
    fireEvent.click(shown().getByRole("button", { name: "Send" }));
    await tick();
    expect(t.calls.find((c) => c.op === "session.start")!.params).toMatchObject({ workspace_id: "b" });
    await waitFor(() => expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true"));
    expect(t.sent).toContainEqual(expect.objectContaining({ op: "session.subscribe", session_id: "n1" }));
    controller.dispose();
  });

  it("never starts where the last chat did", async () => {
    const { controller } = await landing();
    fireEvent.click(where());
    fireEvent.click(screen.getByRole("menuitemradio", { name: "repo · zwiim/b" }));
    // Another chat, then a new one: back to no workspace.
    fireEvent.click(screen.getByRole("button", { name: /^Regex/ }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(where().getAttribute("aria-label")).toBe("Runs in no workspace. Change");
    controller.dispose();
  });
});

describe("chats in the palette and ⌘J", () => {
  const today = () => new Date().toISOString();
  const tabs = () => within(screen.getByRole("navigation", { name: "Open chats" }));
  const mod = (key: string, code = `Key${key.toUpperCase()}`) => fireEvent.keyDown(window, { key, code, metaKey: true });

  async function withChats(view: "workspaces" | "chats") {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify(view));
    const m = await mount();
    await m.t.feedEvent("session.changed", { session: chat("c1", { title: "Regex for logs", updated_at: today() }) });
    await m.t.feedEvent("session.changed", {
      session: chat("c2", { title: "Needs an answer", attention: "needs_you", updated_at: today() }),
    });
    m.t.handlers["session.history"] = (p) => ({ session_id: p.session_id, turns: [] });
    return m;
  }

  it("lists the chats with no workspace under Chats, and opens one in Chats from Workspaces", async () => {
    const { controller } = await withChats("workspaces");
    mod("k");
    await tick();
    const palette = screen.getByRole("dialog", { name: "Search or run a command" });
    fireEvent.change(within(palette).getByRole("combobox"), { target: { value: "regex" } });
    await tick();
    const row = within(palette).getByRole("option", { name: /Regex for logs/ });
    expect(row.textContent).toContain("No workspace");
    fireEvent.click(row);
    await tick();
    expect(radio(/^Chats/).getAttribute("aria-checked")).toBe("true");
    expect(tabs().getByRole("button", { name: "Regex for logs" }).getAttribute("aria-current")).toBe("page");
    controller.dispose();
  });

  it("offers the switch there is to make, and a new chat", async () => {
    const { controller } = await withChats("workspaces");
    mod("k");
    await tick();
    const palette = screen.getByRole("dialog", { name: "Search or run a command" });
    fireEvent.change(within(palette).getByRole("combobox"), { target: { value: "show" } });
    await tick();
    const names = within(palette).getAllByRole("option").map((o) => o.textContent);
    expect(names.some((n) => n?.startsWith("Show Chats"))).toBe(true);
    expect(names.some((n) => n?.startsWith("Show Workspaces"))).toBe(false);
    fireEvent.change(within(palette).getByRole("combobox"), { target: { value: "new chat" } });
    await tick();
    expect(within(palette).getAllByRole("option").some((o) => o.textContent?.startsWith("New chat"))).toBe(true);
    controller.dispose();
  });

  it("starts a new chat with the typed task when nothing matches, in Chats", async () => {
    const { controller } = await withChats("chats");
    mod("k");
    await tick();
    const palette = screen.getByRole("dialog", { name: "Search or run a command" });
    fireEvent.change(within(palette).getByRole("combobox"), { target: { value: "zzqq unmatched task" } });
    await tick();
    fireEvent.keyDown(within(palette).getByRole("combobox"), { key: "Enter", metaKey: true });
    await tick();
    expect(tabs().getByRole("button", { name: "New chat", current: "page" })).toBeTruthy();
    const box = screen
      .getAllByPlaceholderText(/^Describe the task/)
      .find((el) => !el.closest(".hidden")) as HTMLTextAreaElement;
    expect(box.value).toBe("zzqq unmatched task");
    controller.dispose();
  });

  it("goes to a chat that waits with ⌘J, into Chats, and on from there", async () => {
    const { controller } = await withChats("workspaces");
    mod("j");
    await tick();
    expect(radio(/^Chats/).getAttribute("aria-checked")).toBe("true");
    // Its tab says it waits, in words.
    expect(tabs().getByRole("button", { name: "Needs an answer, Waiting on you" }).getAttribute("aria-current")).toBe("page");
    controller.dispose();
  });
});

describe("the worktree behind the chats", () => {
  /** A Host from before publishing, showing w1's session s1, which is working. */
  async function working() {
    window.localStorage.setItem("zwiim.desktop.last.h1", JSON.stringify({ workspaceId: "w1", sessionId: "s1" }));
    const m = await mount({
      legacy: true,
      setup: (t) => {
        t.handlers["session.list"] = () => [chat("s1", { workspace_id: "w1", title: "Fix it", live: true, status: "in_progress" })];
      },
    });
    await act(async () =>
      m.t.frame({
        type: "snapshot",
        subscription_id: "sub-1",
        session_id: "s1",
        epoch: "e1",
        event_seq: 1,
        snapshot: {
          status: "prompting",
          live_message: null,
          tool_calls: [],
          pending_request: null,
          pending_user_message: null,
          last_error: null,
          usage: null,
          options: null,
          commands: [],
        },
      } as never),
    );
    return m;
  }

  it("switches back and forth without React saying its hooks changed", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { controller } = await working();
    for (let i = 0; i < 3; i++) {
      fireEvent.click(radio("Chats"));
      fireEvent.click(radio("Workspaces"));
    }
    expect(error.mock.calls.map((c) => String(c[0]))).toEqual([]);
    error.mockRestore();
    controller.dispose();
  });

  it("keeps its commands (⌥⌘↓, stop the agent) off while Chats shows, and gives them back", async () => {
    const { controller } = await working();
    expect(commandEnabled("stop-agent")).toBe(true);
    expect(commandEnabled("next-worktree")).toBe(true);
    fireEvent.click(radio("Chats"));
    expect(commandEnabled("stop-agent")).toBe(false);
    expect(commandEnabled("next-worktree")).toBe(false);
    expect(commandEnabled("prev-worktree")).toBe(false);
    expect(commandEnabled("task-list")).toBe(false);
    fireEvent.click(radio("Workspaces"));
    expect(commandEnabled("stop-agent")).toBe(true);
    expect(commandEnabled("next-worktree")).toBe(true);
    controller.dispose();
  });
});

describe("saying what the chats do", () => {
  const said = () => screen.getByTestId("chat-announcement").textContent;

  it("is outside the sidebar, so a collapsed one does not silence it", async () => {
    const { controller } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(screen.getByTestId("chat-announcement").closest("[inert], [aria-hidden='true']")).toBeNull();
    controller.dispose();
  });

  it("says a chat started working and replied, politely, in either view, and nothing for one just seen", async () => {
    const { t, controller } = await mount();
    const live = screen.getByTestId("chat-announcement");
    expect(live.getAttribute("aria-live")).toBe("polite");
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget" }) });
    expect(said()).toBe("");
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", live: true, status: "in_progress" }) });
    expect(said()).toBe("Trip budget: working");
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", live: true, status: "pending_review" }) });
    expect(said()).toBe("Trip budget: replied");
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", attention: "needs_you" }) });
    expect(said()).toBe("Trip budget: waiting on you");
    controller.dispose();
  });
});

describe("moving a chat into a worktree", () => {
  const worktrees = [repo, worktree("a", "zwiim/a"), worktree("b", "zwiim/b")];
  const today = () => new Date().toISOString();
  const turn = (turn_id: string, role: string, fork_targets?: HistoryTurn["fork_targets"]): HistoryTurn => ({
    turn_id,
    role,
    fork_targets,
    blocks: [{ type: "text", text: role === "user" ? "Plan a trip" : "Here is a plan" }],
    timestamp: "",
    completed_at: null,
    duration_ms: null,
    model: null,
    usage: null,
  });
  const tabs = () => within(screen.getByRole("navigation", { name: "Open chats" }));
  const dialog = () => screen.getByRole("dialog", { name: "Move to a worktree" });
  const MOVE = /^Move to worktree…/;

  async function chats(options: { turns?: HistoryTurn[]; agents?: boolean } = {}) {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const m = await mount({
      workspaces: worktrees,
      setup: (t) => {
        t.handlers["session.history"] = (p) => ({
          session_id: p.session_id,
          turns: options.turns ?? [turn("u1", "user"), turn("a1", "agent", ["worktree"])],
        });
        if (options.agents)
          t.handlers["agent.list"] = () =>
            ["claude_code", "codex"].map((agent) => ({
              agent,
              name: agent === "codex" ? "Codex" : "Claude Code",
              available: true,
              reason: null,
              support: "supported",
              options: null,
            }));
      },
    });
    await m.t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", updated_at: today() }) });
    return m;
  }
  async function open() {
    fireEvent.click(within(screen.getByRole("navigation", { name: "Chats" })).getByRole("button", { name: /^Trip budget/ }));
    await tick();
  }

  it("is a button in the bar of an open chat, and not there on a new chat", async () => {
    const { controller } = await chats();
    expect(tabs().queryByRole("button", { name: MOVE })).toBeNull();
    await open();
    expect(tabs().getByRole("button", { name: MOVE }).getAttribute("aria-disabled")).toBeNull();
    controller.dispose();
  });

  it("starts on its search, picks with ↑ ↓, and moves with Enter, into Workspaces with the new session open", async () => {
    const { t, controller } = await chats();
    t.handlers["session.fork"] = () => ({ session_id: "n1", workspace_id: "b" });
    await open();
    fireEvent.click(tabs().getByRole("button", { name: MOVE }));
    const box = within(dialog()).getByRole("combobox", { name: "Find a worktree" });
    expect(document.activeElement).toBe(box);
    expect(within(dialog()).getByText(/summary of “Trip budget”/)).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Move" }).hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    const picked = within(dialog()).getByRole("option", { selected: true });
    expect(picked.textContent).toContain("zwiim/b");
    expect(box.getAttribute("aria-activedescendant")).toBe(picked.id);
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(t.calls.some((c) => c.op === "session.fork")).toBe(true));
    expect(t.calls.find((c) => c.op === "session.fork")!.params).toEqual({
      session_id: "c1",
      turn_id: "a1",
      target: "worktree",
      workspace_id: "b",
    });
    await waitFor(() => expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByRole("dialog", { name: "Move to a worktree" })).toBeNull();
    expect(t.sent).toContainEqual(expect.objectContaining({ op: "session.subscribe", session_id: "n1" }));
    controller.dispose();
  });

  it("finds a worktree by what is typed, and says when none matches", async () => {
    const { controller } = await chats();
    await open();
    fireEvent.click(tabs().getByRole("button", { name: MOVE }));
    const box = within(dialog()).getByRole("combobox", { name: "Find a worktree" });
    fireEvent.change(box, { target: { value: "zwiim/a" } });
    expect(within(dialog()).getAllByRole("option").map((o) => o.textContent)).toEqual(["zwiim/a in repo", "New worktree in repo…"]);
    fireEvent.change(box, { target: { value: "nothing" } });
    expect(within(dialog()).getByText("No worktree matches “nothing”.")).toBeTruthy();
    controller.dispose();
  });

  it("makes a new worktree in a repository, and picks it", async () => {
    const { t, controller } = await chats();
    t.handlers["workspace.create_worktree"] = () => ({ ...worktree("c", "zwiim/c"), fetch: { state: "done" } });
    await open();
    fireEvent.click(tabs().getByRole("button", { name: MOVE }));
    fireEvent.click(within(dialog()).getByRole("option", { name: "New worktree in repo…" }));
    await waitFor(() => expect(within(dialog()).getByRole("option", { selected: true }).textContent).toContain("zwiim/c"));
    expect(t.calls.find((c) => c.op === "workspace.create_worktree")!.params).toEqual({ workspace_id: "w1" });
    controller.dispose();
  });

  it("gives the new session another agent when one is picked under Continue with", async () => {
    const { t, controller } = await chats({ agents: true });
    t.handlers["session.fork"] = () => ({ session_id: "n1", workspace_id: "a" });
    t.handlers["session.set_agent"] = (p) => ({ session_id: p.session_id, options: {} });
    await open();
    fireEvent.click(tabs().getByRole("button", { name: MOVE }));
    const agents = within(within(dialog()).getByRole("radiogroup", { name: "Continue with" }));
    expect(agents.getByRole("radio", { name: "Claude Code" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(agents.getByRole("radio", { name: "Codex" }));
    fireEvent.click(within(dialog()).getByRole("option", { name: /zwiim\/a/ }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Move to zwiim/a" }));
    await waitFor(() => expect(t.calls.some((c) => c.op === "session.set_agent")).toBe(true));
    expect(t.calls.find((c) => c.op === "session.set_agent")!.params).toMatchObject({ session_id: "n1", agent: "codex" });
    controller.dispose();
  });

  it("stays open and says what the Host refused with", async () => {
    const { t, controller } = await chats();
    t.handlers["session.fork"] = () => {
      throw Object.assign(new Error("no"), { code: "fork_unavailable" });
    };
    await open();
    fireEvent.click(tabs().getByRole("button", { name: MOVE }));
    fireEvent.click(within(dialog()).getByRole("option", { name: /zwiim\/a/ }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Move to zwiim/a" }));
    await waitFor(() => expect(within(dialog()).getByRole("alert")).toBeTruthy());
    expect(radio("Chats").getAttribute("aria-checked")).toBe("true");
    controller.dispose();
  });

  it("closes on Esc, and gives focus back to the button", async () => {
    const { controller } = await chats();
    await open();
    const button = tabs().getByRole("button", { name: MOVE });
    button.focus();
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Move to a worktree" })).toBeNull());
    expect(document.activeElement).toBe(button);
    controller.dispose();
  });

  it("stays in the bar but says why, when the chat has nothing to move or has moved", async () => {
    const { t, controller } = await chats({ turns: [turn("u1", "user")] });
    await open();
    const button = tabs().getByRole("button", { name: MOVE });
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBe("Send a message first, then move it.");
    fireEvent.click(button);
    expect(screen.queryByRole("dialog", { name: "Move to a worktree" })).toBeNull();
    await t.feedEvent("session.changed", {
      session: chat("c1", { title: "Trip budget", moved_to: { session_id: "n1", workspace_id: "a", title: null } }),
    });
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBe("Already moved to repo · zwiim/a.");
    controller.dispose();
  });

  it("is in the row menu, visible and aria-disabled with its reason when the chat is working", async () => {
    const { t, controller } = await chats();
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", live: true, status: "in_progress" }) });
    fireEvent.click(screen.getByRole("button", { name: "More for Trip budget" }));
    const item = screen.getByRole("menuitem", { name: /Move to worktree…/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Wait for the agent to finish, then move it.");
    fireEvent.click(item);
    expect(screen.queryByRole("dialog", { name: "Move to a worktree" })).toBeNull();
    // The menu is still open: the item only said no.
    expect(screen.getByRole("menu", { name: "Trip budget" })).toBeTruthy();
    controller.dispose();
  });

  async function palette(text: string) {
    fireEvent.keyDown(window, { key: "k", code: "KeyK", metaKey: true });
    await tick();
    const box = within(screen.getByRole("dialog", { name: "Search or run a command" })).getByRole("combobox");
    fireEvent.change(box, { target: { value: text } });
    await tick();
    return within(screen.getByRole("dialog", { name: "Search or run a command" }));
  }

  it("is a ⌘K row for the chat shown, and not for a new chat", async () => {
    const { controller } = await chats();
    let p = await palette("move chat");
    expect(p.queryByRole("option", { name: /Move chat to worktree/ })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await open();
    p = await palette("move chat");
    fireEvent.click(p.getByRole("option", { name: /Move chat to worktree…/ }));
    await tick();
    expect(dialog()).toBeTruthy();
    controller.dispose();
  });

  it("keeps the ⌘K row, aria-disabled and saying why, while the chat cannot move", async () => {
    const { t, controller } = await chats();
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", live: true, status: "in_progress" }) });
    await open();
    const p = await palette("move chat");
    const row = p.getByRole("option", { name: /Move chat to worktree…/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.textContent).toContain("Unavailable: Wait for the agent to finish, then move it.");
    fireEvent.click(row);
    await tick();
    expect(screen.queryByRole("dialog", { name: "Move to a worktree" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Search or run a command" })).toBeTruthy();
    controller.dispose();
  });

  const movedTo = { session_id: "n1", workspace_id: "a", title: "Trip budget" };

  it("dims a chat that moved, with an arrow, and says where it went", async () => {
    const { t, controller } = await chats();
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", moved_to: movedTo }) });
    const row = within(screen.getByRole("navigation", { name: "Chats" })).getByRole("button", { name: /^Trip budget/ });
    expect(row.className).toContain("text-muted-foreground");
    expect(row.textContent).toContain("moved to repo · zwiim/a");
    expect(row.querySelector("svg.lucide-move-up-right")).not.toBeNull();
    controller.dispose();
  });

  it("says a chat moved, politely, once", async () => {
    const { t, controller } = await chats();
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", moved_to: movedTo }) });
    expect(screen.getByTestId("chat-announcement").textContent).toBe("Trip budget: moved to repo · zwiim/a");
    controller.dispose();
  });

  it("shows where a moved chat went above it, with Open to go there", async () => {
    const { t, controller } = await chats();
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", moved_to: movedTo }) });
    await open();
    const banner = screen.getByTestId("moved-banner");
    expect(banner.textContent).toContain("Moved to repo · zwiim/a");
    fireEvent.click(within(banner).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true"));
    expect(t.sent).toContainEqual(expect.objectContaining({ op: "session.subscribe", session_id: "n1" }));
    controller.dispose();
  });

  it("links the new session back to the chat it came from", async () => {
    const { t, controller } = await chats();
    t.handlers["session.history"] = (p) => ({
      session_id: p.session_id,
      turns: [],
      ...(p.session_id === "n1" ? { forked_from: { session_id: "c1", title: "Trip budget" } } : {}),
    });
    await t.feedEvent("session.changed", { session: chat("n1", { workspace_id: "a", title: "Trip budget" }) });
    fireEvent.click(radio("Workspaces"));
    await tick();
    fireEvent.click(screen.getAllByRole("button", { name: /^a$|repo-a|zwiim\/a/ })[0]!);
    await tick();
    fireEvent.click(await screen.findByRole("button", { name: "Forked from Trip budget" }));
    await waitFor(() => expect(radio("Chats").getAttribute("aria-checked")).toBe("true"));
    expect(tabs().getByRole("button", { name: "Trip budget" }).getAttribute("aria-current")).toBe("page");
    controller.dispose();
  });

  const dataTransfer = () => ({ setData: () => {}, getData: () => "", effectAllowed: "", types: ["text/plain"] });

  it("moves a chat dragged onto Workspaces, which says so while it is dragged", async () => {
    const { controller } = await chats();
    const row = screen.getByRole("button", { name: /^Trip budget/ }).closest<HTMLElement>("[draggable]")!;
    expect(row.getAttribute("draggable")).toBe("true");
    const workspaces = () => radio(/^Workspaces|^Drop to move/);
    expect(workspaces().textContent).toBe("Workspaces");
    const held: Record<string, string> = {};
    fireEvent.dragStart(row, { dataTransfer: { ...dataTransfer(), setData: (type: string, value: string) => (held[type] = value) } });
    // Under a type of its own: a composer or a field it is dropped on takes no text from it.
    expect(held).toEqual({ "application/x-zwiim-chat": "c1" });
    expect(workspaces().textContent).toBe("Drop to move");
    fireEvent.dragEnd(row);
    expect(workspaces().textContent).toBe("Workspaces");
    fireEvent.dragStart(row, { dataTransfer: dataTransfer() });
    expect(fireEvent.dragOver(workspaces(), { dataTransfer: dataTransfer() })).toBe(false);
    fireEvent.drop(workspaces(), { dataTransfer: dataTransfer() });
    // The browser ends the drag at its source, in the row.
    fireEvent.dragEnd(row);
    await tick();
    expect(dialog()).toBeTruthy();
    expect(tabs().getByRole("button", { name: "Trip budget" }).getAttribute("aria-current")).toBe("page");
    controller.dispose();
  });

  it("takes nothing dropped that is not a chat", async () => {
    const { controller } = await chats();
    const workspaces = radio("Workspaces");
    expect(fireEvent.dragOver(workspaces, { dataTransfer: dataTransfer() })).toBe(true);
    fireEvent.drop(workspaces, { dataTransfer: dataTransfer() });
    expect(screen.queryByRole("dialog", { name: "Move to a worktree" })).toBeNull();
    controller.dispose();
  });

  it("puts the cursor in the new session's composer after a move", async () => {
    const { t, controller } = await chats();
    t.handlers["session.fork"] = () => ({ session_id: "n1", workspace_id: "b" });
    await open();
    fireEvent.click(tabs().getByRole("button", { name: MOVE }));
    fireEvent.click(within(dialog()).getByRole("option", { name: /zwiim\/b/ }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Move to zwiim/b" }));
    await waitFor(() => expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => {
      const box = document.activeElement as HTMLElement;
      expect(box.tagName).toBe("TEXTAREA");
      expect(box.closest(".hidden")).toBeNull();
    });
    controller.dispose();
  });

  it("says in the new session when the agent asked for could not take over", async () => {
    const { t, controller } = await chats({ agents: true });
    t.handlers["session.fork"] = () => ({ session_id: "n1", workspace_id: "a" });
    t.handlers["session.set_agent"] = () => {
      throw new Error("no");
    };
    await open();
    fireEvent.click(tabs().getByRole("button", { name: MOVE }));
    fireEvent.click(within(within(dialog()).getByRole("radiogroup", { name: "Continue with" })).getByRole("radio", { name: "Codex" }));
    fireEvent.click(within(dialog()).getByRole("option", { name: /zwiim\/a/ }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Move to zwiim/a" }));
    await waitFor(() => expect(screen.getByTestId("session-notice").textContent).toBe("Codex could not take over, so this session kept Claude Code."));
    expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true");
    controller.dispose();
  });

  it("makes one worktree however often Enter is pressed, and shows it whatever was typed", async () => {
    const { t, controller } = await chats();
    let finish!: () => void;
    t.handlers["workspace.create_worktree"] = () =>
      new Promise((done) => {
        finish = () => done({ ...worktree("c", "zwiim/c"), fetch: { state: "done" } });
      });
    await open();
    fireEvent.click(tabs().getByRole("button", { name: MOVE }));
    const box = within(dialog()).getByRole("combobox", { name: "Find a worktree" });
    fireEvent.change(box, { target: { value: "repo" } });
    // ↑ from nothing is the last row: New worktree in repo….
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(within(dialog()).getByRole("option", { name: "New worktree in repo…" }));
    await act(async () => finish());
    await waitFor(() => expect(within(dialog()).getByRole("option", { selected: true }).textContent).toContain("zwiim/c"));
    expect(t.calls.filter((c) => c.op === "workspace.create_worktree")).toHaveLength(1);
    expect((box as HTMLInputElement).value).toBe("");
    controller.dispose();
  });

  it("does not move on Enter from a ⌘K row that says it cannot", async () => {
    const { t, controller } = await chats();
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", live: true, status: "in_progress" }) });
    await open();
    const p = await palette("move chat");
    const input = screen.getByRole("dialog", { name: "Search or run a command" }).querySelector("input")!;
    fireEvent.keyDown(input, { key: "Enter" });
    await tick();
    expect(p.getByRole("option", { name: /Move chat to worktree…/ }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("dialog", { name: "Move to a worktree" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Search or run a command" })).toBeTruthy();
    controller.dispose();
  });

  it("forgets a move when the Host says the destination is gone, and lets the chat move again", async () => {
    const { t, controller } = await chats();
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget", moved_to: { session_id: "n1", workspace_id: "a", title: null } }) });
    await open();
    expect(screen.getByTestId("moved-banner")).toBeTruthy();
    expect(tabs().getByRole("button", { name: MOVE }).getAttribute("aria-disabled")).toBe("true");
    await t.feedEvent("session.changed", { session: chat("c1", { title: "Trip budget" }) });
    expect(screen.queryByTestId("moved-banner")).toBeNull();
    expect(tabs().getByRole("button", { name: MOVE }).getAttribute("aria-disabled")).toBeNull();
    controller.dispose();
  });

  it("opens the chat and the dialog from the row menu", async () => {
    const { controller } = await chats();
    fireEvent.click(screen.getByRole("button", { name: "More for Trip budget" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Move to worktree…/ }));
    await tick();
    expect(dialog()).toBeTruthy();
    expect(tabs().getByRole("button", { name: "Trip budget" }).getAttribute("aria-current")).toBe("page");
    controller.dispose();
  });
});
