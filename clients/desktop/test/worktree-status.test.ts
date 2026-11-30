import { describe, expect, it } from "vitest";
import type { SessionSummary, SessionView } from "@zwiim/sdk";
import { worktreeStatus } from "@/panels/worktree-status";

const s = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: id,
  workspace_id: "w",
  title: null,
  agent: "claude_code",
  status: "pending_review",
  live: false,
  created_at: "",
  updated_at: "",
  ...extra,
});

describe("worktreeStatus", () => {
  it("is idle with no sessions", () => {
    expect(worktreeStatus(null)).toEqual({ state: "idle", count: 0, label: "0 sessions" });
    expect(worktreeStatus([s("a")])).toEqual({ state: "idle", count: 1, label: "1 session" });
  });

  it("puts needs you over failed over working", () => {
    const working = s("w", { live: true, status: "in_progress" });
    const failed = s("f", { live: true, attention: "failed" });
    const needs = s("n", { live: true, status: "in_progress", attention: "needs_you" });
    expect(worktreeStatus([working, s("i")])).toEqual({ state: "working", count: 2, label: "2 sessions, 1 working" });
    expect(worktreeStatus([working, failed]).state).toBe("failed");
    expect(worktreeStatus([working, failed, needs])).toEqual({
      state: "needs_you",
      count: 3,
      label: "3 sessions, 1 needs you, 1 failed, 1 working",
    });
  });

  it("reads working from an open session's live status, not its summary", () => {
    const summary = s("a", { live: true, status: "in_progress" });
    const idle = { attach: "live", agentStatus: "connected" } as unknown as SessionView;
    expect(worktreeStatus([summary], { a: idle }).state).toBe("idle");
    const prompting = { attach: "live", agentStatus: "prompting" } as unknown as SessionView;
    expect(worktreeStatus([s("a")], { a: prompting }).state).toBe("working");
  });
});
