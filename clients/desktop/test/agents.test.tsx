import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type AgentAuthStatus } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { rememberWelcomed } from "@/lib/prefs";
import { AgentsLibrary } from "@/panels/agents/AgentsLibrary";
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
  t.handlers["agent.list"] = () => [
    row("claude_code", "Claude Code", { state: "idle" }, true),
    row("codex", "Codex", { state: "idle" }, true),
    row("open_code", "OpenCode", { state: "idle" }, true),
  ];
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

const adapter = (setup: object, installed = false) => ({
  version: installed ? "1.0.0" : null,
  locked_version: "1.0.0",
  installed,
  healthy: null,
  authenticated: false,
  usable: false,
  setup,
  source: installed ? "managed" : null,
});
const row = (agent: string, name: string, setup: object, installed = false, more: object = {}) => ({
  agent,
  name,
  available: installed,
  reason: installed ? null : "not_installed",
  support: "supported",
  adapter: adapter(setup, installed),
  options: null,
  ...more,
});

/** The Agents library, opened from Settings › Agents & models › Manage agents…, at one agent. */
async function openLibrary(agent?: string) {
  const settings = openSettings("Agents & models");
  fireEvent.click(settings.getByRole("button", { name: /^Manage agents/ }));
  await tick();
  const dialog = within(screen.getByRole("dialog", { name: "Agents" }));
  if (agent) fireEvent.click(dialog.getByTestId(`agent-row-${agent}`));
  return dialog;
}

describe("the Agents library", () => {
  it("opens with ⌘⇧A and from Manage agents…, and groups the agents", async () => {
    const t = new FakeTransport();
    t.handlers["agent.auth_status"] = () => [idle("codex")];
    t.handlers["agent.list"] = () => [
      row("claude_code", "Claude Code", { state: "idle" }, true, { adapter: { ...adapter({ state: "idle" }, true), authenticated: true } }),
      row("codex", "Codex", { state: "idle" }, true),
      row("open_code", "OpenCode", { state: "idle" }),
      { agent: "gemini", name: "Gemini CLI", available: true, reason: null, support: "experimental", adapter: null, options: null },
      { agent: "cursor", name: "Cursor", available: false, reason: "not_installed", support: "experimental", adapter: null, options: null },
      {
        agent: "custom:goose",
        name: "Goose",
        available: true,
        reason: null,
        support: "experimental",
        adapter: null,
        options: null,
        custom: true,
        source: "registry",
        definition: { description: "", command: "npx", args: ["goose-acp"], env: [], supports_mcp: true },
      },
    ];
    const c = await mountWorkbench(t);
    fireEvent.keyDown(window, { key: "A", code: "KeyA", ctrlKey: true, shiftKey: true });
    await tick();
    const dialog = within(screen.getByRole("dialog", { name: "Agents" }));
    const group = (name: string) =>
      within(dialog.getByRole("region", { name }))
        .getAllByRole("button")
        .map((b) => b.dataset.testid);
    expect(group("Ready")).toEqual(["agent-row-claude_code", "agent-row-gemini"]);
    expect(group("Needs sign-in")).toEqual(["agent-row-codex"]);
    expect(group("Your agents")).toEqual(["agent-row-custom:goose"]);
    expect(group("Comes with Zwiim")).toEqual(["agent-row-open_code"]);
    expect(group("Install yourself")).toEqual(["agent-row-cursor"]);
    // The first listed shows first, with the ✓ lines every agent has.
    expect(dialog.getByTestId("agent-row-claude_code").getAttribute("aria-current")).toBe("true");
    expect(dialog.getByTestId("agent-works-with").textContent).toContain("Follows Zwiim's instructions");

    // Search narrows the list; ↓ from it walks into the list and shows the agent.
    const search = dialog.getByRole("textbox", { name: "Search agents" });
    fireEvent.change(search, { target: { value: "cur" } });
    expect(dialog.queryByTestId("agent-row-claude_code")).toBeNull();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(dialog.getByTestId("agent-row-cursor"));
    expect(dialog.getByTestId("agent-state").textContent).toBe("Not found on this Mac");
    expect(dialog.getByRole("button", { name: "Install guide" })).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Check again" }));
    fireEvent.change(search, { target: { value: "" } });

    // ↓ walks the groups in order.
    fireEvent.keyDown(dialog.getByTestId("agent-row-cursor"), { key: "Home" });
    expect(document.activeElement).toBe(dialog.getByTestId("agent-row-claude_code"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(dialog.getByTestId("agent-row-gemini"));
    expect(dialog.getByTestId("agent-state").textContent).toBe("Ready");
    expect(dialog.getByTestId("agent-table").textContent).toContain("Your install");

    fireEvent.click(dialog.getByTestId("agent-row-custom:goose"));
    expect(dialog.getByTestId("agent-table").textContent).toContain("npx goose-acp");
    expect(dialog.getByTestId("agent-table").textContent).toContain("From the ACP registry · not checked by Zwiim");

    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Agents" })).toBeNull();
    c.dispose();
  });
});

describe("agent sign-in", () => {
  it("shows each agent's sign-in and saves a key that never comes back", async () => {
    const { t } = hostWithAgents();
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("claude_code");

    const status = dialog.getByTestId("agent-status");
    expect(status.textContent).toContain("Connected");
    expect(status.textContent).toContain("Claude subscription");
    expect(status.textContent).toContain("me@example.com · Claude Max");
    expect(dialog.getByTestId("agent-state").textContent).toBe("Ready · signed in with Claude Max");
    // Already signed in with the account: no sign-in to offer.
    const account = dialog.getByTestId("agent-account");
    expect(account.textContent).toContain("Signed in with your Claude subscription.");
    expect(dialog.queryByRole("button", { name: "Sign in" })).toBeNull();

    fireEvent.click(dialog.getByTestId("agent-row-codex"));
    expect(dialog.getByTestId("agent-status").textContent).toContain("Not signed in");
    expect(dialog.queryByRole("button", { name: /^Sign out/ })).toBeNull();
    // "Use an API key" goes to the key.
    const input = dialog.getByLabelText("OpenAI API key") as HTMLInputElement;
    fireEvent.click(dialog.getByRole("button", { name: "Use an API key" }));
    expect(document.activeElement).toBe(input);

    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: "sk-test-0123456789" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save key" }));
    await tick();
    expect(t.calls.find((x) => x.op === "agent.save_key")?.params).toEqual({ agent: "codex", key: "sk-test-0123456789" });
    expect(input.value).toBe("");
    expect(dialog.getByTestId("agent-status").textContent).toContain("API key");
    expect(dialog.getByTestId("agent-key").textContent).toContain("Saved on this Mac");
    expect(screen.getByRole("dialog", { name: "Agents" }).textContent).not.toContain("sk-test");

    fireEvent.click(dialog.getByRole("button", { name: "Remove key" }));
    await tick();
    expect(t.calls.some((x) => x.op === "agent.remove_key" && x.params.agent === "codex")).toBe(true);
    expect(dialog.getByTestId("agent-status").textContent).toContain("Not signed in");
    c.dispose();
  });

  it("asks before signing out, then signs the agent out", async () => {
    const { t } = hostWithAgents();
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("claude_code");

    // Sign-out names the agent.
    fireEvent.click(dialog.getByRole("button", { name: "Sign out of Claude Code" }));
    expect(t.calls.some((x) => x.op === "agent.sign_out")).toBe(false);
    const confirm = within(dialog.getByRole("alertdialog", { name: "Sign out of Claude Code?" }));
    expect(confirm.getByText(/running sessions stop/)).toBeTruthy();
    fireEvent.click(confirm.getByRole("button", { name: "Sign out of Claude Code" }));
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
      const dialog = await openLibrary("codex");
      fireEvent.click(dialog.getByRole("button", { name: "Sign in" }));
      await tick();
      expect(t.calls.find((x) => x.op === "agent.sign_in")?.params).toEqual({ agent: "codex" });
      expect(dialog.getByTestId("agent-account").textContent).toContain("in the browser");

      state.codex = idle("codex", { connected: true, method: "account", email: "me@example.com", plan: "ChatGPT Plus" });
      vi.advanceTimersByTime(2000);
      await tick();
      expect(dialog.getByTestId("agent-status").textContent).toContain("ChatGPT Plus");
      expect(dialog.getByTestId("agent-account").textContent).not.toContain("in the browser");
      expect(dialog.queryByRole("button", { name: "Sign in" })).toBeNull();
      // Signed in: it moved to Ready.
      expect(within(dialog.getByRole("region", { name: "Ready" })).getByTestId("agent-row-codex")).toBeTruthy();
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a remote host's agents without a way to change them", async () => {
    const { t } = hostWithAgents();
    const client = new HostClient({ transport: t, random: () => 0.5 });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <AgentsLibrary remote initial="claude_code" onClose={() => {}} />
      </HostProvider>,
    );
    await tick();
    expect(screen.getByTestId("agent-status").textContent).toContain("Connected");
    expect(screen.getByTestId("agent-remote").textContent).toBe("Sign in on the Mac running Zwiim.");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Sign out/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Repair" })).toBeNull();
    expect(screen.queryByLabelText("Anthropic API key")).toBeNull();
    controller.dispose();
  });

  it("runs OpenCode free with no key, and keeps a key per provider", async () => {
    const { t } = hostWithAgents();
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("open_code");

    const status = dialog.getByTestId("agent-status");
    expect(status.textContent).toContain("Connected");
    expect(status.textContent).toContain("Free models");
    // No browser sign-in for OpenCode, and nothing to sign out of yet.
    expect(dialog.queryByTestId("agent-account")).toBeNull();
    expect(dialog.queryByRole("button", { name: "Sign in" })).toBeNull();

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
    expect(screen.getByRole("dialog", { name: "Agents" }).textContent).not.toContain("sk-or-test");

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
  const setups = (t: FakeTransport) => t.calls.filter((x) => x.op === "agent.setup");

  it("offers Download for an agent that is not downloaded, and shows it downloading", async () => {
    const { t } = hostWithAgents();
    let codex = row("codex", "Codex CLI", { state: "idle" });
    t.handlers["agent.list"] = () => [row("claude_code", "Claude Code", { state: "idle" }, true), codex];
    t.handlers["agent.setup"] = () => codex.adapter;
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("codex");
    expect(within(dialog.getByRole("region", { name: "Comes with Zwiim" })).getByTestId("agent-row-codex")).toBeTruthy();
    expect(dialog.getByTestId("agent-state").textContent).toBe("Not downloaded");
    fireEvent.click(dialog.getByRole("button", { name: "Download" }));
    await tick();
    expect(setups(t).map((x) => x.params)).toEqual([{ agent: "codex" }]);

    codex = row("codex", "Codex CLI", { state: "installing" });
    await t.feedEvent("download.changed", {
      download: { download_id: "d1", label: "Codex", received: 25, total: 100 },
    });
    await t.feedEvent("agent.list_changed", {});
    await tick();
    expect(dialog.getByTestId("agent-state").textContent).toBe("Downloading Zwiim's copy… 25%");
    expect(dialog.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    expect(dialog.getByTestId("agent-row-codex").textContent).toContain("25%");
    expect(dialog.queryByRole("button", { name: "Download" })).toBeNull();
    c.dispose();
  });

  it("says why setup failed and offers Try again", async () => {
    const { t } = hostWithAgents();
    t.handlers["agent.list"] = () => [row("codex", "Codex CLI", { state: "failed", message: "disk full" })];
    t.handlers["agent.setup"] = () => row("codex", "Codex CLI", { state: "installing" }).adapter;
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("codex");
    expect(dialog.getByTestId("agent-state").textContent).toBe("Couldn't download: disk full");
    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
    await tick();
    expect(setups(t).map((x) => x.params)).toEqual([{ agent: "codex" }]);
    c.dispose();
  });

  it("stays downloading from the click until the list moves, and asks once", async () => {
    const { t } = hostWithAgents();
    let codex = row("codex", "Codex CLI", { state: "idle" });
    t.handlers["agent.list"] = () => [codex];
    let answer!: () => void;
    t.handlers["agent.setup"] = () => new Promise((resolve) => (answer = () => resolve(codex.adapter)));
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("codex");
    const button = dialog.getByRole("button", { name: "Download" });
    fireEvent.click(button);
    fireEvent.click(button);
    await tick();
    const state = () => dialog.getByTestId("agent-state").textContent;
    expect(state()).toBe("Downloading Zwiim's copy…");
    expect(setups(t)).toHaveLength(1);

    // The Host answered, but the list has not moved yet.
    answer();
    await tick();
    expect(state()).toBe("Downloading Zwiim's copy…");

    codex = row("codex", "Codex CLI", { state: "installing" });
    await t.feedEvent("download.changed", {
      download: { download_id: "d1", label: "Codex", received: 150, total: 100 },
    });
    await t.feedEvent("agent.list_changed", {});
    await tick();
    expect(state()).toBe("Downloading Zwiim's copy… 100%");
    expect(dialog.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
    c.dispose();
  });

  it("repairs a downloaded agent through agent.setup", async () => {
    const { t } = hostWithAgents();
    t.handlers["agent.setup"] = () => adapter({ state: "idle" }, true);
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("claude_code");
    expect(dialog.getByTestId("agent-table").textContent).toContain("Zwiim's copy · 1.0.0");
    fireEvent.click(dialog.getByRole("button", { name: "Repair" }));
    await tick();
    expect(setups(t).map((x) => x.params)).toEqual([{ agent: "claude_code" }]);
    c.dispose();
  });

  it("shows the state but no Download button on a remote host", async () => {
    const { t } = hostWithAgents();
    t.handlers["agent.list"] = () => [row("codex", "Codex CLI", { state: "idle" })];
    const client = new HostClient({ transport: t, random: () => 0.5 });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <AgentsLibrary remote onClose={() => {}} />
      </HostProvider>,
    );
    await tick();
    expect(screen.getByTestId("agent-state").textContent).toBe("Not downloaded");
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    controller.dispose();
  });
});
