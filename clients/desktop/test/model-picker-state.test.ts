import type { AgentSummary, ModesOption } from "@zwiim/sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { favoriteModels, modelEffort, rememberModelEffort, toggleFavoriteModel } from "../src/lib/prefs";
import { contextText, matchRange, modelRows, newChatFor, searchGroups, settingRows } from "../src/panels/model-picker-state";

const CLAUDE_MODES: ModesOption = {
  current: "default",
  ask_first: "default",
  values: [
    { value: "default", label: "Manual", description: null, kind: "standard" },
    { value: "plan", label: "Plan", description: null, kind: "plan" },
    { value: "bypassPermissions", label: "Bypass permissions", description: null, kind: "full_access" },
  ],
};

function agent(id: string, models: string[], effortByModel: Record<string, string[]> = {}, available = true): AgentSummary {
  return {
    agent: id,
    name: id,
    available,
    reason: null,
    support: "supported",
    adapter: null,
    options: {
      model: {
        current: models[0] ?? "",
        values: models.map((m) => ({ value: m, label: `${m} label`, description: `about ${m}` })),
      },
      effort: null,
    },
    effort_by_model: Object.fromEntries(
      Object.entries(effortByModel).map(([m, vals]) => [
        m,
        { current: vals[0]!, values: vals.map((v) => ({ value: v, label: v, description: null })) },
      ]),
    ),
    commands: null,
  } as unknown as AgentSummary;
}

beforeEach(() => window.localStorage.clear());

describe("modelRows", () => {
  const many = agent("a", Array.from({ length: 9 }, (_, i) => `m${i}`));

  it("lists every model, with no cap", () => {
    expect(modelRows(many, "")).toHaveLength(9);
  });

  it("filters case-insensitively by name, id or purpose", () => {
    expect(modelRows(many, "M")).toHaveLength(9);
    expect(modelRows(many, "ABOUT M3").map((r) => r.value)).toEqual(["m3"]);
  });

  it("resolves effort from the remembered value, else current, else null", () => {
    const a = agent("a", ["m", "n"], { m: ["low", "high"] });
    expect(modelRows(a, "").map((r) => r.effort)).toEqual(["low", null]);
    rememberModelEffort({ agent: "a", model: "m" }, "high");
    expect(modelRows(a, "")[0]!.effort).toBe("high");
    rememberModelEffort({ agent: "a", model: "m" }, "gone");
    expect(modelRows(a, "")[0]!.effort).toBe("low");
  });

  it("writes a context window short", () => {
    expect([1_000_000, 1_048_576, 200_000, 400_000, 950].map(contextText)).toEqual(["1M", "1M", "200K", "400K", "950"]);
  });
});

describe("search", () => {
  const agents = [agent("claude_code", ["opus", "sonnet"]), agent("codex", ["gpt-5", "gpt-5-mini"]), agent("gone", ["gpt-x"], {}, false)];

  it("finds where a query matches, ignoring case", () => {
    expect(matchRange("GPT-5 mini", "5 MI")).toEqual([4, 8]);
    expect(matchRange("Opus", "x")).toBeNull();
    expect(matchRange("Opus", "  ")).toBeNull();
  });

  it("groups models across agents, the one in use first, and skips unavailable agents", () => {
    const groups = searchGroups(agents, "codex", "o");
    expect(groups.map((g) => g.agent.agent)).toEqual(["codex", "claude_code"]);
    expect(searchGroups(agents, "claude_code", "gpt").map((g) => [g.agent.agent, g.rows.map((r) => r.value)])).toEqual([
      ["codex", ["gpt-5", "gpt-5-mini"]],
    ]);
    expect(searchGroups(agents, "claude_code", "")).toEqual([]);
  });

  it("lists every model of an agent whose name matches, and an agent not learned yet", () => {
    expect(searchGroups(agents, "claude_code", "codex")[0]!.rows).toHaveLength(2);
    const learning = { ...agent("amp", []), options: null } as AgentSummary;
    expect(searchGroups([learning], "claude_code", "am").map((g) => g.rows)).toEqual([[]]);
  });

  it("finds the chat's settings: modes, the model's thinking levels and Fast", () => {
    const options = {
      model: null,
      effort: { current: "low", values: [{ value: "low", label: "Low", description: null }, { value: "high", label: "High", description: null }] },
      modes: CLAUDE_MODES,
      fast: false,
    };
    expect(settingRows(options, "plan").map((r) => `${r.kind}:${r.value}`)).toEqual(["mode:plan"]);
    expect(settingRows(options, "bypass")).toEqual([
      { kind: "mode", value: "bypassPermissions", label: "Bypass permissions", description: null },
    ]);
    expect(settingRows(options, "auto")).toEqual([]);
    // Codex's plan switch: its value is what a pick turns it to.
    expect(settingRows({ ...options, modes: null, plan: false }, "plan")).toEqual([
      { kind: "plan", value: "true", label: "Plan", description: null },
    ]);
    expect(settingRows(options, "thinking").map((r) => r.value)).toEqual(["low", "high"]);
    expect(settingRows(options, "fast").map((r) => r.kind)).toEqual(["fast"]);
    expect(settingRows({ ...options, fast: null }, "fast")).toEqual([]);
  });
});

describe("newChatFor", () => {
  const claudeSummary = (() => {
    const a = agent("claude_code", ["opus"]);
    return { ...a, options: { ...a.options!, modes: CLAUDE_MODES } } as AgentSummary;
  })();

  it("sends a mode only when one was picked", () => {
    expect(newChatFor(claudeSummary, { mode_id: "plan" }).request.mode_id).toBe("plan");
    expect(newChatFor(claudeSummary, { mode_id: "plan" }).modes?.current).toBe("plan");
    expect(newChatFor(claudeSummary, {}).request.mode_id).toBeUndefined();
    expect(newChatFor(claudeSummary, { mode_id: "gone" }).request.mode_id).toBeUndefined();
  });

  it("starts at the agent's default speed unless one was picked", () => {
    const speed = { current: "fast", values: [{ value: "off", label: "Standard", description: null }, { value: "fast", label: "Fast", description: null }] };
    // The speeds the start model (opus) offered when it ran here.
    const codex = { ...claudeSummary, options: { ...claudeSummary.options!, speed }, speed_by_model: { opus: speed } } as AgentSummary;
    // The Host's start speed for the model shows until one is picked.
    expect(newChatFor(codex, {}).speed?.current).toBe("fast");
    expect(newChatFor(codex, {}).request.speed).toBeUndefined();
    expect(newChatFor(codex, { speed: "fast" }).request.speed).toBe("fast");
    expect(newChatFor(codex, { speed: "off" }).speed?.current).toBe("off");
    expect(newChatFor(claudeSummary, { speed: "fast" }).request.speed).toBeUndefined();
  });
});

describe("picker prefs", () => {
  it("toggles favorites and remembers effort", () => {
    const ref = { agent: "a", model: "m" };
    expect(toggleFavoriteModel(ref)).toBe(true);
    expect(favoriteModels()).toEqual([ref]);
    expect(toggleFavoriteModel(ref)).toBe(false);
    expect(favoriteModels()).toEqual([]);
    expect(modelEffort(ref)).toBeNull();
    rememberModelEffort(ref, "high");
    expect(modelEffort(ref)).toBe("high");
  });
});
