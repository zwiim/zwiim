import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type AgentAuthStatus } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { rememberWelcomed } from "@/lib/prefs";
import { AgentsSettings } from "@/panels/Agents";
import { AgentsPage } from "@/settings/agents";
import { FakeTransport, tick } from "./fakes";
import { openSettings } from "./ui";

afterEach(cleanup);
beforeEach(() => {
  window.localStorage.clear();
  rememberWelcomed();
});

function bridge(): NativeBridge {
  return {
    discover: vi.fn(async () => null),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: true, account: null })),
    signIn: vi.fn(async () => ({ user_id: "u-me", email: "me@example.com" })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
  };
}

const idle = (agent: string, more: Partial<AgentAuthStatus> = {}): AgentAuthStatus => ({
  agent,
  connected: false,
  method: null,
  saved_key: false,
  sign_in: "idle",
  email: null,
  plan: null,
  ...more,
});

/** A host whose agent sign-in the test changes through its ops. */
function hostWithAgents() {
  const t = new FakeTransport();
  const state: Record<string, AgentAuthStatus> = {
    claude_code: idle("claude_code", {
      connected: true,
      method: "account",
      email: "me@example.com",
      plan: "Claude Max",
    }),
    codex: idle("codex"),
    open_code: idle("open_code", { connected: true, method: "free" }),
  };
  t.handlers["agent.auth_status"] = () => Object.values(state);
  t.handlers["agent.save_key"] = ({ agent, provider }) =>
    (state[agent] = {
      ...state[agent]!,
      saved_key: true,
      connected: true,
      method: "api_key",
      ...(provider ? { saved_providers: [...(state[agent]!.saved_providers ?? []), provider] } : {}),
    });
  t.handlers["agent.remove_key"] = ({ agent, provider }) => {
    const left = (state[agent]!.saved_providers ?? []).filter((p) => p !== provider);
    return (state[agent] = provider
      ? { ...state[agent]!, saved_providers: left, saved_key: left.length > 0, method: left.length ? "api_key" : "free" }
      : idle(agent));
  };
  t.handlers["agent.sign_out"] = ({ agent }) => (state[agent] = idle(agent));
  t.handlers["agent.sign_in"] = ({ agent }) => (state[agent] = { ...state[agent]!, sign_in: "running" });
  return { t, state };
}

async function mountWorkbench(t: FakeTransport) {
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

/** Settings › Agents & models, with "Manage agents…" open: today's sign-in and keys. */
function openManage() {
  const dialog = openSettings("Agents & models");
  fireEvent.click(dialog.getByRole("button", { name: /^Manage agents/ }));
  return dialog;
}

describe("agent sign-in", () => {
  it("shows each agent's sign-in and saves a key that never comes back", async () => {
    const { t } = hostWithAgents();
    const c = await mountWorkbench(t);
    const dialog = openManage();
    await tick();

    const status = dialog.getByTestId("agent-status");
    expect(status.textContent).toContain("Connected");
    expect(status.textContent).toContain("Claude subscription");
    expect(status.textContent).toContain("me@example.com · Claude Max");
    // Already signed in with the account: no sign-in to offer.
    const account = dialog.getByTestId("agent-account");
    expect(account.textContent).toContain("Signed in with your Claude subscription.");
    expect(within(account).queryByRole("button", { name: "Sign in" })).toBeNull();

    fireEvent.click(dialog.getByRole("tab", { name: "Codex" }));
    expect(dialog.getByTestId("agent-status").textContent).toContain("Not signed in");
    expect(dialog.queryByRole("button", { name: /^Sign out/ })).toBeNull();

    const input = dialog.getByLabelText("OpenAI API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: "sk-test-0123456789" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save key" }));
    await tick();
    expect(t.calls.find((x) => x.op === "agent.save_key")?.params).toEqual({ agent: "codex", key: "sk-test-0123456789" });
    expect(input.value).toBe("");
    expect(dialog.getByTestId("agent-status").textContent).toContain("API key");
    expect(dialog.getByTestId("agent-key").textContent).toContain("Saved on this Mac");
    expect(dialog.getByTestId("settings-agents").textContent).not.toContain("sk-test");

    fireEvent.click(dialog.getByRole("button", { name: "Remove key" }));
    await tick();
    expect(t.calls.some((x) => x.op === "agent.remove_key" && x.params.agent === "codex")).toBe(true);
    expect(dialog.getByTestId("agent-status").textContent).toContain("Not signed in");
    c.dispose();
  });

  it("asks before signing out, then signs the agent out", async () => {
    const { t } = hostWithAgents();
    const c = await mountWorkbench(t);
    const dialog = openManage();
    await tick();

    // Sign-out names the agent.
    fireEvent.click(dialog.getByRole("button", { name: "Sign out of Claude Code" }));
    expect(t.calls.some((x) => x.op === "agent.sign_out")).toBe(false);
    expect(dialog.getByTestId("settings-agents").textContent).toContain("Sign out of Claude Code on this Mac?");
    expect(dialog.getByTestId("settings-agents").textContent).toContain("running sessions stop");
    fireEvent.click(dialog.getByRole("button", { name: "Sign out of Claude Code" }));
    await tick();
    expect(t.calls.find((x) => x.op === "agent.sign_out")?.params).toEqual({ agent: "claude_code" });
    expect(dialog.getByTestId("agent-status").textContent).toContain("Not signed in");
    c.dispose();
  });

  it("starts an account sign-in and follows it until it ends", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { t, state } = hostWithAgents();
      const c = await mountWorkbench(t);
      const dialog = openManage();
      await tick();
      fireEvent.click(dialog.getByRole("tab", { name: "Codex" }));
      fireEvent.click(dialog.getByRole("button", { name: "Sign in" }));
      await tick();
      expect(dialog.getByTestId("agent-account").textContent).toContain("in the browser");

      state.codex = idle("codex", { connected: true, method: "account", email: "me@example.com", plan: "ChatGPT Plus" });
      vi.advanceTimersByTime(2000);
      await tick();
      expect(dialog.getByTestId("agent-status").textContent).toContain("ChatGPT Plus");
      expect(dialog.getByTestId("agent-account").textContent).not.toContain("in the browser");
      expect(dialog.queryByRole("button", { name: "Sign in" })).toBeNull();
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a remote host's sign-in without a way to change it", async () => {
    const { t } = hostWithAgents();
    const client = new HostClient({ transport: t, random: () => 0.5 });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <AgentsSettings remote />
      </HostProvider>,
    );
    await tick();
    expect(screen.getByTestId("agent-status").textContent).toContain("Connected");
    expect(screen.getByTestId("agent-remote").textContent).toBe("Sign in on the Mac running Zwiim.");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Sign out/ })).toBeNull();
    expect(screen.queryByLabelText("Anthropic API key")).toBeNull();
    expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(3);
    controller.dispose();
  });

  it("runs OpenCode free with no key, and keeps a key per provider", async () => {
    const { t } = hostWithAgents();
    const c = await mountWorkbench(t);
    const dialog = openManage();
    await tick();

    fireEvent.click(dialog.getByRole("tab", { name: "OpenCode" }));
    const status = dialog.getByTestId("agent-status");
    expect(status.textContent).toContain("Connected");
    expect(status.textContent).toContain("Free models");
    // No browser sign-in for OpenCode, and nothing to sign out of yet.
    expect(dialog.queryByTestId("agent-account")).toBeNull();
    expect(dialog.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(dialog.queryByRole("button", { name: /^Sign out/ })).toBeNull();

    fireEvent.change(dialog.getByRole("combobox", { name: "Provider" }), { target: { value: "openrouter" } });
    const input = dialog.getByLabelText("OpenRouter API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: "sk-or-test-0123" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save key" }));
    await tick();
    expect(t.calls.find((x) => x.op === "agent.save_key")?.params).toEqual({
      agent: "open_code",
      provider: "openrouter",
      key: "sk-or-test-0123",
    });
    expect(input.value).toBe("");
    const saved = dialog.getByTestId("agent-provider-openrouter");
    expect(saved.textContent).toContain("OpenRouter");
    expect(dialog.getByTestId("settings-agents").textContent).not.toContain("sk-or-test");

    fireEvent.click(within(saved).getByRole("button", { name: "Remove" }));
    await tick();
    expect(t.calls.find((x) => x.op === "agent.remove_key")?.params).toEqual({
      agent: "open_code",
      provider: "openrouter",
    });
    expect(dialog.queryByTestId("agent-provider-openrouter")).toBeNull();
    expect(dialog.getByTestId("agent-status").textContent).toContain("Free models");
    c.dispose();
  });
});

describe("agent setup", () => {
  const adapter = (setup: object, installed = false) => ({
    version: null,
    locked_version: "1.0.0",
    installed,
    healthy: null,
    authenticated: false,
    usable: false,
    setup,
    source: null,
  });
  const row = (agent: string, name: string, setup: object, installed = false) => ({
    agent,
    name,
    available: installed,
    reason: installed ? null : "not_installed",
    support: "supported",
    adapter: adapter(setup, installed),
    options: null,
  });
  const setups = (t: FakeTransport) => t.calls.filter((x) => x.op === "agent.setup");

  it("offers Set up for an agent that is not downloaded, and shows it setting up", async () => {
    const { t } = hostWithAgents();
    let codex = row("codex", "Codex CLI", { state: "idle" });
    t.handlers["agent.list"] = () => [row("claude_code", "Claude Code", { state: "idle" }, true), codex];
    t.handlers["agent.setup"] = () => codex.adapter;
    const c = await mountWorkbench(t);
    const dialog = openSettings("Agents & models");
    await tick();
    // Only the agent that is not downloaded offers setup, listed under the summary.
    expect(dialog.getAllByTestId("agent-setup")).toHaveLength(1);
    expect(dialog.getByTestId("agents-ready").textContent).toBe("Claude Code is ready");
    const setup = dialog.getByTestId("agent-setup");
    expect(setup.textContent).toContain("Codex CLI");
    expect(setup.textContent).toContain("Not downloaded");
    fireEvent.click(within(setup).getByRole("button", { name: "Set up" }));
    await tick();
    expect(setups(t).map((x) => x.params)).toEqual([{ agent: "codex" }]);

    codex = row("codex", "Codex CLI", { state: "installing" });
    await t.feedEvent("download.changed", {
      download: { download_id: "d1", label: "Codex", received: 25, total: 100 },
    });
    await t.feedEvent("agent.list_changed", {});
    await tick();
    expect(dialog.getByTestId("agent-setup").textContent).toContain("Setting up…");
    expect(dialog.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    expect(dialog.queryByRole("button", { name: "Set up" })).toBeNull();

    // Leaving the page and coming back shows the same progress: it is the Host's.
    const nav = within(dialog.getByRole("navigation", { name: "Settings sections" }));
    fireEvent.click(nav.getByText("General"));
    fireEvent.click(nav.getByText("Agents & models"));
    await tick();
    expect(dialog.getByTestId("agent-setup").textContent).toContain("Setting up… 25%");
    expect(dialog.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    c.dispose();
  });

  it("says why setup failed and offers Try again", async () => {
    const { t } = hostWithAgents();
    t.handlers["agent.list"] = () => [row("codex", "Codex CLI", { state: "failed", message: "disk full" })];
    t.handlers["agent.setup"] = () => row("codex", "Codex CLI", { state: "installing" }).adapter;
    const c = await mountWorkbench(t);
    const dialog = openSettings("Agents & models");
    await tick();
    expect(dialog.getByTestId("agent-setup").textContent).toContain("Couldn't set up: disk full");
    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
    await tick();
    expect(setups(t).map((x) => x.params)).toEqual([{ agent: "codex" }]);
    c.dispose();
  });

  it("stays Setting up… from the click until the list moves, and asks once", async () => {
    const { t } = hostWithAgents();
    let codex = row("codex", "Codex CLI", { state: "idle" });
    t.handlers["agent.list"] = () => [codex];
    let answer!: () => void;
    t.handlers["agent.setup"] = () => new Promise((resolve) => (answer = () => resolve(codex.adapter)));
    const c = await mountWorkbench(t);
    const dialog = openSettings("Agents & models");
    await tick();
    const button = within(dialog.getByTestId("agent-setup")).getByRole("button", { name: "Set up" });
    fireEvent.click(button);
    fireEvent.click(button);
    await tick();
    const state = () => within(dialog.getByTestId("agent-setup")).getByRole("status").textContent;
    expect(state()).toBe("Setting up…");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(setups(t)).toHaveLength(1);

    // The Host answered, but the list has not moved yet.
    answer();
    await tick();
    expect(state()).toBe("Setting up…");

    codex = row("codex", "Codex CLI", { state: "installing" });
    await t.feedEvent("download.changed", {
      download: { download_id: "d1", label: "Codex", received: 150, total: 100 },
    });
    await t.feedEvent("agent.list_changed", {});
    await tick();
    expect(state()).toBe("Setting up… 100%");
    expect(dialog.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
    c.dispose();
  });

  it("shows a failure the list reports after Set up", async () => {
    const { t } = hostWithAgents();
    let codex = row("codex", "Codex CLI", { state: "idle" });
    t.handlers["agent.list"] = () => [codex];
    t.handlers["agent.setup"] = () => codex.adapter;
    const c = await mountWorkbench(t);
    const dialog = openSettings("Agents & models");
    await tick();
    fireEvent.click(dialog.getByRole("button", { name: "Set up" }));
    await tick();
    expect(within(dialog.getByTestId("agent-setup")).getByRole("status").textContent).toBe("Setting up…");

    codex = row("codex", "Codex CLI", { state: "failed", message: "no network" });
    await t.feedEvent("agent.list_changed", {});
    await tick();
    const setup = dialog.getByTestId("agent-setup");
    expect(within(setup).getByRole("status").textContent).toBe("Couldn't set up: no network");
    expect((within(setup).getByRole("button", { name: "Try again" }) as HTMLButtonElement).disabled).toBe(false);
    c.dispose();
  });

  it("shows the state but no Set up button on a remote host", async () => {
    const { t } = hostWithAgents();
    t.handlers["agent.list"] = () => [row("codex", "Codex CLI", { state: "idle" })];
    const client = new HostClient({ transport: t, random: () => 0.5 });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <AgentsPage remote hostSettings={false} />
      </HostProvider>,
    );
    await tick();
    expect(screen.getByTestId("agent-setup").textContent).toContain("Not downloaded");
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
    controller.dispose();
  });
});

