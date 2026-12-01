import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type WorkspaceInfo } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { rememberSelection, rememberWelcomed, welcomed } from "@/lib/prefs";
import { agentsFoundLine, SplashOver } from "@/panels/launch/Splash";
import { recentSource } from "@/panels/launch/FirstRun";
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
