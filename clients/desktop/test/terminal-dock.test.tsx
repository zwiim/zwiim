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
import { TerminalActionsContext, webAddress } from "@/panels/terminal/actions";
import { OpenSettingsContext } from "@/settings/open";
import { FakeTransport, hostHello, tick } from "./fakes";

// jsdom cannot render xterm: a stand-in that keeps what it was written, as lines.
const xterms = vi.hoisted(
  () => [] as { options: Record<string, unknown>; lines: string[]; cleared: number; focused: number }[],
);
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown>;
    lines: string[] = [""];
    cleared = 0;
    focused = 0;
    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
      xterms.push(this);
    }
    get buffer() {
      const lines = this.lines;
      return {
        active: {
          length: lines.length,
          getLine: (i: number) => ({ isWrapped: false, translateToString: () => lines[i] ?? "" }),
        },
      };
    }
    loadAddon() {}
    open() {}
    focus() {
      this.focused++;
    }
    reset() {
      this.lines = [""];
    }
    clear() {
      this.cleared++;
      this.lines = [""];
    }
    write(data: string) {
      const parts = data.split(/\r?\n/);
      this.lines[this.lines.length - 1] += parts[0];
      this.lines.push(...parts.slice(1));
    }
    dispose() {}
    onData() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
  },
}));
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
  return { controller, rerender: (ui: React.ReactNode) => view.rerender(<HostProvider value={controller}>{ui}</HostProvider>) };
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
