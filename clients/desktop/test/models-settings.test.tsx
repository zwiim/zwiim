import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { rememberWelcomed } from "@/lib/prefs";
import { FakeTransport, hostHello, tick } from "./fakes";
import { openMenu, openSettings } from "./ui";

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
    signIn: vi.fn(async () => ({ user_id: "u", email: null })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
  };
}

const choice = (current: string, values: string[]) => ({
  current,
  values: values.map((v) => ({ value: v, label: v.toUpperCase(), description: null })),
});

const CLAUDE_MODES = {
  current: "default",
  ask_first: "default",
  values: [
    { value: "default", label: "Manual", description: null, kind: "standard" },
    { value: "plan", label: "Plan", description: null, kind: "plan" },
    { value: "bypassPermissions", label: "Bypass permissions", description: null, kind: "full_access" },
  ],
};
const CODEX_MODES = {
  current: "workspace-write",
  ask_first: "workspace-write",
  values: [
    { value: "read-only", label: "Read-only", description: null, kind: "standard" },
    { value: "workspace-write", label: "Workspace access", description: null, kind: "standard" },
    { value: "agent-full-access", label: "Full access", description: null, kind: "full_access" },
  ],
};

const claude = {
  agent: "claude_code",
  name: "Claude Code",
  available: true,
  reason: null,
  support: "supported",
  adapter: null,
  options: { model: choice("opus", ["opus", "haiku"]), effort: choice("medium", ["low", "medium"]), modes: CLAUDE_MODES },
  effort_by_model: { opus: choice("medium", ["low", "medium"]), haiku: null },
  commands: null,
};
const codex = { ...claude, agent: "codex", name: "Codex", available: false, reason: "not_installed", options: null, effort_by_model: {} };
const codexReady = { ...codex, available: true, reason: null, options: { ...claude.options, modes: CODEX_MODES } };

/** A Host keeping `values`; `settings.update` merges into them as the Host would. */
function host(values: Record<string, string | null> = {}) {
  const t = new FakeTransport();
  const kept = { ...values };
  t.handlers["agent.list"] = () => [claude, codex];
  t.handlers["settings.get"] = () => ({ values: { ...kept } });
  t.handlers["settings.update"] = (p: { values: Record<string, string | null> }) => {
    Object.assign(kept, p.values);
    return { values: { ...kept } };
  };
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

const updates = (t: FakeTransport) => t.calls.filter((c) => c.op === "settings.update").map((c) => c.params.values);

describe("models settings", () => {
  it("shows the host's defaults and saves a change there", async () => {
    const t = host({ "defaults.claude_code.model": "opus", "defaults.claude_code.effort": "low" });
    const c = await mount(t);
    const dialog = openSettings("Agents & models");
    await tick();
    expect((dialog.getByLabelText("Claude Code model") as HTMLSelectElement).value).toBe("opus");
    expect((dialog.getByLabelText("Claude Code effort") as HTMLSelectElement).value).toBe("low");
    // Codex cannot run on this host: nothing to choose from.
    expect(dialog.getByText("Set up Codex to choose")).toBeTruthy();

    // No Host-wide mode: each agent starts in one of its own.
    expect(dialog.queryByRole("radiogroup", { name: "Mode" })).toBeNull();
    const mode = () => dialog.getByLabelText("Claude Code mode") as HTMLSelectElement;
    // Unset, a new Claude Code chat starts on Manual, so that is what it shows.
    expect(mode().value).toBe("default");
    expect([...mode().options].map((o) => o.textContent)).toEqual(["Manual", "Plan", "Bypass permissions"]);
    fireEvent.change(mode(), { target: { value: "bypassPermissions" } });
    await tick();
    expect(updates(t)).toEqual([{ "defaults.claude_code.mode": "bypassPermissions" }]);
    expect(mode().value).toBe("bypassPermissions");
    // Manual is where it starts anyway, so choosing it again clears the setting.
    fireEvent.change(mode(), { target: { value: "default" } });
    await tick();
    expect(updates(t).at(-1)).toEqual({ "defaults.claude_code.mode": null });
    // New chats read the defaults from the agent list, so it is read again.
    expect(t.calls.filter((x) => x.op === "agent.list").length).toBeGreaterThan(1);
    expect(screen.getByTestId("settings-saved").textContent).toBe("Saved");
    c.dispose();
  });

  it("offers Codex's own modes, its own start first", async () => {
    const t = host({ "defaults.codex.mode": "read-only" });
    t.handlers["agent.list"] = () => [claude, codexReady];
    const c = await mount(t);
    const dialog = openSettings("Agents & models");
    await tick();
    const mode = dialog.getByLabelText("Codex mode") as HTMLSelectElement;
    expect([...mode.options].map((o) => o.textContent)).toEqual(["Agent's default", "Read-only", "Workspace access", "Full access"]);
    expect(mode.value).toBe("read-only");
    fireEvent.change(mode, { target: { value: "" } });
    await tick();
    expect(updates(t)).toEqual([{ "defaults.codex.mode": null }]);
    c.dispose();
  });

  it("clears the effort when the chosen model does not offer it", async () => {
    const t = host({ "defaults.claude_code.effort": "low" });
    const c = await mount(t);
    const dialog = openSettings("Agents & models");
    await tick();
    fireEvent.change(dialog.getByLabelText("Claude Code model"), { target: { value: "haiku" } });
    await tick();
    expect(updates(t)).toEqual([{ "defaults.claude_code.model": "haiku", "defaults.claude_code.effort": null }]);
    expect(dialog.queryByLabelText("Claude Code effort")).toBeNull();
    c.dispose();
  });

  it("asks again while the host reads an agent's models, before its first chat", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const t = host();
      let learned = false;
      const codexNew = { ...codex, available: true };
      t.handlers["agent.list"] = () => [claude, learned ? { ...codexNew, options: claude.options } : codexNew];
      const c = await mount(t);
      const dialog = openSettings("Agents & models");
      await tick();
      expect(dialog.getByText("Reading Codex's models…")).toBeTruthy();
      learned = true;
      await vi.advanceTimersByTimeAsync(2000);
      await tick();
      expect(dialog.getByLabelText("Codex model")).toBeTruthy();
      const lists = t.calls.filter((x) => x.op === "agent.list").length;
      await vi.advanceTimersByTimeAsync(6000);
      expect(t.calls.filter((x) => x.op === "agent.list").length).toBe(lists);
      c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not offered by a host without shared settings", async () => {
    const t = host();
    t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((x) => x !== "settings") });
    const c = await mount(t);
    fireEvent.click(openMenu().getByRole("menuitem", { name: /^Settings/ }));
    const nav = within(screen.getByRole("navigation", { name: "Settings sections" }));
    expect(nav.queryByText("Models")).toBeNull();
    c.dispose();
  });
});
