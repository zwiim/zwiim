import { describe, expect, it } from "vitest";
import type { AgentRequest } from "@zwiim/sdk";
import type { SessionItem } from "../src/sessions/model";
import { sessionsSummary, withNext } from "../src/sessions/queue";

function item(session_id: string, request: AgentRequest | null = null): SessionItem {
  return {
    session_id,
    title: `Session ${session_id}`,
    agent: "claude",
    workspace_id: "w1",
    workspace: "zwiim · main",
    state: request ? "needs_you" : "working",
    live: true,
    request,
    activity: null,
    createdAt: 0,
    updatedAt: 0,
    waitingSince: request ? 0 : null,
  };
}

const a = item("a");
const b = item("b");
const c = item("c");
const d = item("d");

describe("sessionsSummary", () => {
  it("says what works and what waits, leaving out zeros", () => {
    expect(sessionsSummary({ working: [a, b], needsYou: [c] })).toBe("2 working · 1 waiting on you");
    expect(sessionsSummary({ working: [a], needsYou: [] })).toBe("1 working");
    expect(sessionsSummary({ working: [], needsYou: [c, d] })).toBe("2 waiting on you");
    expect(sessionsSummary({ working: [], needsYou: [] })).toBeNull();
  });
});

describe("withNext", () => {
  it("adds · next only while more wait", () => {
    expect(withNext("Allow once", true)).toBe("Allow once · next");
    expect(withNext("Allow once", false)).toBe("Allow once");
  });
});
