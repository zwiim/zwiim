import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, type SessionSummary, type WorkspaceInfo } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { platform } from "@/lib/platform";
import { editorTheme, rememberEditorTheme } from "@/lib/prefs";
import { FakeTransport, hostHello, tick } from "./fakes";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const bridge = (): NativeBridge => ({
  discover: vi.fn(async () => null),
  startHost: vi.fn(async () => {}),
  pickFolder: vi.fn(async () => null),
  accountStatus: vi.fn(async () => ({ available: false, account: null })),
  signIn: vi.fn(async () => ({ user_id: "u1", email: null })),
  cancelSignIn: vi.fn(async () => {}),
  signOut: vi.fn(async () => {}),
});

const ws = (id: string): WorkspaceInfo => ({
  workspace_id: id,
  name: `repo-${id}`,
  alias: null,
  kind: "root",
  parent_workspace_id: null,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  checkout_kept: false,
  is_git_repo: true,
  display_path: null,
});

const session = (id: string, title: string, updated_at: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: id,
  workspace_id: null,
  title,
  agent: "claude_code",
  status: "pending_review",
  live: false,
  created_at: "",
  updated_at,
  ...extra,
});

/** Two folders a click selects (a Host from before publishing): w1 has a chat that needs you, w2 an old one. */
function paletteHost() {
  const t = new FakeTransport();
  t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.publish") });
  t.handlers["workspace.list"] = () => [ws("w1"), ws("w2")];
  t.handlers["session.list"] = (p) =>
    p.workspace_id === "w1"
      ? [session("s1", "Fix flaky test", "2026-02-01T00:00:00Z", { attention: "needs_you", live: true })]
      : [session("s9", "old task", "2026-01-01T00:00:00Z")];
  t.handlers["workspace.tree"] = () => [];
  t.handlers["files.find"] = (p) => ({
    files: [
      { name: "README.md", path: "README.md" },
      { name: "SessionPanel.tsx", path: "src/SessionPanel.tsx" },
    ].filter((f) => f.path.toLowerCase().includes(String(p.query).toLowerCase())),
    truncated: false,
  });
  t.handlers["files.read"] = (p) => ({ path: p.path, content: "hello", etag: "e", truncated: false, binary: false, size: 5 });
  t.handlers["session.follow_up"] = () => ({ outcome: "sent" });
  return t;
}

async function mount(t: FakeTransport) {
  const client = new HostClient({ transport: t, random: () => 0.5 });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <Workbench bridge={bridge()} />
    </HostProvider>,
  );
  await tick();
  return controller;
}

const mod = (key: string, extra: KeyboardEventInit = {}) =>
  fireEvent.keyDown(window, { key, ...(platform() === "macos" ? { metaKey: true } : { ctrlKey: true }), ...extra });
const palette = () => screen.queryByRole("dialog", { name: "Search or run a command" });
const box = () => screen.getByRole("combobox") as HTMLInputElement;
const options = () => within(screen.getByRole("listbox", { name: "Results" })).queryAllByRole("option");
const type = async (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  await tick();
};
const press = (key: string, extra: KeyboardEventInit = {}) => fireEvent.keyDown(box(), { key, ...extra });
/** Past the pause before the Host is asked for files. */
const settle = async () => {
  await act(() => new Promise((r) => setTimeout(r, 200)));
  await tick();
};

describe("the ⌘K palette", () => {
  it("opens at once on what needs you and recent chats, and Esc gives focus back", async () => {
    const c = await mount(paletteHost());
    const before = screen.getAllByRole("button", { name: "New session" })[0]!;
    before.focus();
    mod("k");
    await tick();
    const dialog = palette()!;
    expect(dialog).toBeTruthy();
    // No enter animation: it shows at once.
    expect(dialog.className).not.toContain("animate-dialog-in");
    expect(document.activeElement).toBe(box());
    expect(within(dialog).getByRole("group", { name: "Suggested in repo-w1" }).textContent).toContain("Answer Claude Code");
    expect(within(dialog).getByRole("group", { name: "Recent" }).textContent).toContain("Fix flaky test");
    // The listbox follows the highlight through aria-activedescendant.
    expect(box().getAttribute("aria-activedescendant")).toBe(options()[0]!.id);
    press("ArrowDown");
    expect(box().getAttribute("aria-activedescendant")).toBe(options()[1]!.id);
    fireEvent.keyDown(window, { key: "Escape" });
    await tick();
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(before);
    c.dispose();
  });

  it("shows each Editor theme as it is highlighted, and keeps only the one picked", async () => {
    rememberEditorTheme(false, "github-light");
    const c = await mount(paletteHost());
    const open = async () => {
      mod("k");
      await tick();
      await type("editor theme");
      expect(options()[0]!.textContent).toContain("Editor themeGitHub Light");
      press("Enter");
      await tick();
    };
    const highlighted = () => options().find((o) => o.getAttribute("aria-selected") === "true")!.textContent;
    await open();
    // It starts at the one in use, among those for a light window.
    expect(highlighted()).toBe("GitHub Light");
    expect(options().map((o) => o.textContent)).not.toContain("Dracula");
    await type("solarized");
    await settle();
    expect(editorTheme(false)).toBe("solarized-light");
    expect(localStorage.getItem("zwiim.desktop.editor_theme_light")).toBe('"github-light"');
    // Left without picking one, it is as it was.
    press("Escape");
    await settle();
    expect(editorTheme(false)).toBe("github-light");
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(palette()).toBeNull();

    await open();
    await type("solarized");
    press("Enter");
    await settle();
    expect(palette()).toBeNull();
    expect(editorTheme(false)).toBe("solarized-light");
    expect(localStorage.getItem("zwiim.desktop.editor_theme_light")).toBe('"solarized-light"');
    c.dispose();
  });

  it("goes back to the theme in use when it is closed while another is shown", async () => {
    const c = await mount(paletteHost());
    mod("k");
    await tick();
    await type("editor theme");
    press("Enter");
    await type("vitesse");
    await settle();
    expect(editorTheme(false)).toBe("vitesse-light");
    fireEvent.keyDown(box(), { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(palette()).toBeNull();
    expect(editorTheme(false)).toBe("code");
    c.dispose();
  });

  it("finds chats and actions, each with its shortcut, and Tab and ⌫ move the filter", async () => {
    const c = await mount(paletteHost());
    mod("k");
    await tick();
    await type("old task");
    expect(options().map((o) => o.textContent)).toContain("old taskrepo-w2");
    await type("sidebar");
    const sidebar = options().find((o) => o.textContent?.includes("Show or hide sidebar"))!;
    expect(sidebar.querySelector("kbd")?.textContent).toBe(platform() === "macos" ? "⌘B" : "Ctrl+B");
    await type("");
    const chip = (name: string) => within(palette()!).getByRole("button", { name }).getAttribute("aria-pressed");
    expect(chip("All")).toBe("true");
    press("Tab");
    expect(chip("Actions")).toBe("true");
    press("Tab", { shiftKey: true });
    press("Tab", { shiftKey: true });
    expect(chip("Settings")).toBe("true");
    press("Backspace");
    expect(chip("All")).toBe("true");
    // The announcement says how many rows there are.
    await type("old task");
    expect(screen.getByText(/^\d+ results?$/)).toBeTruthy();
    c.dispose();
  });

  it("holds the app's other shortcuts while open, and ⌘K closes it again", async () => {
    const c = await mount(paletteHost());
    mod("k");
    await tick();
    // ⌘J would open the chat that needs you; behind the palette it waits.
    mod("j");
    await tick();
    expect(palette()).toBeTruthy();
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: /^Fix flaky test/ }).getAttribute("aria-current")).toBeNull();
    mod("k");
    await tick();
    expect(palette()).toBeNull();
    mod("j");
    await tick();
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: /^Fix flaky test/ }).getAttribute("aria-current")).toBe("page");
    c.dispose();
  });

  it("runs a picked action through the shortcut table and closes", async () => {
    const c = await mount(paletteHost());
    mod("k");
    await tick();
    await type("reopen closed");
    press("Enter");
    await tick();
    expect(palette()).toBeNull();
    c.dispose();
  });

  it("opens on Files with ⌘P: bounded file search, ↵ opens the file, ⌘↵ adds it to the chat", async () => {
    const t = paletteHost();
    const c = await mount(t);
    mod("p");
    await tick();
    expect(within(palette()!).getByRole("button", { name: "Files" }).getAttribute("aria-pressed")).toBe("true");
    expect(box().placeholder).toBe("Open a file by name");
    await type("readme");
    await settle();
    expect(t.calls.filter((x) => x.op === "files.find").at(-1)?.params).toMatchObject({ query: "readme", limit: 50, workspace_id: "w1" });
    expect(options().map((o) => o.textContent)).toEqual(["README.md"]);
    expect(screen.getByText("Files: 1 result")).toBeTruthy();
    press("Enter");
    await tick();
    expect(palette()).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: "README.md" })).toBeTruthy();
    // ⌘↵ hands it to the worktree's chat instead, and shows that chat.
    mod("p");
    await tick();
    await type("session");
    await settle();
    press("Enter", platform() === "macos" ? { metaKey: true } : { ctrlKey: true });
    await tick();
    expect(palette()).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).queryByRole("button", { name: "SessionPanel.tsx" })).toBeNull();
    const tabs = within(screen.getByRole("navigation", { name: "Open tabs" }));
    expect(tabs.getByRole("button", { name: /^Fix flaky test/ }).getAttribute("aria-current")).toBe("page");
    c.dispose();
  });

  it("offers the agent or a new session when nothing matches", async () => {
    const t = paletteHost();
    const c = await mount(t);
    mod("k");
    await tick();
    await type("why is the build slow");
    await settle();
    const note = screen.getByText("Nothing in Zwiim matches “why is the build slow”.");
    // Only options live in the listbox; the note sits outside it.
    expect(screen.getByRole("listbox", { name: "Results" }).contains(note)).toBe(false);
    expect(options().map((o) => o.querySelector(".truncate")?.textContent)).toEqual([
      "Ask Claude Code in repo-w1",
      "Start a new session with this task",
    ]);
    press("Enter");
    await tick();
    expect(t.calls.find((x) => x.op === "session.follow_up")?.params).toMatchObject({
      session_id: "s1",
      blocks: [{ type: "text", text: "why is the build slow" }],
    });
    expect(palette()).toBeNull();
    // ⌘↵: a new session, its composer holding the task.
    mod("k");
    await tick();
    await type("write the release notes");
    await settle();
    press("Enter", platform() === "macos" ? { metaKey: true } : { ctrlKey: true });
    await tick();
    expect(palette()).toBeNull();
    const composer = screen.getByPlaceholderText(/^Describe the task/) as HTMLTextAreaElement;
    expect(composer.value).toBe("write the release notes");
    expect(document.activeElement).toBe(composer);
    c.dispose();
  });

  it("switches worktree in place; Esc goes back a step, then closes", async () => {
    const c = await mount(paletteHost());
    mod("k");
    await tick();
    await type("switch worktree");
    press("Enter");
    await tick();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "All" })).toBeNull();
    expect(options().map((o) => o.textContent?.slice(0, 7))).toEqual(["repo-w1", "repo-w2"]);
    fireEvent.keyDown(box(), { key: "Escape" });
    await tick();
    expect(palette()).toBeTruthy();
    expect(screen.getByRole("button", { name: "All" })).toBeTruthy();
    await type("switch worktree");
    press("Enter");
    await tick();
    press("ArrowDown");
    press("Enter");
    await tick();
    expect(palette()).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: /^old task/ })).toBeTruthy();
    c.dispose();
  });

  it("⌘/ opens the shortcut sheet in the palette's place, and toggles it shut", async () => {
    const c = await mount(paletteHost());
    const sheet = () => screen.queryByRole("dialog", { name: "Keyboard shortcuts" });
    mod("k");
    await tick();
    mod("/");
    await tick();
    expect(palette()).toBeNull();
    expect(sheet()).toBeTruthy();
    mod("/");
    await tick();
    expect(sheet()).toBeNull();
    // From the palette's footer too.
    mod("k");
    await tick();
    fireEvent.click(within(palette()!).getByRole("button", { name: /All shortcuts/ }));
    await tick();
    expect(sheet()).toBeTruthy();
    c.dispose();
  });

  it("gives focus back to where it was after ⌘/ swaps the palette for the sheet", async () => {
    const c = await mount(paletteHost());
    const before = screen.getAllByRole("button", { name: "New session" })[0]!;
    before.focus();
    mod("k");
    await tick();
    fireEvent.keyDown(box(), { key: "/", ...(platform() === "macos" ? { metaKey: true } : { ctrlKey: true }) });
    await tick();
    expect(palette()).toBeNull();
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(sheet.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    await tick();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    expect(document.activeElement).toBe(before);
    c.dispose();
  });

  it("names the chat ⌘J would open and opens that one", async () => {
    const t = paletteHost();
    t.handlers["session.list"] = (p) =>
      p.workspace_id === "w1"
        ? [session("s1", "Fix flaky test", "2026-02-01T00:00:00Z", { attention: "needs_you", live: true })]
        : [session("s9", "Approve the plan", "2026-01-01T00:00:00Z", { attention: "needs_you", live: true })];
    const c = await mount(t);
    const suggestion = () => within(screen.getByRole("group", { name: "Suggested in repo-w1" })).getAllByRole("option")[0]!;
    mod("k");
    await tick();
    expect(suggestion().textContent).toContain("Fix flaky test");
    expect(suggestion().querySelector("kbd")?.textContent).toBe(platform() === "macos" ? "⌘J" : "Ctrl+J");
    press("Enter");
    await tick();
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: /^Fix flaky test/ }).getAttribute("aria-current")).toBe("page");
    // From that chat, the next one that waits, in the other worktree.
    mod("k");
    await tick();
    expect(suggestion().textContent).toContain("Approve the plan");
    press("Enter");
    await tick();
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: /^Approve the plan/ }).getAttribute("aria-current")).toBe("page");
    c.dispose();
  });

  it("opens the Diff tab from the review suggestion, and keeps it open when picked again", async () => {
    const t = paletteHost();
    const file = (path: string) => ({ path, change: "modified", additions: 1, deletions: 0, binary: false, too_large: false, untracked: false });
    t.handlers["git.diff"] = () => ({ base_commit: "b", truncated: false, files: [file("a.ts"), file("b.ts")] });
    const c = await mount(t);
    const diffTab = () => within(screen.getByRole("navigation", { name: "Views" })).getByRole("button", { name: /^Diff/ });
    for (let i = 0; i < 2; i++) {
      mod("k");
      await settle();
      const review = within(screen.getByRole("group", { name: "Suggested in repo-w1" }))
        .getAllByRole("option")
        .find((o) => o.textContent?.includes("Review 2 changed files"))!;
      fireEvent.click(review);
      await tick();
      expect(palette()).toBeNull();
      expect(diffTab().getAttribute("aria-current")).toBe("page");
      expect(screen.getByTestId("workspace-panel").getAttribute("aria-hidden")).not.toBe("true");
    }
    c.dispose();
  });

  it("keeps the last file results while the next query settles", async () => {
    const c = await mount(paletteHost());
    mod("p");
    await tick();
    await type("readme");
    await settle();
    expect(options().map((o) => o.textContent)).toEqual(["README.md"]);
    // Typing on: until the Host answers again, the rows stay.
    await type("readm");
    expect(options().map((o) => o.textContent)).toEqual(["README.md"]);
    await settle();
    expect(options().map((o) => o.textContent)).toEqual(["README.md"]);
    c.dispose();
  });
});
