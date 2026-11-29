import { describe, expect, it } from "vitest";
import type { SessionSummary, SessionView } from "@zwiim/sdk";
import { sessionState } from "@/lib/session-state";

const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: "s1",
  workspace_id: "w1",
  title: "Fix login",
  agent: "claude_code",
  status: "pending_review",
  live: false,
  created_at: "",
  updated_at: "",
  ...over,
});
const view = (over: object) => over as SessionView;

describe("sessionState", () => {
  it("is idle for a session at rest", () => {
    expect(sessionState(summary())).toBe("idle");
  });

  it("is working while a turn runs, from the summary or the live stream", () => {
    expect(sessionState(summary({ status: "in_progress", live: true }))).toBe("working");
    expect(sessionState(summary(), view({ attach: "live", agentStatus: "prompting" }))).toBe("working");
    expect(sessionState(summary({ status: "in_progress", live: true }), view({ attach: "live", agentStatus: "connected" }))).toBe("idle");
  });

  it("needs you when a request waits, even mid-turn", () => {
    expect(sessionState(summary(), view({ attach: "live", agentStatus: "prompting", pendingRequest: { request_id: "r" } }))).toBe("needs you");
  });

  it("is failed after an error", () => {
    expect(sessionState(summary(), view({ attach: "live", agentStatus: "connected", lastError: { message: "x" } }))).toBe("failed");
    expect(sessionState(summary(), view({ attach: "error" }))).toBe("failed");
  });
});
