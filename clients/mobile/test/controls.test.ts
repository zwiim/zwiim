import { initialSessionView, ZwiimClientError, type AgentSummary, type ModesOption, type SessionOptions } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import {
  agentName,
  changeRequest,
  composerButtons,
  confirmTitle,
  compactTokens,
  contextChip,
  contextFigures,
  contextLine,
  contextSummary,
  filterChoices,
  noModelMatch,
  lockedNote,
  needsConfirm,
  optionChips,
  optionsEditable,
  optionsError,
  speedChoosable,
  tokens,
} from "../src/sessions/controls";

const choice = (current: string, ...values: [string, string][]) => ({
  current,
  values: values.map(([value, label]) => ({ value, label, description: null })),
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

// Two agents as the Host reports them; nothing below branches on which is which.
const claudeLike = (model: string, effort: string | null): SessionOptions => ({
  model: choice(model, ["opus[1m]", "Opus 5"], ["haiku", "Haiku 4.5"]),
  effort: effort === null ? null : choice(effort, ["low", "Low"], ["high", "High"]),
  modes: CLAUDE_MODES,
});
const codexLike: SessionOptions = {
  model: choice("gpt-5.3-codex", ["gpt-5.3-codex", "GPT-5.3 Codex"]),
  effort: choice("medium", ["low", "Low"], ["medium", "Medium"], ["high", "High"]),
  modes: { ...CLAUDE_MODES, current: "plan" },
};

describe("session controls", () => {
  it("names the agent as the Host does, never by vendor logic", () => {
    const agents = [{ agent: "claude_code", name: "Claude Code" }, { agent: "codex", name: "Codex" }] as AgentSummary[];
    expect(agentName(agents, "claude_code")).toBe("Claude Code");
    expect(agentName(agents, "codex")).toBe("Codex");
    expect(agentName(null, "gemini")).toBe("gemini");
    expect(agentName(agents, null)).toBeNull();
  });

  it("sends one option per change", () => {
    expect(changeRequest({ model: "haiku" })).toEqual({ model: "haiku" });
    expect(changeRequest({ effort: "low" })).toEqual({ effort: "low" });
    expect(changeRequest({ fast: true })).toEqual({ fast: true });
    expect(changeRequest({ mode_id: "plan" })).toEqual({ mode_id: "plan" });
    expect(changeRequest({ plan: true })).toEqual({ plan: true });
  });

  it("chip reads mode, model and effort as one", () => {
    const opts = claudeLike("opus[1m]", "high");
    expect(optionChips(opts, CLAUDE_MODES).text).toBe("Manual · Opus 5 · High");
    expect(optionChips(opts, CLAUDE_MODES).mode).toEqual({ label: "Manual", fullAccess: false });
    // After a switch to Haiku the Host reports no effort, so none is shown or sent.
    expect(optionChips(claudeLike("haiku", null), CLAUDE_MODES).text).toBe("Manual · Haiku 4.5");
    expect(optionChips(codexLike, codexLike.modes!).text).toBe("Plan · GPT-5.3 Codex · Medium");
    expect(optionChips(claudeLike("", null), CLAUDE_MODES).text).toBe("Manual · Default");
    expect(optionChips(opts, { ...CLAUDE_MODES, current: "bypassPermissions" }).mode).toEqual({ label: "Bypass permissions", fullAccess: true });
    // An untagged mode is shown by its name, never as a warning.
    expect(optionChips(opts, GEMINI_MODES).mode).toEqual({ label: "yolo", fullAccess: false });
    // A Host without the agent's modes: no mode in the chip.
    expect(optionChips(opts, null).text).toBe("Opus 5 · High");
    expect(optionChips({ model: null, effort: null }, null)).toEqual({ mode: null, text: null });
    expect(optionChips(null, null)).toEqual({ mode: null, text: null });
  });

  it("sends the agent's own speed by value, and names one other than its default in the chip", () => {
    expect(changeRequest({ speed: "fast" })).toEqual({ speed: "fast" });
    const speed = (current: string) => ({ ...choice(current, ["off", "Standard"], ["fast", "Fast"]) });
    const opts = claudeLike("opus[1m]", "high");
    expect(optionChips({ ...opts, speed: speed("off") }, CLAUDE_MODES).text).toBe("Manual · Opus 5 · High");
    expect(optionChips({ ...opts, speed: speed("fast") }, CLAUDE_MODES).text).toBe("Manual · Opus 5 · High · Fast");
    expect(speedChoosable({ ...opts, speed: speed("off") })).toBe(true);
    expect(speedChoosable(opts)).toBe(false);
  });

  it("asks first only before the agent's full-access mode", () => {
    expect(needsConfirm({ mode_id: "bypassPermissions" }, CLAUDE_MODES)).toBe(true);
    expect(needsConfirm({ mode_id: "plan" }, CLAUDE_MODES)).toBe(false);
    expect(needsConfirm({ mode_id: "yolo" }, GEMINI_MODES)).toBe(false);
    expect(needsConfirm({ model: "bypassPermissions" }, CLAUDE_MODES)).toBe(false);
    expect(confirmTitle("Bypass permissions")).toBe("Turn on Bypass permissions?");
  });

  it("filters models by name, id or description, in agent order", () => {
    const v = [
      { value: "opus", label: "Opus 5.5", description: "For complex work" },
      { value: "claude-opus-4-8", label: "Opus 4.8", description: null },
      { value: "haiku", label: "Haiku 5.5", description: "Fastest for quick answers" },
    ];
    expect(filterChoices(v, "  ")).toEqual(v);
    expect(filterChoices(v, "OPUS").map((x) => x.value)).toEqual(["opus", "claude-opus-4-8"]);
    expect(filterChoices(v, "4-8").map((x) => x.value)).toEqual(["claude-opus-4-8"]);
    expect(filterChoices(v, "quick").map((x) => x.value)).toEqual(["haiku"]);
    expect(filterChoices(v, "gpt")).toEqual([]);
    expect(noModelMatch("  gpt ")).toBe("No models match “gpt”.");
    expect(filterChoices(v, "xyz")).toEqual([]);
  });

  it("context line is short and names what is missing", () => {
    expect(compactTokens(950)).toBe("950");
    expect(compactTokens(200_000)).toBe("200K");
    expect(compactTokens(1_000_000)).toBe("1M");
    expect(compactTokens(1_500_000)).toBe("1.5M");
    expect(contextLine({ usage: { used: 46_000, size: 200_000 } } as never)).toBe("23% of 200K context");
    expect(contextLine({ usage: { used: 37_738, size: null } } as never)).toBe("37,738 in use");
    expect(contextLine({ usage: { used: null, size: 200_000 } } as never)).toBe("200K window");
    expect(contextLine(undefined)).toBe("Context not reported");
  });

  it("changes only between turns, while connected, once the agent has reported its options", () => {
    const base = { options: claudeLike("opus[1m]", "high"), connected: true, running: false, changing: false, hostName: "Studio Mac" };
    expect(optionsEditable(base)).toEqual({ ok: true });
    expect(optionsEditable({ ...base, running: true })).toEqual({ ok: false, reason: "Change these when the agent finishes its turn." });
    expect(optionsEditable({ ...base, connected: false })).toEqual({ ok: false, reason: "Not connected to Studio Mac." });
    expect(optionsEditable({ ...base, options: null }).ok).toBe(false);
    expect(optionsEditable({ ...base, changing: true }).ok).toBe(false);
  });

  it("says in the composer why the options wait for the turn", () => {
    expect(lockedNote(codexLike, true)).toBe("Options change when the turn ends");
    expect(lockedNote(codexLike, false)).toBeNull();
    expect(lockedNote(null, true)).toBeNull();
  });

  it("explains a refused change", () => {
    const e = (code: string) => new ZwiimClientError(code, "x", 409);
    expect(optionsError(e("turn_in_progress"), "Mac")).toBe("The agent is still working. Change this when it finishes.");
    expect(optionsError(e("option_unavailable"), "Mac")).toBe("The agent doesn't offer that now. Choose again.");
    expect(optionsError(e("network"), "Mac")).toBe("Not connected to Mac. Try again when it's back.");
    expect(optionsError(new Error("?"), "Mac")).toBe("Couldn't change that. Try again.");
  });
});

describe("context figures", () => {
  it("show what the agent reported, and say when it reported nothing", () => {
    const none = initialSessionView("s");
    expect(contextChip(none)).toBe("—");
    const empty = contextFigures(none);
    expect(empty.fraction).toBeNull();
    expect(empty.window.map((r) => r.value)).toEqual([null, null, null]);
    expect(empty.lastTurn).toBeNull();

    const reported = {
      ...none,
      usage: { used: 46210, size: 200000 },
      turnUsage: {
        total_tokens: 1200,
        input_tokens: 1000,
        output_tokens: 200,
        thought_tokens: null,
        cached_read_tokens: 800,
        cached_write_tokens: null,
      },
    };
    expect(contextChip(reported)).toBe("23%");
    const f = contextFigures(reported);
    expect(f.window).toEqual([
      { key: "used", label: "In use", value: "46,210" },
      { key: "size", label: "Window", value: "200,000" },
      { key: "left", label: "Left", value: "153,790" },
    ]);
    expect(Object.fromEntries(f.lastTurn!.map((r) => [r.key, r.value]))).toEqual({
      input: "1,000",
      output: "200",
      cached_read: "800",
      cached_write: null,
      thought: null,
      total: "1,200",
    });
  });

  it("never derive a figure from a missing one", () => {
    const view = { ...initialSessionView("s"), usage: { used: 5000, size: null } };
    expect(contextChip(view)).toBe("—");
    const f = contextFigures(view);
    expect(f.fraction).toBeNull();
    expect(f.window.map((r) => r.value)).toEqual(["5,000", null, null]);
  });

  it("summarise the window in one line, naming what wasn't reported", () => {
    const none = initialSessionView("s");
    expect(contextSummary(none)).toBeNull();
    expect(contextSummary({ usage: { used: null, size: null } })).toBeNull();
    expect(contextSummary({ usage: { used: 37738, size: 1000000 } })).toEqual({
      main: "37,738 of 1,000,000",
      aside: "962,262 left",
    });
    expect(contextSummary({ usage: { used: 5000, size: null } })).toEqual({
      main: "5,000 in use",
      aside: "window not reported",
    });
    expect(contextSummary({ usage: { used: null, size: 200000 } })).toEqual({
      main: "200,000 window",
      aside: "in use not reported",
    });
  });

  it("formats counts", () => {
    expect(tokens(1234567)).toBe("1,234,567");
    expect(tokens(0)).toBe("0");
  });
});

describe("composerButtons", () => {
  it("offers stop while a turn runs, beside send once there is something to send", () => {
    expect(composerButtons({ canSend: false, canStop: true })).toEqual({ stop: true, send: false });
    expect(composerButtons({ canSend: true, canStop: true })).toEqual({ stop: true, send: true });
    expect(composerButtons({ canSend: true, canStop: false })).toEqual({ stop: false, send: true });
    expect(composerButtons({ canSend: false, canStop: false })).toEqual({ stop: false, send: true });
  });
});
