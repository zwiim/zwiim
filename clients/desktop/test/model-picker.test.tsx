import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSummary, ChoiceOption, OptionValue, SessionMode, SessionOptions } from "@zwiim/sdk";
import { favoriteModels, modelFast, rememberModelEffort, rememberModelFast, toggleFavoriteModel } from "@/lib/prefs";
import { modelEffort } from "@/lib/prefs";
import { alignsEnd, ModelPicker } from "@/panels/ModelPicker";
import { OpenSettingsContext } from "@/settings/open";

afterEach(cleanup);

const v = (value: string, label = value): OptionValue => ({ value, label, description: null });
const choice = (current: string, values: OptionValue[]): ChoiceOption => ({ current, values });

const CLAUDE_EFFORT = [v("low", "Low"), v("medium", "Medium"), v("high", "High"), v("xhigh", "Extra high"), v("max", "Max"), v("ultracode", "Ultracode")];
const SONNET_EFFORT = [v("low", "Low"), v("medium", "Medium"), v("high", "High"), v("max", "Max")];
const CODEX_EFFORT = [v("minimal", "Minimal"), v("low", "Low"), v("medium", "Medium"), v("high", "High")];

function agent(id: string, name: string, extra: Partial<AgentSummary> = {}): AgentSummary {
  return {
    agent: id,
    name,
    available: true,
    reason: null,
    support: "supported",
    adapter: null,
    options: null,
    effort_by_model: {},
    commands: null,
    ...extra,
  };
}

const claudeModels = choice("sonnet", [
  { value: "opus", label: "Opus", description: "Most capable" },
  { value: "sonnet", label: "Sonnet", description: "Everyday coding" },
  { value: "haiku", label: "Haiku", description: "Quick edits" },
]);

function claudeOptions(model = "sonnet", mode: SessionMode = "normal", available: SessionMode[] = ["normal", "plan", "unattended"]): SessionOptions {
  const effort = model === "opus" ? choice("high", CLAUDE_EFFORT) : model === "sonnet" ? choice("medium", SONNET_EFFORT) : null;
  return {
    model: { ...claudeModels, current: model },
    effort,
    mode: { current: mode, label: "", available },
  };
}

const AGENTS: AgentSummary[] = [
  agent("claude_code", "Claude Code", {
    options: claudeOptions(),
    effort_by_model: { opus: choice("high", CLAUDE_EFFORT), sonnet: choice("medium", SONNET_EFFORT), haiku: null },
  }),
  agent("codex", "Codex", {
    options: {
      model: choice("gpt-5.5", [v("gpt-5.5", "GPT-5.5"), v("gpt-5.5-mini", "GPT-5.5 mini")]),
      effort: choice("medium", CODEX_EFFORT),
      mode: { current: "normal", label: "", available: ["normal", "unattended"] },
    },
  }),
  agent("open_code", "OpenCode", {
    support: "experimental",
    options: {
      model: choice(
        "anthropic/claude-sonnet-5.5",
        ["anthropic/claude-sonnet-5.5", "openai/gpt-5.5", "google/gemini-3-pro", "deepseek/deepseek-v4", "qwen/qwen3-coder", "moonshot/kimi-k3", "x-ai/grok-5", "mistral/devstral-2", "zai/glm-5"].map((m) => v(m)),
      ),
      effort: null,
      mode: { current: "normal", label: "", available: ["normal", "plan"] },
    },
  }),
  agent("gemini", "Gemini CLI", { available: false, reason: "not installed" }),
];

interface Props {
  agents?: AgentSummary[];
  options?: SessionOptions;
  started?: boolean;
  disabled?: boolean;
  onChange?: (r: object) => void;
  onAgent?: (agent: string, r: object) => void;
}

function picker(p: Props = {}) {
  return (
    <ModelPicker
      agents={p.agents ?? AGENTS}
      agent="claude_code"
      options={p.options ?? claudeOptions()}
      started={p.started ?? false}
      disabled={p.disabled ?? false}
      disabledReason="Options change between turns"
      onChange={p.onChange ?? (() => {})}
      onAgent={p.onAgent}
    />
  );
}

const chip = () => screen.getByRole("button", { name: / mode, |^Claude Code, (?!in use$)/ });
const dialog = () => screen.getByRole("dialog", { name: "Agent, model and mode" });
const search = () => within(dialog()).getByRole("combobox") as HTMLInputElement;
const open = () => {
  if (!screen.queryByRole("dialog", { name: "Agent, model and mode" })) fireEvent.click(chip());
  return dialog();
};
/** The browsed agent's models. */
const list = () => screen.getByRole("listbox", { name: /models$/ });
const option = (name: RegExp) => within(list()).getByRole("option", { name });
const names = () => within(list()).getAllByRole("option").map((o) => o.getAttribute("aria-label"));
const agentChip = (q: { name: string | RegExp }) => within(within(dialog()).getByRole("group", { name: "Agents" })).getByRole("button", q);
const effortRow = () => within(dialog()).getByRole("button", { name: /^Effort: / });
const modeRow = () => within(dialog()).getByRole("button", { name: /^Mode: / });
/** Opens the Mode or Effort side list and returns its entry for `item`. */
function side(row: "Mode" | "Effort", item: string) {
  open();
  fireEvent.click(row === "Mode" ? modeRow() : effortRow());
  return screen.queryByRole("menuitemradio", { name: new RegExp(`^${item}`) });
}

const rememberedEffort = (model: string) => modelEffort({ agent: "claude_code", model });

describe("model picker", () => {
  it("names the chip by mode, agent, model and effort", () => {
    render(picker());
    expect(chip().getAttribute("aria-label")).toBe("Ask mode, Claude Code, Sonnet, Medium effort");
    expect(chip().getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("hides what the agent does not offer", () => {
    render(picker({ options: { ...claudeOptions("sonnet", "normal", ["normal", "plan"]), effort: null } }));
    expect(chip().getAttribute("aria-label")).toBe("Ask mode, Claude Code, Sonnet");
    open();
    expect(effortRow().getAttribute("aria-label")).toBe("Effort: not offered");
    expect(effortRow().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(effortRow());
    expect(screen.queryByRole("menu", { name: "Effort" })).toBeNull();
    expect(side("Mode", "Auto")).toBeNull();
    expect(screen.getByRole("menuitemradio", { name: /^Plan/ })).toBeTruthy();
  });

  it("names an agent the list does not offer by its own name", () => {
    render(
      <ModelPicker
        agents={AGENTS.filter((a) => a.support === "supported")}
        agent="open_code"
        name="OpenCode"
        options={claudeOptions()}
        started
        disabled={false}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: /^Ask mode, OpenCode,/ })).toBeTruthy();
  });

  it("picks a model and sends only the model", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    open();
    fireEvent.click(option(/^Opus/));
    expect(onChange).toHaveBeenCalledTimes(1);
    // A new session sends the effort the row shows too.
    expect(onChange).toHaveBeenCalledWith({ model: "opus", effort: "high" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip());
    // The current model is no change.
    open();
    fireEvent.click(option(/^Sonnet/));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("fast mode", () => {
    const fastAgents = AGENTS.map((a) =>
      a.agent === "claude_code" ? { ...a, fast_by_model: { opus: true, sonnet: true, haiku: false } } : a,
    );
    const fastRow = () => within(dialog()).queryByRole("switch", { name: "Fast" });

    it("flips in place, remembered for the model, and marks the chip while on", () => {
      const onChange = vi.fn();
      const { rerender } = render(picker({ agents: fastAgents, options: { ...claudeOptions(), fast: false }, started: true, onChange }));
      expect(chip().getAttribute("aria-label")).not.toContain("fast");
      open();
      expect(fastRow()!.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(fastRow()!);
      expect(onChange).toHaveBeenCalledWith({ fast: true });
      expect(modelFast({ agent: "claude_code", model: "sonnet" })).toBe(true);
      expect(dialog()).toBeTruthy();
      rerender(picker({ agents: fastAgents, options: { ...claudeOptions(), fast: true }, started: true, onChange }));
      expect(chip().getAttribute("aria-label")).toBe("Ask mode, Claude Code, Sonnet, Medium effort, fast");
      expect(fastRow()!.getAttribute("aria-checked")).toBe("true");
    });

    it("is not offered where the model has none", () => {
      render(picker({ agents: fastAgents, options: claudeOptions("haiku") }));
      open();
      expect(fastRow()).toBeNull();
    });

    it("a picked model runs fast mode as last chosen there", () => {
      rememberModelFast({ agent: "claude_code", model: "opus" }, true);
      const onChange = vi.fn();
      render(picker({ agents: fastAgents, options: { ...claudeOptions(), fast: false }, started: true, onChange }));
      open();
      fireEvent.click(option(/^Opus/));
      expect(onChange).toHaveBeenCalledWith({ model: "opus", fast: true });
      onChange.mockClear();
      open();
      fireEvent.click(option(/^Haiku/));
      expect(onChange).toHaveBeenCalledWith({ model: "haiku" });
    });
  });

  it("keeps the panel inside the window: it hangs from the chip's right edge when there is no room to the right", () => {
    expect(alignsEnd({ left: 20, right: 200 }, 1280)).toBe(false);
    expect(alignsEnd({ left: 700, right: 880 }, 1000)).toBe(true);
    const rect = (left: number, right: number) =>
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left, right } as DOMRect);
    const spy = rect(window.innerWidth - 180, window.innerWidth - 20);
    render(picker());
    open();
    expect(dialog().getAttribute("data-align")).toBe("end");
    expect(dialog().parentElement!.className).toContain("right-0");
    spy.mockRestore();
    cleanup();
    rect(20, 200);
    render(picker());
    open();
    expect(dialog().getAttribute("data-align")).toBe("start");
    vi.restoreAllMocks();
  });

  it("sends only the model on a started session", () => {
    const onChange = vi.fn();
    render(picker({ onChange, started: true }));
    open();
    fireEvent.click(option(/^Opus/));
    expect(onChange).toHaveBeenCalledWith({ model: "opus" });
  });

  it("restores a model's remembered effort while the model offers it", () => {
    const onChange = vi.fn();
    rememberModelEffort({ agent: "claude_code", model: "opus" }, "max");
    render(picker({ onChange }));
    open();
    fireEvent.click(option(/^Opus/));
    expect(onChange).toHaveBeenLastCalledWith({ model: "opus", effort: "max" });
    rememberModelEffort({ agent: "claude_code", model: "opus" }, "turbo");
    open();
    fireEvent.click(option(/^Opus/));
    expect(onChange).toHaveBeenLastCalledWith({ model: "opus", effort: "high" });
  });

  it("shows an unlisted current model", () => {
    render(picker({ options: { ...claudeOptions(), model: { ...claudeModels, current: "sonnet-old" } } }));
    expect(chip().getAttribute("aria-label")).toContain("sonnet-old");
    open();
    expect(names().some((n) => n?.includes("in use"))).toBe(false);
  });

  it("closes when the options lock, and focus returns to the chip", () => {
    const onChange = vi.fn();
    const { rerender } = render(picker({ onChange }));
    side("Effort", "High");
    expect(screen.getByRole("menu", { name: "Effort" })).toBeTruthy();
    rerender(picker({ onChange, disabled: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(chip().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(chip());
    fireEvent.click(chip());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("opens and closes from its handle, and not while the options are locked", () => {
    const handle = createRef<{ toggle(): void }>();
    const props = { agents: AGENTS, agent: "claude_code", options: claudeOptions(), started: false, onChange: () => {} };
    const { rerender } = render(<ModelPicker {...props} disabled={false} handle={handle} />);
    act(() => handle.current!.toggle());
    expect(dialog()).toBeTruthy();
    act(() => handle.current!.toggle());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip());
    rerender(<ModelPicker {...props} disabled handle={handle} />);
    act(() => handle.current!.toggle());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Escape closes the side list first, then the panel, without changing anything", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    expect(side("Effort", "Medium")?.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(screen.getByRole("menu", { name: "Effort" }), { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Effort" })).toBeNull();
    expect(dialog()).toBeTruthy();
    expect(document.activeElement).toBe(effortRow());
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("opens a side list with ArrowRight and closes it with ArrowLeft", () => {
    render(picker());
    open();
    const row = effortRow();
    row.focus();
    fireEvent.keyDown(row, { key: "ArrowRight" });
    const menu = screen.getByRole("menu", { name: "Effort" });
    expect(document.activeElement).toBe(within(menu).getByRole("menuitemradio", { name: /^Medium/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(menu).getByRole("menuitemradio", { name: /^High/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.queryByRole("menu", { name: "Effort" })).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("picks an effort and remembers it for the model", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    fireEvent.click(side("Effort", "High")!);
    expect(onChange).toHaveBeenCalledWith({ effort: "high" });
    expect(screen.queryByRole("menu", { name: "Effort" })).toBeNull();
    expect(rememberedEffort("sonnet")).toBe("high");
  });

  it("switches to Auto directly, without a confirmation", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    fireEvent.click(side("Mode", "Auto")!);
    expect(onChange).toHaveBeenCalledWith({ mode: "unattended" });
    expect(screen.queryByRole("menu", { name: "Mode" })).toBeNull();
  });

  it("makes the Auto state obvious", () => {
    render(picker({ options: claudeOptions("sonnet", "unattended") }));
    expect(chip().getAttribute("aria-label")).toMatch(/^Auto mode, /);
  });

  it("switches plan on and off directly", () => {
    const onChange = vi.fn();
    const { rerender } = render(picker({ onChange }));
    fireEvent.click(side("Mode", "Plan")!);
    expect(onChange).toHaveBeenLastCalledWith({ mode: "plan" });
    rerender(picker({ onChange, options: claudeOptions("sonnet", "plan") }));
    fireEvent.click(side("Mode", "Ask")!);
    expect(onChange).toHaveBeenLastCalledWith({ mode: "normal" });
  });

  it("starts a new session's agent from another agent's model", () => {
    const onChange = vi.fn();
    const onAgent = vi.fn();
    render(picker({ onChange, onAgent }));
    open();
    fireEvent.click(agentChip({ name: /^Codex/ }));
    fireEvent.click(option(/^GPT-5\.5$/));
    expect(onAgent).toHaveBeenCalledWith("codex", { model: "gpt-5.5", effort: "medium" });
    expect(onChange).not.toHaveBeenCalled();
    expect(modelEffort({ agent: "codex", model: "gpt-5.5" })).toBeNull();
  });

  it("keeps a started session's agent: other agents' models are disabled", () => {
    const onAgent = vi.fn();
    render(picker({ started: true, onAgent }));
    open();
    fireEvent.click(agentChip({ name: /^Codex/ }));
    const row = option(/^GPT-5\.5$/);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("aria-description")).toBe("Start a new session to use Codex");
    fireEvent.click(row);
    expect(onAgent).not.toHaveBeenCalled();
  });

  it("lists the browsed agent's models in one list: name, purpose, in use; favorites first", () => {
    render(picker());
    open();
    expect(within(dialog()).queryAllByRole("group", { name: /Recent/ })).toEqual([]);
    expect(names()).toEqual(["Opus, Most capable", "Sonnet, Everyday coding, in use", "Haiku, Quick edits"]);
    // The model in use is highlighted on opening.
    expect(search().getAttribute("aria-activedescendant")).toBe(option(/^Sonnet/).id);
    expect(option(/^Sonnet/).getAttribute("aria-selected")).toBe("true");
    expect(option(/^Opus/).getAttribute("aria-description")).toBe("Press Command D to add to favorites");
    // ArrowDown moves to Haiku; Command D stars it and it moves to the top, still highlighted.
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "d", metaKey: true });
    expect(favoriteModels()).toEqual([{ agent: "claude_code", model: "haiku" }]);
    expect(names()).toEqual(["Haiku, Quick edits, favorite", "Opus, Most capable", "Sonnet, Everyday coding, in use"]);
    expect(search().getAttribute("aria-activedescendant")).toBe(option(/^Haiku/).id);
    expect(option(/^Haiku/).getAttribute("aria-description")).toBe("Press Command D to remove from favorites");
    fireEvent.keyDown(search(), { key: "d", metaKey: true });
    expect(favoriteModels()).toEqual([]);
    expect(names()[0]).toMatch(/^Opus/);
  });

  it("shows the full name, purpose and the reported context window in a row's tooltip", () => {
    vi.useFakeTimers();
    try {
      render(<ModelPicker agents={AGENTS} agent="claude_code" options={claudeOptions()} started disabled={false} contextSize={1_000_000} onChange={() => {}} />);
      open();
      fireEvent.pointerEnter(option(/^Sonnet/).parentElement!);
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByRole("tooltip").textContent).toBe("Sonnet — Everyday coding · 1M context");
      fireEvent.pointerLeave(option(/^Sonnet/).parentElement!);
      fireEvent.pointerEnter(option(/^Opus/).parentElement!);
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getAllByRole("tooltip").at(-1)!.textContent).toBe("Opus — Most capable");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the highlight on the same model when a star reorders the list", () => {
    toggleFavoriteModel({ agent: "claude_code", model: "opus" });
    toggleFavoriteModel({ agent: "claude_code", model: "haiku" });
    render(picker());
    open();
    expect(names().map((n) => n!.split(",")[0])).toEqual(["Opus", "Haiku", "Sonnet"]);
    fireEvent.pointerMove(option(/^Opus/));
    fireEvent.keyDown(search(), { key: "d", metaKey: true });
    expect(favoriteModels()).toEqual([{ agent: "claude_code", model: "haiku" }]);
    expect(names().map((n) => n!.split(",")[0])).toEqual(["Haiku", "Opus", "Sonnet"]);
    expect(search().getAttribute("aria-activedescendant")).toBe(option(/^Opus/).id);
    fireEvent.keyDown(search(), { key: "d", metaKey: true });
    expect(favoriteModels()).toHaveLength(2);
  });

  it("a click on a row's star toggles the favorite and does not pick the model", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    open();
    const row = option(/^Opus/);
    fireEvent.pointerMove(row);
    fireEvent.click(row.querySelector("[data-star]")!);
    expect(favoriteModels()).toEqual([{ agent: "claude_code", model: "opus" }]);
    expect(onChange).not.toHaveBeenCalled();
    expect(dialog()).toBeTruthy();
  });

  it("closes on a pointer press outside the panel", () => {
    render(picker());
    open();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("searches every agent's models, groups them by agent and marks other agents as a new chat", () => {
    render(picker({ onAgent: vi.fn() }));
    open();
    expect(search().getAttribute("placeholder")).toBe("Search");
    fireEvent.change(search(), { target: { value: "gpt" } });
    const results = screen.getByRole("listbox", { name: "Results" });
    expect(within(dialog()).queryByRole("group", { name: "Agents" })).toBeNull();
    const groups = within(results).getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("aria-labelledby") && document.getElementById(g.getAttribute("aria-labelledby")!)!.textContent)).toEqual([
      "Codexnew chat",
      "OpenCodenew chat",
    ]);
    expect(within(groups[0]!).getAllByRole("option")).toHaveLength(2);
    // The matched characters are bold.
    expect(within(groups[0]!).getAllByRole("option")[0]!.querySelector("mark")!.textContent).toBe("GPT");
    expect(search().getAttribute("aria-activedescendant")).toBe(within(groups[0]!).getAllByRole("option")[0]!.id);
  });

  it("finds agents by name, and the chat's settings under Settings, which change in place on Enter", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    open();
    fireEvent.change(search(), { target: { value: "claude" } });
    expect(within(within(screen.getByRole("listbox", { name: "Results" })).getByRole("group", { name: "Claude Code" })).getAllByRole("option")).toHaveLength(3);
    fireEvent.change(search(), { target: { value: "high" } });
    const settings = within(screen.getByRole("listbox", { name: "Results" })).getByRole("group", { name: "Settings" });
    const high = within(settings).getByRole("option", { name: /^Thinking: High/ });
    expect(search().getAttribute("aria-activedescendant")).toBe(high.id);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ effort: "high" });
    expect(dialog()).toBeTruthy();
    fireEvent.change(search(), { target: { value: "plan" } });
    fireEvent.click(within(screen.getByRole("listbox", { name: "Results" })).getByRole("option", { name: /^Mode: Plan/ }));
    expect(onChange).toHaveBeenLastCalledWith({ mode: "plan" });
  });

  it("says when nothing matches; Esc clears the search, then closes", () => {
    render(picker());
    open();
    fireEvent.change(search(), { target: { value: "gpt-6" } });
    expect(within(dialog()).getByText("Nothing matches “gpt-6”.")).toBeTruthy();
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(dialog()).toBeTruthy();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search().value).toBe("");
    expect(dialog()).toBeTruthy();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip());
  });

  it("shows the agents as chips, the browsed one pressed, and + opens Settings on the agents page", () => {
    const openSettings = vi.fn();
    render(<OpenSettingsContext.Provider value={openSettings}>{picker()}</OpenSettingsContext.Provider>);
    open();
    expect(agentChip({ name: "Claude Code, in use" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(agentChip({ name: "Codex" }));
    expect(agentChip({ name: "Codex" }).getAttribute("aria-pressed")).toBe("true");
    expect(agentChip({ name: "Claude Code, in use" }).getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(search());
    fireEvent.click(within(dialog()).getByRole("button", { name: "Add or manage agents" }));
    expect(openSettings).toHaveBeenCalledWith({ tab: "agents" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("walks the panel with Tab and switches agents with Command ]", () => {
    render(picker());
    open();
    expect(document.activeElement).toBe(search());
    const claude = agentChip({ name: "Claude Code, in use" });
    fireEvent.keyDown(search(), { key: "Tab" });
    expect(document.activeElement).toBe(claude);
    fireEvent.keyDown(claude, { key: "Tab" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Codex");
    search().focus();
    fireEvent.keyDown(search(), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(modeRow());
    fireEvent.keyDown(modeRow(), { key: "Tab" });
    expect(document.activeElement).toBe(search());

    fireEvent.keyDown(search(), { key: "]", metaKey: true });
    expect(agentChip({ name: "Codex" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(search(), { key: "[", metaKey: true });
    expect(claude.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows an unavailable agent's reason and no models", () => {
    render(picker());
    open();
    const gemini = agentChip({ name: "Gemini CLI, not installed" });
    fireEvent.click(gemini);
    expect(gemini.getAttribute("aria-pressed")).toBe("true");
    expect(within(list()).getByText(/not installed/)).toBeTruthy();
    expect(within(list()).queryAllByRole("option")).toEqual([]);
  });

  it("says an agent is still learning its models", () => {
    render(picker({ agents: [...AGENTS, agent("amp", "Amp")], onAgent: vi.fn() }));
    open();
    fireEvent.click(agentChip({ name: "Amp" }));
    expect(within(list()).getByText("Learning its models…")).toBeTruthy();
  });

  it("lists every model with no Show all", () => {
    render(picker());
    open();
    fireEvent.click(agentChip({ name: /^OpenCode/ }));
    expect(within(list()).getAllByRole("option")).toHaveLength(9);
    expect(within(dialog()).queryByText(/Show all/)).toBeNull();
  });

  it("lists exactly the efforts the model offers", () => {
    const { rerender } = render(picker({ options: claudeOptions("opus") }));
    side("Effort", "High");
    expect(within(screen.getByRole("menu", { name: "Effort" })).getAllByRole("menuitemradio")).toHaveLength(6);
    fireEvent.keyDown(screen.getByRole("menu", { name: "Effort" }), { key: "Escape" });
    rerender(picker({ options: claudeOptions("haiku") }));
    expect(effortRow().getAttribute("aria-label")).toBe("Effort: not offered");
    expect(effortRow().getAttribute("aria-disabled")).toBe("true");
  });
});
