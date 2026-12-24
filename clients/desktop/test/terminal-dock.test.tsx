import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_CAPABILITIES,
  HostClient,
  HostController,
  ZwiimClientError,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { TerminalPanel } from "@/panels/TerminalPanel";
import { TerminalActionsContext, webAddress, type TerminalActions } from "@/panels/terminal/actions";
import { EXCERPT_MAX_BYTES, EXCERPT_MAX_LINES, excerpt, plainText } from "@/panels/terminal/excerpt";
import { fileMentions } from "@/panels/terminal/links";
import { keptOutput, TAIL_LIMIT } from "@/panels/terminal/output-cache";
import { platform } from "@/lib/platform";
import { terminalCombo } from "@/lib/shortcuts";
import { OpenSettingsContext } from "@/settings/open";
import { FakeTransport, hostHello, tick } from "./fakes";
import { searches, webLinks, xterms } from "./xterm-fake";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  xterms.length = 0;
  window.localStorage.clear();
});

const root: WorkspaceInfo = {
  workspace_id: "root",
  name: "repo",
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
};
const worktree: WorkspaceInfo = {
  ...root,
  workspace_id: "w1",
  name: "repo-w1",
  kind: "worktree",
  parent_workspace_id: "root",
  branch: "zwiim/w1",
};

function host() {
  const t = new FakeTransport();
  t.handlers["terminal.snapshot"] = (p) => ({ terminal_id: p.terminal_id, alive: true, data: "", seq: 0 });
  t.handlers["terminal.kill"] = () => ({});
  return t;
}

async function mount(t: FakeTransport, ui: React.ReactNode) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  const view = render(<HostProvider value={controller}>{ui}</HostProvider>);
  await tick();
  act(() => controller.store.dispatch({ type: "workspaces", workspaces: [root, worktree] }));
  return {
    controller,
    rerender: (next: React.ReactNode) => view.rerender(<HostProvider value={controller}>{next}</HostProvider>),
  };
}

const opened = (t: FakeTransport, terminal_id: string, title: string, workspace_id = "w1") =>
  t.feedEvent("terminal.changed", { terminal: { terminal_id, title, workspace_id } });

/** The terminal's process ended, as the Host says on its terminal stream. */
const exited = (t: FakeTransport, terminal_id: string, payload: { exit_code?: number | null }) =>
  act(async () => t.frame({ type: "terminal", event: { terminal_id, seq: 0, type: "terminal.exit", payload } }));

const menu = () => within(screen.getByRole("menu", { name: "Terminal actions" }));
const openMenu = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Terminal actions" }));
  await tick();
};

describe("terminal dock", () => {
  it("streams every terminal, and keeps an ended one with how it ended until it is closed", async () => {
    const t = host();
    await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    await opened(t, "t2", "build");
    await opened(t, "t3", "watch");
    await opened(t, "t9", "fish", "w2");
    await tick();
    // Each of the worktree's terminals is subscribed, shown or not; another worktree's is not listed.
    expect(t.sent.filter((m) => m.op === "terminal.subscribe").map((m) => "terminal_id" in m && m.terminal_id)).toEqual([
      "t1",
      "t2",
      "t3",
    ]);
    expect(screen.queryByText("fish")).toBeNull();

    await exited(t, "t1", { exit_code: 0 });
    await exited(t, "t2", { exit_code: 2 });
    await exited(t, "t3", { exit_code: null });
    await t.feedEvent("terminal.removed", { terminal_id: "t2" });
    expect(screen.getAllByRole("tab").map((x) => x.getAttribute("aria-label"))).toEqual([
      "zsh, exit 0",
      "build, exit 2",
      "watch, ended",
    ]);
    expect(screen.getByRole("tab", { name: "build, exit 2" }).textContent).toBe("buildexit 2");

    fireEvent.click(screen.getByRole("button", { name: "Close build" }));
    await tick();
    expect(screen.queryByRole("tab", { name: /build/ })).toBeNull();
  });

  it("shows what an ended terminal printed while another was on screen", async () => {
    const t = host();
    await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    await opened(t, "t2", "build");
    await tick();
    await act(async () =>
      t.frame({ type: "terminal", event: { terminal_id: "t2", seq: 1, type: "terminal.output", payload: { data: "built ok\r\n" } } }),
    );
    await exited(t, "t2", { exit_code: 0 });
    // The Host forgets an ended terminal: its view draws what this window kept.
    t.handlers["terminal.snapshot"] = (p) => ({ terminal_id: p.terminal_id, alive: false, data: "", seq: 0 });
    fireEvent.click(screen.getByRole("tab", { name: "build, exit 0" }));
    await tick();
    expect(xterms.at(-1)!.lines.join("\n")).toContain("built ok");
  });

  it("stops streaming a worktree's terminals when it is left, and streams them again on return", async () => {
    const t = host();
    const view = await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    await opened(t, "t2", "build");
    await opened(t, "t9", "fish", "w2");
    await tick();
    const ops = (op: string) => t.sent.filter((m) => m.op === op).map((m) => "terminal_id" in m && m.terminal_id);
    expect(ops("terminal.subscribe")).toEqual(["t1", "t2"]);
    view.rerender(<TerminalPanel workspaceId="w2" />);
    await tick();
    expect(ops("terminal.unsubscribe").sort()).toEqual(["t1", "t2"]);
    expect(view.controller.store.getState().terminals.t1?.attached).toBe(false);
    view.rerender(<TerminalPanel workspaceId="w1" />);
    await tick();
    expect(ops("terminal.subscribe").filter((id) => id !== "t9")).toEqual(["t1", "t2", "t1", "t2"]);
  });

  it("frees a terminal's kept output once the store forgets it, and keeps only a tail off screen", async () => {
    const t = host();
    const { controller } = await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    await opened(t, "t2", "build");
    await tick();
    const big = "x".repeat(10_000) + "\r\n";
    for (let seq = 1; seq <= 10; seq++) {
      await act(async () =>
        t.frame({ type: "terminal", event: { terminal_id: "t2", seq, type: "terminal.output", payload: { data: big } } }),
      );
    }
    // t2 is not on screen: only its tail is kept.
    expect(keptOutput(controller, "t2").length).toBeLessThanOrEqual(TAIL_LIMIT);
    expect(keptOutput(controller, "t2").length).toBeGreaterThan(0);
    await exited(t, "t2", { exit_code: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Close build" }));
    await tick();
    expect(keptOutput(controller, "t2")).toBe("");
  });

  it("shows the ended terminal's code under it, and Run again for a script", async () => {
    const t = host();
    t.handlers["workspace.run_script"] = () => ({ terminal_id: "s2" });
    t.handlers["terminal.list"] = () => [];
    await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "s1", "Setup");
    await exited(t, "s1", { exit_code: 1 });
    expect(screen.getByTestId("terminal-exit").textContent).toContain("Exit 1");
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "workspace.run_script").map((c) => c.params)).toEqual([
      { workspace_id: "w1", script: "setup" },
    ]);
  });

  it("folds to a bar with each terminal's status; picking one unfolds it on that terminal", async () => {
    const t = host();
    const onFold = vi.fn();
    await mount(t, <TerminalPanel workspaceId="w1" bar onFold={onFold} />);
    await opened(t, "t1", "zsh");
    await opened(t, "t2", "build");
    await exited(t, "t2", { exit_code: 3 });
    const summary = screen.getByTestId("terminal-summary");
    expect(summary.textContent).toBe("Terminalzshbuildexit 3");
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(within(summary).getByRole("button", { name: "Show build, exit 3" }));
    expect(onFold).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Show terminal" }));
    expect(onFold).toHaveBeenLastCalledWith(false);
  });

  it("stops a terminal only after a yes, and gives focus back to its tab on Cancel", async () => {
    const t = host();
    await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    fireEvent.click(screen.getByRole("button", { name: "Stop zsh" }));
    const confirm = screen.getByTestId("confirm-kill");
    expect(confirm.textContent).toContain("Stop zsh?");
    expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "zsh" }));
    expect(t.calls.some((c) => c.op === "terminal.kill")).toBe(false);

    // The ⋯ menu's Stop asks the same.
    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: "Stop this terminal" }));
    fireEvent.click(within(screen.getByTestId("confirm-kill")).getByRole("button", { name: "Stop" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "terminal.kill").map((c) => c.params)).toEqual([{ terminal_id: "t1" }]);
  });

  it("runs and stops the run script, and runs setup again from the menu", async () => {
    const t = host();
    const live: { terminal_id: string; title: string; workspace_id: string }[] = [];
    t.handlers["terminal.list"] = () => live;
    let n = 0;
    t.handlers["workspace.run_script"] = (p: { script: "setup" | "run" }) => {
      const title = p.script === "run" ? "Run" : "Setup";
      live.splice(0, live.length, ...live.filter((x) => x.title !== title), { terminal_id: `r${++n}`, title, workspace_id: "w1" });
      return { terminal_id: `r${n}` };
    };
    const started = vi.fn();
    await mount(t, <TerminalPanel workspaceId="w1" onStarted={started} />);

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await tick();
    expect(screen.getByRole("tab", { name: "Run", selected: true })).toBeTruthy();
    expect(started).toHaveBeenCalledTimes(1);
    // Running: Stop kills it, without asking.
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await tick();
    expect(t.calls.filter((x) => x.op === "terminal.kill").map((x) => x.params)).toEqual([{ terminal_id: "r1" }]);
    expect(screen.queryByTestId("confirm-kill")).toBeNull();

    for (let i = 0; i < 2; i++) {
      await openMenu();
      fireEvent.click(menu().getByRole("menuitem", { name: "Run setup again" }));
      await tick();
    }
    // Again replaces the last: one Setup tab, the newest.
    expect(screen.getAllByRole("tab", { name: "Setup" })).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "Setup", selected: true })).toBeTruthy();
    expect(t.calls.filter((x) => x.op === "workspace.run_script").map((x) => x.params)).toEqual([
      { workspace_id: "w1", script: "run" },
      { workspace_id: "w1", script: "setup" },
      { workspace_id: "w1", script: "setup" },
    ]);
  });

  it("points to Settings when the repository has no run script", async () => {
    const t = host();
    t.handlers["workspace.run_script"] = () => {
      throw new ZwiimClientError("script_not_set", "No run script", 409, { script: "run" });
    };
    const settings = vi.fn();
    await mount(
      t,
      <OpenSettingsContext.Provider value={settings}>
        <TerminalPanel workspaceId="w1" />
      </OpenSettingsContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await tick();
    expect(screen.getByRole("status").textContent).toContain("no run script");
    fireEvent.click(screen.getByRole("button", { name: "Add one in Settings" }));
    expect(settings).toHaveBeenCalledWith({ tab: "repository", settingId: "script-run" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("offers scripts only in a worktree, of a Host that runs them", async () => {
    const t = host();
    await mount(t, <TerminalPanel workspaceId="root" />);
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    await openMenu();
    expect(menu().queryByRole("menuitem", { name: "Run setup again" })).toBeNull();
    cleanup();

    const old = host();
    old.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "workspace.run_script") });
    await mount(old, <TerminalPanel workspaceId="w1" />);
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });

  it("renames a terminal in place, by double-click or the menu; Esc keeps the name", async () => {
    const t = host();
    t.handlers["terminal.rename"] = (p: { title: string }) => ({ title: p.title.trim() });
    await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    fireEvent.doubleClick(screen.getByRole("tab", { name: "zsh" }));
    const field = screen.getByRole("textbox", { name: "Terminal name" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "server" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(t.calls.some((c) => c.op === "terminal.rename")).toBe(false);
    expect(screen.getByRole("tab", { name: "zsh" })).toBeTruthy();

    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: "Rename…" }));
    await tick();
    fireEvent.change(screen.getByRole("textbox", { name: "Terminal name" }), { target: { value: " server " } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal name" }), { key: "Enter" });
    await tick();
    expect(t.calls.filter((c) => c.op === "terminal.rename").map((c) => c.params)).toEqual([
      { terminal_id: "t1", title: "server" },
    ]);
    expect(screen.getByRole("tab", { name: "server" })).toBeTruthy();
  });

  it("does not offer Rename for a script's terminal, or on a Host without it", async () => {
    const t = host();
    await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "r1", "Run");
    await openMenu();
    expect(menu().queryByRole("menuitem", { name: "Rename…" })).toBeNull();
    cleanup();

    const old = host();
    old.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "terminal.rename") });
    await mount(old, <TerminalPanel workspaceId="w1" />);
    await opened(old, "t1", "zsh");
    await openMenu();
    expect(menu().queryByRole("menuitem", { name: "Rename…" })).toBeNull();
    fireEvent.doubleClick(screen.getByRole("tab", { name: "zsh" }));
    expect(screen.queryByRole("textbox", { name: "Terminal name" })).toBeNull();
  });

  it("clears, copies all output and moves to a center tab from the ⋯ menu", async () => {
    const t = host();
    t.handlers["terminal.snapshot"] = (p) => ({ terminal_id: p.terminal_id, alive: true, data: "$ ls\r\na.txt\r\n", seq: 1 });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const onPlace = vi.fn();
    await mount(t, <TerminalPanel workspaceId="w1" onPlace={onPlace} />);
    await opened(t, "t1", "zsh");
    await tick();

    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: "Copy all output" }));
    expect(writeText).toHaveBeenCalledWith("$ ls\na.txt");
    // Focus goes back to the ⋯ that opened the menu.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Terminal actions" }));

    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: /^Clear/ }));
    expect(xterms.at(-1)!.cleared).toBe(1);

    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: "Open as a tab" }));
    expect(onPlace).toHaveBeenCalledWith("tab");
  });

  it("lists the worktree's servers from Preview URLs…, each opening in the Zwiim browser", async () => {
    const t = host();
    t.handlers["workspace.previews"] = () => ({
      previews: [
        { name: "App", url: "http://localhost:40001" },
        { name: null, url: "http://127.0.0.1:5173/" },
      ],
    });
    const openUrl = vi.fn();
    const settings = vi.fn();
    await mount(
      t,
      <OpenSettingsContext.Provider value={settings}>
        <TerminalActionsContext.Provider value={{ openUrl }}>
          <TerminalPanel workspaceId="w1" />
        </TerminalActionsContext.Provider>
      </OpenSettingsContext.Provider>,
    );
    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: "Preview URLs…" }));
    await act(async () => new Promise((r) => setTimeout(r)));
    await tick();
    const list = within(screen.getByRole("menu", { name: "Previews" }));
    expect(list.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Apphttp://localhost:40001",
      "http://127.0.0.1:5173/",
      "Edit preview URLs…",
    ]);
    fireEvent.click(list.getByRole("menuitem", { name: "http://127.0.0.1:5173/" }));
    expect(openUrl).toHaveBeenCalledWith("http://127.0.0.1:5173/");

    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: "Preview URLs…" }));
    await act(async () => new Promise((r) => setTimeout(r)));
    fireEvent.click(within(screen.getByRole("menu", { name: "Previews" })).getByRole("menuitem", { name: /Edit preview URLs/ }));
    expect(settings).toHaveBeenCalledWith({ tab: "repository", settingId: "preview-urls" });
  });

  it("says when it is offline, and that the terminals keep running", async () => {
    const t = host();
    const { controller } = await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    act(() => controller.store.dispatch({ type: "connection", state: { ...controller.store.getState().connection, status: "reconnecting" } }));
    expect(screen.getByText("Offline · terminals keep running on the Host")).toBeTruthy();
    expect((screen.getByRole("button", { name: "New terminal" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers a new terminal and the run script when the worktree has none", async () => {
    const t = host();
    await mount(t, <TerminalPanel workspaceId="w1" place="tab" />);
    expect(screen.getByText("No terminals in this worktree yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run the run script" })).toBeTruthy();
  });
});

describe("terminal links", () => {
  it("opens only http and https addresses", () => {
    expect(webAddress("http://localhost:5173/")).toBe("http://localhost:5173/");
    expect(webAddress("https://example.com/a?b")).toBe("https://example.com/a?b");
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "vscode://x", "ssh://host", "localhost:5173", ""]) {
      expect(webAddress(bad), bad).toBeNull();
    }
  });
});

describe("inside a terminal", () => {
  const MOD = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };
  /** ⌘F / ⌘K on a Mac, Ctrl+Shift+F / K elsewhere (Ctrl+F and Ctrl+K are the shell's there). */
  const KEYS = platform() === "macos" ? { metaKey: true } : { ctrlKey: true, shiftKey: true };
  const click = (mod: boolean) => new MouseEvent("click", mod ? MOD : {});

  /** A worktree with a chat, so hand-offs have somewhere to go. */
  function chatHost() {
    const t = host();
    t.handlers["workspace.list"] = () => [root, worktree];
    t.handlers["session.list"] = (p: { workspace_id: string }) =>
      p.workspace_id === "w1"
        ? [
            {
              session_id: "s1",
              workspace_id: "w1",
              title: "Fix it",
              agent: "claude_code",
              status: "pending_review",
              live: false,
              created_at: "2026-11-30T00:00:00Z",
              updated_at: "2026-11-30T00:00:00Z",
            },
          ]
        : [];
    return t;
  }

  function withActions(ui: React.ReactNode) {
    const actions = {
      openUrl: vi.fn<TerminalActions["openUrl"]>(),
      openFile: vi.fn<NonNullable<TerminalActions["openFile"]>>(),
      addToChat: vi.fn<NonNullable<TerminalActions["addToChat"]>>(),
    };
    return { actions, ui: <TerminalActionsContext.Provider value={actions}>{ui}</TerminalActionsContext.Provider> };
  }

  it("opens an http(s) address in the Zwiim browser on ⌘-click, and nothing else", async () => {
    const t = host();
    const { actions, ui } = withActions(<TerminalPanel workspaceId="w1" />);
    await mount(t, ui);
    await opened(t, "t1", "zsh");
    const links = webLinks.at(-1)!;
    links.handler(click(false), "http://localhost:5173/");
    expect(actions.openUrl).not.toHaveBeenCalled();
    links.handler(click(true), "http://localhost:5173/");
    expect(actions.openUrl).toHaveBeenCalledWith("http://localhost:5173/");
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)"]) links.handler(click(true), bad);
    expect(actions.openUrl).toHaveBeenCalledTimes(1);
  });

  it("opens an OSC 8 hyperlink by the same rule: http(s) on ⌘-click only, never another scheme", async () => {
    const t = host();
    const { actions, ui } = withActions(<TerminalPanel workspaceId="w1" />);
    await mount(t, ui);
    await opened(t, "t1", "zsh");
    const handler = xterms.at(-1)!.options.linkHandler as { activate(e: MouseEvent, uri: string): void };
    handler.activate(click(false), "https://example.com/docs");
    expect(actions.openUrl).not.toHaveBeenCalled();
    handler.activate(click(true), "https://example.com/docs");
    expect(actions.openUrl).toHaveBeenCalledWith("https://example.com/docs");
    for (const bad of ["file:///etc/passwd", "vscode://file/x", "javascript:alert(1)"]) handler.activate(click(true), bad);
    expect(actions.openUrl).toHaveBeenCalledTimes(1);
  });

  it("puts a path:line link on the right cells after a wide character", async () => {
    const t = host();
    const { ui } = withActions(<TerminalPanel workspaceId="w1" />);
    await mount(t, ui);
    await opened(t, "t1", "zsh");
    const term = xterms.at(-1)!;
    term.lines = ["错误 src/a.rs:3"];
    // 错 and 误 take two cells each: src starts in cell 5 (column 6), :3 ends in cell 14 (column 15).
    expect(term.linksAt(1)[0].range).toEqual({ start: { x: 6, y: 1 }, end: { x: 15, y: 1 } });
  });

  it("leaves Ctrl+F and Ctrl+K to the shell off a Mac", () => {
    expect(terminalCombo("terminal-find", "macos")).toBe("Mod+F");
    expect(terminalCombo("terminal-find", "windows")).toBe("Ctrl+Shift+F");
    expect(terminalCombo("terminal-clear", "linux")).toBe("Ctrl+Shift+K");
  });

  it("links path:line inside the worktree to the file viewer, and nothing outside it", async () => {
    const t = host();
    const { actions, ui } = withActions(<TerminalPanel workspaceId="w1" />);
    await mount(t, ui);
    await opened(t, "t1", "zsh");
    const term = xterms.at(-1)!;
    term.lines = [
      "panicked at runtime/host/src/terminal/tests.rs:67:5:",
      "see ../other/a.rs:3 and /elsewhere/b.ts:9",
      "error in ./src/c.tsx:12",
    ];
    const first = term.linksAt(1);
    expect(first.map((l) => l.text)).toEqual(["runtime/host/src/terminal/tests.rs:67"]);
    expect(first[0].range).toEqual({ start: { x: 13, y: 1 }, end: { x: 51, y: 1 } });
    expect(term.linksAt(2)).toEqual([]);
    expect(term.linksAt(3).map((l) => l.text)).toEqual(["src/c.tsx:12"]);
    first[0].activate(click(false));
    expect(actions.openFile).not.toHaveBeenCalled();
    first[0].activate(click(true));
    expect(actions.openFile).toHaveBeenCalledWith("w1", "runtime/host/src/terminal/tests.rs");
  });

  it("finds with ⌘F in the terminal, steps through matches and closes with Esc", async () => {
    const t = host();
    await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    const term = xterms.at(-1)!;
    act(() => void term.keyHandler!(new KeyboardEvent("keydown", { key: "f", ...KEYS })));
    const field = screen.getByRole("textbox", { name: "Find in terminal" });
    expect(document.activeElement).toBe(field);
    const search = searches.at(-1)!;
    search.results = { resultIndex: 1, resultCount: 3 };
    fireEvent.change(field, { target: { value: "FAILED" } });
    expect(screen.getByRole("search").textContent).toContain("2 of 3");
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(search.asked.at(-1)).toEqual({ query: "FAILED", backwards: true });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("search")).toBeNull();
    expect(term.focused).toBeGreaterThan(0);

    // ⌘K clears; any other key is the shell's.
    expect(term.keyHandler!(new KeyboardEvent("keydown", { key: "k", ...KEYS }))).toBe(false);
    expect(term.cleared).toBe(1);
    expect(term.keyHandler!(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(true);

    // Find is in the ⋯ menu too.
    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: /^Find/ }));
    expect(screen.getByRole("search")).toBeTruthy();
  });

  it("offers Copy and Add to chat over a selection; the chat gets the selected lines", async () => {
    const t = chatHost();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { actions, ui } = withActions(<TerminalPanel workspaceId="w1" />);
    await mount(t, ui);
    await opened(t, "t1", "zsh");
    const term = xterms.at(-1)!;
    act(() => term.select("test terminal::exit ... FAILED"));
    fireEvent.mouseUp(screen.getByTestId("terminal"));
    await act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
    const bar = within(screen.getByRole("toolbar", { name: "Selected output" }));
    fireEvent.click(bar.getByRole("button", { name: "Add to chat" }));
    expect(actions.addToChat).toHaveBeenCalledWith("w1", {
      kind: "terminal",
      label: "Terminal · zsh",
      text: "From the terminal `zsh`:\n```\ntest terminal::exit ... FAILED\n```",
    });
    expect(screen.queryByRole("toolbar", { name: "Selected output" })).toBeNull();

    act(() => term.select("abc"));
    fireEvent.mouseUp(screen.getByTestId("terminal"));
    await act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("abc");
  });

  it("asks the agent to fix a failed terminal with its last lines only, and needs a chat", async () => {
    const t = chatHost();
    const { actions, ui } = withActions(<TerminalPanel workspaceId="w1" />);
    await mount(t, ui);
    await opened(t, "s1", "Setup");
    const term = xterms.at(-1)!;
    term.lines = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`);
    await exited(t, "s1", { exit_code: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Ask agent to fix" }));
    const [id, block] = actions.addToChat.mock.calls[0]!;
    expect(id).toBe("w1");
    expect(block.kind).toBe("terminal");
    expect(block.label).toBe("Setup · exit 1");
    const sent = block.text.split("\n");
    expect(sent).toContain("line 500");
    expect(sent).not.toContain("line 420");
    expect(sent.filter((l: string) => l.startsWith("line ")).length).toBeGreaterThan(EXCERPT_MAX_LINES - 3);
    expect(sent.filter((l: string) => l.startsWith("line ")).length).toBeLessThanOrEqual(EXCERPT_MAX_LINES);
    expect(block.text).toMatch(/^`Setup` failed with exit code 1/);
    cleanup();

    // No chat in the worktree yet: nothing to send it to.
    const lone = host();
    await mount(lone, withActions(<TerminalPanel workspaceId="w1" />).ui);
    await opened(lone, "s1", "Setup");
    await exited(lone, "s1", { exit_code: 1 });
    // Not disabled outright: it keeps focus, and its tooltip says why on focus.
    const ask = screen.getByRole("button", { name: "Ask agent to fix" });
    expect(ask.getAttribute("aria-disabled")).toBe("true");
    act(() => ask.focus());
    expect(document.activeElement).toBe(ask);
    // A disabled button gets no pointer events in WebKit; this one does, so hovering shows why.
    fireEvent.pointerEnter(ask.parentElement!);
    await act(async () => new Promise((r) => setTimeout(r, 600)));
    expect(screen.getByRole("tooltip").textContent).toBe("Start a chat in this worktree first");
    fireEvent.click(ask);
  });

  it("asks to fix from what the terminal printed, without its colours, even after Clear", async () => {
    const t = chatHost();
    const { actions, ui } = withActions(<TerminalPanel workspaceId="w1" />);
    await mount(t, ui);
    await opened(t, "s1", "Setup");
    await act(async () =>
      t.frame({
        type: "terminal",
        event: {
          terminal_id: "s1",
          seq: 1,
          type: "terminal.output",
          payload: { data: "\x1b[32madded 812 packages\x1b[0m\r\nfetching 10%\rfetching 100%\r\n\x1b[31merror:\x1b[0m network failure\r\n" },
        },
      }),
    );
    await exited(t, "s1", { exit_code: 1 });
    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: /^Clear/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ask agent to fix" }));
    const block = actions.addToChat.mock.calls[0]![1];
    expect(block.text).toBe(
      "`Setup` failed with exit code 1. Its output:\n```\nadded 812 packages\nfetching 100%\nerror: network failure\n```\nCan you fix it?",
    );
  });

  it("shows the Run terminal's dev server, from the Host, opening in the Zwiim browser", async () => {
    const t = host();
    t.handlers["workspace.previews"] = () => ({ previews: [{ name: null, url: "http://localhost:5173/" }] });
    const onFold = vi.fn();
    const { actions, ui } = withActions(<TerminalPanel workspaceId="w1" />);
    const view = await mount(t, ui);
    await opened(t, "r1", "Run");
    await tick();
    const strip = within(screen.getByTestId("dev-server"));
    expect(screen.getByTestId("dev-server").textContent).toContain("Dev serverlocalhost:5173");
    fireEvent.click(strip.getByRole("button", { name: "Open in browser" }));
    expect(actions.openUrl).toHaveBeenCalledWith("http://localhost:5173/");
    // Folded, the bar shows its port beside it.
    view.rerender(<TerminalActionsContext.Provider value={actions}><TerminalPanel workspaceId="w1" bar onFold={onFold} /></TerminalActionsContext.Provider>);
    await tick();
    expect(screen.getByTestId("terminal-summary").textContent).toBe("TerminalRun:5173");
  });

  it("keeps a light or dark terminal in the window's theme, or dark always, without a new view", async () => {
    const t = host();
    await mount(t, <TerminalPanel workspaceId="w1" />);
    await opened(t, "t1", "zsh");
    const term = xterms.at(-1)!;
    const theme = term.options.theme;
    expect(theme).toBeTruthy();
    document.documentElement.classList.add("dark");
    await act(async () => new Promise((r) => setTimeout(r)));
    expect(term.options.theme).not.toBe(theme);
    document.documentElement.classList.remove("dark");

    await openMenu();
    fireEvent.click(menu().getByRole("menuitem", { name: "Always dark, off" }));
    expect(screen.getByTestId("terminal").closest(".terminal-dark")).toBeTruthy();
    expect(xterms).toHaveLength(1);
    await openMenu();
    expect(menu().getByRole("menuitem", { name: "Always dark, on" })).toBeTruthy();

    fireEvent.click(menu().getByRole("menuitem", { name: "Larger text" }));
    expect(term.options.fontSize).toBe(13);
    // The menu stays open to step again.
    expect(screen.getByRole("menu", { name: "Terminal actions" })).toBeTruthy();
  });
});

describe("terminal excerpts", () => {
  it("keeps a newest line over 8 KB, cut to fit, rather than nothing", () => {
    const long = "a".repeat(5000) + "€".repeat(3000);
    const end = excerpt(`old\n${long}`, "end");
    expect(end.text.length).toBeGreaterThan(0);
    expect(new TextEncoder().encode(end.text).length).toBeLessThanOrEqual(EXCERPT_MAX_BYTES);
    expect(end.text.endsWith("€")).toBe(true);
    expect(end.cut).toBe(true);
    expect(excerpt(`${long}\nnext`, "start").text.startsWith("aaa")).toBe(true);
  });

  it("reads raw output as plain text", () => {
    expect(plainText("\x1b]8;;http://x\x07link\x1b]8;;\x07 \x1b[1;31mred\x1b[0m\r\n50%\r100%\r\n")).toBe("link red\n100%\n");
  });

  it("keeps the last 80 lines within 8 KB, or a selection's first", () => {
    const many = Array.from({ length: 200 }, (_, i) => `l${i}`).join("\n");
    const end = excerpt(many, "end");
    expect(end.cut).toBe(true);
    expect(end.text.split("\n")).toHaveLength(EXCERPT_MAX_LINES);
    expect(end.text.split("\n").at(-1)).toBe("l199");
    expect(excerpt(many, "start").text.split("\n")[0]).toBe("l0");
    const wide = Array.from({ length: 20 }, () => "x".repeat(1000)).join("\n");
    expect(new TextEncoder().encode(excerpt(wide).text).length).toBeLessThanOrEqual(EXCERPT_MAX_BYTES);
    expect(excerpt("short\n").cut).toBe(false);
  });

  it("finds path:line mentions only inside the worktree", () => {
    const ws = { display_path: "~/zwiim/worktrees/zwiim/w1", name: "w1" };
    expect(fileMentions("at /Users/me/zwiim/worktrees/zwiim/w1/src/a.rs:3:1", ws).map((m) => [m.path, m.line])).toEqual([
      ["src/a.rs", 3],
    ]);
    expect(fileMentions("/Users/me/elsewhere/a.rs:3 ../b.rs:4 c.rs 1.2:3", ws)).toEqual([]);
  });
});
