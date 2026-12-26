import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_CAPABILITIES,
  CLIENT_REVISION,
  HostClient,
  HostController,
  ZwiimClientError,
  type SidebarEntry,
  type WorkspaceInfo,
  type WorkspaceNode,
} from "@zwiim/sdk";
import { Workbench } from "@/App";
import { bootHost, type BootPhase } from "@/lib/boot";
import type { DesktopUpdateStatus, DiscoveredHost, NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { platform } from "@/lib/platform";
import { rememberSelection } from "@/lib/prefs";
import { hint } from "@/lib/shortcuts";
import { SessionPanel, agentLabel, defaultAgent, offeredAgents } from "@/panels/SessionPanel";
import { visibleWorkspaceOrder } from "@/panels/Sidebar";
import { ConnectionStatus } from "@/panels/ConnectionStatus";
import { BLIP_MS } from "@/panels/launch/ConnectionStrip";
import { DESKTOP_CHECK_MS, UpdateCard, useUpdates } from "@/panels/UpdateCard";
import pkg from "../package.json";
import { FakeTransport, hostHello, tick } from "./fakes";

// jsdom cannot render xterm; only the terminal list matters here.
vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

const NO_UPDATES = { desktop: null, host: null, unified: false, setDesktop: () => {}, hint: false, checks: 0, check: async () => false };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const host: DiscoveredHost = { host_id: "h1", url: "http://127.0.0.1:1", token: "t", pid: 7, running: true };

function bridge(overrides: Partial<NativeBridge> = {}): NativeBridge {
  return {
    discover: vi.fn(async () => host),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: false, account: null })),
    signIn: vi.fn(async () => ({ user_id: "u1", email: "me@example.com" })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    ...overrides,
  };
}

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

async function mount(t: FakeTransport, ui: React.ReactNode) {
  const client = new HostClient({ transport: t, random: () => 0.5 });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(<HostProvider value={controller}>{ui}</HostProvider>);
  await tick();
  return controller;
}

describe("compatibility", () => {
  it("introduces this app, and blocks a host that needs a newer one", async () => {
    const t = new FakeTransport();
    const hellos: unknown[] = [];
    t.handlers["host.hello"] = (p: unknown) => {
      hellos.push(p);
      return hostHello({ revision: CLIENT_REVISION + 1, min_client_revision: CLIENT_REVISION + 1 });
    };
    const c = (await bootHost(bridge(), () => {}, { makeTransport: () => t }))!;
    await tick();
    expect(hellos.at(-1)).toMatchObject({ client: { app: "desktop", version: pkg.version, revision: CLIENT_REVISION } });
    expect(c.client.state).toMatchObject({ status: "incompatible", compat: { update: "client" } });
    render(
      <HostProvider value={c}>
        <ConnectionStatus />
        <UpdateCard bridge={bridge()} updates={NO_UPDATES} remote={false} onSeeChanges={() => {}} />
      </HostProvider>,
    );
    // The sidebar's status stays quiet; the update card says what to update.
    expect(screen.queryByTestId("connection-status")).toBeNull();
    expect(screen.getByTestId("update-card").textContent).toContain("App update required");
    // Which side is older, said the right way round.
    expect(screen.getByTestId("update-detail").textContent).toBe(
      "This app is older than the host it connects to. Update this app to continue.",
    );
    await expect(c.client.request("workspace.list", {})).rejects.toMatchObject({ code: "update_required" });
    c.dispose();
  });

  it("names an older local host as the side to restart", async () => {
    const t = new FakeTransport();
    t.handlers["host.hello"] = () => hostHello({ revision: 0 });
    const c = (await bootHost(bridge(), () => {}, { makeTransport: () => t }))!;
    await tick();
    render(
      <HostProvider value={c}>
        <ConnectionStatus />
        <UpdateCard bridge={bridge()} updates={NO_UPDATES} remote={false} onSeeChanges={() => {}} />
      </HostProvider>,
    );
    expect(screen.queryByTestId("connection-status")).toBeNull();
    expect(screen.getByTestId("update-card").textContent).toContain("Restart to finish updating");
    expect(screen.getByTestId("update-card").textContent).toContain("still runs an older version");
    c.dispose();
  });
});

describe("desktop updates", () => {
  function Probe({ bridge }: { bridge: NativeBridge }) {
    const updates = useUpdates(bridge, false);
    return <span data-testid="desktop-update">{updates.desktop?.activity.state ?? "unknown"}</span>;
  }

  it("looks again every few hours while the app stays open", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      const status = (activity: DesktopUpdateStatus["activity"]): DesktopUpdateStatus => ({
        version: pkg.version,
        supported: true,
        unsupported_reason: null,
        channel: "beta",
        activity,
      });
      const check = vi
        .fn()
        .mockResolvedValueOnce(status({ state: "up_to_date" }))
        .mockResolvedValue(status({ state: "available", version: "9.0.0", notes: null }));
      const updates = { status: vi.fn(async () => status({ state: "available", version: "9.0.0", notes: null })), check, install: vi.fn(), restart: vi.fn(), setChannel: vi.fn() };
      const c = await mount(new FakeTransport(), <Probe bridge={bridge({ updates })} />);
      expect(check).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(10_000));
      await tick();
      expect(check).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("desktop-update").textContent).toBe("up_to_date");
      await act(async () => vi.advanceTimersByTime(DESKTOP_CHECK_MS));
      await tick();
      expect(check).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("desktop-update").textContent).toBe("available");
      // Started from About & updates: followed here as it downloads.
      updates.status.mockResolvedValue(status({ state: "downloading", version: "9.0.0", downloaded: 1, total: 2 }));
      await act(async () => vi.advanceTimersByTime(1000));
      await tick();
      expect(screen.getByTestId("desktop-update").textContent).toBe("downloading");
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("desktop update progress", () => {
  const downloading = (downloaded: number, total: number | null): DesktopUpdateStatus => ({
    version: pkg.version,
    supported: true,
    unsupported_reason: null,
    channel: "beta",
    activity: { state: "downloading", version: "9.0.0", downloaded, total },
  });
  const updates = { status: vi.fn(), check: vi.fn(), install: vi.fn(), restart: vi.fn(), setChannel: vi.fn() };

  async function card(status: DesktopUpdateStatus) {
    return mount(
      new FakeTransport(),
      <UpdateCard
        bridge={bridge({ updates })}
        updates={{ ...NO_UPDATES, desktop: status }}
        remote={false}
        onSeeChanges={() => {}}
      />,
    );
  }

  it("shows how much of this app's update has downloaded", async () => {
    const c = await card(downloading(2_000_000, 8_000_000));
    const bar = within(screen.getByTestId("update-progress")).getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByTestId("update-progress").textContent).toBe("Downloading… 2.0 MB of 8.0 MB (25%)");
    c.dispose();
  });

  it("says when the download is done and the update installs", async () => {
    const c = await card(downloading(8_000_000, 8_000_000));
    expect(screen.getByTestId("update-progress").textContent).toBe("Installing…");
    c.dispose();
  });

  it("pulses until the size is known", async () => {
    const c = await card(downloading(1_500_000, null));
    const bar = within(screen.getByTestId("update-progress")).getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(screen.getByTestId("update-progress").textContent).toBe("Downloading… 1.5 MB");
    c.dispose();
  });
});

describe("boot with a corrupt discovery file", () => {
  it("fails with the problem instead of waiting forever", async () => {
    const b = bridge({
      discover: vi.fn(async () => {
        throw new Error("Discovery file is corrupt");
      }),
    });
    const phases: BootPhase[] = [];
    const c = await bootHost(b, (p) => phases.push(p), { pollMs: 1, startTimeoutMs: 20 });
    expect(c).toBeNull();
    expect(b.startHost).toHaveBeenCalledTimes(1);
    expect(phases.at(-1)).toEqual({
      phase: "failed",
      message: "The host did not start in time. Discovery file is corrupt",
    });
  });

  it("connects once a started host rewrites the file", async () => {
    let n = 0;
    const b = bridge({
      discover: vi.fn(async () => {
        if (n++ === 0) throw new Error("Discovery file is corrupt");
        return host;
      }),
    });
    const phases: BootPhase["phase"][] = [];
    const c = await bootHost(b, (p) => phases.push(p.phase), { pollMs: 1, makeTransport: () => new FakeTransport() });
    expect(phases).toEqual(["discovering", "starting", "ready"]);
    c?.dispose();
  });
});

describe("agent picker", () => {
  it("offers only usable agents and labels the others", async () => {
    const t = new FakeTransport();
    const c = await mount(t, <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /^Claude Code/ }));
    const codex = within(within(screen.getByRole("dialog", { name: "Agent, model and mode" })).getByRole("group", { name: "Agents" })).getByRole("button", { name: "Codex, not installed" });
    fireEvent.click(codex);
    expect(within(screen.getByRole("listbox", { name: /models$/ })).queryAllByRole("option")).toEqual([]);
    c.dispose();
  });

  it("heads a new session with the worktree it runs in, and starters that fill the composer", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [{ ...ws("w1"), kind: "worktree", parent_workspace_id: "r1" }, ws("r1")];
    t.handlers["agent.list"] = () => [
      { agent: "claude_code", name: "Claude Code", available: true, reason: null, support: "supported", default: true, options: { model: null, effort: null } },
    ];
    const c = await mount(t, <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />);
    expect(screen.getByRole("heading", { name: "New session in main" })).toBeTruthy();
    expect(screen.getByTitle("Runs in this worktree").textContent).toBe("main");
    expect(screen.queryByText("Start a session")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fix failing tests" }));
    await tick();
    expect(box().value).toBe("Run the tests and fix what fails.");
    c.dispose();
  });

  it("says so when no agent can run, and checks again on request", async () => {
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => [
      { agent: "codex", name: "Codex", available: false, reason: "not_installed", options: null },
    ];
    const c = await mount(t, <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />);
    expect(screen.getByTestId("no-agents")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    const before = t.calls.filter((x) => x.op === "agent.list").length;
    fireEvent.click(screen.getByText(/check again/i));
    await tick();
    expect(t.calls.filter((x) => x.op === "agent.list").length).toBe(before + 1);
    c.dispose();
  });

  const claudeSettingUp = {
    agent: "claude_code",
    name: "Claude Code",
    available: false,
    reason: "installing",
    support: "supported",
    default: true,
    options: null,
  };
  const claudeReady = {
    ...claudeSettingUp,
    available: true,
    reason: null,
    options: { model: null, effort: null },
  };
  const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
  function typeAndSend(text: string) {
    fireEvent.change(box(), { target: { value: text } });
    fireEvent.keyDown(box(), { key: "Enter" });
  }
  const starts = (t: FakeTransport) => t.calls.filter((x) => x.op === "session.start");

  it("shows Claude Code setting up instead of no agent, and keeps the composer usable", async () => {
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => [claudeSettingUp];
    const c = await mount(t, <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />);
    expect(screen.getByText("Setting up Claude Code…")).toBeTruthy();
    expect(screen.queryByTestId("no-agents")).toBeNull();
    expect(box().disabled).toBe(false);
    c.dispose();
  });

  it("holds the first message and sends it once Claude Code is ready", async () => {
    const t = new FakeTransport();
    let ready = false;
    t.handlers["agent.list"] = () => [ready ? claudeReady : claudeSettingUp];
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const started = vi.fn();
    const c = await mount(t, <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={started} />);
    typeAndSend("Fix the flaky test");
    await tick();
    expect(screen.getByText("Sends when Claude Code is ready")).toBeTruthy();
    expect(starts(t)).toHaveLength(0);
    // Still in the box, and still editable, while it waits.
    expect(box().value).toBe("Fix the flaky test");
    fireEvent.change(box(), { target: { value: "Fix the flaky tests" } });
    ready = true;
    await t.feedEvent("agent.list_changed", {});
    await tick();
    expect(starts(t).map((x) => [x.params.agent, x.params.blocks])).toEqual([
      ["claude_code", [{ type: "text", text: "Fix the flaky tests" }]],
    ]);
    // The landing fades first (140ms), then the thread shows.
    await waitFor(() => expect(started).toHaveBeenCalledWith("s1"));
    expect(screen.queryByText("Sends when Claude Code is ready")).toBeNull();
    await t.feedEvent("agent.list_changed", {});
    await tick();
    expect(starts(t)).toHaveLength(1);
    c.dispose();
  });

  it("sends a held message at once when the person picks an agent that is already usable", async () => {
    const t = new FakeTransport();
    const codex = {
      agent: "codex",
      name: "Codex",
      available: true,
      reason: null,
      support: "supported",
      options: {
        model: { current: "gpt-5.5", values: [{ value: "gpt-5.5", label: "GPT-5.5", description: null }] },
        effort: null,
      },
    };
    t.handlers["agent.list"] = () => [claudeSettingUp, codex];
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const c = await mount(t, <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />);
    expect(screen.getByText("Setting up Claude Code…")).toBeTruthy();
    typeAndSend("Fix the flaky test");
    await tick();
    expect(screen.getByText("Sends when Claude Code is ready")).toBeTruthy();
    expect(starts(t)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /^Claude Code/ }));
    fireEvent.click(within(within(screen.getByRole("dialog", { name: "Agent, model and mode" })).getByRole("group", { name: "Agents" })).getByRole("button", { name: /^Codex/ }));
    fireEvent.click(within(screen.getByRole("listbox", { name: /models$/ })).getByRole("option", { name: /^GPT-5\.5/ }));
    await tick();
    expect(starts(t).map((x) => x.params.agent)).toEqual(["codex"]);
    c.dispose();
  });

  it("keeps a held message in the box when setup fails", async () => {
    const t = new FakeTransport();
    let failed = false;
    t.handlers["agent.list"] = () => [failed ? { ...claudeSettingUp, reason: "setup_failed" } : claudeSettingUp];
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const c = await mount(t, <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />);
    typeAndSend("Fix the flaky test");
    await tick();
    failed = true;
    await t.feedEvent("agent.list_changed", {});
    await tick();
    expect(screen.getByTestId("no-agents")).toBeTruthy();
    expect(screen.queryByText("Sends when Claude Code is ready")).toBeNull();
    expect(starts(t)).toHaveLength(0);
    expect(box().value).toBe("Fix the flaky test");
    c.dispose();
  });

  it("does not send a held message to an agent the person never picked when setup fails", async () => {
    const t = new FakeTransport();
    let failed = false;
    const codex = {
      agent: "codex",
      name: "Codex CLI",
      available: true,
      reason: null,
      support: "supported",
      options: { model: null, effort: null },
    };
    t.handlers["agent.list"] = () => [failed ? { ...claudeSettingUp, reason: "setup_failed" } : claudeSettingUp, codex];
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const c = await mount(t, <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />);
    typeAndSend("Fix the flaky test");
    await tick();
    expect(screen.getByText("Sends when Claude Code is ready")).toBeTruthy();
    failed = true;
    await t.feedEvent("agent.list_changed", {});
    await tick();
    expect(screen.queryByText("Sends when Claude Code is ready")).toBeNull();
    expect(starts(t)).toHaveLength(0);
    expect(box().value).toBe("Fix the flaky test");
    c.dispose();
  });
});

describe("workbench", () => {
  /** Root workspaces a click selects: a Host from before publishing (a root's click opens a worktree since, in publish.test). */
  function workbenchHost() {
    const t = new FakeTransport();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.publish") });
    t.handlers["workspace.list"] = () => [ws("w1"), ws("w2")];
    t.handlers["session.list"] = (p) =>
      p.workspace_id === "w2"
        ? [
            {
              session_id: "s9",
              workspace_id: null,
              title: "old task",
              agent: "claude_code",
              status: "pending_review",
              live: false,
              created_at: "",
              updated_at: "",
            },
          ]
        : [];
    t.handlers["workspace.tree"] = () => [{ name: "a.txt", path: "a.txt", kind: "file" }];
    t.handlers["files.read"] = (p) => ({
      path: p.path,
      content: "hello from a",
      etag: "e",
      truncated: false,
      binary: false,
      size: 12,
    });
    return t;
  }

  it("shows the session, workspace views and terminal side by side", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const panel = screen.getByTestId("workspace-panel");
    expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
    expect(panel.querySelector('[aria-label="Terminals"]')).toBeTruthy();
    expect(screen.getByTestId("file-tree")).toBeTruthy();
    c.dispose();
  });

  /** A terminal in w1, as another client opens one (xterm is stood in for above). */
  async function openTerminal(t: FakeTransport, workspace_id = "w1") {
    t.handlers["terminal.snapshot"] = (p) => ({ terminal_id: p.terminal_id, alive: true, data: "", seq: 0 });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    return async () => {
      await t.feedEvent("terminal.changed", { terminal: { terminal_id: "t1", title: "zsh", workspace_id } });
      await tick();
    };
  }

  it("keeps the terminal dock a bar until a terminal exists, then expands it", async () => {
    const t = workbenchHost();
    const open = await openTerminal(t);
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const dock = screen.getByRole("region", { name: "Terminal" });
    expect(dock.style.height).toBe("2.25rem");
    expect(screen.queryByRole("separator", { name: "Resize terminal" })).toBeNull();
    // Nothing to fold: no chevron, and the bar offers the way forward.
    expect(screen.queryByRole("button", { name: "Hide terminal" })).toBeNull();
    expect(within(dock).getByRole("button", { name: "New terminal" })).toBeTruthy();
    await open();
    expect(dock.style.height).toBe("40%");
    expect(screen.getByRole("separator", { name: "Resize terminal" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide terminal" })).toBeTruthy();
    c.dispose();
  });

  it("opens the terminals as a center tab and brings them back, keeping one view of each", async () => {
    const t = workbenchHost();
    const open = await openTerminal(t);
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await open();
    const dock = screen.getByRole("region", { name: "Terminal" });
    expect(within(dock).getAllByTestId("terminal")).toHaveLength(1);
    fireEvent.click(within(dock).getByRole("button", { name: "Terminal actions" }));
    await tick();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open as a tab" }));
    await tick();
    const tabs = screen.getByRole("navigation", { name: "Open tabs" });
    expect(within(tabs).getByRole("button", { name: "Terminal" }).getAttribute("aria-current")).toBe("page");
    // The dock gives its place up: one xterm for the terminal, in the center.
    expect(within(dock).queryByTestId("terminal")).toBeNull();
    expect(dock.style.height).toBe("2.25rem");
    expect(screen.getAllByTestId("terminal")).toHaveLength(1);
    // ⌘W brings it back, as the tab's ×, or the dock's own button, would.
    fireEvent.keyDown(window, { key: "w", ...(platform() === "macos" ? { metaKey: true } : { ctrlKey: true }) });
    await tick();
    expect(within(tabs).queryByRole("button", { name: "Terminal" })).toBeNull();
    expect(within(dock).getAllByTestId("terminal")).toHaveLength(1);
    c.dispose();
  });

  it("sends ⌃` to New terminal while there is none, leaving the layout alone", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    const before = window.localStorage.getItem("zwiim.desktop.panel");
    fireEvent.keyDown(window, { key: "`", ctrlKey: true, code: "Backquote" });
    expect(document.activeElement).toBe(
      within(screen.getByRole("region", { name: "Terminal" })).getByRole("button", { name: "New terminal" }),
    );
    expect(window.localStorage.getItem("zwiim.desktop.panel")).toBe(before);
    c.dispose();
  });

  it("shows a session's state on its tab and in one live region, with no header row", async () => {
    const t = workbenchHost();
    const running = {
      session_id: "s1",
      workspace_id: null,
      title: "Fix login",
      agent: "claude_code",
      status: "in_progress",
      live: true,
      created_at: "",
      updated_at: "",
    };
    const list = t.handlers["session.list"]!;
    t.handlers["session.list"] = (p) => (p.workspace_id === "w1" ? [running] : list(p));
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const tab = screen.getByRole("button", { name: "Fix login, working" });
    expect(tab.querySelector(".bg-brand")).toBeTruthy();
    expect(screen.queryByTestId("session-status")).toBeNull();
    expect(document.querySelector("header")).toBeNull();
    // Opening it: the live region starts quiet, and the tab says all there is to say.
    fireEvent.click(tab);
    await tick();
    expect(screen.getByTestId("session-announcement").getAttribute("aria-live")).toBe("polite");
    c.dispose();
  });

  it("shows a working plan's ring and tasks left on the session's tab", async () => {
    const t = workbenchHost();
    const running = {
      session_id: "s1",
      workspace_id: null,
      title: "Fix login",
      agent: "claude_code",
      status: "in_progress",
      live: true,
      created_at: "",
      updated_at: "",
    };
    const list = t.handlers["session.list"]!;
    t.handlers["session.list"] = (p) => (p.workspace_id === "w1" ? [running] : list(p));
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(screen.getByRole("button", { name: "Fix login, working" }));
    await tick();
    const sub = t.sent.find((m) => m.op === "session.subscribe" && m.session_id === "s1") as { subscription_id: string };
    const steps = ["Read", "Fix", "Test", "Ship"].map((title, i) => ({
      title,
      status: i < 1 ? "completed" : i === 1 ? "in_progress" : "pending",
    }));
    await act(async () =>
      t.frame({
        type: "snapshot",
        subscription_id: sub.subscription_id,
        session_id: "s1",
        epoch: "e",
        event_seq: 1,
        snapshot: { status: "prompting", live_message: null, tool_calls: [], pending_request: null, pending_user_message: null, last_error: null, usage: null, options: null, commands: [], progress: { steps, completed: 1, total: 4 } },
      } as never),
    );
    const tab = screen.getByRole("button", { name: "Fix login, working, 3 of 4 tasks left" });
    expect(within(tab).getByTestId("tab-tasks").textContent).toBe("3/4");
    expect(within(tab).getByTestId("progress-ring")).toBeTruthy();
    // The same count as the Tasks button.
    expect(screen.getByRole("button", { name: "Tasks, 3 of 4 left" }).textContent).toBe("3/4");
    c.dispose();
  });

  it("lines the bars up: 44 for the sidebar and tab bars, 36 for each panel's toolbar", async () => {
    const t = workbenchHost();
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = () => ({ entries: [] });
    t.handlers["git.diff"] = () => ({ base_commit: "b", truncated: false, files: [] });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const header = screen.getByTestId("sidebar-header");
    expect(header.className).toContain("h-11");
    // No hairline under it (mockup v24 `.sbar`): the sidebar reads as one column.
    expect(header.className).not.toContain("border-b");
    expect(screen.getByRole("navigation", { name: "Open tabs" }).className).toContain("h-11");
    expect(screen.getByRole("navigation", { name: "Views" }).className).toContain("h-11");
    const panel = screen.getByTestId("workspace-panel");
    expect(within(panel).getByRole("toolbar", { name: "Files" }).className).toContain("h-9");
    fireEvent.click(within(panel).getByRole("button", { name: /^Diff/ }));
    await tick();
    expect(within(panel).getByRole("toolbar", { name: "Changes" }).className).toContain("h-9");
    fireEvent.click(within(panel).getByRole("button", { name: /^Git/ }));
    await tick();
    expect(within(panel).getByRole("toolbar", { name: "Git" }).className).toContain("h-9");
    // The terminal's bar is its tab strip, and the browser's its tabs and address bar.
    expect(within(panel).getByRole("toolbar", { name: "Terminals" }).className).toContain("h-9");
    c.dispose();
  });

  it("keeps panels mounted across tabs", async () => {
    const t = workbenchHost();
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = () => ({ entries: [] });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(screen.getByText("a.txt"));
    await tick();
    expect(screen.getByText("hello from a")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Git" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    await tick();
    expect(screen.getByText("hello from a")).toBeTruthy();
    expect(t.calls.filter((x) => x.op === "workspace.tree").length).toBe(1);
    c.dispose();
  });

  it("puts the Merge card above the panel tabs, and its pill in the tab bar while the panel is closed", async () => {
    const t = workbenchHost();
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = () => ({ entries: [] });
    const snapshot = t.snapshot.bind(t);
    t.snapshot = () => ({
      ...snapshot(),
      prs: {
        w1: {
          pr: {
            number: 101,
            url: "https://github.com/o/r/pull/101",
            title: "Connector recovery tests",
            state: "open",
            base: "main",
            head: "w1",
            head_sha: "abc",
            merged_at: null,
            checks: { passed: 1, failed: 0, pending: 0, skipped: 0, items: [] },
            merge: { allowed: true, status: "clean", reason: null, method: "squash", methods: ["squash"] },
          },
          error: null,
        },
      },
    });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const panel = screen.getByTestId("workspace-panel");
    const card = within(panel).getByTestId("pr-banner");
    // Above the tabs.
    expect(card.compareDocumentPosition(within(panel).getByRole("navigation", { name: "Views" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "Open tabs" });
    expect(within(tabs).queryByRole("button", { name: /^Pull request #101/ })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Hide panel" }));
    await tick();
    const pill = within(tabs).getByRole("button", { name: "Pull request #101, Ready: open the panel" });
    expect(pill.textContent).toBe("#101 · Ready");
    fireEvent.click(pill);
    await tick();
    expect(within(tabs).queryByRole("button", { name: /^Pull request #101/ })).toBeNull();
    expect(within(screen.getByTestId("workspace-panel")).getByRole("button", { name: "Hide panel" })).toBeTruthy();
    c.dispose();
  });

  it("opens a commit's file from the Git tab in the Diff tab's review", async () => {
    const t = workbenchHost();
    const sha = "c".repeat(40);
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = () => ({
      entries: [{ hash: "ccccccc", full_hash: sha, author: "A", date: "2026-09-24T00:00:00Z", message: "Fix", files: [], pushed: true, parents: [], refs: [] }],
      has_upstream: true,
    });
    t.handlers["git.diff"] = (p) => ({
      base_commit: null,
      truncated: false,
      ...(p.scope === "commit" ? { commit: { sha: p.commit, subject: "Fix" } } : {}),
      files: [{ path: "src/a.txt", change: "modified", additions: 1, deletions: 0, binary: false, too_large: false, untracked: false }],
      ...(p.file ? { patch: "@@ -1 +1 @@\n-old\n+new" } : {}),
    });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const panel = screen.getByTestId("workspace-panel");
    fireEvent.click(within(panel).getByRole("button", { name: /^Git/ }));
    await tick();
    fireEvent.click(within(panel).getByRole("option", { name: /^Fix/ }));
    await tick();
    const sheet = within(panel).getByRole("dialog", { name: "Commit details" });
    fireEvent.click(within(sheet).getByRole("button", { name: /a\.txt/ }));
    await tick();
    expect(within(panel).getByRole("button", { name: /^Diff/, current: "page" })).toBeTruthy();
    expect(t.calls.filter((x) => x.op === "git.diff").map((x) => x.params)).toContainEqual(
      expect.objectContaining({ scope: "commit", commit: sha }),
    );
    const review = within(panel).getByTestId("diff-review");
    expect(within(review).getAllByTestId("review-row").find((x) => x.getAttribute("aria-current"))?.dataset.path).toBe("src/a.txt");
    c.dispose();
  });

  it("reviews a changed file in the panel, beside the conversation, never over it", async () => {
    const t = workbenchHost();
    t.handlers["git.diff"] = (p) => ({
      base_commit: null,
      truncated: false,
      files: [
        {
          path: "src/a.txt",
          change: "modified",
          additions: 1,
          deletions: 0,
          binary: false,
          too_large: false,
          untracked: false,
        },
      ],
      ...(p.file ? { patch: "@@ -1 +1 @@\n-old\n+new" } : {}),
    });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    // The Diff tab counts the changed files before it is opened.
    await tick();
    expect(screen.getByTestId("diff-count").textContent).toBe("1");
    expect(screen.getByRole("button", { name: "Diff" }).title).toBe("1 changed file");
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Review all" }));
    await tick();
    const review = screen.getByTestId("diff-review");
    expect(review.parentElement!.className).not.toContain("invisible");
    expect(within(review).getByTestId("review-row").dataset.path).toBe("src/a.txt");
    // No tab opens in the middle: the conversation stays, and the panel widens beside it.
    expect(screen.getByRole("navigation", { name: "Open tabs" }).textContent).not.toContain("a.txt");
    expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
    expect(screen.getByTestId("workspace-panel").style.width).toBe("100%");
    // Back to the list: the panel narrows again.
    fireEvent.click(within(review).getByRole("button", { name: "Back to the list" }));
    await tick();
    expect(review.parentElement!.className).toContain("invisible");
    expect(screen.getByTestId("workspace-panel").style.width).not.toBe("100%");
    // A row opens that file's changes under it, in the panel: still no tab in the middle.
    fireEvent.click(screen.getByRole("button", { name: "Review all" }));
    await tick();
    fireEvent.click(within(review).getByRole("button", { name: "src/a.txt, modified" }));
    await tick();
    expect(within(review).getByTestId("row-changes").textContent).toContain("new");
    expect(screen.getByRole("navigation", { name: "Open tabs" }).textContent).not.toContain("a.txt");
    // Left for another tab, the panel narrows, and has no room for the review: back on Diff, the list shows.
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    await tick();
    expect(review.parentElement!.className).toContain("invisible");
    expect(screen.getByTestId("workspace-panel").style.width).not.toBe("100%");
    // The list's row opens the file itself, as a tab in the middle.
    fireEvent.click(screen.getByRole("button", { name: "src/a.txt, modified. Open" }));
    await tick();
    expect(screen.getByRole("navigation", { name: "Open tabs" }).textContent).toContain("a.txt");
    c.dispose();
  });

  it("reviews a file the agent edited, from its row in the conversation, in the panel at that file", async () => {
    const t = workbenchHost();
    t.handlers["session.history"] = (p) => ({
      session_id: p.session_id,
      turns: [
        {
          turn_id: "t1",
          role: "assistant",
          blocks: [
            {
              type: "tool_call",
              tool_call_id: "c1",
              title: "Edit",
              input_preview: JSON.stringify({ file_path: "a.txt", old_string: "old", new_string: "new" }),
              status: null,
            },
          ],
          timestamp: "2026-10-06T06:33:00Z",
          completed_at: "2026-10-06T06:41:31Z",
          duration_ms: null,
          model: null,
          usage: null,
        },
      ],
    });
    const changed = (path: string) => ({ path, change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false });
    t.handlers["git.diff"] = (p) => ({
      base_commit: null,
      truncated: false,
      files: p.file ? [changed(p.file)] : [changed("a.txt"), changed("b.txt")],
      ...(p.file ? { patch: "@@ -1 +1 @@\n-old\n+new" } : {}),
    });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: /1 tool call/ }));
    const row = screen.getByTestId("tool-call");
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    fireEvent.click(within(row).getByRole("button", { name: "Open in Diff" }));
    await tick();
    const review = screen.getByTestId("diff-review");
    expect(review.parentElement!.className).not.toContain("invisible");
    expect(within(review).getAllByTestId("review-row").find((x) => x.getAttribute("aria-current"))?.dataset.path).toBe("a.txt");
    expect(screen.getByRole("navigation", { name: "Open tabs" }).textContent).not.toContain("a.txt");

    // Another worktree and back: the review asked for there is not shown again.
    fireEvent.click(screen.getByText("repo-w1"));
    await tick();
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    const back = screen.queryByTestId("diff-review");
    expect(back === null || back.parentElement!.className.includes("invisible")).toBe(true);
    c.dispose();
  });

  it("opens a file linked in the conversation as a tab beside it", async () => {
    const t = workbenchHost();
    t.handlers["session.history"] = (p) => ({
      session_id: p.session_id,
      turns: [
        {
          turn_id: "t1",
          role: "assistant",
          blocks: [{ type: "text", text: "Wrote [a.txt](a.txt)." }],
          timestamp: "",
          completed_at: null,
          duration_ms: null,
          model: null,
          usage: null,
        },
      ],
    });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    fireEvent.click(screen.getByRole("link", { name: "a.txt" }));
    await tick();
    expect(screen.getByRole("navigation", { name: "Open tabs" }).textContent).toContain("a.txt");
    expect(screen.getByText("hello from a")).toBeTruthy();
    expect(t.calls.find((x) => x.op === "files.read")?.params).toEqual({ workspace_id: "w2", path: "a.txt" });
    c.dispose();
  });

  it("keeps a file tab's unsaved edits across workspaces, and asks before closing it", async () => {
    const t = workbenchHost();
    t.handlers["session.history"] = (p) => ({
      session_id: p.session_id,
      turns: [
        {
          turn_id: "t1",
          role: "assistant",
          blocks: [{ type: "text", text: "Wrote [a.txt](a.txt)." }],
          timestamp: "",
          completed_at: null,
          duration_ms: null,
          model: null,
          usage: null,
        },
      ],
    });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    fireEvent.click(screen.getByRole("link", { name: "a.txt" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const area = () => screen.getByRole("textbox", { name: "File text" }) as HTMLTextAreaElement;
    fireEvent.change(area(), { target: { value: "edited" } });

    // Another workspace and back: the typing is still there.
    fireEvent.click(screen.getByText("repo-w1"));
    await tick();
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Open tabs" })).getByText("a.txt"));
    expect(area().value).toBe("edited");

    // Closing it asks first; Cancel keeps the tab and its edits.
    fireEvent.click(screen.getByLabelText("Close a.txt"));
    const ask = screen.getByRole("dialog", { name: "Discard unsaved edits?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Discard unsaved edits?" })).toBeNull();
    expect(area().value).toBe("edited");
    fireEvent.click(screen.getByLabelText("Close a.txt"));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Discard unsaved edits?" })).getByRole("button", { name: "Discard" }));
    expect(screen.getByRole("navigation", { name: "Open tabs" }).textContent).not.toContain("a.txt");
    expect(t.calls.some((x) => x.op === "files.write")).toBe(false);
    c.dispose();
  });

  it("lays the sidebar out as the design: live dot, no New session button, and Settings with the account at its foot", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const sidebar = within(screen.getByTestId("sidebar"));
    // Healthy is the header's dot, not a line of its own.
    expect(within(screen.getByTestId("sidebar-header")).getByRole("img", { name: "Connected" })).toBeTruthy();
    expect(screen.queryByTestId("connection-status")).toBeNull();
    // A session starts in a worktree: its row's +, and the tab bar's, as ⌘N does. The sidebar has no button of its own.
    expect(sidebar.queryByRole("button", { name: "New session" })).toBeNull();
    fireEvent.click(sidebar.getByText("repo-w1"));
    await tick();
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).queryByText("old task")).toBeNull();
    fireEvent.click(sidebar.getByRole("button", { name: "New session in repo-w2" }));
    await tick();
    expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
    // It opened in that worktree, not the one that was shown.
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByText("old task")).toBeTruthy();
    // The foot: Settings over the account, which names the host it shows.
    expect(sidebar.getByTestId("control-center").textContent).toContain("Local · this Mac");
    fireEvent.click(sidebar.getByRole("button", { name: /^Settings/ }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    c.dispose();
  });

  it("shows a workspace's sessions as tabs, and + starts another there", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const tabs = () => screen.getByRole("navigation", { name: "Open tabs" });
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    // A workspace opens at its newest session.
    expect(within(tabs()).getByRole("button", { name: "old task" }).getAttribute("aria-current")).toBe("page");
    expect(t.sent).toContainEqual(expect.objectContaining({ op: "session.subscribe", session_id: "s9" }));
    fireEvent.click(within(tabs()).getByRole("button", { name: "New session" }));
    expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
    expect(tabs().textContent).toContain("old task");
    fireEvent.click(within(tabs()).getByRole("button", { name: "old task" }));
    expect(screen.queryByPlaceholderText(/^Describe the task/)).toBeNull();
    // Another workspace has its own tabs; coming back returns to the session shown.
    fireEvent.click(screen.getByText("repo-w1"));
    expect(tabs().textContent).not.toContain("old task");
    fireEvent.click(screen.getByText("repo-w2"));
    expect(within(tabs()).getByRole("button", { name: "old task" }).getAttribute("aria-current")).toBe("page");
    c.dispose();
  });

  it("opens the picker's new chat with the other agent, and a workspace switch drops it", async () => {
    const t = workbenchHost();
    const options = (model: string, values: string[]) => ({
      model: { current: model, values: values.map((v) => ({ value: v, label: v, description: null })) },
      effort: null,
      modes: { current: "default", values: [{ value: "default", label: "Manual", description: null, kind: "standard" }] },
    });
    t.handlers["agent.list"] = () => [
      { agent: "claude_code", name: "Claude Code", available: true, reason: null, support: "supported", options: options("opus", ["opus"]) },
      { agent: "codex", name: "Codex", available: true, reason: null, support: "supported", options: options("gpt-5.5", ["gpt-5.5", "gpt-5.5-mini"]) },
    ];
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    const sub = t.sent.find((m) => m.op === "session.subscribe" && m.session_id === "s9") as { subscription_id: string };
    await act(async () =>
      t.frame({
        type: "snapshot",
        subscription_id: sub.subscription_id,
        session_id: "s9",
        epoch: "e",
        event_seq: 1,
        snapshot: { status: "connected", live_message: null, tool_calls: [], pending_request: null, pending_user_message: null, last_error: null, usage: null, options: options("opus", ["opus"]), commands: [] },
      } as never),
    );
    const chip = () => screen.getByRole("button", { name: / mode, / });
    fireEvent.click(chip());
    const dialog = screen.getByRole("dialog", { name: "Agent, model and mode" });
    fireEvent.click(within(within(dialog).getByRole("group", { name: "Agents" })).getByRole("button", { name: "Codex" }));
    fireEvent.click(within(within(dialog).getByRole("listbox", { name: /models$/ })).getByRole("option", { name: /^gpt-5\.5-mini/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Start" }));
    await tick();
    // A new session in the same worktree, with Codex; the old one stays a tab.
    expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
    expect(chip().getAttribute("aria-label")).toContain("Codex, gpt-5.5-mini");
    expect(screen.getByRole("navigation", { name: "Open tabs" }).textContent).toContain("old task");
    // Away and back: the new session no longer carries the picker's choice.
    fireEvent.click(screen.getByText("repo-w1"));
    await tick();
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    expect(chip().getAttribute("aria-label")).toContain("Claude Code");
    c.dispose();
  });

  it("keeps a root's sessions writable on a Host from before publishing", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    expect(screen.getByPlaceholderText("Send a message")).toBeTruthy();
    expect(screen.queryByTestId("root-banner")).toBeNull();
    expect(screen.queryByText("This session ran in the repository folder.")).toBeNull();
    expect(screen.getByTestId("sidebar").textContent).not.toContain("earlier session");
    expect(screen.getByTestId("workspace-panel")).toBeTruthy();
    c.dispose();
  });

  it("deletes a session from its tab, then shows the tab beside it", async () => {
    const t = workbenchHost();
    const session = (session_id: string, title: string) => ({
      session_id,
      workspace_id: null,
      title,
      agent: "claude_code",
      status: "pending_review",
      live: false,
      created_at: "",
      updated_at: "",
    });
    t.handlers["session.list"] = (p) =>
      p.workspace_id === "w2" ? [session("s10", "new task"), session("s9", "old task")] : [];
    let busy = true;
    t.handlers["session.delete"] = () => {
      if (busy) throw new ZwiimClientError("turn_in_progress", "working", 409);
      return {};
    };
    const c = await mount(t, <Workbench bridge={bridge()} />);
    const tabs = () => screen.getByRole("navigation", { name: "Open tabs" });
    fireEvent.click(screen.getByText("repo-w2"));
    await tick();
    expect(within(tabs()).getByRole("button", { name: "new task" }).getAttribute("aria-current")).toBe("page");

    // Cancel leaves it, focus back on its ×; a working agent refuses, with nothing removed.
    const x = within(tabs()).getByRole("button", { name: "Delete new task" });
    act(() => x.focus());
    fireEvent.click(x);
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "Delete session" })).getByText("Cancel"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(x);
    fireEvent.click(within(tabs()).getByRole("button", { name: "Delete new task" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await tick();
    expect(screen.getByRole("alertdialog").textContent).toContain("The agent is still working");
    expect(within(tabs()).getByRole("button", { name: "new task" })).toBeTruthy();

    busy = false;
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await tick();
    await t.feedEvent("session.removed", { session_id: "s10", workspace_id: "w2" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(tabs()).queryByRole("button", { name: "new task" })).toBeNull();
    expect(within(tabs()).getByRole("button", { name: "old task" }).getAttribute("aria-current")).toBe("page");
    expect(t.calls.filter((x) => x.op === "session.delete").map((x) => x.params)).toEqual([
      { session_id: "s10" },
      { session_id: "s10" },
    ]);
    c.dispose();
  });

  it("collapses the workspace panel without losing its state, and remembers it", async () => {
    const t = workbenchHost();
    const open = await openTerminal(t);
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await open();
    fireEvent.click(screen.getByText("a.txt"));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
    expect(screen.getByTestId("workspace-panel").getAttribute("aria-hidden")).toBe("true");
    expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.panel")!).collapsed).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show panel" }));
    expect(screen.getByText("hello from a")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide terminal" }));
    expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.panel")!).terminalCollapsed).toBe(true);
    expect(screen.getByRole("button", { name: "Show terminal" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show terminal" }));
    expect(t.calls.filter((x) => x.op === "workspace.tree").length).toBe(1);
    c.dispose();
  });

  it("restores the last workspace and session, ignoring ones the host no longer has", async () => {
    rememberSelection("h1", { workspaceId: "w2", sessionId: "s9" });
    const t = workbenchHost();
    let c = await mount(t, <Workbench bridge={bridge()} />);
    expect(t.sent).toContainEqual(expect.objectContaining({ op: "session.subscribe", session_id: "s9" }));
    c.dispose();
    cleanup();

    rememberSelection("h1", { workspaceId: "gone", sessionId: "s9" });
    const t2 = workbenchHost();
    c = await mount(t2, <Workbench bridge={bridge()} />);
    expect(t2.sent.some((m) => m.op === "session.subscribe")).toBe(false);
    expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.last.h1")!)).toEqual({
      workspaceId: "w1",
      sessionId: null,
    });
    c.dispose();
  });

  it("collapses the sidebar and remembers it", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    // Collapsed, it stays mounted (its state survives) but is out of reach.
    expect(screen.getByTestId("sidebar").getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("button", { name: "Hide sidebar" })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.sidebar")!).collapsed).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(screen.getByTestId("sidebar").getAttribute("aria-hidden")).toBeNull();
    c.dispose();
  });

  it("snaps the panel width with no width transition, and cross-fades its contents", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    const contents = screen.getByTestId("workspace-panel");
    const column = contents.closest("aside")!;
    expect(column.className).not.toContain("transition-[width]");
    expect(column.className).not.toContain("duration-200");
    for (const cls of ["transition-opacity", "duration-150", "ease-out"]) expect(contents.className).toContain(cls);
    expect(contents.className).not.toContain("opacity-0");
    fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
    // Collapsed, the contents fade out under the rail and cannot be reached; the column still has no width transition.
    expect(contents.className).toContain("opacity-0");
    expect(contents.hasAttribute("inert")).toBe(true);
    expect(column.className).not.toContain("transition-[width]");
    c.dispose();
  });

  it("snaps the sidebar width the same way", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    const contents = screen.getByTestId("sidebar");
    const column = contents.closest("aside")!;
    expect(column.className).not.toContain("transition-[width]");
    expect(column.className).not.toContain("duration-200");
    for (const cls of ["transition-opacity", "duration-150", "ease-out"]) expect(contents.className).toContain(cls);
    expect(contents.className).not.toContain("opacity-0");
    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(contents.className).toContain("opacity-0");
    expect(contents.hasAttribute("inert")).toBe(true);
    expect(column.className).not.toContain("transition-[width]");
    c.dispose();
  });

  it("keeps the draft while the host is unreachable, and shows the strip only after a real drop", async () => {
    vi.useFakeTimers();
    try {
      const t = workbenchHost();
      const c = await mount(t, <Workbench bridge={bridge()} />);
      expect(screen.queryByTestId("connection-strip")).toBeNull();
      // The same box stays while its placeholder changes.
      const area = screen.getByPlaceholderText(/^Describe the task/) as HTMLTextAreaElement;
      const box = () => area;
      // The link stays down: every reconnect fails.
      t.handlers["host.hello"] = () => {
        throw new ZwiimClientError("network", "down");
      };
      await act(async () => t.handlersForEvents!.onClose({ code: 1006, reason: "" }));
      await tick();
      // A blip shows nothing yet; the draft can still be written, but not sent.
      expect(screen.queryByTestId("connection-strip")).toBeNull();
      expect(box().disabled).toBe(false);
      expect(box().placeholder).toBe("Reconnecting. Keep typing; your draft is kept.");
      fireEvent.change(box(), { target: { value: "keep me" } });
      expect((screen.getByRole("button", { name: /^Send/ }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTitle("Add") as HTMLButtonElement).disabled).toBe(true);
      await act(async () => vi.advanceTimersByTime(BLIP_MS));
      const strip = screen.getByTestId("connection-strip");
      expect(strip.textContent).toContain("Reconnecting to this Mac…");
      expect(within(strip).getByRole("button", { name: "Retry now" })).toBeTruthy();
      expect(box().value).toBe("keep me");
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("browser auto-open", () => {
    const view = () =>
      within(screen.getByRole("navigation", { name: "Views" }))
        .getAllByRole("button", { hidden: true })
        .find((b) => b.getAttribute("aria-current") === "page")?.textContent;
    const panelHidden = () => screen.getByTestId("workspace-panel").getAttribute("aria-hidden") === "true";
    const browserTab = (tab_id: string) => ({
      tab_id,
      owner: { kind: "session", session_id: "s1" },
      url: "https://github.com/",
      title: "GitHub",
      position: 0,
      loading: false,
      discarded: false,
      crashed: false,
    });

    /** w2 showing its working session s1, the browser's feed live and empty. */
    async function working() {
      vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
      const t = workbenchHost();
      t.handlers["session.list"] = (p) =>
        p.workspace_id === "w2"
          ? [{ session_id: "s1", workspace_id: "w2", title: "Open the PR", agent: "claude_code", status: "in_progress", live: true, created_at: "", updated_at: "" }]
          : [];
      // The browser's streams, as the desktop's transport opens them.
      const streams: { id: string; closed: boolean; sent: unknown[]; frame(css: { width: number; height: number }): Promise<void> }[] = [];
      // jsdom decodes no JPEG: a frame stands in as its size.
      vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1, close() {} }));
      let views = 0;
      t.handlers["browser.view.open"] = () => ({ stream_id: `st${++views}` });
      t.handlers["browser.view.close"] = () => ({});
      Object.assign(t, {
        openBrowserStream(id: string, handlers: { onFrame(f: unknown): void }) {
          const s = {
            id,
            closed: false,
            sent: [] as unknown[],
            frame: (css: { width: number; height: number }) =>
              act(async () => {
                handlers.onFrame({ jpeg: new Uint8Array(), css_width: css.width, css_height: css.height });
                await new Promise((r) => setTimeout(r, 0));
              }),
          };
          streams.push(s);
          return { send: (i: unknown) => void s.sent.push(i), close: () => void (s.closed = true) };
        },
      });
      const c = await mount(t, <Workbench bridge={bridge()} />);
      fireEvent.click(screen.getByText("repo-w2"));
      await tick();
      expect(t.sent).toContainEqual({ op: "browser.subscribe" });
      await act(async () => t.frame({ type: "browser.snapshot", tabs: [], engine: { state: "running", version: "1" } } as never));
      await tick();
      expect(view()).toBe("Files");
      const opens = (tab_id: string) => act(async () => t.frame({ type: "browser.tab.state", tab: browserTab(tab_id) } as never));
      return { t, c, opens, streams };
    }

    const pip = () => screen.queryByRole("region", { name: "Claude Code's browser" });
    /** Past the picture-in-picture's 150ms exit. */
    const exited = () => act(() => new Promise((r) => setTimeout(r, 200)));
    const views = () => within(screen.getByRole("navigation", { name: "Views" }));

    it("shows a busy person the page small, hidden while the Browser tab shows and back after", async () => {
      const { t, c, opens, streams } = await working();
      fireEvent.pointerDown(screen.getByTestId("file-tree"));
      await opens("b1");
      await tick();
      expect(pip()).toBeTruthy();
      expect(t.calls.filter((x) => x.op === "browser.view.open").map((x) => x.params.tab_id)).toEqual(["b1"]);
      expect(streams.map((s) => s.closed)).toEqual([false]);
      // It only watches: a press on it sends the page nothing.
      fireEvent.pointerDown(screen.getByTestId("pip-screen"));
      fireEvent.keyDown(pip()!, { key: "a" });
      expect(streams[0]!.sent).toEqual([]);
      // The ring marks where the agent acts; a new page shows its top until it acts again.
      expect(screen.queryByTestId("pip-ring")).toBeNull();
      await act(async () => t.frame({ type: "browser.agent.action", action: { tab_id: "b1", kind: "click", x: 40, y: 50 } } as never));
      // No frame yet: nothing to point at.
      expect(screen.queryByTestId("pip-ring")).toBeNull();
      await streams[0]!.frame({ width: 400, height: 800 });
      // A 400px page fills the card's 216px: the ring sits at 40 × .54.
      expect(screen.getByTestId("pip-ring").style.left).toBe("21.6px");
      expect(screen.getByTestId("pip-map")).toBeTruthy();
      await act(async () => t.frame({ type: "browser.tab.state", tab: { ...browserTab("b1"), url: "https://github.com/new" } } as never));
      expect(screen.queryByTestId("pip-ring")).toBeNull();

      // The agent moves to another of its tabs: the card follows, blank until that tab's first frame.
      await act(async () => t.frame({ type: "browser.tab.state", tab: { ...browserTab("b3"), position: 1 } } as never));
      await act(async () => t.frame({ type: "browser.agent.action", action: { tab_id: "b3", kind: "click", x: 40, y: 50 } } as never));
      await tick();
      expect(t.calls.filter((x) => x.op === "browser.view.open").map((x) => x.params.tab_id)).toEqual(["b1", "b3"]);
      expect(streams[0]!.closed).toBe(true);
      expect(screen.queryByTestId("pip-ring")).toBeNull();
      expect(screen.queryByTestId("pip-map")).toBeNull();
      await streams[1]!.frame({ width: 400, height: 800 });
      expect(screen.getByTestId("pip-map")).toBeTruthy();

      // The Browser tab on screen: the small one goes, and so does its stream.
      fireEvent.click(views().getByText("Browser"));
      await exited();
      expect(pip()).toBeNull();
      expect(streams[0]!.closed).toBe(true);
      expect(t.calls.filter((x) => x.op === "browser.view.close").map((x) => x.params)).toContainEqual({ stream_id: "st1" });

      // Leaving it while the agent still works there brings it back, streaming again.
      fireEvent.click(views().getByText("Files"));
      await tick();
      expect(pip()).toBeTruthy();
      expect(streams.filter((s) => !s.closed)).toHaveLength(1);
      c.dispose();
    });

    it("shrinks to a pill and back, and × hides it for that tab only", async () => {
      const { c, opens, streams } = await working();
      fireEvent.pointerDown(screen.getByTestId("file-tree"));
      await opens("b1");
      fireEvent.click(screen.getByRole("button", { name: "Shrink" }));
      const pill = screen.getByRole("button", { name: "Show Claude Code's browser" });
      expect(pill.textContent).toBe("Claude Code is browsing github.com");
      // A pill streams nothing.
      await tick();
      expect(streams.every((s) => s.closed)).toBe(true);
      fireEvent.click(pill);
      expect(pip()).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Hide for this tab (the agent keeps going)" }));
      await exited();
      expect(pip()).toBeNull();
      expect(streams.every((s) => s.closed)).toBe(true);
      fireEvent.pointerDown(screen.getByTestId("file-tree"));
      await opens("b2");
      expect(pip()).toBeTruthy();
      c.dispose();
    });

    it("shows the agent's page small whenever it works in a tab off screen, not only a new one", async () => {
      const { t, c, opens } = await working();
      // The tab opens while the Browser is on screen: nothing to show small then.
      fireEvent.click(views().getByText("Browser"));
      await opens("b1");
      fireEvent.click(views().getByText("Files"));
      await exited();
      expect(pip()).toBeNull();
      // The agent goes on working in it while the person is elsewhere: the page shows small.
      await act(async () => t.frame({ type: "browser.agent.action", action: { tab_id: "b1", kind: "click", x: 4, y: 5 } } as never));
      expect(pip()).toBeTruthy();
      // × hides it for that tab, says where it still is, and the agent's next step there brings nothing back.
      fireEvent.click(screen.getByRole("button", { name: "Hide for this tab (the agent keeps going)" }));
      await exited();
      expect(screen.getByText("Hidden for this tab. The Browser tab still shows it.").getAttribute("role")).toBe("status");
      await act(async () => t.frame({ type: "browser.agent.working", tab_id: "b1" } as never));
      expect(pip()).toBeNull();
      c.dispose();
    });

    it("shows nothing small for the agent's work when the setting says Don't", async () => {
      window.localStorage.setItem("zwiim.desktop.browser_auto_open", JSON.stringify("off"));
      try {
        const { t, c, opens } = await working();
        await opens("b1");
        await act(async () => t.frame({ type: "browser.agent.action", action: { tab_id: "b1", kind: "click", x: 4, y: 5 } } as never));
        expect(pip()).toBeNull();
        c.dispose();
      } finally {
        window.localStorage.removeItem("zwiim.desktop.browser_auto_open");
      }
    });

    it("never moves the person's typing from the composer to a page's sign-in", async () => {
      const { t, c, opens } = await working();
      const composer = screen.getByPlaceholderText(/follow-up|Draft your next message|Send a message/) as HTMLTextAreaElement;
      composer.focus();
      // The agent's tab arrives already asking for a sign-in.
      await act(async () =>
        t.frame({
          type: "browser.ui.request",
          request: { request_id: "ui-1", tab_id: "b1", owner: { kind: "session", session_id: "s1" }, kind: "auth", origin: "https://github.com", realm: null, proxy: false },
        } as never),
      );
      await opens("b1");
      await tick();
      expect(view()).toBe("Browser");
      expect(screen.getByRole("alertdialog", { name: "Sign in" })).toBeTruthy();
      expect(document.activeElement).toBe(composer);
      // And one arriving while the Browser shows waits too.
      await act(async () =>
        t.frame({
          type: "browser.ui.request",
          request: { request_id: "ui-2", tab_id: "b1", owner: { kind: "session", session_id: "s1" }, kind: "site", site: "example.com:443", url: "https://example.com/", local: false },
        } as never),
      );
      await act(async () => t.frame({ type: "browser.ui.done", request_id: "ui-1" } as never));
      expect(screen.getByRole("alertdialog", { name: "Let the agent open example.com?" })).toBeTruthy();
      expect(document.activeElement).toBe(composer);
      c.dispose();
    });

    it("goes with its chat: another chat on screen neither shows nor streams it", async () => {
      const { t, c, opens, streams } = await working();
      fireEvent.pointerDown(screen.getByTestId("file-tree"));
      await opens("b1");
      await tick();
      expect(pip()).toBeTruthy();
      const opened = t.calls.filter((x) => x.op === "browser.view.open").length;
      fireEvent.click(screen.getByText("repo-w1"));
      await tick();
      expect(pip()).toBeNull();
      await exited();
      expect(t.calls.filter((x) => x.op === "browser.view.open")).toHaveLength(opened);
      expect(streams.every((s) => s.closed)).toBe(true);
      c.dispose();
    });

    it("says when the page needs the person, and opens it in the Browser", async () => {
      const { t, c, opens } = await working();
      fireEvent.pointerDown(screen.getByTestId("file-tree"));
      await opens("b1");
      await act(async () =>
        t.frame({
          type: "browser.ui.request",
          request: { request_id: "ui-1", tab_id: "b1", owner: { kind: "session", session_id: "s1" }, kind: "auth", origin: "https://github.com", realm: null, proxy: false },
        } as never),
      );
      expect(within(pip()!).getByRole("status").textContent).toBe("Needs you: sign in to github.comOpen");
      fireEvent.click(within(pip()!).getByText("Open"));
      expect(view()).toBe("Browser");
      await exited();
      expect(pip()).toBeNull();
      c.dispose();
    });

    it("shows Done for 5s when the agent closes its tab or its turn ends, then goes", async () => {
      const { t, c, opens, streams } = await working();
      fireEvent.pointerDown(screen.getByTestId("file-tree"));
      await opens("b1");
      await act(async () => t.frame({ type: "browser.tab.removed", tab_id: "b1" } as never));
      expect(within(pip()!).getByText("Done")).toBeTruthy();
      await tick();
      expect(streams.every((s) => s.closed)).toBe(true);
      await act(() => new Promise((r) => setTimeout(r, 5200)));
      expect(pip()).toBeNull();

      fireEvent.pointerDown(screen.getByTestId("file-tree"));
      await opens("b2");
      expect(within(pip()!).queryByText("Done")).toBeNull();
      await t.feedEvent("session.changed", {
        session: { session_id: "s1", workspace_id: "w2", title: "Open the PR", agent: "claude_code", status: "completed", live: true, created_at: "", updated_at: "" } as never,
      });
      expect(within(pip()!).getByText("Done")).toBeTruthy();
      c.dispose();
    }, 10000);

    it("switches an idle panel to the Browser when the agent opens a tab, not when it navigates", async () => {
      const { t, c, opens } = await working();
      await opens("b1");
      expect(view()).toBe("Browser");
      fireEvent.click(within(screen.getByRole("navigation", { name: "Views" })).getByText("Files"));
      // The same tab loading another page is no new tab.
      await act(async () => t.frame({ type: "browser.tab.state", tab: { ...browserTab("b1"), url: "https://github.com/x" } } as never));
      expect(view()).toBe("Files");
      c.dispose();
    });

    it("opens a hidden panel on the Browser", async () => {
      const { c, opens } = await working();
      fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
      expect(panelHidden()).toBe(true);
      await opens("b1");
      expect(panelHidden()).toBe(false);
      expect(view()).toBe("Browser");
      const tabName = (b: HTMLElement) => b.getAttribute("aria-label")!.replace(/, (agent's|your) tab$/, "");
      expect(tabName(screen.getByRole("tab", { selected: true }))).toBe("GitHub");
      c.dispose();
    });

    it("leaves a busy person where they are and puts a dot on Browser", async () => {
      const { c, opens } = await working();
      fireEvent.pointerDown(screen.getByTestId("file-tree"));
      await opens("b1");
      expect(view()).toBe("Files");
      expect(screen.getByTestId("browser-dot")).toBeTruthy();
      fireEvent.click(within(screen.getByRole("navigation", { name: "Views" })).getByText("Browser"));
      expect(screen.queryByTestId("browser-dot")).toBeNull();
      c.dispose();
    });

    it("does nothing when the setting says Don't", async () => {
      window.localStorage.setItem("zwiim.desktop.browser_auto_open", JSON.stringify("off"));
      try {
        const { c, opens } = await working();
        await opens("b1");
        expect(view()).toBe("Files");
        expect(screen.queryByTestId("browser-dot")).toBeNull();
        c.dispose();
      } finally {
        window.localStorage.removeItem("zwiim.desktop.browser_auto_open");
      }
    });
  });

  describe("shortcuts", () => {
    // Mod is ⌘ on a Mac and Ctrl elsewhere; jsdom is not a Mac.
    const MOD = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };
    const press = (key: string, mods: Partial<KeyboardEventInit> = {}, target: Element | Window = window) =>
      fireEvent.keyDown(target, { key, ...mods });
    const tabs = () => screen.getByRole("navigation", { name: "Open tabs" });
    /** The center tab showing. */
    const activeTab = () =>
      within(tabs())
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-current") === "page")
        .map((b) => b.textContent);
    const sidebarHidden = () => screen.getByTestId("sidebar").getAttribute("aria-hidden") === "true";
    const panelHidden = () => screen.getByTestId("workspace-panel").getAttribute("aria-hidden") === "true";
    const view = () =>
      within(screen.getByRole("navigation", { name: "Views" }))
        .getAllByRole("button", { hidden: true })
        .find((b) => b.getAttribute("aria-current") === "page")?.textContent;
    const stored = (key: "sidebar" | "panel") => JSON.parse(window.localStorage.getItem(`zwiim.desktop.${key}`)!);

    function gitHost() {
      const t = workbenchHost();
      t.handlers["git.status"] = () => [];
      t.handlers["git.log"] = () => ({ entries: [] });
      return t;
    }

    /** w2 showing its session s9 and a.txt opened beside it, a.txt showing. */
    async function withFileTab(t = gitHost()) {
      const c = await mount(t, <Workbench bridge={bridge()} />);
      fireEvent.click(screen.getByText("repo-w2"));
      await tick();
      fireEvent.click(within(screen.getByTestId("file-tree")).getByText("a.txt"));
      await tick();
      expect(activeTab()).toEqual(["a.txt"]);
      return c;
    }

    it("adds a file to the worktree's chat and shows that chat", async () => {
      const c = await withFileTab();
      fireEvent.click(screen.getByRole("button", { name: "Add a.txt to chat" }));
      await tick();
      expect(activeTab()).toEqual(["old task"]);
      const chip = screen.getByTestId("pending-page-block");
      expect(chip.textContent).toBe("@a.txt");
      expect(chip.getAttribute("title")).toBe("From the workspace: goes with this message");
      c.dispose();
    });

    it("keeps a renamed file's tab and unsaved typing, and saves to its new name", async () => {
      const t = gitHost();
      let names = [{ name: "a.txt", path: "a.txt", kind: "file" }];
      t.handlers["workspace.tree"] = () => names;
      t.handlers["files.rename"] = (p) => {
        names = [{ name: p.new_name, path: p.new_name, kind: "file" }];
        return { path: p.new_name };
      };
      t.handlers["files.write"] = (p) => ({ path: p.path, etag: "e2", mtime_ms: null, readonly: false, line_ending: "lf" });
      const c = await withFileTab(t);
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      fireEvent.change(screen.getByRole("textbox", { name: "File text" }), { target: { value: "typed, not saved" } });
      fireEvent.contextMenu(within(screen.getByTestId("file-tree")).getByText("a.txt"));
      fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
      fireEvent.change(screen.getByRole("textbox", { name: "New name" }), { target: { value: "b.txt" } });
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));
      await tick();
      await tick();
      expect(activeTab()).toEqual(["b.txt"]);
      expect((screen.getByRole("textbox", { name: "File text" }) as HTMLTextAreaElement).value).toBe("typed, not saved");
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await tick();
      expect(t.calls.filter((x) => x.op === "files.write").map((x) => x.params)).toEqual([
        { workspace_id: "w2", path: "b.txt", content: "typed, not saved", etag: "e" },
      ]);
      c.dispose();
    });

    it("shows a viewer's path in Files from its breadcrumb", async () => {
      const c = await withFileTab();
      fireEvent.click(within(screen.getByRole("navigation", { name: "Views" })).getByRole("button", { name: /Git/ }));
      expect(view()).toContain("Git");
      fireEvent.click(within(screen.getByRole("navigation", { name: "Path" })).getByRole("button", { name: "a.txt" }));
      await tick();
      await tick();
      expect(view()).toContain("Files");
      expect(document.activeElement?.getAttribute("data-row")).toBe("file:a.txt");
      c.dispose();
    });

    it("toggles the sidebar with ⌘B, from a text field too, and remembers it", async () => {
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      press("b", MOD);
      expect(sidebarHidden()).toBe(true);
      expect(stored("sidebar").collapsed).toBe(true);
      press("b", MOD, screen.getByPlaceholderText(/^Describe the task/));
      expect(sidebarHidden()).toBe(false);
      expect(stored("sidebar").collapsed).toBe(false);
      c.dispose();
    });

    it("leaves the sidebar alone behind an open dialog", async () => {
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      press(",", MOD);
      const settings = screen.getByRole("dialog", { name: "Settings" });
      press("b", MOD);
      press("b", MOD, settings);
      expect(sidebarHidden()).toBe(false);
      c.dispose();
    });

    it("toggles the right panel with ⌘⌥B and remembers it", async () => {
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      press("∫", { ...MOD, altKey: true, code: "KeyB" });
      expect(panelHidden()).toBe(true);
      expect(stored("panel").collapsed).toBe(true);
      press("∫", { ...MOD, altKey: true, code: "KeyB" });
      expect(panelHidden()).toBe(false);
      c.dispose();
    });

    it("⌘⇧G twice opens then collapses the panel", async () => {
      const c = await mount(gitHost(), <Workbench bridge={bridge()} />);
      fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
      press("G", { ...MOD, shiftKey: true });
      expect(panelHidden()).toBe(false);
      expect(view()).toBe("Git");
      press("G", { ...MOD, shiftKey: true });
      expect(panelHidden()).toBe(true);
      expect(stored("panel").collapsed).toBe(true);
      c.dispose();
    });

    it("shows Files, Diff and Browser with ⌘⇧E, ⌘⇧R and ⌘⇧B", async () => {
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      press("R", { ...MOD, shiftKey: true });
      expect(view()).toMatch(/^Diff/);
      press("B", { ...MOD, shiftKey: true });
      expect(view()).toBe("Browser");
      press("E", { ...MOD, shiftKey: true });
      expect(view()).toBe("Files");
      expect(panelHidden()).toBe(false);
      c.dispose();
    });

    it("hides and shows the terminal with ⌃`, opening a hidden panel first", async () => {
      const t = workbenchHost();
      const open = await openTerminal(t);
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await open();
      press("`", { ctrlKey: true, code: "Backquote" });
      expect(stored("panel").terminalCollapsed).toBe(true);
      expect(screen.getByRole("button", { name: "Show terminal" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
      press("`", { ctrlKey: true, code: "Backquote" });
      expect(panelHidden()).toBe(false);
      expect(stored("panel").terminalCollapsed).toBe(false);
      expect(screen.getByRole("button", { name: "Hide terminal" })).toBeTruthy();
      c.dispose();
    });

    it("starts a new session with ⌘N and ⌘T", async () => {
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      fireEvent.click(screen.getByText("repo-w2"));
      await tick();
      expect(activeTab()).toEqual(["old task"]);
      press("n", MOD);
      expect(activeTab()).toEqual(["New session"]);
      expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
      fireEvent.click(within(tabs()).getByRole("button", { name: "old task" }));
      press("t", MOD);
      expect(activeTab()).toEqual(["New session"]);
      c.dispose();
    });

    it("goes to the Nth tab with ⌘1–⌘8, sessions first, and to the last with ⌘9", async () => {
      const c = await withFileTab();
      press("1", MOD);
      expect(activeTab()).toEqual(["old task"]);
      press("2", MOD);
      expect(activeTab()).toEqual(["a.txt"]);
      press("1", MOD);
      press("9", MOD);
      expect(activeTab()).toEqual(["a.txt"]);
      // Out of range does nothing.
      press("1", MOD);
      press("3", MOD);
      expect(activeTab()).toEqual(["old task"]);
      c.dispose();
    });

    it("cycles the tabs with ⌃Tab and ⌃⇧Tab, wrapping", async () => {
      const c = await withFileTab();
      press("Tab", { ctrlKey: true });
      expect(activeTab()).toEqual(["old task"]);
      press("Tab", { ctrlKey: true });
      expect(activeTab()).toEqual(["a.txt"]);
      press("Tab", { ctrlKey: true, shiftKey: true });
      expect(activeTab()).toEqual(["old task"]);
      press("Tab", { ctrlKey: true, shiftKey: true });
      expect(activeTab()).toEqual(["a.txt"]);
      c.dispose();
    });

    it("leaves ⌃Tab to a focused terminal, but ⌃` still hides it", async () => {
      const t = gitHost();
      const open = await openTerminal(t, "w2");
      const c = await withFileTab(t);
      await open();
      const xterm = document.createElement("div");
      xterm.className = "xterm";
      xterm.tabIndex = 0;
      screen.getByRole("region", { name: "Terminal" }).append(xterm);
      xterm.focus();
      press("Tab", { ctrlKey: true }, xterm);
      expect(activeTab()).toEqual(["a.txt"]);
      press("`", { ctrlKey: true, code: "Backquote" }, xterm);
      expect(stored("panel").terminalCollapsed).toBe(true);
      c.dispose();
    });

    it("⌘W closes the file tab showing, asking first when it is unsaved", async () => {
      const c = await withFileTab();
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      fireEvent.change(screen.getByRole("textbox", { name: "File text" }), { target: { value: "edited" } });
      press("w", MOD);
      const ask = screen.getByRole("dialog", { name: "Discard unsaved edits?" });
      fireEvent.click(within(ask).getByRole("button", { name: "Discard" }));
      expect(tabs().textContent).not.toContain("a.txt");
      expect(activeTab()).toEqual(["old task"]);
      c.dispose();
    });

    it("⌘W on a session tab does nothing", async () => {
      const t = gitHost();
      const c = await withFileTab(t);
      press("1", MOD);
      press("w", MOD);
      expect(activeTab()).toEqual(["old task"]);
      expect(tabs().textContent).toContain("a.txt");
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(t.calls.some((x) => x.op === "session.delete")).toBe(false);
      c.dispose();
    });

    it("⌘⇧T reopens the file tab ⌘W closed, in its own worktree only", async () => {
      const c = await withFileTab();
      press("w", MOD);
      expect(tabs().textContent).not.toContain("a.txt");
      // Another worktree has nothing to reopen.
      fireEvent.click(screen.getByText("repo-w1"));
      press("T", { ...MOD, shiftKey: true });
      expect(tabs().textContent).not.toContain("a.txt");
      fireEvent.click(screen.getByText("repo-w2"));
      press("T", { ...MOD, shiftKey: true });
      await tick();
      expect(activeTab()).toEqual(["a.txt"]);
      expect(screen.getByText("hello from a")).toBeTruthy();
      // Reopened once: the stack is empty again.
      press("w", MOD);
      press("T", { ...MOD, shiftKey: true });
      press("T", { ...MOD, shiftKey: true });
      expect(within(tabs()).getAllByText("a.txt")).toHaveLength(1);
      c.dispose();
    });

    it("steps through the sidebar's worktrees with ⌘⌥↓ and ⌘⌥↑, wrapping", async () => {
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      const selected = () =>
        within(screen.getByTestId("workspace-tree"))
          .getAllByRole("button")
          .filter((b) => b.getAttribute("aria-current") === "true")
          .map((b) => b.textContent);
      expect(selected()).toEqual(["repo-w1main"]);
      press("ArrowDown", { ...MOD, altKey: true });
      expect(selected()).toEqual(["repo-w2main"]);
      press("ArrowDown", { ...MOD, altKey: true });
      expect(selected()).toEqual(["repo-w1main"]);
      press("ArrowUp", { ...MOD, altKey: true });
      expect(selected()).toEqual(["repo-w2main"]);
      c.dispose();
    });

    it("orders worktrees as the sidebar shows them, skipping folded groups and repositories", () => {
      const node = (w: WorkspaceInfo, worktrees: WorkspaceNode[] = []): WorkspaceNode => ({
        workspace: w,
        sessions: [],
        working: 0,
        worktrees,
      });
      const tree = (id: string, root: string, removed = false) =>
        node({ ...ws(id), kind: "worktree", parent_workspace_id: root, removed });
      const entries: SidebarEntry[] = [
        { kind: "repo", node: node(ws("r1"), [tree("t1", "r1"), tree("old", "r1", true), tree("t2", "r1")]) },
        {
          kind: "group",
          group: { group_id: "g1", name: "backend" },
          repos: [node(ws("r2"), [tree("t3", "r2")])],
          working: 0,
        },
        { kind: "repo", node: node(ws("r3"), [tree("t4", "r3")]) },
      ];
      const folds = { workspaces: false, repositories: [], groups: [] };
      // On a current Host a root's click opens a worktree; it is not one to step to.
      expect(visibleWorkspaceOrder(entries, folds, true)).toEqual(["t1", "t2", "t3", "t4"]);
      expect(visibleWorkspaceOrder(entries, { ...folds, groups: ["g1"], repositories: ["r3"] }, true)).toEqual([
        "t1",
        "t2",
      ]);
      expect(visibleWorkspaceOrder(entries, { ...folds, workspaces: true }, true)).toEqual([]);
      // Before publishing a root is selected as it is.
      expect(visibleWorkspaceOrder(entries, { ...folds, groups: ["g1"] }, false)).toEqual([
        "r1",
        "t1",
        "t2",
        "r3",
        "t4",
      ]);
    });

    it("names the shortcut in the titles of +, and of the sidebar and panel toggles", async () => {
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      expect(within(tabs()).getByRole("button", { name: "New session", current: false }).title).toBe(
        `New session (${hint("new-session")})`,
      );
      expect(screen.getByRole("button", { name: "Hide sidebar" }).title).toBe(`Hide sidebar (${hint("toggle-sidebar")})`);
      expect(screen.getByRole("button", { name: "Hide panel" }).title).toBe(`Hide panel (${hint("toggle-panel")})`);
      fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
      fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
      expect(screen.getByRole("button", { name: "Show sidebar" }).title).toBe(`Show sidebar (${hint("toggle-sidebar")})`);
      expect(screen.getByRole("button", { name: "Show panel" }).title).toBe(`Show panel (${hint("toggle-panel")})`);
      c.dispose();
    });
  });

  describe("widths", () => {
    const MOD = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };
    /** Sets the window's width and lets the shell's resize frame run. */
    async function resize(width: number) {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      fireEvent(window, new Event("resize"));
      await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    }
    /** The drawer named `name`, once it shows. */
    const drawer = (name: string) => screen.queryByRole("dialog", { name });
    /** A scrim still catching clicks: any drawer that has not gone. */
    const scrims = () =>
      [...document.querySelectorAll("[data-app-shortcuts]")].filter((d) => !d.closest('[aria-hidden="true"]'));

    it("opens the sidebar as an overlay drawer from the rail at 1000px", async () => {
      await resize(1000);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      expect(drawer("Sidebar")).toBeNull();
      const show = screen.getByRole("button", { name: "Show sidebar" });
      show.focus();
      fireEvent.click(show);
      const open = drawer("Sidebar")!;
      expect(open.getAttribute("aria-modal")).toBe("true");
      expect(open.style.width).toBe("240px");
      expect(open.contains(document.activeElement)).toBe(true);
      expect(within(open).getByText("repo-w2")).toBeTruthy();
      // A click on the scrim closes it, and focus goes back to the rail's button; the press's
      // mousedown, which would move focus to the page, is held back.
      const scrim = open.previousElementSibling!;
      fireEvent.pointerDown(scrim);
      expect(fireEvent.mouseDown(scrim)).toBe(false);
      expect(drawer("Sidebar")).toBeNull();
      expect(document.activeElement).toBe(show);
      // ⌘B opens and closes the drawer; the docked choice stays as it was.
      fireEvent.keyDown(window, { key: "b", ...MOD });
      expect(drawer("Sidebar")).toBeTruthy();
      fireEvent.keyDown(drawer("Sidebar")!, { key: "b", ...MOD });
      expect(drawer("Sidebar")).toBeNull();
      expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.sidebar")!).collapsed).toBe(false);
      c.dispose();
    });

    it("puts a ☰ at the start of the tab bar under 860px", async () => {
      await resize(800);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      const menu = within(screen.getByRole("navigation", { name: "Open tabs" })).getAllByRole("button")[0]!;
      expect(menu.getAttribute("aria-label")).toBe("Show sidebar");
      expect(menu.title).toBe(`Show sidebar (${hint("toggle-sidebar")})`);
      fireEvent.click(menu);
      expect(drawer("Sidebar")).toBeTruthy();
      c.dispose();
    });

    it("opens the panel as a drawer that Esc closes, returning focus", async () => {
      await resize(1000);
      // Strict Mode runs the drawer's focus effects twice; focus still lands and returns once.
      const c = await mount(
        workbenchHost(),
        <StrictMode>
          <Workbench bridge={bridge()} />
        </StrictMode>,
      );
      expect(drawer("Workspace panel")).toBeNull();
      const show = screen.getByRole("button", { name: "Show panel" });
      show.focus();
      fireEvent.click(show);
      const open = drawer("Workspace panel")!;
      expect(open.style.width).toBe("360px");
      expect(open.contains(document.activeElement)).toBe(true);
      expect(within(open).getByTestId("file-tree")).toBeTruthy();
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(drawer("Workspace panel")).toBeNull();
      expect(document.activeElement).toBe(show);
      // A view's shortcut opens the drawer on it; pressed again, it closes.
      fireEvent.keyDown(window, { key: "G", shiftKey: true, ...MOD });
      expect(within(drawer("Workspace panel")!).getByRole("button", { name: "Git", current: "page" })).toBeTruthy();
      fireEvent.keyDown(window, { key: "G", shiftKey: true, ...MOD });
      expect(drawer("Workspace panel")).toBeNull();
      c.dispose();
    });

    it("opens the panel's drawer with ⌘⌥B and ⌃`, whatever the docked panel was left as", async () => {
      // Collapsed while docked: the drawer ignores that choice and keeps it.
      window.localStorage.setItem(
        "zwiim.desktop.panel",
        JSON.stringify({ width: 360, collapsed: true, terminal: 0.4, terminalCollapsed: true }),
      );
      await resize(1000);
      const t = workbenchHost();
      const open = await openTerminal(t);
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await open();
      fireEvent.keyDown(window, { key: "∫", altKey: true, code: "KeyB", ...MOD });
      expect(within(drawer("Workspace panel")!).getByTestId("workspace-panel").getAttribute("aria-hidden")).not.toBe(
        "true",
      );
      fireEvent.keyDown(window, { key: "∫", altKey: true, code: "KeyB", ...MOD });
      expect(drawer("Workspace panel")).toBeNull();
      // ⌃` opens it with the terminal showing, then folds the terminal inside the open drawer.
      fireEvent.keyDown(window, { key: "`", ctrlKey: true, code: "Backquote" });
      expect(within(drawer("Workspace panel")!).getByRole("button", { name: "Hide terminal" })).toBeTruthy();
      fireEvent.keyDown(window, { key: "`", ctrlKey: true, code: "Backquote" });
      expect(within(drawer("Workspace panel")!).getByRole("button", { name: "Show terminal" })).toBeTruthy();
      expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.panel")!).collapsed).toBe(true);
      c.dispose();
    });

    it("opens one drawer at a time: ⌘B over the panel's drawer swaps it for the sidebar's", async () => {
      await resize(1000);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      fireEvent.click(screen.getByRole("button", { name: "Show panel" }));
      expect(drawer("Workspace panel")).toBeTruthy();
      fireEvent.keyDown(document.activeElement!, { key: "b", ...MOD });
      expect(drawer("Workspace panel")).toBeNull();
      expect(drawer("Sidebar")!.contains(document.activeElement)).toBe(true);
      // And back: a view's shortcut swaps the sidebar's for the panel's.
      fireEvent.keyDown(document.activeElement!, { key: "E", shiftKey: true, ...MOD });
      expect(drawer("Sidebar")).toBeNull();
      expect(drawer("Workspace panel")!.contains(document.activeElement)).toBe(true);
      c.dispose();
    });

    it("closes the sidebar's drawer on a worktree picked in it, focus going on to the center", async () => {
      await resize(1000);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
      fireEvent.click(within(drawer("Sidebar")!).getByText("repo-w2"));
      await tick();
      expect(drawer("Sidebar")).toBeNull();
      expect(document.activeElement?.tagName).toBe("MAIN");
      expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByText("old task")).toBeTruthy();
      // The panel's drawer stays open on a file picked in it.
      fireEvent.click(screen.getByRole("button", { name: "Show panel" }));
      fireEvent.click(within(drawer("Workspace panel")!).getByText("a.txt"));
      await tick();
      expect(drawer("Workspace panel")).toBeTruthy();
      expect(screen.getByText("hello from a")).toBeTruthy();
      c.dispose();
    });

    it("dims under a drawer with the overlay scrim", async () => {
      await resize(1000);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      fireEvent.click(screen.getByRole("button", { name: "Show panel" }));
      expect(drawer("Workspace panel")!.previousElementSibling!.classList).toContain("bg-scrim");
      c.dispose();
    });

    it("closes an open drawer when the window crosses a breakpoint", async () => {
      await resize(1000);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      const show = screen.getByRole("button", { name: "Show panel" });
      show.focus();
      fireEvent.click(show);
      expect(drawer("Workspace panel")).toBeTruthy();
      // Wide enough to dock: the drawer goes, the panel docks, focus lands in the center.
      await resize(1500);
      expect(drawer("Workspace panel")).toBeNull();
      expect(scrims()).toEqual([]);
      expect(screen.getByTestId("workspace-panel").getAttribute("aria-hidden")).not.toBe("true");
      expect(document.activeElement?.tagName).toBe("MAIN");
      // From one drawer row to the next, the sidebar's drawer closes too.
      await resize(1000);
      fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
      expect(drawer("Sidebar")).toBeTruthy();
      await resize(800);
      expect(drawer("Sidebar")).toBeNull();
      expect(scrims()).toEqual([]);
      expect(document.activeElement).not.toBe(document.body);
      c.dispose();
    });

    it("docks the panel only while the chat keeps 560", async () => {
      await resize(1200);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      // 1200 − 240 − 360 = 600: docked.
      expect(screen.queryByRole("button", { name: "Show panel" })).toBeNull();
      // A resize stops at 400, where the chat would drop under 560, instead of undocking mid-drag.
      const handle = screen.getByRole("separator", { name: "Resize panel" });
      expect(handle.getAttribute("aria-valuemax")).toBe("400");
      for (let i = 0; i < 6; i++) fireEvent.keyDown(handle, { key: "ArrowLeft" });
      expect(handle.getAttribute("aria-valuenow")).toBe("400");
      await resize(1150);
      // 1150 − 240 − 560 leaves 350: it docks there instead of keeping 400.
      expect(screen.queryByRole("button", { name: "Show panel" })).toBeNull();
      expect(handle.getAttribute("aria-valuenow")).toBe("350");
      c.dispose();
    });

    it("keeps the panel's state when it moves between a drawer and its column", async () => {
      // 1200 − 360 − 560 leaves the panel too little room to dock; ⌘B folds the sidebar and it docks.
      window.localStorage.setItem("zwiim.desktop.sidebar", JSON.stringify({ width: 360, collapsed: false }));
      window.localStorage.setItem(
        "zwiim.desktop.panel",
        JSON.stringify({ width: 420, collapsed: false, terminal: 0.4, terminalCollapsed: false }),
      );
      await resize(1200);
      const t = workbenchHost();
      t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }];
      t.handlers["git.log"] = () => ({ entries: [] });
      const c = await mount(t, <Workbench bridge={bridge()} />);
      fireEvent.keyDown(window, { key: "G", shiftKey: true, ...MOD });
      await tick();
      const open = drawer("Workspace panel")!;
      fireEvent.click(within(open).getByRole("option", { name: "Uncommitted changes, 1 file" }));
      fireEvent.change(within(open).getByLabelText("Commit message"), { target: { value: "keep me" } });
      fireEvent.keyDown(document.activeElement!, { key: "b", ...MOD });
      await tick();
      expect(drawer("Workspace panel")).toBeNull();
      expect(screen.queryByRole("button", { name: "Show panel" })).toBeNull();
      expect((screen.getByLabelText("Commit message") as HTMLTextAreaElement).value).toBe("keep me");
      c.dispose();
    });

    it("keeps the sidebar's open dialog when the sidebar moves to its rail", async () => {
      await resize(1200);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      fireEvent.click(within(screen.getByTestId("sidebar")).getAllByTitle("New worktree")[0]!);
      await tick();
      const prompt = () =>
        within(screen.getByRole("dialog", { name: "New worktree" })).getByLabelText(
          "What should the agent do here?",
        ) as HTMLTextAreaElement;
      fireEvent.change(prompt(), { target: { value: "a task" } });
      await resize(1000);
      expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
      expect(prompt().value).toBe("a task");
      c.dispose();
    });

    it("leaves Esc in a field inside a drawer to the field; the next Esc closes the drawer", async () => {
      await resize(1000);
      const t = workbenchHost();
      t.layout = {
        entries: [
          { kind: "group", group_id: "g1", name: "backend", workspaces: [{ workspace_id: "w1", worktrees: [] }] },
          { kind: "workspace", workspace_id: "w2", worktrees: [] },
        ],
      };
      const c = await mount(t, <Workbench bridge={bridge()} />);
      fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
      const open = drawer("Sidebar")!;
      fireEvent.click(within(open).getByTitle("Group actions", { exact: true }));
      await tick();
      fireEvent.click(within(screen.getByRole("menu", { name: "backend actions" })).getByRole("menuitem", { name: "Rename" }));
      await tick();
      const input = within(open).getByRole("textbox", { name: "Rename backend" });
      fireEvent.keyDown(input, { key: "Escape" });
      await tick();
      expect(within(open).queryByRole("textbox", { name: "Rename backend" })).toBeNull();
      expect(drawer("Sidebar")).toBeTruthy();
      expect(open.contains(document.activeElement)).toBe(true);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(drawer("Sidebar")).toBeNull();
      c.dispose();
    });

    it("docks a stored panel too wide for the window at the room it has, keeping the stored width", async () => {
      const panel = { width: 700, collapsed: false, terminal: 0.4, terminalCollapsed: false };
      window.localStorage.setItem("zwiim.desktop.panel", JSON.stringify(panel));
      await resize(1280);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      // 1280 − 240 − 560 = 480: docked there, and resizable.
      expect(screen.queryByRole("button", { name: "Show panel" })).toBeNull();
      const handle = screen.getByRole("separator", { name: "Resize panel" });
      expect(handle.getAttribute("aria-valuenow")).toBe("480");
      expect(handle.getAttribute("aria-valuemax")).toBe("480");
      expect(handle.closest("aside")!.style.width).toBe("480px");
      expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.panel")!).width).toBe(700);
      // A step narrows it from what shows, not from the stored 700.
      fireEvent.keyDown(handle, { key: "ArrowRight" });
      expect(handle.getAttribute("aria-valuenow")).toBe("464");
      c.dispose();
    });

    it("stops a sidebar resize where the docked panel would lose its room", async () => {
      await resize(1200);
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      // 1200 − 560 − 300: the sidebar grows to 340, not 360, so the panel stays docked.
      const handle = screen.getByRole("separator", { name: "Resize sidebar" });
      expect(handle.getAttribute("aria-valuemax")).toBe("340");
      for (let i = 0; i < 10; i++) fireEvent.keyDown(handle, { key: "ArrowRight" });
      expect(handle.getAttribute("aria-valuenow")).toBe("340");
      expect(screen.queryByRole("button", { name: "Show panel" })).toBeNull();
      c.dispose();
    });

    it("keeps the conversation at most 720 wide", async () => {
      const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
      // A new session's composer, then a session's transcript and its composer.
      expect(screen.getByPlaceholderText(/^Describe the task/).closest(".max-w-chat")).toBeTruthy();
      fireEvent.click(screen.getByText("repo-w2"));
      await tick();
      expect(screen.getByTestId("transcript").firstElementChild!.classList).toContain("max-w-chat");
      expect(screen.getByPlaceholderText("Send a message").closest(".max-w-chat")).toBeTruthy();
      expect(document.querySelector(".max-w-3xl")).toBeNull();
      c.dispose();
    });
  });
});

describe("start on a current Host", () => {
  const worktree = (id: string, root: string): WorkspaceInfo => ({
    ...ws(id),
    kind: "worktree",
    parent_workspace_id: root,
    branch: `zwiim/${id}`,
  });
  const session = (id: string, updated_at: string) => ({
    session_id: id,
    workspace_id: null,
    title: `task ${id}`,
    agent: "claude_code",
    status: "pending_review",
    live: false,
    created_at: "",
    updated_at,
  });

  /**
   * A Host with publishing (every capability), by default root r1 with no
   * worktree and root r2 with worktrees t1 and t2 (t2's session prompted last).
   */
  function currentHost(workspaces: WorkspaceInfo[] = [ws("r1"), ws("r2"), worktree("t1", "r2"), worktree("t2", "r2")]) {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => workspaces;
    t.handlers["session.list"] = (p) =>
      p.workspace_id === "t1"
        ? [session("s1", "2026-10-01T00:00:00Z")]
        : p.workspace_id === "t2"
          ? [session("s2", "2026-10-02T00:00:00Z")]
          : p.workspace_id === "r2"
            ? [session("s0", "2026-10-03T00:00:00Z")]
            : [];
    t.handlers["workspace.tree"] = () => [];
    t.handlers["git.status"] = () => ({ branch: null, upstream: null, ahead: 0, behind: 0, files: [] });
    return t;
  }

  const shown = () => JSON.parse(window.localStorage.getItem("zwiim.desktop.last.h1")!);
  // The selected row's id: its text also holds its session count.
  const selected = () => screen.queryAllByRole("button", { current: true }).map((b) => b.getAttribute("data-row"));
  /** Nothing the start does creates a worktree or reads a root to make one. */
  const created = (t: FakeTransport) =>
    t.calls.filter((x) => x.op === "workspace.create_worktree" || x.op === "workspace.inspect");

  it("replaces a remembered root by its open target worktree", async () => {
    rememberSelection("h1", { workspaceId: "r2", sessionId: "s0" });
    const t = currentHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    expect(shown()).toEqual({ workspaceId: "t2", sessionId: "s2" });
    expect(selected()).toEqual(["t2"]);
    expect(created(t)).toEqual([]);
    c.dispose();
  });

  it("shows nothing for a remembered root without a worktree", async () => {
    rememberSelection("h1", { workspaceId: "r1", sessionId: null });
    const t = currentHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    expect(shown()).toEqual({ workspaceId: null, sessionId: null });
    expect(selected()).toEqual([]);
    expect(screen.getByRole("heading", { name: "What should we work on?" })).toBeTruthy();
    expect(screen.queryByText("No workspace yet")).toBeNull();
    // Another client's change does not pick one either.
    await t.feedEvent("workspace.changed", { workspace: ws("r3") });
    expect(selected()).toEqual([]);
    expect(created(t)).toEqual([]);
    c.dispose();
  });

  it("with nothing remembered, opens the first root that has a worktree, never a root", async () => {
    const t = currentHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    expect(shown()).toEqual({ workspaceId: "t2", sessionId: "s2" });
    expect(selected()).toEqual(["t2"]);
    expect(created(t)).toEqual([]);
    c.dispose();
  });

  it("restores a remembered worktree and session as before", async () => {
    rememberSelection("h1", { workspaceId: "t1", sessionId: "s1" });
    const t = currentHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    expect(shown()).toEqual({ workspaceId: "t1", sessionId: "s1" });
    expect(t.sent).toContainEqual(expect.objectContaining({ op: "session.subscribe", session_id: "s1" }));
    c.dispose();
  });

  it("asks what to work on when no root has a worktree, creating none", async () => {
    const t = currentHost([ws("r1"), { ...ws("p1"), is_git_repo: false, branch: null }]);
    const c = await mount(t, <Workbench bridge={bridge()} />);
    expect(shown()).toEqual({ workspaceId: null, sessionId: null });
    expect(selected()).toEqual([]);
    const home = within(screen.getByTestId("home"));
    expect(home.getByRole("heading", { name: "What should we work on?" })).toBeTruthy();
    // The composer starts in the Git repository, with the keys worth knowing under it.
    expect(within(screen.getByTestId("home-composer")).getByRole("combobox", { name: "Repository" })).toBeTruthy();
    expect(home.getByLabelText("Keys").textContent).toContain("Commands");
    expect(created(t)).toEqual([]);
    c.dispose();
  });

  it("shows the empty state when no repository can have a worktree, creating none", async () => {
    const t = currentHost([{ ...ws("p1"), is_git_repo: false, branch: null }]);
    const pick = vi.fn(async () => null);
    const c = await mount(t, <Workbench bridge={bridge({ pickFolder: pick })} />);
    expect(shown()).toEqual({ workspaceId: null, sessionId: null });
    expect(selected()).toEqual([]);
    // DESIGN.md's empty state: a headline, one line, then the way forward.
    const body = screen.getByText("Pick a repository to open one.");
    const headline = screen.getByText("No worktree open");
    expect(headline.nextElementSibling).toBe(body);
    expect(headline.className).toContain("font-semibold");
    // Its action is the sidebar's add-repository flow.
    fireEvent.click(screen.getByRole("button", { name: "Add repository" }));
    await tick();
    expect(pick).toHaveBeenCalledTimes(1);
    expect(created(t)).toEqual([]);
    c.dispose();
  });

  it("reveals a collapsed sidebar when Add repository runs its flow there", async () => {
    window.localStorage.setItem("zwiim.desktop.sidebar", JSON.stringify({ width: 240, collapsed: true }));
    const t = currentHost([{ ...ws("p1"), is_git_repo: false, branch: null }]);
    const pick = vi.fn(async () => null);
    const c = await mount(t, <Workbench bridge={bridge({ pickFolder: pick })} />);
    expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.sidebar")!).collapsed).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Add repository" }));
    await tick();
    expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.sidebar")!).collapsed).toBe(false);
    expect(pick).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it("with no workspaces at all, shows first launch's checklist, then the add-a-folder empty state", async () => {
    const t = currentHost([]);
    const c = await mount(t, <Workbench bridge={bridge()} />);
    fireEvent.click(within(screen.getByTestId("first-run")).getByRole("button", { name: "Skip for now" }));
    expect(screen.getByText("No workspace yet")).toBeTruthy();
    expect(screen.getByText("Add a project folder to get started.")).toBeTruthy();
    expect(screen.queryByText("Pick a repository to open one.")).toBeNull();
    c.dispose();
  });

  it("opens the next root's worktree when the shown one leaves the host", async () => {
    rememberSelection("h1", { workspaceId: "t1", sessionId: "s1" });
    const t = currentHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await t.feedEvent("workspace.removed", { workspace_id: "t1" });
    await tick();
    expect(shown()).toEqual({ workspaceId: "t2", sessionId: "s2" });
    await t.feedEvent("workspace.removed", { workspace_id: "t2" });
    await tick();
    expect(shown()).toEqual({ workspaceId: null, sessionId: null });
    expect(selected()).toEqual([]);
    expect(screen.getByRole("heading", { name: "What should we work on?" })).toBeTruthy();
    c.dispose();
  });

  describe("an archived worktree's banner", () => {
    /** `currentHost` with t3 archived (hidden when `kept`), holding session s3. */
    function archivedHost(kept: boolean) {
      const t3 = { ...worktree("t3", "r2"), removed: true, checkout_kept: kept };
      let list = [ws("r1"), ws("r2"), worktree("t1", "r2"), t3, { ...worktree("t4", "r2"), removed: true, checkout_kept: kept }];
      const t = currentHost(list);
      t.handlers["workspace.list"] = () => list;
      const sessions = t.handlers["session.list"]!;
      t.handlers["session.list"] = (p) =>
        p.workspace_id === "t3" || p.workspace_id === "t4"
          ? [session(p.workspace_id.replace("t", "s"), "2026-10-04T00:00:00Z")]
          : sessions(p);
      t.handlers["workspace.restore_worktree"] = () => {
        const live = { ...t3, removed: false, checkout_kept: false };
        list = list.map((w) => (w.workspace_id === "t3" ? live : w));
        return live;
      };
      return t;
    }
    async function openArchived(id = "t3") {
      // Remembered from an earlier mount, the archived rows are open already.
      const fold = screen.getByRole("button", { name: /^\d archived$/ });
      if (fold.getAttribute("aria-expanded") !== "true") fireEvent.click(fold);
      fireEvent.click(screen.getByText(`zwiim/${id}`));
      await tick();
    }

    it("restores a hidden worktree from its banner", async () => {
      const t = archivedHost(true);
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await openArchived();
      expect(screen.getByTestId("removed-banner").textContent).toContain(
        "This worktree is archived and hidden — its sessions are read-only.",
      );
      fireEvent.click(screen.getByTestId("restore-worktree"));
      await tick();
      expect(t.calls.filter((x) => x.op === "workspace.restore_worktree").map((x) => x.params)).toEqual([
        { workspace_id: "t3" },
      ]);
      expect(screen.queryByTestId("removed-banner")).toBeNull();
      c.dispose();
    });

    it("says why the Host refused a restore, and leaves it behind on another worktree", async () => {
      const t = archivedHost(true);
      t.handlers["workspace.restore_worktree"] = () => {
        throw new ZwiimClientError("conflict", "The branch is checked out elsewhere", 409);
      };
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await openArchived();
      fireEvent.click(screen.getByTestId("restore-worktree"));
      await tick();
      expect(screen.getByRole("alert").textContent).toBe("The branch is checked out elsewhere");
      await openArchived("t4");
      expect(screen.getByTestId("removed-banner")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      c.dispose();
    });

    it("holds the row's Restore while the banner's runs", async () => {
      const t = archivedHost(true);
      let fail = () => {};
      t.handlers["workspace.restore_worktree"] = () =>
        new Promise((_, reject) => (fail = () => reject(new ZwiimClientError("conflict", "no", 409))));
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await openArchived();
      fireEvent.click(screen.getByTestId("restore-worktree"));
      await tick();
      expect((screen.getByTestId("restore-worktree") as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "zwiim/t3 actions" }));
      expect((screen.getByRole("menuitem", { name: "Restore" }) as HTMLButtonElement).disabled).toBe(true);
      expect(t.calls.filter((x) => x.op === "workspace.restore_worktree")).toHaveLength(1);
      // Settled, both are offered again.
      fail();
      await tick();
      expect((screen.getByTestId("restore-worktree") as HTMLButtonElement).disabled).toBe(false);
      c.dispose();
    });

    it("holds the banner's Restore while offline", async () => {
      const t = archivedHost(true);
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await openArchived();
      await act(async () => t.handlersForEvents!.onClose({ code: 1006, reason: "" }));
      await tick();
      expect((screen.getByTestId("restore-worktree") as HTMLButtonElement).disabled).toBe(true);
      c.dispose();
    });

    it("offers no Restore for a deleted worktree, nor on a Host that can't restore", async () => {
      const t = archivedHost(false);
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await openArchived();
      expect(screen.getByTestId("removed-banner").textContent).toBe(
        "This worktree was archived — its sessions are read-only.",
      );
      expect(screen.queryByTestId("restore-worktree")).toBeNull();
      c.dispose();
      cleanup();

      const old = archivedHost(true);
      old.handlers["host.hello"] = () =>
        hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "workspace.restore_worktree") });
      const c2 = await mount(old, <Workbench bridge={bridge()} />);
      await openArchived();
      expect(screen.getByTestId("removed-banner").textContent).toBe(
        "This worktree was archived — its sessions are read-only.",
      );
      expect(screen.queryByTestId("restore-worktree")).toBeNull();
      c2.dispose();
    });
  });

  describe("sessions that ran in the repository folder", () => {
    const tabs = () => screen.getByRole("navigation", { name: "Open tabs" });
    const continueButton = () => screen.getByRole("button", { name: "Continue in a new worktree" });
    const inspection = (git: "none" | "no_origin" | "origin") => ({
      git,
      branch: "main",
      suggested_name: "repo-r2",
      first_commit: git === "origin" ? null : { files: 3, bytes: 300, at_least: false, large: false },
      github: { available: true, login: "me", owners: [{ login: "me", kind: "user" }] },
    });
    /** `currentHost`, reading r2 as `git` and creating worktree t3 for it. */
    function continueHost(git: "none" | "no_origin" | "origin") {
      const t = currentHost();
      t.handlers["workspace.inspect"] = () => inspection(git);
      t.handlers["workspace.create_worktree"] = () => worktree("t3", "r2");
      t.handlers["github.repo_available"] = () => ({ available: true });
      t.handlers["workspace.add"] = () => ws("r2");
      return t;
    }
    /** Open r2's earlier sessions from its sidebar row. */
    async function openEarlier() {
      fireEvent.click(screen.getByRole("button", { name: "1 earlier session" }));
      await tick();
    }

    it("opens read-only at the root's newest session: a banner, no new session, no Files or Terminal", async () => {
      const t = continueHost("origin");
      const c = await mount(t, <Workbench bridge={bridge()} />);
      expect(screen.queryByTestId("root-banner")).toBeNull();
      await openEarlier();
      expect(shown()).toEqual({ workspaceId: "r2", sessionId: "s0" });
      expect(screen.getByTestId("root-banner").textContent).toBe(
        "These sessions ran in the repository folder — they're read-only.",
      );
      expect(within(tabs()).getByRole("button", { name: "task s0" }).getAttribute("aria-current")).toBe("page");
      expect(within(tabs()).queryByRole("button", { name: "New session" })).toBeNull();
      expect(screen.queryByTestId("workspace-panel")).toBeNull();
      expect(screen.getByText("This session ran in the repository folder.")).toBeTruthy();
      expect(screen.queryByPlaceholderText("Send a message")).toBeNull();
      // Nothing was read or created just to show them.
      expect(created(t)).toEqual([]);
      c.dispose();
    });

    it("continues in a new worktree beside the existing ones, with an empty composer", async () => {
      const t = continueHost("origin");
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await openEarlier();
      fireEvent.click(continueButton());
      await tick();
      expect(created(t).map((x) => [x.op, x.params])).toEqual([
        ["workspace.inspect", { workspace_id: "r2" }],
        ["workspace.create_worktree", { workspace_id: "r2" }],
      ]);
      expect(shown()).toEqual({ workspaceId: "t3", sessionId: null });
      expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
      expect(screen.queryByTestId("root-banner")).toBeNull();
      expect(screen.getByTestId("workspace-panel")).toBeTruthy();
      expect(t.calls.some((x) => x.op === "session.start")).toBe(false);
      c.dispose();
    });

    it("asks before publishing a plain or unborn repository, then continues in the new worktree", async () => {
      for (const git of ["none", "no_origin"] as const) {
        const t = continueHost(git);
        const c = await mount(t, <Workbench bridge={bridge()} />);
        await openEarlier();
        fireEvent.click(continueButton());
        await tick();
        expect(screen.getByRole("dialog", { name: "Create a private GitHub repo?" })).toBeTruthy();
        expect(t.calls.some((x) => x.op === "workspace.create_worktree")).toBe(false);
        // The name check fires 300 ms after the dialog opens.
        await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
        await tick();
        fireEvent.click(screen.getByRole("button", { name: /create repo/i }));
        await tick();
        expect(t.calls.filter((x) => x.op === "workspace.add").map((x) => x.params)).toEqual([
          { workspace_id: "r2", publish: { owner: "me", name: "repo-r2" } },
        ]);
        expect(t.calls.filter((x) => x.op === "workspace.create_worktree").map((x) => x.params)).toEqual([
          { workspace_id: "r2" },
        ]);
        expect(shown()).toEqual({ workspaceId: "t3", sessionId: null });
        c.dispose();
        cleanup();
      }
    });

    it("shows the sidebar for a Continue made while it was hidden", async () => {
      const t = continueHost("origin");
      const c = await mount(t, <Workbench bridge={bridge()} />);
      await openEarlier();
      fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
      fireEvent.click(continueButton());
      await tick();
      expect(screen.getByTestId("sidebar").getAttribute("aria-hidden")).toBeNull();
      expect(shown()).toEqual({ workspaceId: "t3", sessionId: null });
      c.dispose();
    });

    it("makes one worktree per Continue, even with effects run twice", async () => {
      const t = continueHost("origin");
      let n = 3;
      t.handlers["workspace.create_worktree"] = () => worktree(`t${n++}`, "r2");
      const c = await mount(t, <StrictMode><Workbench bridge={bridge()} /></StrictMode>);
      const continued = () => created(t).filter((x) => x.params.workspace_id === "r2").map((x) => x.op);
      await openEarlier();
      fireEvent.click(continueButton());
      await tick();
      expect(continued()).toEqual(["workspace.inspect", "workspace.create_worktree"]);
      expect(shown()).toEqual({ workspaceId: "t3", sessionId: null });
      // From a hidden sidebar, which mounts holding the request.
      await openEarlier();
      fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
      fireEvent.click(continueButton());
      await tick();
      expect(continued()).toEqual([
        "workspace.inspect",
        "workspace.create_worktree",
        "workspace.inspect",
        "workspace.create_worktree",
      ]);
      expect(shown()).toEqual({ workspaceId: "t4", sessionId: null });
      c.dispose();
    });
  });
});

describe("agents Zwiim does not support yet", () => {
  const agent = (id: string, support: string, available = true, reason: string | null = null) =>
    ({ agent: id, name: id, available, reason, support, adapter: null, options: null, effort_by_model: {}, commands: null }) as const;

  it("are labelled experimental and never preselected over a supported agent", () => {
    const list = [agent("gemini", "experimental"), agent("codex", "supported", false, "not_installed"), agent("claude_code", "supported")];
    expect(agentLabel(list[0])).toBe("gemini — experimental");
    expect(agentLabel(list[1])).toBe("codex — not installed");
    expect(agentLabel(list[2])).toBe("claude_code");
    expect(defaultAgent([...list], null)).toBe("claude_code");
    expect(defaultAgent([...list], "gemini")).toBe("gemini");
    expect(defaultAgent([list[0]], null)).toBe("gemini");
    // The Host's default agent comes before the first supported one, after a pick here.
    const codex = { ...agent("codex", "supported"), default: true };
    expect(defaultAgent([list[2], codex], null)).toBe("codex");
    expect(defaultAgent([list[2], codex], "claude_code")).toBe("claude_code");
    expect(defaultAgent([list[2], { ...list[1], default: true }], null)).toBe("claude_code");
  });

  it("are not offered for a new session: only Claude Code and Codex are", () => {
    const list = [agent("gemini", "experimental"), agent("codex", "supported", false, "not_installed"), agent("claude_code", "supported")];
    expect(offeredAgents(list).map((a) => a.agent)).toEqual(["codex", "claude_code"]);
  });
});
