import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSummary, ChoiceOption, ModesOption, OptionValue, SessionOptions } from "@zwiim/sdk";
import { favoriteModels, modelFast, rememberModelEffort, rememberModelFast, toggleFavoriteModel } from "@/lib/prefs";
import { modelEffort } from "@/lib/prefs";
import { alignsEnd, ModelPicker, panelPlace } from "@/panels/ModelPicker";
import { Dialog } from "@/components/ui/dialog";
import { OpenAgentsContext } from "@/panels/agents/open";
import { hint } from "@/lib/shortcuts";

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

const CLAUDE_MODES: ModesOption = {
  current: "default",
  ask_first: "default",
  values: [
    { value: "default", label: "Manual", description: "Asks before edits", kind: "standard" },
    { value: "plan", label: "Plan", description: "Plans, edits nothing", kind: "plan" },
    { value: "bypassPermissions", label: "Bypass permissions", description: "Runs without asking", kind: "full_access" },
  ],
};

function claudeOptions(model = "sonnet", mode = "default", modes: ModesOption | null = CLAUDE_MODES): SessionOptions {
  const effort = model === "opus" ? choice("high", CLAUDE_EFFORT) : model === "sonnet" ? choice("medium", SONNET_EFFORT) : null;
  return {
    model: { ...claudeModels, current: model },
    effort,
    modes: modes && { ...modes, current: mode },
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
      modes: {
        current: "workspace-write",
        ask_first: "workspace-write",
        values: [
          { value: "workspace-write", label: "Workspace access", description: null, kind: "standard" },
          { value: "agent-full-access", label: "Full access", description: null, kind: "full_access" },
        ],
      },
      plan: false,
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
      modes: null,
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
  onNewChat?: (agent: string, r: object) => void;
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
      onNewChat={p.onNewChat}
    />
  );
}

const chip = () => screen.getByRole("button", { name: / mode, |^Claude Code, (?!in use$)/ });
const dialog = () => screen.getByRole("dialog", { name: "Agent, model and mode" });
const search = () => within(dialog()).getByRole("combobox", { name: "Search models, agents and settings" }) as HTMLInputElement;
const open = () => {
  if (!screen.queryByRole("dialog", { name: "Agent, model and mode" })) fireEvent.click(chip());
  return dialog();
};
/** The browsed agent's models. */
const list = () => screen.getByRole("listbox", { name: /models$/ });
const option = (name: RegExp) => within(list()).getByRole("option", { name });
const names = () => within(list()).getAllByRole("option").map((o) => o.getAttribute("aria-label"));
const agentChip = (q: { name: string | RegExp }) => within(within(dialog()).getByRole("group", { name: "Agents" })).getByRole("button", q);
/** The Thinking row, which opens the levels; null where there are none to pick. */
const thinking = () => within(dialog()).queryByRole("button", { name: /^Thinking: / });
/** Opens the picker and returns a setting's row, named by the value in effect ("Mode: Manual"). */
function settingRow(label: "Thinking" | "Mode" | "Speed") {
  open();
  return within(dialog()).getByRole("button", { name: new RegExp(`^${label}: `) });
}
/** Opens a setting's side menu and returns its values. */
function menuItems(label: "Thinking" | "Mode" | "Speed") {
  if (!within(open()).queryByRole("menu", { name: label })) fireEvent.click(settingRow(label));
  return within(within(dialog()).getByRole("menu", { name: label })).getAllByRole("menuitemradio");
}
/** Opens the picker and returns its Mode row, which shows the mode in effect. */
const modeButton = () => settingRow("Mode");
/** Opens the Mode list and returns its items. */
const modeItems = () => menuItems("Mode");
/** The agent's modes, by name, as the picker lists them. */
const modeNames = () => modeItems().map((r) => r.getAttribute("aria-label"));
/** The mode in effect, by name. */
const modeInUse = () => modeButton().getAttribute("aria-label")!.replace(/^Mode: /, "");
/** Opens the picker and picks the agent's mode labelled `label`. */
function pickMode(label: string) {
  fireEvent.click(modeItems().find((r) => r.getAttribute("aria-label") === label)!);
}
/** Opens the Thinking levels and returns the one named `item`. */
const level = (item: string) => menuItems("Thinking").find((r) => r.getAttribute("aria-label") === item)!;
/** The thinking level in effect, as its row shows it. */
const levelInUse = () => settingRow("Thinking").getAttribute("aria-label")!.replace(/^Thinking: /, "");
const rememberedEffort = (model: string) => modelEffort({ agent: "claude_code", model });

describe("model picker", () => {
  it("names the chip by mode, agent, model and effort", () => {
    render(picker());
    expect(chip().getAttribute("aria-label")).toBe("Manual mode, Claude Code, Sonnet, Medium effort");
    expect(chip().getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("writes the chip's model name in the UI face, never mono", () => {
    render(picker());
    const name = within(chip()).getByText("Sonnet");
    expect(name.className).not.toContain("font-mono");
    expect(name.closest(".font-mono")).toBeNull();
  });

  it("hides what the agent does not offer", () => {
    const two = { ...CLAUDE_MODES, values: CLAUDE_MODES.values.slice(0, 2) };
    render(picker({ options: { ...claudeOptions("sonnet", "default", two), effort: null } }));
    expect(chip().getAttribute("aria-label")).toBe("Manual mode, Claude Code, Sonnet");
    open();
    expect(thinking()).toBeNull();
    expect(within(dialog()).getByText("Sonnet has no thinking levels")).toBeTruthy();
    // Exactly the modes the agent offers.
    expect(modeNames()).toEqual(["Manual", "Plan"]);
  });

  it("lists the agent's own modes with what each does", () => {
    render(picker());
    // The row shows the mode in effect; its side menu, each mode with what it does, the one in effect marked.
    expect(modeInUse()).toBe("Manual");
    expect(modeButton().getAttribute("aria-haspopup")).toBe("menu");
    expect(modeItems().map((r) => [r.getAttribute("aria-label"), r.textContent])).toEqual([
      ["Manual", "ManualAsks before edits"],
      ["Plan", "PlanPlans, edits nothing"],
      ["Bypass permissions", "Bypass permissionsRuns without asking"],
    ]);
    expect(modeItems().map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(modeButton().getAttribute("aria-expanded")).toBe("true");
    // Full access stands apart, last, below a rule.
    expect(modeItems().at(-1)!.previousElementSibling!.getAttribute("role")).toBe("separator");
    // Esc takes back the list, not the picker, and focus is back on the row.
    fireEvent.keyDown(within(dialog()).getByRole("menu", { name: "Mode" }), { key: "Escape" });
    expect(modeButton().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(modeButton());
    expect(dialog()).toBeTruthy();
  });

  it("has no Mode row where the agent offers no modes", () => {
    render(picker({ options: claudeOptions("sonnet", "default", null) }));
    open();
    expect(within(dialog()).queryByRole("button", { name: /^Mode: / })).toBeNull();
    expect(chip().getAttribute("aria-label")).toBe("Claude Code, Sonnet, Medium effort");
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
    expect(screen.getByRole("button", { name: /^Manual mode, OpenCode,/ })).toBeTruthy();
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
      expect(chip().getAttribute("aria-label")).toBe("Manual mode, Claude Code, Sonnet, Medium effort, fast");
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

  it("opens where there is room and is never taller than that room, so search and settings stay on screen", () => {
    // The composer's chip near the window's foot: above, at most 640 and the window less 160.
    expect(panelPlace({ top: 860, bottom: 888 }, 900)).toEqual({ up: true, maxHeight: 640 });
    // The New worktree dialog's chip, mid-window: above, only as tall as the room there.
    expect(panelPlace({ top: 420, bottom: 448 }, 900)).toEqual({ up: true, maxHeight: 404 });
    // A chip high on the screen opens below it.
    expect(panelPlace({ top: 120, bottom: 148 }, 900)).toEqual({ up: false, maxHeight: 640 });
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ left: 20, right: 200, top: 420, bottom: 448, height: 28 } as DOMRect);
    const height = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    try {
      render(picker());
      open();
      expect(dialog().style.maxHeight).toBe("404px");
    } finally {
      spy.mockRestore();
      Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
    }
  });

  it("stays inside a dialog: never above its header, at most about eight rows, and opens below when the dialog has more room there", () => {
    // The New worktree dialog: its body starts under the header at 300; the chip sits in its footer.
    expect(panelPlace({ top: 620, bottom: 648 }, 900, { top: 300 })).toEqual({ up: true, maxHeight: 312 });
    // A tall dialog: capped at 420, not the window's 640.
    expect(panelPlace({ top: 820, bottom: 848 }, 900, { top: 60, bottom: 880 })).toEqual({ up: true, maxHeight: 420 });
    // A chip near the dialog's top, with its body below: opens down, within the dialog.
    expect(panelPlace({ top: 320, bottom: 348 }, 900, { top: 300, bottom: 760 })).toEqual({ up: false, maxHeight: 404 });
    // An empty New worktree dialog, too short for any models: the window's room, still capped at 420.
    expect(panelPlace({ top: 520, bottom: 548 }, 900, { top: 340, bottom: 600 })).toEqual({ up: true, maxHeight: 420 });
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const r = (top: number, bottom: number) => ({ left: 20, right: 200, top, bottom, height: bottom - top }) as DOMRect;
      if (this.getAttribute("aria-modal") === "true") return r(250, 700);
      if (this.hasAttribute("data-dialog-header")) return r(250, 298);
      if (this.getAttribute("aria-haspopup") === "dialog") return r(620, 648);
      return r(0, 0);
    });
    const height = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    try {
      render(
        <Dialog aria-label="New worktree" onClose={() => {}}>
          <div data-dialog-header>New worktree</div>
          {picker()}
        </Dialog>,
      );
      open();
      // 620 − 298 − 8: the room between the header's foot and the chip.
      expect(dialog().style.maxHeight).toBe("314px");
      expect(dialog().parentElement!.className).toContain("bottom-full");
    } finally {
      spy.mockRestore();
      Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
    }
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

  it("stays inside the chat column, narrower than its 500px where the column is", () => {
    // A 400px column from 300 to 700, the right panel beyond it: the panel never runs under that panel.
    expect(alignsEnd({ left: 324, right: 500 }, 700, 300)).toBe(false);
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return (this.hasAttribute("data-shell-center")
        ? { left: 300, right: 700, top: 0, bottom: 900, width: 400, height: 900 }
        : { left: 324, right: 500, top: 800, bottom: 828, width: 176, height: 28 }) as DOMRect;
    });
    render(<div data-shell-center="">{picker()}</div>);
    open();
    expect(dialog().getAttribute("data-align")).toBe("start");
    // 700 − 324 − 8.
    expect(dialog().style.maxWidth).toBe("368px");
    spy.mockRestore();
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
    settingRow("Thinking").focus();
    rerender(picker({ onChange, disabled: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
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

  it("Escape on a setting closes the panel without changing anything", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    const row = settingRow("Thinking");
    expect(levelInUse()).toBe("Medium");
    row.focus();
    fireEvent.keyDown(row, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("opens a setting's side menu with → or Enter on the value in effect; the arrows skip levels the model can't use, ← closes it", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    const row = settingRow("Thinking");
    row.focus();
    fireEvent.keyDown(row, { key: "ArrowRight" });
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(level("Medium"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(level("High"));
    // Extra high is Opus's, not Sonnet's: the arrow goes past it to Max.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(level("Max"));
    // ← closes the side menu only; nothing changed.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(row);
    expect(dialog()).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(document.activeElement).toBe(level("Medium"));
    fireEvent.click(level("Max"));
    expect(onChange).toHaveBeenLastCalledWith({ effort: "max" });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(row);
  });

  it("opens a side menu on the panel's right, level with its row and in the window, and never flips left", () => {
    const at = { panel: { left: 100, right: 600 }, width: 1280 };
    const r = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
    const rects = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("role") === "menu") return r(0, 0, 256, 200);
      if (this.getAttribute("aria-haspopup") === "menu") return r(at.panel.left, 700, 500, 32);
      if (this.querySelector('[role="dialog"]')) return r(at.panel.left, 300, 500, 440);
      return r(0, 0, 0, 0);
    });
    const parent = vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("aria-haspopup") === "menu" ? dialog().parentElement : null;
    });
    const width = window.innerWidth;
    const height = window.innerHeight;
    const viewport = (w: number) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
      act(() => void window.dispatchEvent(new Event("resize")));
    };
    const menu = () => within(dialog()).getByRole("menu", { name: "Thinking" });
    const reopen = () => {
      fireEvent.keyDown(menu(), { key: "Escape" });
      fireEvent.click(settingRow("Thinking"));
    };
    try {
      viewport(1280);
      render(picker());
      fireEvent.click(settingRow("Thinking"));
      // Right of the panel; its first item level with the row (700 − 300 − 5), lifted 3px to end 8px above the window's foot.
      expect(menu().className).toContain("left-full");
      expect(menu().style.top).toBe("392px");
      expect(menu().style.left).toBe("");
      // Inside a chat column far narrower than the window, still on the right, over what is beside it.
      cleanup();
      render(<div data-shell-center="">{picker()}</div>);
      fireEvent.click(settingRow("Thinking"));
      expect(menu().className).toContain("left-full");
      expect(menu().style.left).toBe("");
      // A panel near the window's right edge, with room on its left: still the right, over the panel's own edge,
      // the menu's right edge 8px in from the window's.
      at.panel = { left: 400, right: 900 };
      viewport(1000);
      reopen();
      expect(menu().className).not.toContain("right-full");
      expect(menu().style.left).toBe(`${1000 - 8 - 256 - 400}px`);
    } finally {
      rects.mockRestore();
      parent.mockRestore();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
    }
  });

  it("picks an effort and remembers it for the model", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    fireEvent.click(level("High"));
    expect(onChange).toHaveBeenCalledWith({ effort: "high" });
    expect(dialog()).toBeTruthy();
    expect(rememberedEffort("sonnet")).toBe("high");
  });

  it("switches to the agent's full-access mode directly, by its id, without a confirmation", () => {
    const onChange = vi.fn();
    render(picker({ onChange }));
    pickMode("Bypass permissions");
    expect(onChange).toHaveBeenCalledWith({ mode_id: "bypassPermissions" });
    expect(dialog()).toBeTruthy();
  });

  it("makes the full-access mode obvious", () => {
    render(picker({ options: claudeOptions("sonnet", "bypassPermissions") }));
    expect(chip().getAttribute("aria-label")).toMatch(/^Bypass permissions mode, /);
    expect(modeInUse()).toBe("Bypass permissions");
    expect(within(modeButton()).getByText("Bypass permissions").parentElement!.className).toContain("text-brand");
  });

  it("switches plan on and off directly", () => {
    const onChange = vi.fn();
    const { rerender } = render(picker({ onChange }));
    pickMode("Plan");
    expect(onChange).toHaveBeenLastCalledWith({ mode_id: "plan" });
    rerender(picker({ onChange, options: claudeOptions("sonnet", "plan") }));
    expect(modeInUse()).toBe("Plan");
    expect(within(modeButton()).getByText("Plan").parentElement!.className).toContain("text-plan");
    pickMode("Manual");
    expect(onChange).toHaveBeenLastCalledWith({ mode_id: "default" });
  });

  describe("the agent's own speed", () => {
    const SPEED: ChoiceOption = {
      current: "off",
      values: [
        { value: "off", label: "Standard", description: "Default speed, normal usage" },
        { value: "fast", label: "Fast", description: "1.5x speed, increased usage" },
        { value: "ultrafast", label: "Ultrafast", description: "Fastest, most usage" },
      ],
    };
    const speedRow = () => within(dialog()).queryByRole("button", { name: /^Speed: / });

    it("lists the adapter's speeds under its names and sets one by value", () => {
      const onChange = vi.fn();
      render(picker({ options: { ...claudeOptions(), speed: SPEED }, started: true, onChange }));
      open();
      expect(speedRow()!.getAttribute("aria-label")).toBe("Speed: Standard");
      const items = menuItems("Speed");
      expect(items.map((r) => [r.getAttribute("aria-label"), r.textContent])).toEqual([
        ["Standard", "StandardDefault speed, normal usage"],
        ["Fast", "Fast1.5x speed, increased usage"],
        ["Ultrafast", "UltrafastFastest, most usage"],
      ]);
      expect(items[0]!.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(items[1]!);
      expect(onChange).toHaveBeenCalledWith({ speed: "fast" });
    });

    it("names a speed other than the default in the chip", () => {
      const { rerender } = render(picker({ options: { ...claudeOptions(), speed: SPEED } }));
      expect(chip().getAttribute("aria-label")).toBe("Manual mode, Claude Code, Sonnet, Medium effort");
      rerender(picker({ options: { ...claudeOptions(), speed: { ...SPEED, current: "fast" } } }));
      expect(chip().getAttribute("aria-label")).toBe("Manual mode, Claude Code, Sonnet, Medium effort, Fast speed");
      expect(within(chip()).getByText("Fast")).toBeTruthy();
    });

    it("has no Speed row where the model offers none", () => {
      render(picker());
      open();
      expect(speedRow()).toBeNull();
    });
  });

  it("shows Codex's plan as its own switch", () => {
    const onChange = vi.fn();
    render(
      <ModelPicker agents={AGENTS} agent="codex" options={AGENTS[1]!.options!} started disabled={false} onChange={onChange} />,
    );
    open();
    const plan = within(dialog()).getByRole("switch", { name: "Plan mode" });
    expect(plan.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(plan);
    expect(onChange).toHaveBeenCalledWith({ plan: true });
    expect(modeInUse()).toBe("Workspace access");
  });

  it("moves a session that has not run to another agent's model at once", () => {
    const onChange = vi.fn();
    const onAgent = vi.fn();
    render(picker({ onChange, onAgent }));
    open();
    fireEvent.click(agentChip({ name: /^Codex/ }));
    fireEvent.click(option(/^GPT-5\.5,/));
    expect(onAgent).toHaveBeenCalledWith("codex", { model: "gpt-5.5", effort: "medium" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(modelEffort({ agent: "codex", model: "gpt-5.5" })).toBeNull();
  });

  it("keeps a started session's agent where no new chat can open: other agents' models are disabled", () => {
    const onAgent = vi.fn();
    render(picker({ started: true, onAgent }));
    open();
    fireEvent.click(agentChip({ name: /^Codex/ }));
    const row = option(/^GPT-5\.5,/);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("aria-description")).toBe("Start a new session to use Codex");
    fireEvent.click(row);
    expect(onAgent).not.toHaveBeenCalled();
  });

  describe("another agent's model in a chat that has run", () => {
    const started = (onNewChat = vi.fn(), onChange = vi.fn()) => {
      render(picker({ started: true, onNewChat, onChange }));
      open();
      return { onNewChat, onChange };
    };
    const ask = () => within(dialog()).queryByText("Starts a new chat with Codex.");
    const status = () => within(dialog()).getByRole("status");

    it("asks in place and changes nothing; Cancel keeps that agent's list and what was set for it", () => {
      const { onNewChat, onChange } = started();
      fireEvent.click(agentChip({ name: "Codex" }));
      expect(ask()).toBeNull();
      fireEvent.click(level("High"));
      fireEvent.click(option(/^GPT-5\.5 mini,/));
      expect(ask()).toBeTruthy();
      expect(ask()!.parentElement!.textContent).toContain("This one stays.");
      expect(status().textContent).toBe("Starts a new chat with Codex. This one stays. Press Enter to start.");
      expect(onNewChat).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
      expect(dialog()).toBeTruthy();
      fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
      expect(ask()).toBeNull();
      expect(agentChip({ name: "Codex" }).getAttribute("aria-pressed")).toBe("true");
      expect(levelInUse()).toBe("High");
      expect(document.activeElement).toBe(search());
      expect(onNewChat).not.toHaveBeenCalled();
      // Esc takes a question back the same way.
      fireEvent.click(option(/^GPT-5\.5,/));
      fireEvent.keyDown(search(), { key: "Escape" });
      expect(ask()).toBeNull();
      expect(agentChip({ name: "Codex" }).getAttribute("aria-pressed")).toBe("true");
      expect(dialog()).toBeTruthy();
    });

    it("starts the new chat with the thinking and mode set while viewing that agent", () => {
      const { onNewChat, onChange } = started();
      fireEvent.click(agentChip({ name: "Codex" }));
      // Codex's settings, not this chat's: Codex's own modes.
      expect(modeNames()).toEqual(["Workspace access", "Full access"]);
      fireEvent.click(level("High"));
      pickMode("Full access");
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.click(option(/^GPT-5\.5,/));
      fireEvent.click(within(dialog()).getByRole("button", { name: "Start" }));
      expect(onNewChat).toHaveBeenCalledWith("codex", { model: "gpt-5.5", effort: "high", mode_id: "agent-full-access" });
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("Enter starts it and Esc takes the question back", () => {
      const { onNewChat } = started();
      fireEvent.click(agentChip({ name: "Codex" }));
      fireEvent.click(option(/^GPT-5\.5,/));
      fireEvent.keyDown(search(), { key: "Escape" });
      expect(ask()).toBeNull();
      expect(dialog()).toBeTruthy();
      // From search: a match in another agent asks too, on its agent's list.
      fireEvent.change(search(), { target: { value: "mini" } });
      fireEvent.keyDown(search(), { key: "Enter" });
      expect(search().value).toBe("");
      expect(agentChip({ name: "Codex" }).getAttribute("aria-pressed")).toBe("true");
      expect(ask()).toBeTruthy();
      expect(search().getAttribute("aria-activedescendant")).toBe(option(/^GPT-5\.5 mini/).id);
      fireEvent.keyDown(search(), { key: "Enter" });
      expect(onNewChat).toHaveBeenCalledWith("codex", { model: "gpt-5.5-mini", effort: "medium" });
    });

    it("leaves the mode to the other agent unless it was set while viewing it", () => {
      const onNewChat = vi.fn();
      render(picker({ started: true, onNewChat, options: claudeOptions("sonnet", "bypassPermissions") }));
      open();
      fireEvent.click(agentChip({ name: "Codex" }));
      // The chat is in full access; Codex shows its own mode.
      expect(modeInUse()).toBe("Workspace access");
      fireEvent.click(option(/^GPT-5\.5,/));
      fireEvent.keyDown(search(), { key: "Enter" });
      expect(onNewChat).toHaveBeenCalledWith("codex", { model: "gpt-5.5", effort: "medium" });
    });

    it("while asking, the arrows choose the model the new chat starts with, and ✓ follows", () => {
      const { onNewChat } = started();
      fireEvent.click(agentChip({ name: "Codex" }));
      fireEvent.click(option(/^GPT-5\.5,/));
      expect(option(/^GPT-5\.5(,|$)/).getAttribute("aria-label")).toBe("GPT-5.5, Medium effort, picked");
      fireEvent.keyDown(search(), { key: "ArrowDown" });
      expect(search().getAttribute("aria-activedescendant")).toBe(option(/^GPT-5\.5 mini/).id);
      expect(option(/^GPT-5\.5 mini/).getAttribute("aria-label")).toBe("GPT-5.5 mini, Medium effort, picked");
      expect(option(/^GPT-5\.5(,|$)/).getAttribute("aria-label")).toBe("GPT-5.5, Medium effort");
      expect(ask()).toBeTruthy();
      fireEvent.keyDown(search(), { key: "Enter" });
      expect(onNewChat).toHaveBeenCalledWith("codex", expect.objectContaining({ model: "gpt-5.5-mini" }));
    });

    it("offers the agent-wide levels with no 'tops out' note for a model that has not run here", () => {
      started();
      fireEvent.click(agentChip({ name: "Codex" }));
      expect(menuItems("Thinking").map((r) => [r.getAttribute("aria-label"), r.hasAttribute("disabled")])).toEqual([
        ["Minimal", false],
        ["Low", false],
        ["Medium", false],
        ["High", false],
      ]);
      expect(within(dialog()).queryByText(/tops out/)).toBeNull();
      expect(level("Medium").getAttribute("aria-checked")).toBe("true");
    });
  });

  it("has a polite status region, and rings the highlight only after an arrow key", () => {
    render(picker({ onAgent: vi.fn() }));
    open();
    const status = within(dialog()).getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe("");
    const ringed = () => within(list()).getAllByRole("option").filter((o) => o.className.includes("ring-brand"));
    expect(ringed()).toEqual([]);
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(ringed().map((o) => o.getAttribute("aria-label"))).toEqual(["Haiku, Quick edits"]);
    fireEvent.pointerMove(dialog());
    expect(ringed()).toEqual([]);
  });

  it("announces the result count once typing pauses", () => {
    vi.useFakeTimers();
    try {
      render(picker({ onAgent: vi.fn() }));
      open();
      const status = within(dialog()).getByRole("status");
      fireEvent.change(search(), { target: { value: "g" } });
      act(() => void vi.advanceTimersByTime(200));
      fireEvent.change(search(), { target: { value: "gpt" } });
      act(() => void vi.advanceTimersByTime(200));
      expect(status.textContent).toBe("");
      act(() => void vi.advanceTimersByTime(150));
      expect(status.textContent).toBe("3 results");
      fireEvent.change(search(), { target: { value: "gpt-6" } });
      act(() => void vi.advanceTimersByTime(350));
      expect(status.textContent).toBe("No match");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens at once and closes with a 150ms fade toward the chip", () => {
    vi.useFakeTimers();
    try {
      render(picker());
      const panel = open();
      expect(panel.className).not.toMatch(/animate-/);
      expect(panel.style.getPropertyValue("--origin")).toBe("bottom left");
      fireEvent.keyDown(search(), { key: "Escape" });
      const closing = document.querySelector('[data-state="closed"]')!;
      expect(closing.className).toContain("animate-menu-out");
      act(() => void vi.advanceTimersByTime(140));
      expect(document.querySelector('[data-state="closed"]')).toBeTruthy();
      act(() => void vi.advanceTimersByTime(20));
      expect(document.querySelector('[data-state="closed"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("scrolls a row of many agents sideways, wheel included, with a fade on the side that has more", () => {
    const many = [...AGENTS, ...["Goose", "Qwen Code", "Auggie", "Junie", "Mistral Vibe"].map((n) => agent(n.toLowerCase().replace(/ /g, "_"), n))];
    render(picker({ agents: many }));
    open();
    const row = within(dialog()).getByRole("group", { name: "Agents" });
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(row, "clientWidth", { configurable: true, value: 400 });
    fireEvent.scroll(row);
    expect(row.getAttribute("data-fade")).toBe("right");
    expect(row.style.maskImage).toBe("linear-gradient(to left, transparent, rgb(0, 0, 0) 28px)");
    fireEvent.wheel(row, { deltaY: 120 });
    expect(row.scrollLeft).toBe(120);
    fireEvent.scroll(row);
    expect(row.getAttribute("data-fade")).toBe("both");
    row.scrollLeft = 500;
    fireEvent.scroll(row);
    expect(row.getAttribute("data-fade")).toBe("left");
    expect(row.className).toContain("[scrollbar-width:none]");
    // The picked chip scrolls into view.
    const spy = vi.fn();
    const junie = agentChip({ name: "Junie" });
    junie.scrollIntoView = spy;
    fireEvent.click(junie);
    expect(spy).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
  });

  it("lists the browsed agent's models in one list: name, effort, purpose, in use; favorites first", () => {
    render(picker());
    open();
    expect(within(dialog()).queryAllByRole("group", { name: /Recent/ })).toEqual([]);
    expect(names()).toEqual(["Opus, High effort, Most capable", "Sonnet, Medium effort, Everyday coding, in use", "Haiku, Quick edits"]);
    // A row shows the agent's icon, the name and the effort it runs at; its purpose is for the tooltip.
    expect(option(/^Opus/).textContent).toBe("OpusHigh");
    // The model in use is highlighted on opening.
    expect(search().getAttribute("aria-activedescendant")).toBe(option(/^Sonnet/).id);
    expect(option(/^Sonnet/).getAttribute("aria-selected")).toBe("true");
    expect(option(/^Opus/).getAttribute("aria-description")).toBe("Press Command D to add to favorites");
    // ArrowDown moves to Haiku; Command D stars it and it moves to the top, still highlighted.
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "d", metaKey: true });
    expect(favoriteModels()).toEqual([{ agent: "claude_code", model: "haiku" }]);
    expect(names()).toEqual(["Haiku, Quick edits, favorite", "Opus, High effort, Most capable", "Sonnet, Medium effort, Everyday coding, in use"]);
    expect(search().getAttribute("aria-activedescendant")).toBe(option(/^Haiku/).id);
    expect(option(/^Haiku/).getAttribute("aria-description")).toBe("Press Command D to remove from favorites");
    fireEvent.keyDown(search(), { key: "d", metaKey: true });
    expect(favoriteModels()).toEqual([]);
    expect(names()[0]).toMatch(/^Opus/);
  });

  it("opens scrolled to the model in use, centred, and starts another agent's list at the top", () => {
    // The list box spans 100–300; the model in use sits at 400, below the fold.
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.querySelector('[role="listbox"]') && !this.querySelector('[role="combobox"]')) return { top: 100, height: 200 } as DOMRect;
      if (this.getAttribute("role") === "option" && this.getAttribute("aria-label")?.includes("in use")) return { top: 400, height: 36 } as DOMRect;
      return { top: 0, height: 0, bottom: 0, left: 0, right: 0, width: 0 } as DOMRect;
    });
    try {
      render(picker());
      open();
      const box = list().parentElement!;
      expect(box.scrollTop).toBe(218);
      fireEvent.click(agentChip({ name: "Codex" }));
      expect(box.scrollTop).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the agents above the scrolling list, which fades on the edge that has more", () => {
    render(picker());
    open();
    const box = list().parentElement!;
    expect(box.contains(within(dialog()).getByRole("group", { name: "Agents" }))).toBe(false);
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 600 });
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 200 });
    fireEvent.scroll(box);
    expect(box.getAttribute("data-fade")).toBe("bottom");
    box.scrollTop = 100;
    fireEvent.scroll(box);
    expect(box.getAttribute("data-fade")).toBe("both");
    box.scrollTop = 400;
    fireEvent.scroll(box);
    expect(box.getAttribute("data-fade")).toBe("top");
  });

  it("puts what a row does not show in its tooltip: the purpose, the context window, a name it cuts off", () => {
    vi.useFakeTimers();
    try {
      render(<ModelPicker agents={AGENTS} agent="claude_code" options={claudeOptions()} started disabled={false} contextSize={1_000_000} onChange={() => {}} />);
      open();
      fireEvent.pointerEnter(option(/^Sonnet/).parentElement!);
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByRole("tooltip").textContent).toBe("Everyday coding · 1M context");
      fireEvent.pointerLeave(option(/^Sonnet/).parentElement!);
      act(() => void vi.advanceTimersByTime(200));
      // Opus's name fits: the tooltip has only its purpose.
      fireEvent.pointerEnter(option(/^Opus/).parentElement!);
      fireEvent.pointerEnter(option(/^Opus/));
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByRole("tooltip").textContent).toBe("Most capable");
      fireEvent.pointerLeave(option(/^Opus/).parentElement!);
      act(() => void vi.advanceTimersByTime(200));
      // A name cut off goes in the tooltip before the purpose.
      const name = option(/^Haiku/).children[1] as HTMLElement;
      Object.defineProperty(name, "scrollWidth", { configurable: true, value: 200 });
      Object.defineProperty(name, "clientWidth", { configurable: true, value: 120 });
      fireEvent.pointerEnter(option(/^Haiku/).parentElement!);
      fireEvent.pointerEnter(option(/^Haiku/));
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByRole("tooltip").textContent).toBe("Haiku — Quick edits");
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
    expect(search().getAttribute("placeholder")).toBe("Search models, agents and settings");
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
    expect(onChange).toHaveBeenLastCalledWith({ mode_id: "plan" });
  });

  it("says when nothing matches; Esc clears the search, then closes", () => {
    render(picker());
    open();
    fireEvent.change(search(), { target: { value: "gpt-6" } });
    expect(within(dialog()).getByText("Nothing matches “gpt-6”.")).toBeTruthy();
    // The combobox still controls a listbox, an empty one.
    const results = document.getElementById(search().getAttribute("aria-controls")!)!;
    expect(results.getAttribute("role")).toBe("listbox");
    expect(within(results).queryAllByRole("option")).toEqual([]);
    expect(results.textContent).toContain("Nothing matches");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(dialog()).toBeTruthy();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search().value).toBe("");
    expect(dialog()).toBeTruthy();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip());
  });

  it("shows the agents as chips, the browsed one pressed, and + opens the Agents library", () => {
    const openAgents = vi.fn();
    render(<OpenAgentsContext.Provider value={openAgents}>{picker()}</OpenAgentsContext.Provider>);
    open();
    expect(agentChip({ name: "Claude Code, in use" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(agentChip({ name: "Codex" }));
    expect(agentChip({ name: "Codex" }).getAttribute("aria-pressed")).toBe("true");
    expect(agentChip({ name: "Claude Code, in use" }).getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(search());
    fireEvent.click(within(dialog()).getByRole("button", { name: "Add or manage agents" }));
    expect(openAgents).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("walks the panel with Tab; the old agent keys and key-hint footer are gone", () => {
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
    // Each setting is one stop, its row.
    expect(document.activeElement).toBe(modeButton());
    fireEvent.keyDown(modeButton(), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(settingRow("Thinking"));
    fireEvent.keyDown(settingRow("Thinking"), { key: "Tab" });
    expect(document.activeElement).toBe(modeButton());
    fireEvent.keyDown(modeButton(), { key: "Tab" });
    expect(document.activeElement).toBe(search());

    fireEvent.keyDown(search(), { key: "]", metaKey: true });
    expect(claude.getAttribute("aria-pressed")).toBe("true");
    expect(within(dialog()).queryByText("favorite")).toBeNull();
    expect(dialog().querySelector("kbd")).toBeNull();
  });

  it("walks on from the list into the settings' rows with the arrows, and back", () => {
    render(picker());
    open();
    // Sonnet is in use, in the middle: ↓ Haiku, the last model, then ↓ the first setting.
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(settingRow("Thinking"));
    // While a setting has focus, the list's highlight steps back.
    expect(within(list()).getAllByRole("option").filter((o) => o.getAttribute("aria-selected") === "true")).toEqual([]);
    fireEvent.keyDown(settingRow("Thinking"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(settingRow("Mode"));
    // Past the last setting, back to the top of the list.
    fireEvent.keyDown(settingRow("Mode"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(search());
    expect(search().getAttribute("aria-activedescendant")).toBe(option(/^Opus/).id);
    expect(option(/^Opus/).getAttribute("aria-selected")).toBe("true");
    // And up, the other way round.
    fireEvent.keyDown(search(), { key: "ArrowUp" });
    expect(document.activeElement).toBe(settingRow("Mode"));
    fireEvent.keyDown(settingRow("Mode"), { key: "ArrowUp" });
    fireEvent.keyDown(settingRow("Thinking"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(search());
    expect(search().getAttribute("aria-activedescendant")).toBe(option(/^Haiku/).id);
  });

  it("shows the composer's cycling keys on their rows, and none where the keys don't apply", () => {
    const props = { agents: AGENTS, agent: "claude_code", options: claudeOptions(), started: false, disabled: false, onChange: () => {} };
    render(<ModelPicker {...props} handle={createRef()} />);
    expect(settingRow("Mode").textContent).toContain(hint("cycle-mode"));
    expect(settingRow("Thinking").textContent).toContain(hint("cycle-effort"));
    cleanup();
    // The New Worktree dialog's picker has no handle, so none of the keys.
    render(<ModelPicker {...props} />);
    expect(settingRow("Mode").textContent).not.toContain(hint("cycle-mode"));
  });

  it("shows an unavailable agent's reason and no models", () => {
    render(picker());
    open();
    const gemini = agentChip({ name: "Gemini CLI, not installed" });
    // Only its icon dims; the name keeps the chip's readable text color.
    expect(gemini.className).not.toContain("opacity-");
    expect(gemini.firstElementChild!.className).toContain("opacity-40");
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

  it("offers the levels of the agent's models, closing the ones this model lacks with the reason", () => {
    const { rerender } = render(picker({ options: claudeOptions("opus") }));
    open();
    const levels = () => menuItems("Thinking");
    expect(levels().map((r) => r.getAttribute("aria-label"))).toEqual(["Low", "Medium", "High", "Extra high", "Max", "Ultracode"]);
    expect(levels().filter((r) => r.hasAttribute("disabled"))).toEqual([]);
    // Sonnet has no Extra high and tops out at Max; Max shows because the agent reports it.
    rerender(picker({ options: claudeOptions("sonnet") }));
    expect(levels().map((r) => [r.getAttribute("aria-label"), r.hasAttribute("disabled")])).toEqual([
      ["Low", false],
      ["Medium", false],
      ["High", false],
      ["Extra high", true],
      ["Max", false],
      ["Ultracode", true],
    ]);
    // Each closed level says why.
    expect(levels()[3]!.textContent).toContain("Sonnet has no Extra high");
    expect(levels()[5]!.textContent).toContain("Sonnet tops out at Max");
    rerender(picker({ options: claudeOptions("haiku") }));
    expect(thinking()).toBeNull();
    expect(within(dialog()).getByText("Haiku has no thinking levels")).toBeTruthy();
  });

  it("says who sets the thinking level when the agent has none", () => {
    render(
      <ModelPicker
        agents={AGENTS}
        agent="open_code"
        options={AGENTS[2]!.options!}
        started
        disabled={false}
        onChange={() => {}}
      />,
    );
    // No modes: the chip starts with the agent.
    fireEvent.click(screen.getByRole("button", { name: /^OpenCode, / }));
    expect(thinking()).toBeNull();
    expect(within(dialog()).getByText("Set by OpenCode")).toBeTruthy();
    expect(within(dialog()).queryByRole("button", { name: /^Mode: / })).toBeNull();
  });
});
