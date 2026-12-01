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

  it("cancels a download from beside its progress", async () => {
    const { t } = hostWithAgents();
    let codex = row("codex", "Codex CLI", { state: "installing" });
    t.handlers["agent.list"] = () => [codex];
    t.handlers["agent.cancel_setup"] = () => {
      codex = row("codex", "Codex CLI", { state: "idle" });
      return codex.adapter;
    };
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("codex");
    expect(dialog.getByRole("progressbar")).toBeTruthy();
    fireEvent.click(within(dialog.getByTestId("agent-action")).getByRole("button", { name: "Cancel" }));
    await tick();
    expect(t.calls.filter((x) => x.op === "agent.cancel_setup").map((x) => x.params)).toEqual([{ agent: "codex" }]);
    expect(dialog.getByTestId("agent-state").textContent).toBe("Not downloaded");
    expect(dialog.getByRole("button", { name: "Download" })).toBeTruthy();
    c.dispose();
  });

  it("says Claude Code's removed download comes back at the next start", async () => {
    const { t } = hostWithAgents();
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("claude_code");
    fireEvent.click(dialog.getByRole("button", { name: "Remove download" }));
    expect(dialog.getByRole("alertdialog").textContent).toContain("It downloads again the next time Zwiim starts.");
    c.dispose();
  });

  it("is one Tab stop in the list, on the selected agent", async () => {
    const { t } = hostWithAgents();
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("codex");
    const rows = dialog.getAllByRole("button").filter((b) => b.hasAttribute("data-agent-row"));
    expect(rows.filter((r) => r.tabIndex === 0).map((r) => r.dataset.testid)).toEqual(["agent-row-codex"]);
    c.dispose();
  });

  it("removes a download only after asking", async () => {
    const { t } = hostWithAgents();
    let codex = row("codex", "Codex CLI", { state: "idle" }, true);
    t.handlers["agent.list"] = () => [row("claude_code", "Claude Code", { state: "idle" }, true), codex];
    t.handlers["agent.remove_download"] = () => {
      codex = row("codex", "Codex CLI", { state: "idle" });
      return codex.adapter;
    };
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("codex");
    const removes = () => t.calls.filter((x) => x.op === "agent.remove_download");
    fireEvent.click(dialog.getByRole("button", { name: "Remove download" }));
    const confirm = within(dialog.getByRole("alertdialog", { name: "Remove the download of Codex CLI?" }));
    expect(dialog.getByRole("alertdialog").textContent).toContain("You can download it again any time.");
    expect(removes()).toHaveLength(0);
    fireEvent.click(confirm.getByRole("button", { name: "Cancel" }));
    expect(dialog.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(dialog.getByRole("button", { name: "Remove download" }));
    fireEvent.click(within(dialog.getByRole("alertdialog")).getByRole("button", { name: "Remove download" }));
    await tick();
    expect(removes().map((x) => x.params)).toEqual([{ agent: "codex" }]);
    expect(dialog.queryByRole("alertdialog")).toBeNull();
    expect(dialog.getByTestId("agent-state").textContent).toBe("Not downloaded");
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

describe("Add another agent", () => {
  const custom = (id: string, name: string, more: object = {}) => ({
    agent: `custom:${id}`,
    name,
    available: true,
    reason: null,
    support: "experimental",
    adapter: null,
    options: null,
    custom: true,
    source: "manual",
    definition: { description: "", command: "my-agent", args: ["--acp"], env: [], supports_mcp: true },
    ...more,
  });

  /** A Host that adds and removes agents, keeping only what agent.list would say. */
  function hostThatAdds() {
    const { t } = hostWithAgents();
    const base = t.handlers["agent.list"]!;
    let added: object[] = [];
    t.handlers["agent.list"] = (p) => [...(base(p) as object[]), ...added];
    t.handlers["agent.registry"] = () => ({
      agents: [
        { registry_id: "goose", name: "Goose", description: "Open-source agent.", version: "1.4.2", authors: ["Block"], website: null, repository: null, license: null, added: false, runs_here: true },
        { registry_id: "junie", name: "Junie", description: "JetBrains' coding agent.", version: null, authors: ["JetBrains"], website: null, repository: null, license: null, added: true, runs_here: true },
        { registry_id: "winonly", name: "Win Only", description: "", version: null, authors: [], website: null, repository: null, license: null, added: false, runs_here: false },
      ],
      fetched_at: "2026-12-01T00:00:00Z",
      stale: null,
    });
    t.handlers["agent.add_from_registry"] = ({ registry_id }) => {
      added = [...added, custom(registry_id, "Goose", { source: "registry", definition: { description: "", command: "npx", args: ["goose-acp"], env: [], supports_mcp: true } })];
      return { agent: `custom:${registry_id}` };
    };
    t.handlers["agent.save_custom"] = (p) => {
      const id = p.id ?? "mine";
      const env = Object.keys(p.env ?? {});
      const prev = added.find((a: any) => a.agent === `custom:${id}`) as any;
      const def = { ...(prev?.definition ?? { description: "", args: [] }), ...(p.command ? { command: p.command, args: p.args } : {}), env, supports_mcp: p.supports_mcp ?? true };
      added = [...added.filter((a: any) => a.agent !== `custom:${id}`), custom(id, p.name, { source: prev?.source ?? "manual", definition: def })];
      return { agent: `custom:${id}` };
    };
    t.handlers["agent.remove_custom"] = ({ id }) => {
      added = added.filter((a: any) => a.agent !== `custom:${id}`);
      return {};
    };
    return { t, seed: (a: object) => (added = [...added, a]) };
  }

  const saves = (t: FakeTransport) => t.calls.filter((x) => x.op === "agent.save_custom").map((x) => x.params);

  it("adds an agent from the ACP registry; it lands in Your agents, selected", async () => {
    const { t } = hostThatAdds();
    const c = await mountWorkbench(t);
    const dialog = await openLibrary();
    fireEvent.click(dialog.getByRole("button", { name: "Add another agent…" }));
    await tick();
    expect(dialog.getByRole("note").textContent).toContain("Zwiim doesn't check these");
    expect(dialog.getByRole("tab", { name: "ACP registry" }).getAttribute("aria-selected")).toBe("true");
    const list = within(dialog.getByTestId("registry-list"));
    expect(list.getByText("Added")).toBeTruthy();
    expect(list.getByText("Not for this Mac")).toBeTruthy();
    fireEvent.change(dialog.getByRole("textbox", { name: "Search the ACP registry" }), { target: { value: "jet" } });
    expect(list.queryByText("Goose")).toBeNull();
    fireEvent.change(dialog.getByRole("textbox", { name: "Search the ACP registry" }), { target: { value: "" } });

    fireEvent.click(list.getByRole("button", { name: "Add Goose" }));
    await tick();
    expect(t.calls.find((x) => x.op === "agent.add_from_registry")?.params).toEqual({ registry_id: "goose" });
    const row = within(dialog.getByRole("region", { name: "Your agents" })).getByTestId("agent-row-custom:goose");
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(row);
    expect(dialog.getByTestId("agent-table").textContent).toContain("npx goose-acp");
    expect(dialog.getByRole("button", { name: "Edit" })).toBeTruthy();
    c.dispose();
  });

  it("says why the registry couldn't load, and tries again", async () => {
    const { t } = hostThatAdds();
    const ok = t.handlers["agent.registry"]!;
    t.handlers["agent.registry"] = () => {
      throw Object.assign(new Error("Couldn't reach the ACP registry"), { code: "registry_unavailable" });
    };
    const c = await mountWorkbench(t);
    const dialog = await openLibrary();
    fireEvent.click(dialog.getByRole("button", { name: "Add another agent…" }));
    await tick();
    expect(dialog.getByRole("alert").textContent).toContain("Couldn't reach the ACP registry");
    t.handlers["agent.registry"] = (p) => ({ ...(ok(p) as object), stale: "Couldn't reach the registry." });
    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
    await tick();
    expect(t.calls.filter((x) => x.op === "agent.registry").at(-1)?.params).toEqual({ refresh: true });
    expect(dialog.getByRole("status").textContent).toContain("Couldn't reach the registry.");
    expect(dialog.getByTestId("registry-list")).toBeTruthy();
    c.dispose();
  });

  it("adds your own command, saving its environment only on submit", async () => {
    const { t } = hostThatAdds();
    const c = await mountWorkbench(t);
    const dialog = await openLibrary();
    fireEvent.click(dialog.getByRole("button", { name: "Add another agent…" }));
    await tick();
    const tab = dialog.getByRole("tab", { name: "ACP registry" });
    fireEvent.keyDown(tab, { key: "ArrowRight" });
    expect(document.activeElement).toBe(dialog.getByRole("tab", { name: "Your own command" }));
    // Only the shown tab names a panel; the other's isn't rendered.
    expect(dialog.getByRole("tab", { name: "Your own command" }).getAttribute("aria-controls")).toBeTruthy();
    expect(tab.hasAttribute("aria-controls")).toBe(false);
    const add = dialog.getByRole("button", { name: "Add agent" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);

    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Mine" } });
    fireEvent.change(dialog.getByLabelText("Command"), { target: { value: "/usr/local/bin/mine" } });
    fireEvent.change(dialog.getByLabelText("Arguments"), { target: { value: '--acp --dir "a b"' } });
    fireEvent.click(dialog.getByRole("button", { name: "Add a variable" }));
    fireEvent.change(dialog.getByLabelText("Variable name"), { target: { value: "API_KEY" } });
    // Never offered to Passwords.
    expect(dialog.getByLabelText("Value of API_KEY").getAttribute("autocomplete")).toBe("new-password");
    // A variable with no value yet can't be added.
    expect(add.disabled).toBe(true);
    const value = dialog.getByLabelText("Value of API_KEY") as HTMLInputElement;
    expect(value.type).toBe("password");
    fireEvent.change(value, { target: { value: "secret-value-123" } });
    fireEvent.click(dialog.getByRole("switch", { name: "Give it Zwiim's tools" }));
    expect(saves(t)).toEqual([]);

    fireEvent.click(add);
    await tick();
    expect(saves(t)).toEqual([
      {
        name: "Mine",
        command: "/usr/local/bin/mine",
        args: ["--acp", "--dir", "a b"],
        env: { API_KEY: "secret-value-123" },
        supports_mcp: false,
      },
    ]);
    expect(within(dialog.getByRole("region", { name: "Your agents" })).getByTestId("agent-row-custom:mine").getAttribute("aria-current")).toBe("true");
    const page = screen.getByRole("dialog", { name: "Agents" });
    expect(page.textContent).toContain('/usr/local/bin/mine --acp --dir a b');
    expect(page.textContent).toContain("tools off");
    expect(page.textContent).toContain("API_KEY");
    expect(page.textContent).not.toContain("secret-value-123");
    expect([...page.querySelectorAll("input")].some((i) => i.value === "secret-value-123")).toBe(false);
    c.dispose();
  });

  it("edits an added agent: kept values stay unsent, a removed one goes", async () => {
    const { t, seed } = hostThatAdds();
    seed(custom("mine", "Mine", { definition: { description: "", command: "my-agent", args: ["--acp"], env: ["KEEP", "DROP"], supports_mcp: true } }));
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("custom:mine");
    fireEvent.click(dialog.getByRole("button", { name: "Edit" }));
    expect((dialog.getByLabelText("Command") as HTMLInputElement).value).toBe("my-agent");
    expect((dialog.getByLabelText("Value of KEEP") as HTMLInputElement).placeholder).toBe("Kept in the keychain");
    fireEvent.click(dialog.getByRole("button", { name: "Remove DROP" }));
    fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Mine 2" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await tick();
    expect(saves(t)).toEqual([
      { id: "mine", name: "Mine 2", command: "my-agent", args: ["--acp"], env: { KEEP: null }, supports_mcp: true },
    ]);
    expect(dialog.queryByRole("button", { name: "Save" })).toBeNull();
    expect(dialog.getByRole("heading", { name: "Mine 2" })).toBeTruthy();
    c.dispose();
  });

  it("edits a registry agent's name, environment and tools only", async () => {
    const { t, seed } = hostThatAdds();
    seed(custom("goose", "Goose", { source: "registry" }));
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("custom:goose");
    fireEvent.click(dialog.getByRole("button", { name: "Edit" }));
    expect(dialog.queryByLabelText("Command")).toBeNull();
    expect(dialog.queryByLabelText("Arguments")).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await tick();
    expect(saves(t)).toEqual([{ id: "goose", name: "Goose", env: {}, supports_mcp: true }]);
    c.dispose();
  });

  it("turns its tools off from its page, and removes it after asking", async () => {
    const { t, seed } = hostThatAdds();
    seed(custom("mine", "Mine"));
    const c = await mountWorkbench(t);
    const dialog = await openLibrary("custom:mine");
    fireEvent.click(dialog.getByRole("switch", { name: "Give it Zwiim's tools" }));
    await tick();
    expect(saves(t)).toEqual([{ id: "mine", name: "Mine", supports_mcp: false }]);

    fireEvent.click(dialog.getByRole("button", { name: "Remove agent" }));
    expect(t.calls.some((x) => x.op === "agent.remove_custom")).toBe(false);
    const confirm = within(dialog.getByRole("alertdialog", { name: "Remove Mine?" }));
    expect(confirm.getByText(/Its chats stay/)).toBeTruthy();
    fireEvent.click(confirm.getByRole("button", { name: "Remove agent" }));
    await tick();
    expect(t.calls.find((x) => x.op === "agent.remove_custom")?.params).toEqual({ id: "mine" });
    expect(dialog.queryByTestId("agent-row-custom:mine")).toBeNull();
    expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Add another agent…" }));
    c.dispose();
  });

  it("offers no adding on a remote host", async () => {
    const { t } = hostThatAdds();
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
    expect(screen.queryByRole("button", { name: "Add another agent…" })).toBeNull();
    controller.dispose();
  });
});
