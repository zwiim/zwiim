// What a turn's fold line says: the parts there are, singular for one.
import { describe, expect, it } from "vitest";
import { foldText } from "@/panels/activity/TurnFold";

describe("foldText", () => {
  it("says what the fold holds, leaving out what it has none of", () => {
    expect(foldText({ tools: 10, agents: 0, messages: 2 })).toBe("10 tool calls · 2 messages");
    expect(foldText({ tools: 12, agents: 3, messages: 3 })).toBe("12 tool calls · 3 agents · 3 messages");
    expect(foldText({ tools: 1, agents: 1, messages: 1 })).toBe("1 tool call · 1 agent · 1 message");
    expect(foldText({ tools: 0, agents: 2, messages: 0 })).toBe("2 agents");
  });

  it("says Thinking for a fold with only thinking in it", () => {
    expect(foldText({ tools: 0, agents: 0, messages: 0 })).toBe("Thinking");
  });
});
