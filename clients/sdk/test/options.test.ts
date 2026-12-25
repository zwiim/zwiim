import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostController } from "../src/client/controller";
import { hostOwnedDetails, optionUnavailableDetails, ZwiimClientError } from "../src/client/errors";
import { HostClient } from "../src/client/host-client";
import type { Compatibility } from "../src/client/compat";
import { askFirstMode, currentMode, effortFor, speedFor, fastFor, isFullAccess, modeOfKind, modesOf } from "../src/state/options";
import { initialSessionView, reduceSession } from "../src/state/session";
import { MODE_KIND, type AgentSummary, type ModesOption, type SessionOptions, type SessionSnapshot } from "../src/types/protocol";
import { FakeTransport, flush } from "./fakes";

const opts = (mode: string, model = "sonnet"): SessionOptions => ({
  model: { current: model, values: [{ value: "sonnet", label: "Sonnet", description: null }, { value: "haiku", label: "Haiku", description: null }] },
  effort: null,
  modes: {
    current: mode,
    ask_first: "default",
    values: [
      { value: "default", label: "Manual", description: null, kind: "standard" },
      { value: "plan", label: "Plan", description: null, kind: "plan" },
      { value: "bypassPermissions", label: "Bypass permissions", description: null, kind: "full_access" },
    ],
  },
});

const snapshot = (options: SessionOptions | null): SessionSnapshot => ({
  status: "connected",
  live_message: null,
  tool_calls: [],
  pending_request: null,
  pending_user_message: null,
  last_error: null,
  usage: null,
  options,
  commands: [],
});

describe("session options state", () => {
  it("follows snapshots and option events, and survives the agent going away", () => {
    let v = initialSessionView("s1");
    v = reduceSession(v, { type: "snapshot", epoch: "e", seq: 1, snapshot: snapshot(opts("plan")) });
    expect(v.options?.modes?.current).toBe("plan");
    v = reduceSession(v, {
      type: "event",
      event: { session_id: "s1", seq: 2, type: "session.options", payload: { options: opts("default") } },
    });
    expect(v.options?.modes?.current).toBe("default");
    v = reduceSession(v, { type: "detached", reason: "session_not_live" });
    expect(v.options?.modes?.current).toBe("default");
    // A respawned agent that has not advertised yet keeps the last known options.
    v = reduceSession(v, { type: "snapshot", epoch: "e2", seq: 0, snapshot: snapshot(null) });
    expect(v.options?.modes?.current).toBe("default");
    v = reduceSession(v, { type: "options", options: opts("bypassPermissions") });
    expect(v.options?.modes?.current).toBe("bypassPermissions");
  });

  it("replays option events", () => {
    const v = reduceSession(initialSessionView("s1"), {
      type: "replay",
      epoch: "e",
      events: [{ session_id: "s1", seq: 3, type: "session.options", payload: { options: opts("plan", "haiku") } }],
      high_water_seq: 3,
    });
    expect(v.options?.model?.current).toBe("haiku");
  });

  it("keeps whether the chat can be rewound across option changes that do not say", () => {
    let v = reduceSession(initialSessionView("s1"), {
      type: "options",
      options: { ...opts("default"), can_rewind_chat: true },
    });
    expect(v.options?.can_rewind_chat).toBe(true);
    v = reduceSession(v, {
      type: "event",
      event: { session_id: "s1", seq: 2, type: "session.options", payload: { options: opts("plan") } },
    });
    expect(v.options?.modes?.current).toBe("plan");
    expect(v.options?.can_rewind_chat).toBe(true);
    v = reduceSession(v, { type: "snapshot", epoch: "e2", seq: 0, snapshot: snapshot(opts("default")) });
    expect(v.options?.can_rewind_chat).toBe(true);
    v = reduceSession(v, { type: "options", options: { ...opts("default"), can_rewind_chat: false } });
    expect(v.options?.can_rewind_chat).toBe(false);
  });
});

describe("session delegation state", () => {
  it("knows whether the agent launched with the delegation tools, once a Host says", () => {
    let v = initialSessionView("s1");
    expect(v.delegation).toBeNull();
    v = reduceSession(v, { type: "snapshot", epoch: "e", seq: 1, snapshot: { ...snapshot(null), delegation: true } });
    expect(v.delegation).toBe(true);
    v = reduceSession(v, { type: "snapshot", epoch: "e", seq: 2, snapshot: snapshot(null) });
    expect(v.delegation).toBeNull();
  });

  it("learns it when the agent's launch decides, after a snapshot taken while it launched", () => {
    let v = initialSessionView("s1");
    v = reduceSession(v, { type: "snapshot", epoch: "e", seq: 1, snapshot: { ...snapshot(null), delegation: null } });
    expect(v.delegation).toBeNull();
    v = reduceSession(v, {
      type: "event",
      event: { session_id: "s1", seq: 2, type: "session.delegation", payload: { delegation: true } },
    });
    expect(v.delegation).toBe(true);
  });
});

describe("session commands state", () => {
  it("follows command events, and keeps them across a respawn that has not announced yet", () => {
    const review = { name: "review", description: "Review a PR", hint: "pr number" };
    let v = initialSessionView("s1");
    expect(v.commands).toBeNull();
    v = reduceSession(v, { type: "snapshot", epoch: "e", seq: 1, snapshot: { ...snapshot(null), commands: [review] } });
    expect(v.commands).toEqual([review]);
    v = reduceSession(v, {
      type: "event",
      event: { session_id: "s1", seq: 2, type: "session.commands", payload: { commands: [] } },
    });
    expect(v.commands).toEqual([]);
    v = reduceSession(v, {
      type: "event",
      event: { session_id: "s1", seq: 3, type: "session.commands", payload: { commands: [review] } },
    });
    v = reduceSession(v, { type: "snapshot", epoch: "e2", seq: 0, snapshot: snapshot(null) });
    expect(v.commands).toEqual([review]);
  });
});

describe("effort for a model", () => {
  const levels = (...values: string[]) => ({ current: values[0]!, values: values.map((value) => ({ value, label: value, description: null })) });
  const claude: AgentSummary = {
    agent: "claude_code",
    name: "Claude Code",
    available: true,
    reason: null,
    support: "supported",
    adapter: null,
    options: { ...opts("default"), effort: levels("low", "high", "max") },
    effort_by_model: { sonnet: levels("low", "high"), haiku: null },
    commands: null,
  };

  it("is the model's own once it has run on the Host", () => {
    expect(effortFor(claude, "sonnet")?.values.map((v) => v.value)).toEqual(["low", "high"]);
    expect(effortFor(claude, "haiku")).toBeNull();
  });

  it("is the agent-wide effort for a model not run yet, or no model", () => {
    expect(effortFor(claude, "opus")?.values).toHaveLength(3);
    expect(effortFor(claude, null)?.values).toHaveLength(3);
    expect(effortFor(claude, "constructor")?.values).toHaveLength(3);
    expect(effortFor({ ...claude, options: null, effort_by_model: {} }, "opus")).toBeNull();
  });
});

describe("fast mode for a model", () => {
  const claude: AgentSummary = {
    agent: "claude_code",
    name: "Claude Code",
    available: true,
    reason: null,
    support: "supported",
    adapter: null,
    options: { ...opts("default"), fast: false },
    effort_by_model: {},
    fast_by_model: { sonnet: true, haiku: false },
    commands: null,
  };

  it("is the model's own once it has run on the Host", () => {
    expect(fastFor(claude, "sonnet")).toBe(true);
    expect(fastFor(claude, "haiku")).toBe(false);
  });

  it("follows the agent-wide option for a model not run yet, or an older Host", () => {
    expect(fastFor(claude, "opus")).toBe(true);
    expect(fastFor(claude, "constructor")).toBe(true);
    expect(fastFor({ ...claude, options: opts("default"), fast_by_model: undefined }, "sonnet")).toBe(false);
  });
});

describe("controller: agents, options, ownership", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function live() {
    const transport = new FakeTransport();
    const client = new HostClient({ transport, random: () => 0.5 });
    const controller = new HostController(client);
    client.start();
    await flush();
    transport.channel.open();
    await flush();
    return { transport, client, controller, store: controller.store };
  }

  it("loads agents on connect", async () => {
    const agents: AgentSummary[] = [
      { agent: "claude_code", name: "Claude Code", available: true, reason: null, support: "supported", adapter: null, options: opts("default"), effort_by_model: {}, commands: null },
      { agent: "codex", name: "Codex", available: false, reason: "not_installed", support: "supported", adapter: null, options: null, effort_by_model: {}, commands: null },
    ];
    const transport = new FakeTransport();
    transport.handlers["agent.list"] = () => agents;
    const client = new HostClient({ transport, random: () => 0.5 });
    const c = new HostController(client);
    client.start();
    await flush();
    transport.channel.open();
    await flush();
    expect(c.store.getState().agents).toEqual(agents);
  });

  it("reads options on open and on every reconnect", async () => {
    const t = await live();
    t.transport.handlers["session.options"] = (p) => ({ session_id: p.session_id, options: opts("bypassPermissions") });
    t.controller.openSession("s1");
    await flush();
    expect(t.store.getState().sessions.s1?.options?.modes?.current).toBe("bypassPermissions");
    const before = t.transport.count("session.options");
    t.transport.channel.drop();
    await vi.advanceTimersByTimeAsync(500);
    t.transport.channel.open();
    await flush();
    expect(t.transport.count("session.options")).toBeGreaterThan(before);
  });

  it("drops a read that raced a newer option event", async () => {
    const t = await live();
    let answer!: (v: unknown) => void;
    t.transport.handlers["session.options"] = () => new Promise((r) => (answer = r));
    t.controller.openSession("s1");
    await flush();
    t.transport.channel.frame({ type: "snapshot", subscription_id: "sub-1", session_id: "s1", epoch: "e", snapshot: snapshot(null), event_seq: 1 });
    t.transport.channel.frame({
      type: "event",
      subscription_id: "sub-1",
      event: { session_id: "s1", seq: 2, type: "session.options", payload: { options: opts("plan") } },
    });
    answer({ session_id: "s1", options: opts("default") });
    await flush();
    expect(t.store.getState().sessions.s1?.options?.modes?.current).toBe("plan");
  });

  it("sets options once, as a mutation, and shows the host's answer", async () => {
    const t = await live();
    t.controller.openSession("s1");
    await flush();
    t.transport.handlers["session.set_options"] = (p) => ({ session_id: p.session_id, options: opts(p.mode_id) });
    await t.controller.setSessionOptions("s1", { mode_id: "bypassPermissions" });
    const req = t.transport.requests.find((r) => r.op === "session.set_options")!;
    expect(req.params).toEqual({ session_id: "s1", mode_id: "bypassPermissions" });
    expect(req.options?.mutating).toBe(true);
    expect(t.store.getState().sessions.s1?.options?.modes?.current).toBe("bypassPermissions");
  });

  it("starts a session with every effort as picked, unchanged", async () => {
    const t = await live();
    t.transport.handlers["session.start"] = () => ({ session_id: "s1" });
    const efforts = ["low", "medium", "high", "xhigh", "max"];
    const starts = efforts.map((effort) => ({
      workspace_id: "w",
      agent: "claude_code" as const,
      blocks: [],
      options: { model: "sonnet", effort, mode_id: "plan" },
    }));
    for (const params of starts) await t.controller.startSession(params);
    expect(t.transport.requests.filter((r) => r.op === "session.start").map((r) => r.params)).toEqual(starts);
  });

  it("surfaces an unavailable option with its details and changes nothing", async () => {
    const t = await live();
    t.controller.openSession("s1");
    await flush();
    t.transport.handlers["session.set_options"] = () => {
      throw new ZwiimClientError("option_unavailable", "The agent does not offer this option", 422, { option: "model", value: "x" });
    };
    const err = await t.controller.setSessionOptions("s1", { model: "x" }).catch((e) => e);
    expect(optionUnavailableDetails(err)).toEqual({ option: "model", value: "x" });
    expect(t.store.getState().sessions.s1?.options?.model).toBeNull();
  });

  it("claims the host and shows the owner; another account is refused", async () => {
    const t = await live();
    t.transport.handlers["host.claim"] = (p) => ({ owner: { user_id: p.user_id, email: p.email ?? null } });
    await t.controller.claimHost("u1", "one@example.com");
    expect(t.store.getState().host?.owner).toEqual({ user_id: "u1", email: "one@example.com" });
    t.transport.handlers["host.claim"] = () => {
      throw new ZwiimClientError("host_owned", "owned", 409, { owner_email: "one@example.com" });
    };
    const err = await t.controller.claimHost("u2").catch((e) => e);
    expect(hostOwnedDetails(err)).toEqual({ owner_email: "one@example.com" });
    expect(t.store.getState().host?.owner?.user_id).toBe("u1");
  });

  it("scopes terminals to workspaces", async () => {
    const t = await live();
    t.transport.handlers["terminal.spawn"] = () => ({ terminal_id: "t1" });
    await t.controller.spawnTerminal("w1");
    expect(t.store.getState().terminals.t1?.workspace_id).toBe("w1");
    t.transport.feedEvent("terminal.changed", { terminal: { terminal_id: "t2", title: "zsh", workspace_id: "w2" } });
    expect(t.store.getState().terminals.t2?.workspace_id).toBe("w2");
  });

  it("runs a script in a terminal that replaces its last one", async () => {
    const t = await live();
    const run = (id: string) => ({ terminal_id: id, title: "Run", workspace_id: "w1" });
    t.transport.handlers["terminal.list"] = () => [run("r1")];
    await t.controller.refreshTerminals();
    t.controller.attachTerminal("r1");
    t.transport.handlers["workspace.run_script"] = () => ({ terminal_id: "r2" });
    t.transport.handlers["terminal.list"] = () => [run("r2")];
    expect(await t.controller.runScript("w1", "run")).toBe("r2");
    expect(t.store.getState().terminals.r2).toMatchObject({ title: "Run", workspace_id: "w1", alive: true });
    // Shown, it is not kept as ended: the new one takes its place.
    expect(t.store.getState().terminals.r1).toBeUndefined();
    const req = t.transport.requests.find((r) => r.op === "workspace.run_script");
    expect(req?.params).toEqual({ workspace_id: "w1", script: "run" });
    expect(req?.options?.mutating).toBe(true);
  });

  it("commits once, as a mutation", async () => {
    const t = await live();
    t.transport.handlers["git.commit"] = () => ({ committed_files: 2 });
    expect(await t.controller.commit("w1", "msg", ["a", "b"])).toBe(2);
    expect(t.transport.requests.find((r) => r.op === "git.commit")?.options?.mutating).toBe(true);
  });
});

const CLAUDE_MODES: ModesOption = {
  current: "default",
  ask_first: "default",
  values: [
    { value: "default", label: "Manual", description: null, kind: "standard" },
    { value: "plan", label: "Plan", description: null, kind: "plan" },
    { value: "bypassPermissions", label: "Bypass permissions", description: null, kind: "full_access" },
  ],
};
const GEMINI_MODES: ModesOption = {
  current: "yolo",
  ask_first: "default",
  values: ["default", "autoEdit", "yolo"].map((v) => ({ value: v, label: v, description: null, kind: null })),
};
const compatWith = (capabilities: string[]): Compatibility => ({ status: "compatible", hostRevision: 71, capabilities });

describe("speed", () => {
  const SPEED = { current: "off", values: [{ value: "off", label: "Standard", description: null }, { value: "fast", label: "Fast", description: null }] };

  it("follows the agent's own speed in option events", () => {
    const v = reduceSession(initialSessionView("s1"), {
      type: "event",
      event: { session_id: "s1", seq: 2, type: "session.options", payload: { options: { model: null, effort: null, speed: SPEED } } },
    });
    expect(v.options?.speed?.values.map((x) => x.label)).toEqual(["Standard", "Fast"]);
  });

  it("offers each model's own speeds, and none for a model not run here", () => {
    const agent = {
      agent: "codex",
      name: "Codex",
      available: true,
      reason: null,
      support: "supported",
      adapter: null,
      options: { model: null, effort: null, speed: SPEED },
      effort_by_model: {},
      speed_by_model: { "gpt-5.5": SPEED, mini: null },
      commands: null,
    } as AgentSummary;
    expect(speedFor(agent, "gpt-5.5")).toEqual(SPEED);
    expect(speedFor(agent, "mini")).toBeNull();
    // A model not run here: its speeds are unknown, so none is offered.
    expect(speedFor(agent, "new")).toBeNull();
    expect(speedFor(agent, null)).toEqual(SPEED);
    expect(speedFor({ ...agent, speed_by_model: undefined, options: { model: null, effort: null } }, "x")).toBeNull();
  });
});

describe("native modes", () => {
  it("follows option events with the agent's own modes", () => {
    const v = reduceSession(initialSessionView("s1"), {
      type: "event",
      event: {
        session_id: "s1",
        seq: 2,
        type: "session.options",
        payload: { options: { model: null, effort: null, modes: CLAUDE_MODES, plan: null } },
      },
    });
    expect(v.options?.modes?.current).toBe("default");
  });

  it("shows modes only on a Host that has them", () => {
    const options: SessionOptions = { model: null, effort: null, modes: CLAUDE_MODES };
    expect(modesOf(options, compatWith(["session.native_modes"]))).toEqual(CLAUDE_MODES);
    expect(modesOf(options, compatWith([]))).toBeNull();
  });

  it("knows a full-access mode by its kind only", () => {
    expect(isFullAccess(CLAUDE_MODES)).toBe(false);
    expect(isFullAccess(CLAUDE_MODES, "bypassPermissions")).toBe(true);
    expect(isFullAccess(GEMINI_MODES)).toBe(false); // untagged yolo: no warning
    expect(modeOfKind(CLAUDE_MODES, MODE_KIND.standard)?.value).toBe("default");
    expect(modeOfKind(GEMINI_MODES, MODE_KIND.standard)).toBeNull();
    expect(currentMode(GEMINI_MODES)?.value).toBe("yolo");
  });

  it("names the mode that asks first as the Host does", () => {
    const codex: ModesOption = {
      current: "agent-full-access",
      ask_first: "workspace-write",
      values: ["read-only", "workspace-write", "agent-full-access"].map((v) => ({ value: v, label: v, description: null, kind: v === "agent-full-access" ? "full_access" : "standard" })),
    };
    expect(askFirstMode(codex)?.value).toBe("workspace-write");
    expect(askFirstMode({ ...codex, ask_first: null })).toBeNull();
    expect(askFirstMode(null)).toBeNull();
  });
});
