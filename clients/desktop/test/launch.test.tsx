import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, ZwiimClientError, type WorkspaceInfo } from "@zwiim/sdk";
import { App, Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { rememberSelection, rememberWelcomed, welcomed } from "@/lib/prefs";
import { agentsFoundLine, SplashOver } from "@/panels/launch/Splash";
import { BLIP_MS, ConnectionStrip, STOP_GRACE_MS, type StripModel } from "@/panels/launch/ConnectionStrip";
import { expectHostRestart, hostRestartSeen } from "@/panels/update-flow";
import { recentSource } from "@/panels/launch/FirstRun";
import { RemoteOffline } from "@/panels/launch/Failures";
import { FakeTransport, tick } from "./fakes";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
beforeEach(() => window.localStorage.clear());

function bridge(more: Partial<NativeBridge> = {}): NativeBridge {
  return {
    discover: vi.fn(async () => null),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: true, account: null })),
    signIn: vi.fn(async () => ({ user_id: "u-me", email: "me@example.com" })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    ...more,
  };
}

async function connect(t: FakeTransport) {
  const client = new HostClient({ transport: t, random: () => 0.5 });
  const controller = new HostController(client);
  client.start();
  await tick();
  return controller;
}

async function mount(t: FakeTransport, b = bridge()) {
  const controller = await connect(t);
  render(
    <HostProvider value={controller}>
      <Workbench bridge={b} />
    </HostProvider>,
  );
  await tick();
  return controller;
}

const ws = (id: string, more: Partial<WorkspaceInfo> = {}): WorkspaceInfo =>
  ({
    workspace_id: id,
    name: `repo-${id}`,
    alias: null,
    kind: "root",
    parent_workspace_id: null,
    is_git_repo: true,
    branch: "main",
    removed: false,
    display_path: `~/code/repo-${id}`,
    ...more,
  }) as WorkspaceInfo;

const adapter = (state: string, installed: boolean) => ({
  version: installed ? "1.0.0" : null,
  locked_version: "1.0.0",
  installed,
  healthy: null,
  authenticated: false,
  usable: false,
  setup: { state },
  source: installed ? "managed" : null,
});
const claude = (state: string, installed: boolean) => ({
  agent: "claude_code",
  name: "Claude Code",
  available: installed,
  reason: installed ? null : "not_installed",
  support: "supported",
  options: null,
  adapter: adapter(state, installed),
});

describe("the splash", () => {
  it("says how many agents it found, in words", () => {
    expect(agentsFoundLine(["Claude Code"])).toBe("1 agent found: Claude Code");
    expect(agentsFoundLine(["Claude Code", "Codex", "OpenCode"])).toBe("3 agents found: Claude Code, Codex and OpenCode");
  });

  it("finds the agents, then opens the remembered worktree, and fades out", async () => {
    rememberSelection("h1", { workspaceId: "w1", sessionId: null });
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [ws("w1", { name: "warangal" })];
    const controller = await connect(t);
    const done = vi.fn();
    render(
      <HostProvider value={controller}>
        <SplashOver onDone={done} />
      </HostProvider>,
    );
    // Only available agents count: Codex is not installed.
    expect((await screen.findByText("1 agent found: Claude Code")).textContent).toBeTruthy();
    expect(await screen.findByText("Opening warangal", {}, { timeout: 2000 })).toBeTruthy();
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1), { timeout: 2000 });
    controller.dispose();
  });

  it("never waits on a download, and a key skips it", async () => {
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => [claude("installing", false)];
    const controller = await connect(t);
    const done = vi.fn();
    render(
      <HostProvider value={controller}>
        <SplashOver onDone={done} />
      </HostProvider>,
    );
    await tick();
    // Claude Code still downloading is not found yet; nothing waits for it.
    expect(screen.queryByText(/agents? found/)).toBeNull();
    const splash = screen.getByTestId("splash");
    expect(splash.querySelector("button, [tabindex], input")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1), { timeout: 1000 });
    controller.dispose();
  });
});

describe("the splash over first launch", () => {
  it("swallows the key that skips it, so nothing behind it acts, but lets chords through", async () => {
    const t = new FakeTransport();
    const pickFolder = vi.fn(async () => null);
    const controller = await connect(t);
    const done = vi.fn();
    render(
      <HostProvider value={controller}>
        <Workbench bridge={bridge({ pickFolder })} />
        <SplashOver onDone={done} />
      </HostProvider>,
    );
    await tick();
    const open = screen.getByRole("button", { name: "Open a folder…" });
    expect(document.activeElement).toBe(open);
    const reached = vi.fn();
    open.addEventListener("keydown", reached);
    const enter = fireEvent.keyDown(open, { key: "Enter" });
    // Default prevented and stopped: Enter never activates the button behind.
    expect(enter).toBe(false);
    expect(reached).not.toHaveBeenCalled();
    expect(pickFolder).not.toHaveBeenCalled();
    fireEvent.keyDown(open, { key: "A", metaKey: true, shiftKey: true });
    expect(reached).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1), { timeout: 1000 });
    controller.dispose();
  });
});

describe("first launch", () => {
  it("is a checklist in the middle, focused on opening a project, with this Mac's recent projects", async () => {
    const t = new FakeTransport();
    t.handlers["host.recent_projects"] = () => ({
      projects: [
        { path: "/Users/me/code/warangal", name: "warangal", last_used_at: new Date().toISOString(), agents: ["claude_code"] },
      ],
    });
    t.handlers["workspace.inspect"] = () => ({ git: "origin", branch: "main", suggested_name: "warangal", first_commit: null });
    t.handlers["workspace.add"] = () => ws("w1", { name: "warangal" });
    t.handlers["workspace.create_worktree"] = () =>
      ws("t1", { kind: "worktree", parent_workspace_id: "w1", name: "warangal-1", branch: "zwiim/t1" });
    const c = await mount(t);
    await tick();
    const page = within(screen.getByTestId("first-run"));
    expect(page.getByText("This Mac is ready.")).toBeTruthy();
    expect(document.activeElement).toBe(page.getByRole("button", { name: "Open a folder…" }));
    const recent = within(page.getByTestId("recent-projects"));
    expect(recent.getByText("from your Claude Code chats")).toBeTruthy();
    expect(recent.getByText("~/code/warangal")).toBeTruthy();
    // Start working waits for a project.
    expect(page.getByRole("button", { name: "Start working" }).hasAttribute("disabled")).toBe(true);

    fireEvent.click(recent.getByRole("button", { name: /warangal/ }));
    await tick();
    await tick();
    expect(t.calls.find((x) => x.op === "workspace.inspect")?.params).toEqual({ path: "/Users/me/code/warangal" });
    expect(t.calls.some((x) => x.op === "workspace.add")).toBe(true);
    await t.feedEvent("workspace.changed", { workspace: ws("w1", { name: "warangal" }) });
    await tick();
    expect(page.getByTestId("first-run-project").textContent).toContain("warangal");
    fireEvent.click(page.getByRole("button", { name: "Start working" }));
    expect(screen.queryByTestId("first-run")).toBeNull();
    expect(welcomed()).toBe(true);
    c.dispose();
  });

  it("gives the agents one line: Claude Code getting ready, with its progress", async () => {
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => [claude("installing", false)];
    const c = await mount(t);
    await t.feedEvent("download.changed", {
      download: { download_id: "d1", label: "Claude Code", received: 64, total: 100 },
    });
    await tick();
    const line = within(screen.getByTestId("first-run-agent"));
    expect(line.getByText("Getting Claude Code ready")).toBeTruthy();
    expect(line.getByText("64%")).toBeTruthy();
    c.dispose();
  });

  it("asks to sign in with Claude, or opens the Agents library for another agent", async () => {
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => [claude("idle", true)];
    t.handlers["agent.auth_status"] = () => [
      { agent: "claude_code", connected: false, method: null, saved_key: false, sign_in: "idle", email: null, plan: null },
    ];
    t.handlers["agent.sign_in"] = () => ({
      agent: "claude_code",
      connected: false,
      method: null,
      saved_key: false,
      sign_in: "running",
      email: null,
      plan: null,
    });
    const c = await mount(t);
    await tick();
    const line = within(screen.getByTestId("first-run-agent"));
    expect(line.getByText("Claude Code is ready. Sign in to start chats.")).toBeTruthy();
    fireEvent.click(line.getByRole("button", { name: "Sign in with Claude" }));
    await tick();
    expect(t.calls.filter((x) => x.op === "agent.sign_in").map((x) => x.params)).toEqual([{ agent: "claude_code" }]);
    fireEvent.click(line.getByRole("button", { name: "Other agents…" }));
    await tick();
    expect(screen.getByRole("dialog", { name: "Agents" })).toBeTruthy();
    c.dispose();
  });

  it("says when Claude Code is ready", async () => {
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => [claude("idle", true)];
    t.handlers["agent.auth_status"] = () => [
      {
        agent: "claude_code",
        connected: true,
        method: "account",
        saved_key: false,
        sign_in: "idle",
        email: "me@example.com",
        plan: "Claude Max",
      },
    ];
    const c = await mount(t);
    await tick();
    expect(screen.getByTestId("first-run-agent").textContent).toContain("Ready with Claude CodeSigned in with Claude Max.");
    c.dispose();
  });

  it("is not shown on a Mac that already has projects", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [ws("w1")];
    const c = await mount(t);
    expect(screen.queryByTestId("first-run")).toBeNull();
    expect(welcomed()).toBe(true);
    c.dispose();
  });

  it("names where recent projects came from", () => {
    const p = (agents: string[]) => ({ path: "/p", name: "p", last_used_at: "", agents });
    expect(recentSource([p(["claude_code"]), p(["codex", "claude_code"])])).toBe("from your Claude Code and Codex chats");
  });
});

describe("nothing open", () => {
  beforeEach(() => rememberWelcomed());

  it("starts a task in a new worktree and opens its chat", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [ws("r1")];
    t.handlers["git.branches"] = () => ({ local: ["main"], remote: [], default: "main" });
    t.handlers["repository.settings.get"] = () => ({ values: {} });
    t.handlers["workspace.create_worktree"] = () =>
      ws("t1", { kind: "worktree", parent_workspace_id: "r1", name: "repo-r1-1", branch: "zwiim/t1" });
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const c = await mount(t);
    await tick();
    const composer = within(screen.getByTestId("home-composer"));
    fireEvent.change(composer.getByLabelText("What should the agent do here?"), { target: { value: "Fix the flaky test" } });
    await act(async () => {
      fireEvent.click(composer.getByRole("button", { name: /Create and start/ }));
    });
    await tick();
    await tick();
    expect(t.calls.filter((x) => x.op === "workspace.create_worktree").map((x) => x.params)).toEqual([
      { workspace_id: "r1", base: "main" },
    ]);
    expect(t.calls.some((x) => x.op === "session.start")).toBe(true);
    c.dispose();
  });

  it("lists the chats to pick up again, newest first, and opens one", async () => {
    const t = new FakeTransport();
    const wt = ws("t1", { kind: "worktree", parent_workspace_id: "r2", name: "kolhapur", branch: "kolhapur" });
    t.handlers["workspace.list"] = () => [ws("r1"), ws("r2"), wt];
    t.handlers["git.branches"] = () => ({ local: [], remote: [], default: null });
    t.handlers["repository.settings.get"] = () => ({ values: {} });
    const s = (id: string, title: string, at: string) => ({
      session_id: id,
      title,
      agent: "claude_code",
      status: "pending_review",
      live: false,
      created_at: at,
      updated_at: at,
    });
    t.handlers["session.list"] = (p) =>
      p.workspace_id === "t1" ? [s("s1", "Older", "2026-11-01T00:00:00Z"), s("s2", "Newer", "2026-11-02T00:00:00Z")] : [];
    // Nothing remembered would open t1 by itself: remember a root without a worktree instead.
    rememberSelection("h1", { workspaceId: "r1", sessionId: null });
    const c = await mount(t);
    await tick();
    const picks = within(screen.getByRole("region", { name: "Pick up where you left off" })).getAllByRole("button");
    expect(picks.map((b) => b.textContent?.includes("Newer"))).toEqual([true, false]);
    fireEvent.click(picks[0]!);
    await tick();
    expect(screen.queryByTestId("home")).toBeNull();
    c.dispose();
  });
});

describe("connection strips", () => {
  beforeEach(() => {
    rememberWelcomed();
    hostRestartSeen();
  });

  /** The Host on this Mac stops: discovery says it is not running, so every reconnect fails so. */
  async function stopHost(t: FakeTransport) {
    t.handlers["host.hello"] = () => {
      throw new ZwiimClientError("host_not_running", "The host is not running");
    };
    await act(async () => t.handlersForEvents!.onClose({ code: 1006, reason: "" }));
  }
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const kind = () => screen.queryByTestId("connection-strip")?.getAttribute("data-kind") ?? null;

  it("starts a stopped Host once by itself, after it stays stopped, then leaves it to Start it again", async () => {
    vi.useFakeTimers();
    const t = new FakeTransport();
    const startHost = vi.fn(async () => {
      throw new Error("spawn failed");
    });
    const c = await mount(t, bridge({ startHost }));
    await stopHost(t);
    await advance(BLIP_MS);
    // At first it reads as a dropped link: a supervised relaunch may still win.
    expect(kind()).toBe("drop");
    expect(startHost).not.toHaveBeenCalled();
    await advance(STOP_GRACE_MS);
    expect(startHost).toHaveBeenCalledTimes(1);
    expect(kind()).toBe("down");
    const strip = screen.getByTestId("connection-strip");
    expect(strip.textContent).toContain("Zwiim on this Mac stopped. Your chats are kept.");
    expect(strip.textContent).toContain("Couldn't start it: spawn failed");
    fireEvent.click(within(strip).getByRole("button", { name: "Start it again" }));
    await advance(0);
    expect(startHost).toHaveBeenCalledTimes(2);
    c.dispose();
  });

  it("never counts a restart Zwiim asked for as a stop, and keeps the one automatic start for a real one", async () => {
    vi.useFakeTimers();
    const t = new FakeTransport();
    const hello = t.handlers["host.hello"]!;
    const startHost = vi.fn(async () => {});
    const c = await mount(t, bridge({ startHost }));
    // An update restarts the Host: the gap reads as stopped.
    expectHostRestart();
    await stopHost(t);
    await advance(BLIP_MS + STOP_GRACE_MS + 1000);
    expect(startHost).not.toHaveBeenCalled();
    expect(kind()).toBe("drop");
    // It comes back by itself.
    t.handlers["host.hello"] = hello;
    await act(async () => c.client.retryNow());
    await advance(0);
    expect(c.store.getState().connection.status).toBe("live");
    // Later it really stops: the one automatic start is still there.
    await stopHost(t);
    await advance(BLIP_MS + STOP_GRACE_MS);
    expect(startHost).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it("treats the Host draining to restart as planned too", async () => {
    vi.useFakeTimers();
    const t = new FakeTransport();
    const startHost = vi.fn(async () => {});
    const c = await mount(t, bridge({ startHost }));
    t.handlers["host.hello"] = () => {
      throw new ZwiimClientError("host_restarting", "The host is restarting");
    };
    await act(async () => t.handlersForEvents!.onClose({ code: 1006, reason: "" }));
    await advance(BLIP_MS);
    expect(c.store.getState().connection.error?.code).toBe("host_restarting");
    await stopHost(t);
    await advance(BLIP_MS + STOP_GRACE_MS + 1000);
    expect(startHost).not.toHaveBeenCalled();
    c.dispose();
  });

  it("says Back online when a real drop ends", async () => {
    const t = new FakeTransport();
    const c = await mount(t);
    const hello = t.handlers["host.hello"]!;
    t.handlers["host.hello"] = () => {
      throw new ZwiimClientError("network", "down");
    };
    await act(async () => t.handlersForEvents!.onClose({ code: 1006, reason: "" }));
    const strip = await screen.findByTestId("connection-strip", {}, { timeout: 4000 });
    expect(strip.textContent).toContain("Reconnecting to this Mac…");
    t.handlers["host.hello"] = hello;
    fireEvent.click(within(strip).getByRole("button", { name: "Retry now" }));
    expect(await screen.findByText("Back online. Nothing was lost.", {}, { timeout: 4000 })).toBeTruthy();
    c.dispose();
  }, 10_000);
});

describe("failure screens", () => {
  it("says this Mac's Host couldn't start, shows its log and copies diagnostics", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const b = bridge({
      startHost: vi.fn(async () => {
        throw new Error("Port 47321 is in use");
      }),
      hostStartupLog: vi.fn(async () => "listening failed: address in use"),
    });
    render(<App bridge={b} />);
    expect(await screen.findByText("Zwiim couldn't start on this Mac")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(screen.getByRole("button", { name: "Show what went wrong" }));
    expect(await screen.findByText("listening failed: address in use")).toBeTruthy();
    expect(screen.getByTestId("boot-details").textContent).toContain("Port 47321 is in use");
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(copied).toContain("Start failed: Port 47321 is in use");
    expect(copied).toContain("listening failed: address in use");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("says a remote Mac isn't reachable and never switches to this Mac by itself", async () => {
    const t = new FakeTransport();
    t.handlers["host.hello"] = () => {
      throw new ZwiimClientError("host_offline", "offline");
    };
    const controller = await connect(t);
    const onLocal = vi.fn();
    const b = bridge({
      remote: {
        pairedHosts: vi.fn(async () => [{ host_id: "h-studio", host_static_pubkey: "k", name: "Studio", paired_at: 0 }]),
      } as unknown as NativeBridge["remote"],
    });
    render(
      <HostProvider value={controller}>
        <RemoteOffline bridge={b} hostId="h-studio" onLocal={onLocal} />
      </HostProvider>,
    );
    expect(await screen.findByText("Studio isn't reachable")).toBeTruthy();
    expect(onLocal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Use this Mac instead" }));
    expect(onLocal).toHaveBeenCalledTimes(1);
    controller.dispose();
  });
});

describe("connection strip motion", () => {
  it("eases in the first time it shows: its closed style is read, then it opens before the first paint", () => {
    const read: (string | null)[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("collapsible")) read.push(this.getAttribute("data-state"));
      return new DOMRect();
    });
    const model = (strip: StripModel["strip"]): StripModel => ({
      strip,
      remote: false,
      seconds: null,
      reconnecting: strip !== null,
      starting: false,
      startError: null,
      start: () => {},
      retry: () => {},
    });
    const { container, rerender } = render(<ConnectionStrip model={model(null)} />);
    expect(container.querySelector(".collapsible")).toBeNull();
    rerender(<ConnectionStrip model={model({ kind: "drop" })} />);
    const wrap = container.querySelector(".collapsible")!;
    expect(read).toEqual(["closed"]);
    expect(wrap.getAttribute("data-state")).toBe("open");
    expect(screen.getByTestId("connection-strip").textContent).toContain("Reconnecting");
    spy.mockRestore();
  });
});
