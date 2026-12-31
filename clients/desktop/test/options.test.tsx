import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostClient,
  HostController,
  ZwiimClientError,
  type ModesOption,
  type SessionOptions,
  type SessionSnapshot,
} from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { agentChoices, rememberAgentChoices } from "@/lib/prefs";
import { FullAccessBanner, PlanBanner } from "@/panels/OptionsBar";
import { newSessionOptions, SessionPanel, type NewChatSeed } from "@/panels/SessionPanel";
import { hint, shortcut } from "@/lib/shortcuts";
import { FakeTransport, tick } from "./fakes";

afterEach(cleanup);

const CLAUDE_MODES: ModesOption = {
  current: "default",
  ask_first: "default",
  values: [
    { value: "default", label: "Manual", description: "Asks before edits", kind: "standard" },
    { value: "plan", label: "Plan", description: "Plans, edits nothing", kind: "plan" },
    { value: "bypassPermissions", label: "Bypass permissions", description: null, kind: "full_access" },
  ],
};
const GEMINI_MODES: ModesOption = {
  current: "yolo",
  ask_first: "default",
  values: ["default", "autoEdit", "yolo"].map((v) => ({ value: v, label: v, description: null, kind: null })),
};

const opts = (mode = "default", model = "sonnet"): SessionOptions => ({
  model: {
    current: model,
    values: [
      { value: "sonnet", label: "Sonnet", description: null },
      { value: "opus", label: "Opus", description: null },
    ],
  },
  effort: { current: "low", values: [{ value: "low", label: "Low", description: null }, { value: "high", label: "High", description: null }] },
  modes: { ...CLAUDE_MODES, current: mode },
});

const codexOptions = (): SessionOptions => ({
  model: {
    current: "gpt-5.5",
    values: [
      { value: "gpt-5.5", label: "GPT-5.5", description: null },
      { value: "gpt-5.5-mini", label: "GPT-5.5 mini", description: null },
    ],
  },
  effort: { current: "medium", values: [{ value: "medium", label: "Medium", description: null }, { value: "high", label: "High", description: null }] },
  modes: {
    current: "workspace-write",
    ask_first: "workspace-write",
    values: [
      { value: "workspace-write", label: "Workspace access", description: null, kind: "standard" },
      { value: "agent-full-access", label: "Full access", description: null, kind: "full_access" },
    ],
  },
  plan: false,
});

const snapshot = (options: SessionOptions, status = "connected"): SessionSnapshot => ({
  status: status as SessionSnapshot["status"],
  live_message: null,
  tool_calls: [],
  pending_request: null,
  pending_user_message: null,
  last_error: null,
  usage: null,
  options,
  commands: [],
});

const chip = () => screen.getByRole("button", { name: /^[^,]+ mode, / }) as HTMLButtonElement;
const composerBox = () => screen.getByTestId("composer").querySelector("textarea")!;
const dialog = () => screen.getByRole("dialog", { name: "Agent, model and mode" });

/** Opens the picker and a setting's side menu, and returns its value named `item`. */
function pick(row: "Thinking" | "Mode", item: string) {
  if (!screen.queryByRole("dialog", { name: "Agent, model and mode" })) fireEvent.click(chip());
  if (!within(dialog()).queryByRole("menu", { name: row }))
    fireEvent.click(within(dialog()).getByRole("button", { name: new RegExp(`^${row}: `) }));
  const menu = within(dialog()).getByRole("menu", { name: row });
  return within(menu).getAllByRole("menuitemradio").find((r) => r.getAttribute("aria-label") === item) ?? null;
}

/** Opens the picker and picks the agent's mode labelled `label`. */
function pickMode(label: string) {
  fireEvent.click(pick("Mode", label)!);
}

/** Opens the picker and returns the model row whose name starts with `name`. */
function model(name: string) {
  if (!screen.queryByRole("dialog", { name: "Agent, model and mode" })) fireEvent.click(chip());
  return within(screen.getByRole("listbox", { name: /models$/ })).getAllByRole("option", { name: new RegExp(`^${name}`) }).at(-1)!;
}

describe("plan banner", () => {
  it("says the agent is planning and leaves plan for the ask-first mode", () => {
    const onChange = vi.fn();
    render(<PlanBanner modes={{ ...CLAUDE_MODES, current: "plan" }} plan={null} disabled={false} onChange={onChange} />);
    expect(screen.getByTestId("plan-banner").textContent).toContain(
      "Plan — the agent writes a plan for you to approve before it changes anything.",
    );
    fireEvent.click(screen.getByText("Leave plan"));
    expect(onChange).toHaveBeenCalledWith({ mode_id: "default" });
  });

  it("leaves Codex's plan by its switch", () => {
    const onChange = vi.fn();
    render(<PlanBanner modes={CLAUDE_MODES} plan={true} disabled={false} onChange={onChange} />);
    fireEvent.click(screen.getByText("Leave plan"));
    expect(onChange).toHaveBeenCalledWith({ plan: false });
  });

  it("shows nothing outside plan, and gives way to the full-access note", () => {
    const { rerender } = render(<PlanBanner modes={CLAUDE_MODES} plan={false} disabled={false} onChange={vi.fn()} />);
    expect(screen.queryByTestId("plan-banner")).toBeNull();
    rerender(<PlanBanner modes={{ ...CLAUDE_MODES, current: "bypassPermissions" }} plan={true} disabled={false} onChange={vi.fn()} />);
    expect(screen.queryByTestId("plan-banner")).toBeNull();
  });
});

describe("full access banner", () => {
  it("only tells a screen reader over a docked composer, where the chip shows it", () => {
    render(<FullAccessBanner modes={{ ...CLAUDE_MODES, current: "bypassPermissions" }} disabled={false} quiet onChange={vi.fn()} />);
    expect(screen.getByRole("status").className).toBe("sr-only");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("makes the agent's full-access mode obvious and easy to leave", () => {
    const onChange = vi.fn();
    render(<FullAccessBanner modes={{ ...CLAUDE_MODES, current: "bypassPermissions" }} disabled={false} onChange={onChange} />);
    expect(screen.getByTestId("full-access-banner").textContent).toContain(
      "Bypass permissions — the agent runs commands and edits files without asking.",
    );
    fireEvent.click(screen.getByText("Ask first again"));
    expect(onChange).toHaveBeenCalledWith({ mode_id: "default" });
  });

  it("asks first again in the mode the Host names, not the first standard one", () => {
    const onChange = vi.fn();
    const codex: ModesOption = {
      current: "agent-full-access",
      ask_first: "workspace-write",
      values: [
        { value: "read-only", label: "Read-only", description: null, kind: "standard" },
        { value: "workspace-write", label: "Workspace access", description: null, kind: "standard" },
        { value: "agent-full-access", label: "Full access", description: null, kind: "full_access" },
      ],
    };
    render(<FullAccessBanner modes={codex} disabled={false} onChange={onChange} />);
    fireEvent.click(screen.getByText("Ask first again"));
    expect(onChange).toHaveBeenCalledWith({ mode_id: "workspace-write" });
  });

  it("says nothing for a mode the agent did not tag full access", () => {
    render(<FullAccessBanner modes={GEMINI_MODES} disabled={false} onChange={() => {}} />);
    expect(screen.queryByTestId("full-access-banner")).toBeNull();
  });
});

describe("new session options", () => {
  it("starts in the mode the Host shows, and sends a mode only when picked", () => {
    const rem = { model: "opus", effort: "gone" };
    const a = newSessionOptions(opts(), rem, {});
    expect(a.request).toEqual({ model: "opus", effort: "low" });
    expect(a.request.mode_id).toBeUndefined();
    expect(a.shown.modes?.current).toBe("default");
    const b = newSessionOptions(opts(), { model: null, effort: null }, { mode_id: "plan", effort: "high" });
    expect(b.request).toEqual({ model: "sonnet", effort: "high", mode_id: "plan" });
    expect(b.shown.modes?.current).toBe("plan");
    // A mode the agent does not offer is never requested.
    expect(newSessionOptions(opts(), rem, { mode_id: "gone" }).request.mode_id).toBeUndefined();
    // Codex's plan switch is sent only when flipped.
    expect(newSessionOptions(codexOptions(), rem, {}).request.plan).toBeUndefined();
    expect(newSessionOptions(codexOptions(), rem, { plan: true }).request.plan).toBe(true);
  });

  it("starts at the agent's default speed, and sends one only when picked", () => {
    const speed = { current: "fast", values: [{ value: "off", label: "Standard", description: null }, { value: "fast", label: "Fast", description: null }] };
    const withSpeed = { ...codexOptions(), speed };
    const rem = { model: null, effort: null };
    // The Host's start speed (here its prediction, Fast) is what shows.
    const plain = newSessionOptions(withSpeed, rem, {});
    expect(plain.shown.speed?.current).toBe("fast");
    expect(plain.request.speed).toBeUndefined();
    expect(newSessionOptions(withSpeed, rem, { speed: "fast" }).request.speed).toBe("fast");
    expect(newSessionOptions(withSpeed, rem, { speed: "off" }).shown.speed?.current).toBe("off");
    expect(newSessionOptions(withSpeed, rem, { speed: "gone" }).request.speed).toBeUndefined();
    // The chosen model's own speeds; none on a model without them.
    const none = newSessionOptions(withSpeed, rem, { speed: "fast" }, undefined, undefined, undefined, () => null);
    expect(none.shown.speed).toBeNull();
    expect(none.request.speed).toBeUndefined();
  });

  it("offers the chosen model's own effort, and none on a model without one", () => {
    const high = { current: "high", values: [{ value: "high", label: "High", description: null }] };
    const effortOn = (model: string | null) => (model === "opus" ? null : high);
    const opus = newSessionOptions(opts(), { model: "opus", effort: "low" }, {}, effortOn);
    expect(opus.shown.effort).toBeNull();
    expect(opus.request).toEqual({ model: "opus" });
    const sonnet = newSessionOptions(opts(), { model: "opus", effort: "low" }, { model: "sonnet" }, effortOn);
    expect(sonnet.request).toEqual({ model: "sonnet", effort: "high" });
  });

  it("starts fast mode as picked, else as last chosen on the model, and sends none where the model offers none", () => {
    const fastOn = (model: string | null) => (model === "opus" ? null : false);
    const sonnet = newSessionOptions(opts(), { model: null, effort: null }, {}, undefined, undefined, fastOn);
    expect(sonnet.shown.fast).toBe(false);
    expect(sonnet.request.fast).toBe(false);
    expect(newSessionOptions(opts(), { model: null, effort: null }, { fast: true }, undefined, undefined, fastOn).request.fast).toBe(true);
    const opus = newSessionOptions(opts(), { model: "opus", effort: null }, { fast: true }, undefined, undefined, fastOn);
    expect(opus.shown.fast).toBeNull();
    expect("fast" in opus.request).toBe(false);
  });

  it("prefers picks, then the Host's defaults, then what this client remembered", () => {
    const remembered = { model: "sonnet", effort: "high" };
    // The Host's default mode is already its listed current one, and the Host applies it on start.
    const host = { model: "opus", effort: "low", mode_id: "plan" };
    expect(newSessionOptions(opts("plan"), remembered, {}, undefined, host).request).toEqual({
      model: "opus",
      effort: "low",
    });
    expect(newSessionOptions(opts("plan"), remembered, {}, undefined, host).shown.modes?.current).toBe("plan");
    expect(newSessionOptions(opts(), remembered, { model: "sonnet", mode_id: "bypassPermissions" }, undefined, host).request).toEqual({
      model: "sonnet",
      effort: "low",
      mode_id: "bypassPermissions",
    });
    // A Host default the agent no longer offers falls through to the remembered choice.
    const gone = { model: "haiku", effort: null };
    expect(newSessionOptions(opts(), { model: "opus", effort: null }, {}, undefined, gone).request.model).toBe("opus");
    // No new chat defaults to full access.
    expect(newSessionOptions(opts(), remembered, {}, undefined, gone).request.mode_id).toBeUndefined();
  });

  it("sends the chosen options with the first message", async () => {
    rememberAgentChoices("claude_code", { model: "opus" });
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => [
      { agent: "claude_code", name: "Claude Code", available: true, reason: null, support: "supported", options: opts() },
    ];
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />
      </HostProvider>,
    );
    await tick();
    expect(chip().getAttribute("aria-label")).toContain("Opus");
    pickMode("Plan");
    expect(chip().getAttribute("aria-label")).toBe("Plan mode, Claude Code, Opus, Low effort");
    const box = screen.getByPlaceholderText(/^Describe the task/);
    fireEvent.change(box, { target: { value: "go" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await tick();
    expect(t.calls.find((c) => c.op === "session.start")!.params.options).toEqual({ model: "opus", effort: "low", mode_id: "plan" });
    controller.dispose();
  });

  it("shows an agent's options once the host has learned them", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let learned = false;
      const t = new FakeTransport();
      t.handlers["agent.list"] = () => [
        {
          agent: "codex",
          name: "Codex",
          available: true,
          reason: null,
          support: "supported",
          options: learned ? opts() : null,
        },
      ];
      const client = new HostClient({ transport: t });
      const controller = new HostController(client);
      client.start();
      await tick();
      render(
        <HostProvider value={controller}>
          <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} />
        </HostProvider>,
      );
      await tick();
      expect(screen.queryByRole("button", { name: /mode, / })).toBeNull();
      learned = true;
      await act(async () => vi.advanceTimersByTime(2000));
      await tick();
      expect(chip().getAttribute("aria-label")).toContain("Sonnet");
      const polls = t.calls.filter((c) => c.op === "agent.list").length;
      await act(async () => vi.advanceTimersByTime(10_000));
      expect(t.calls.filter((c) => c.op === "agent.list").length).toBe(polls);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  const codex = (options: SessionOptions | null = codexOptions()) => ({
    agent: "codex",
    name: "Codex",
    available: true,
    reason: null,
    support: "supported",
    options,
  });
  const claude = () => ({ agent: "claude_code", name: "Claude Code", available: true, reason: null, support: "supported", options: opts() });

  async function newSession(agents: object[], newChat: NewChatSeed | null = null) {
    const t = new FakeTransport();
    t.handlers["agent.list"] = () => agents;
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <SessionPanel workspaceId="w1" sessionId={null} onSessionStarted={() => {}} newChat={newChat} />
      </HostProvider>,
    );
    await tick();
    return { t, controller };
  }

  it("starts a new chat the picker asked for with that agent and its picks", async () => {
    const { t, controller } = await newSession([claude(), codex()], {
      agent: "codex",
      request: { model: "gpt-5.5-mini", effort: "high", mode_id: "workspace-write" },
    });
    expect(chip().getAttribute("aria-label")).toBe("Workspace access mode, Codex, GPT-5.5 mini, High effort");
    // Applied as a pick is: remembered for Codex too.
    expect(agentChoices("codex")).toEqual({ model: "gpt-5.5-mini", effort: "high" });
    const params = await send(t);
    expect(params.agent).toBe("codex");
    expect(params.options).toEqual({ model: "gpt-5.5-mini", effort: "high" });
    controller.dispose();
  });

  async function send(t: FakeTransport) {
    const box = screen.getByPlaceholderText(/^Describe the task/);
    fireEvent.change(box, { target: { value: "go" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await tick();
    return t.calls.find((c) => c.op === "session.start")!.params;
  }

  it("starts another agent with the model and effort picked in the picker", async () => {
    // Stale per-agent choices must not win over the pick.
    rememberAgentChoices("codex", { model: "gpt-5.5-mini", effort: "low" });
    const { t, controller } = await newSession([claude(), codex()]);
    fireEvent.click(chip());
    fireEvent.click(within(within(dialog()).getByRole("group", { name: "Agents" })).getByRole("button", { name: /^Codex/ }));
    fireEvent.click(model("GPT-5\\.5,"));
    expect(chip().getAttribute("aria-label")).toBe("Workspace access mode, Codex, GPT-5.5, Medium effort");
    const params = await send(t);
    expect(params.agent).toBe("codex");
    expect(params.options).toEqual({ model: "gpt-5.5", effort: "medium" });
    controller.dispose();
  });

  it("starts a model with the effort its row shows, not an earlier effort pick", async () => {
    const efforts = (current: string) => ({
      current,
      values: ["low", "medium", "high", "max"].map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1), description: null })),
    });
    const agent = {
      ...claude(),
      options: { ...opts(), effort: efforts("medium") },
      effort_by_model: { sonnet: efforts("medium"), opus: efforts("high") },
    };
    const { t, controller } = await newSession([agent]);
    fireEvent.click(pick("Thinking", "Max")!);
    expect(chip().getAttribute("aria-label")).toContain("Max effort");
    fireEvent.click(model("Opus"));
    expect(chip().getAttribute("aria-label")).toBe("Manual mode, Claude Code, Opus, High effort");
    const params = await send(t);
    expect(params.options).toEqual({ model: "opus", effort: "high" });
    controller.dispose();
  });

  it("starts an agent the host has not learned yet with the host's defaults", async () => {
    const { t, controller } = await newSession([claude(), codex(null)]);
    fireEvent.click(chip());
    fireEvent.click(within(within(dialog()).getByRole("group", { name: "Agents" })).getByRole("button", { name: /^Codex/ }));
    expect(within(screen.getByRole("listbox", { name: /models$/ })).getByText("Learning its models…")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("listbox", { name: /models$/ })).getByRole("option"));
    const params = await send(t);
    expect(params.agent).toBe("codex");
    expect(params.options).toBeUndefined();
    controller.dispose();
  });

  it("never selects an unavailable agent", async () => {
    const gone = { ...codex(null), available: false, reason: "not_installed" };
    const { t, controller } = await newSession([claude(), gone]);
    fireEvent.click(chip());
    fireEvent.click(within(within(dialog()).getByRole("group", { name: "Agents" })).getByRole("button", { name: /^Codex/ }));
    const list = within(screen.getByRole("listbox", { name: /models$/ }));
    expect(list.getByText(/not installed/)).toBeTruthy();
    expect(list.queryAllByRole("option")).toEqual([]);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search models, agents and settings" }), { key: "Enter" });
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect((await send(t)).agent).toBe("claude_code");
    controller.dispose();
  });

  it("opens the picker from the composer with Command .", async () => {
    const { controller } = await newSession([claude()]);
    const box = screen.getByPlaceholderText(/^Describe the task/);
    fireEvent.keyDown(box, { key: ".", ctrlKey: true });
    expect(dialog()).toBeTruthy();
    fireEvent.keyDown(within(dialog()).getByRole("combobox", { name: "Search models, agents and settings" }), { key: ".", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Agent, model and mode" })).toBeNull();
    expect(document.activeElement).toBe(chip());
    controller.dispose();
  });

  it("cycles effort and mode from the composer in a new session", async () => {
    const { controller } = await newSession([claude()]);
    const box = screen.getByPlaceholderText(/^Describe the task/);
    fireEvent.keyDown(box, { key: ">", code: "Period", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    expect(chip().getAttribute("aria-label")).toBe("Plan mode, Claude Code, Sonnet, High effort");
    controller.dispose();
  });
});

describe("open session options", () => {
  async function open(t: FakeTransport) {
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <SessionPanel workspaceId="w1" sessionId="s1" onSessionStarted={() => {}} />
      </HostProvider>,
    );
    await tick();
    const frame = (f: object) => act(async () => t.frame({ subscription_id: "sub-1", session_id: "s1", ...f } as never));
    return { controller, frame };
  }

  it("changes options between turns only", async () => {
    const t = new FakeTransport();
    t.handlers["session.set_options"] = (p) => ({ session_id: "s1", options: opts("default", p.model) });
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts(), "prompting") });
    // The agent's options live in the composer, next to send/stop.
    expect(screen.getByTestId("composer").contains(chip())).toBe(true);
    expect(within(screen.getByTestId("composer")).getByLabelText("Stop agent")).toBeTruthy();
    expect(chip().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("composer").textContent).toContain("between turns");
    fireEvent.click(chip());
    expect(screen.queryByRole("dialog", { name: "Agent, model and mode" })).toBeNull();
    await frame({ type: "event", event: { session_id: "s1", seq: 2, type: "agent.turn_complete", payload: { stop_reason: "end_turn" } } });
    await frame({ type: "event", event: { session_id: "s1", seq: 3, type: "agent.status", payload: { status: "connected" } } });
    expect(chip().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(model("Opus"));
    await tick();
    expect(t.calls.find((c) => c.op === "session.set_options")!.params).toEqual({ session_id: "s1", model: "opus" });
    expect(chip().getAttribute("aria-label")).toContain("Opus");
    controller.dispose();
  });

  it("says Plan on the chip while Codex's plan switch is on", async () => {
    const { controller, frame } = await open(new FakeTransport());
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot({ ...opts(), plan: true } as never, "idle") });
    expect(chip().getAttribute("aria-label")).toMatch(/^Plan mode, /);
    controller.dispose();
  });

  it("wears the plan colour and note while the agent plans, and leaves plan from the note", async () => {
    const t = new FakeTransport();
    t.handlers["session.set_options"] = () => ({ session_id: "s1", options: opts("default") });
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts("plan"), "idle") });
    const composer = screen.getByTestId("composer");
    expect(composer.className).toContain("ring-plan/50");
    expect(within(composer).getByTestId("plan-banner")).toBeTruthy();
    fireEvent.click(within(composer).getByText("Leave plan"));
    await tick();
    expect(t.calls.find((c) => c.op === "session.set_options")!.params).toEqual({ session_id: "s1", mode_id: "default" });
    expect(screen.queryByTestId("plan-banner")).toBeNull();
    expect(screen.getByTestId("composer").className).not.toContain("ring-plan/50");
    controller.dispose();
  });

  it("keeps focus on the stop confirm from the Stop button, and hands it back to the composer", async () => {
    const t = new FakeTransport();
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts(), "prompting") });
    // A click on Stop disables it while the confirm shows: focus goes to the confirm's Stop, where Esc reaches it.
    fireEvent.click(screen.getByLabelText("Stop agent"));
    const confirm = screen.getByTestId("confirm-cancel");
    expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "Stop" }));
    fireEvent.click(within(confirm).getByRole("button", { name: "Keep going" }));
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    expect(document.activeElement).toBe(within(screen.getByTestId("composer")).getByRole("textbox"));
    controller.dispose();
  });

  it("opens the picker with Command . and cycles effort and mode with Command Shift . and Shift Tab", async () => {
    const t = new FakeTransport();
    t.handlers["session.set_options"] = (p) => ({
      session_id: "s1",
      options: { ...opts(p.mode_id ?? "default"), effort: { ...opts().effort!, current: p.effort ?? "low" } },
    });
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts()) });
    const box = composerBox();
    fireEvent.keyDown(box, { key: ".", ctrlKey: true });
    expect(dialog()).toBeTruthy();
    fireEvent.keyDown(dialog(), { key: "Escape" });
    fireEvent.keyDown(box, { key: ">", code: "Period", ctrlKey: true, shiftKey: true });
    await tick();
    expect(t.calls.filter((c) => c.op === "session.set_options").at(-1)!.params).toEqual({ session_id: "s1", effort: "high" });
    fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    await tick();
    expect(t.calls.filter((c) => c.op === "session.set_options").at(-1)!.params).toEqual({ session_id: "s1", mode_id: "plan" });
    controller.dispose();
  });

  it("no longer cycles effort with Command Shift /", async () => {
    const t = new FakeTransport();
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts()) });
    fireEvent.keyDown(composerBox(), { key: "?", code: "Slash", ctrlKey: true, shiftKey: true });
    await tick();
    expect(t.calls.some((c) => c.op === "session.set_options")).toBe(false);
    controller.dispose();
  });

  it("reads every composer combo from the registry", () => {
    expect(shortcut("model-picker").combo).toBe("Mod+.");
    expect(shortcut("cycle-mode").combo).toBe("Shift+Tab");
    expect(shortcut("cycle-effort").combo).toBe("Mod+Shift+.");
    expect(shortcut("stop-agent").combo).toBe("Escape");
    expect(shortcut("attach").combo).toBe("Mod+U");
    expect(hint("cycle-effort")).toMatch(/\.$/);
  });

  it("refuses the cycling keys mid-turn", async () => {
    const t = new FakeTransport();
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts(), "prompting") });
    const box = composerBox();
    fireEvent.keyDown(box, { key: ">", code: "Period", ctrlKey: true, shiftKey: true });
    expect(screen.getByTestId("options-error").textContent).toBe("Options change between turns");
    // The message goes when the turn ends.
    await frame({ type: "event", event: { session_id: "s1", seq: 2, type: "agent.turn_complete", payload: { stop_reason: "end_turn" } } });
    await frame({ type: "event", event: { session_id: "s1", seq: 3, type: "agent.status", payload: { status: "connected" } } });
    expect(screen.queryByTestId("options-error")).toBeNull();
    await frame({ type: "snapshot", epoch: "e", event_seq: 4, snapshot: snapshot(opts(), "prompting") });
    fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    fireEvent.keyDown(box, { key: ".", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Agent, model and mode" })).toBeNull();
    expect(t.calls.some((c) => c.op === "session.set_options")).toBe(false);
    controller.dispose();
  });

  it("closes the open picker when the host locks options, and sends nothing", async () => {
    const t = new FakeTransport();
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts()) });
    fireEvent.click(chip());
    expect(dialog()).toBeTruthy();
    await frame({ type: "snapshot", epoch: "e", event_seq: 2, snapshot: snapshot(opts(), "prompting") });
    expect(screen.queryByRole("dialog", { name: "Agent, model and mode" })).toBeNull();
    expect(document.activeElement).toBe(chip());
    expect(t.calls.some((c) => c.op === "session.set_options")).toBe(false);
    controller.dispose();
  });

  it("reports an unavailable option and keeps the agent's value", async () => {
    const t = new FakeTransport();
    t.handlers["session.set_options"] = () => {
      throw new ZwiimClientError("option_unavailable", "not offered", 422, { option: "model", value: "opus" });
    };
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts()) });
    fireEvent.click(model("Opus"));
    await tick();
    expect(screen.getByTestId("options-error").textContent).toContain("does not offer opus");
    expect(chip().getAttribute("aria-label")).toContain("Sonnet");
    controller.dispose();
  });

  it("shows no options while the agent has not reported any", async () => {
    const t = new FakeTransport();
    const { controller, frame } = await open(t);
    await frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: { ...snapshot(opts()), options: null } });
    expect(screen.queryByRole("button", { name: /mode, / })).toBeNull();
    controller.dispose();
  });

  describe("a fork", () => {
    const agents = () => [
      { agent: "claude_code", name: "Claude Code", available: true, reason: null, support: "supported", options: opts() },
      { agent: "codex", name: "Codex", available: true, reason: null, support: "supported", options: codexOptions() },
    ];

    async function fork(t: FakeTransport, turns: unknown[] = []) {
      t.handlers["agent.list"] = agents;
      t.handlers["session.list"] = () => [{ session_id: "s1", workspace_id: "w1", agent: "claude_code", title: "Fork of Old work" }];
      t.handlers["session.history"] = (p) => ({ session_id: p.session_id, turns, forked_from: { session_id: "s0", title: "Old work" } });
      const opened = await open(t);
      await act(async () => {
        await opened.controller.refreshAgents();
        await opened.controller.refreshSessions("w1");
      });
      await opened.frame({ type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts(), "disconnected") });
      return opened;
    }

    it("moves to another agent before its first message", async () => {
      const t = new FakeTransport();
      t.handlers["session.set_agent"] = () => ({ session_id: "s1", options: codexOptions() });
      const { controller } = await fork(t);
      fireEvent.click(chip());
      fireEvent.click(within(within(dialog()).getByRole("group", { name: "Agents" })).getByRole("button", { name: /^Codex/ }));
      fireEvent.click(model("GPT-5\\.5,"));
      await tick();
      expect(t.calls.find((c) => c.op === "session.set_agent")!.params).toEqual({
        session_id: "s1",
        agent: "codex",
        options: { model: "gpt-5.5", effort: "medium" },
      });
      controller.dispose();
    });

    it("keeps its agent once it has run", async () => {
      const t = new FakeTransport();
      const said = { turn_id: "t1", role: "user", blocks: [{ type: "text", text: "go on" }], timestamp: "", completed_at: null, duration_ms: null, model: null, usage: null };
      const { controller } = await fork(t, [said]);
      fireEvent.click(chip());
      fireEvent.click(within(within(dialog()).getByRole("group", { name: "Agents" })).getByRole("button", { name: /^Codex/ }));
      expect(model("GPT-5\\.5,").getAttribute("aria-disabled")).toBe("true");
      controller.dispose();
    });
  });
});

describe("Esc stops the agent", () => {
  async function running(request = false) {
    const t = new FakeTransport();
    t.handlers["session.cancel"] = () => ({});
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <SessionPanel workspaceId="w1" sessionId="s1" onSessionStarted={() => {}} />
      </HostProvider>,
    );
    await tick();
    const base = snapshot(opts(), "prompting");
    await act(async () =>
      t.frame({
        subscription_id: "sub-1",
        session_id: "s1",
        type: "snapshot",
        epoch: "e",
        event_seq: 1,
        snapshot: request
          ? { ...base, pending_request: { kind: "plan_approval", request_id: "p1", plan_markdown: "1. do it" } }
          : base,
      } as never),
    );
    return { t, controller };
  }
  const cancels = (t: FakeTransport) => t.calls.filter((c) => c.op === "session.cancel");

  it("asks to stop a running turn, and stops on the button", async () => {
    const { t, controller } = await running();
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    expect(screen.getByTestId("confirm-cancel")).toBeTruthy();
    expect(cancels(t)).toHaveLength(0);
    fireEvent.click(screen.getByText("Stop"));
    await tick();
    expect(cancels(t)).toHaveLength(1);
    controller.dispose();
  });

  it("dismisses the confirm on a second Esc, from the box or the confirm", async () => {
    const { t, controller } = await running();
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    expect(screen.getByTestId("confirm-cancel")).toBeTruthy();
    fireEvent.keyDown(screen.getByText("Keep going"), { key: "Escape" });
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    await tick();
    expect(cancels(t)).toHaveLength(0);
    controller.dispose();
  });

  it("puts focus on Stop when Esc asks, so Enter confirms", async () => {
    const { t, controller } = await running();
    const box = composerBox();
    box.focus();
    fireEvent.keyDown(box, { key: "Escape" });
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(document.activeElement).toBe(stop);
    // Enter on a focused button clicks it.
    fireEvent.click(stop);
    await tick();
    expect(cancels(t)).toHaveLength(1);
    controller.dispose();
  });

  it("gives focus back to the box when Esc on the confirm takes it back", async () => {
    const { controller } = await running();
    const box = composerBox();
    box.focus();
    fireEvent.keyDown(box, { key: "Escape" });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    expect(document.activeElement).toBe(box);
    controller.dispose();
  });

  it("keeps the confirm while the stop is under way, Esc from the box included", async () => {
    const { t, controller } = await running();
    t.handlers["session.cancel"] = () => new Promise(() => {});
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await tick();
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    expect(screen.getByTestId("confirm-cancel")).toBeTruthy();
    controller.dispose();
  });

  it("leaves Esc alone while an approval card is open", async () => {
    const { t, controller } = await running(true);
    expect(screen.getByText(/do it/)).toBeTruthy();
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    expect(cancels(t)).toHaveLength(0);
    controller.dispose();
  });

  it("does nothing with no turn running", async () => {
    const t = new FakeTransport();
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    render(
      <HostProvider value={controller}>
        <SessionPanel workspaceId="w1" sessionId="s1" onSessionStarted={() => {}} />
      </HostProvider>,
    );
    await tick();
    await act(async () =>
      t.frame({ subscription_id: "sub-1", session_id: "s1", type: "snapshot", epoch: "e", event_seq: 1, snapshot: snapshot(opts()) } as never),
    );
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    controller.dispose();
  });

  it("leaves Esc to an open slash list, and the turn keeps running", async () => {
    const { t, controller } = await running();
    await act(async () =>
      t.frame({
        subscription_id: "sub-1",
        session_id: "s1",
        type: "event",
        event: {
          session_id: "s1",
          seq: 2,
          type: "session.commands",
          payload: { commands: [{ name: "review", description: "Review", hint: null }] },
        },
      } as never),
    );
    fireEvent.change(composerBox(), { target: { value: "/" } });
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    // The list is gone, so the next Esc asks to stop.
    fireEvent.keyDown(composerBox(), { key: "Escape" });
    expect(screen.getByTestId("confirm-cancel")).toBeTruthy();
    expect(cancels(t)).toHaveLength(0);
    controller.dispose();
  });

  it("leaves Esc to anything that already handled it", async () => {
    const { t, controller } = await running();
    const box = composerBox();
    const claim = (e: Event) => e.preventDefault();
    box.addEventListener("keydown", claim);
    fireEvent.keyDown(box, { key: "Escape" });
    box.removeEventListener("keydown", claim);
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    expect(cancels(t)).toHaveLength(0);
    controller.dispose();
  });

  it("does not stop from a key pressed elsewhere in the composer", async () => {
    const { controller } = await running();
    fireEvent.keyDown(screen.getByLabelText("Stop agent"), { key: "Escape" });
    expect(screen.queryByTestId("confirm-cancel")).toBeNull();
    controller.dispose();
  });
});
