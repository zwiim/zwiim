import { describe, expect, it } from "vitest";
import type { AgentRequest } from "@zwiim/sdk";
import type { SessionItem, SessionState } from "../src/sessions/model";
import { sessionCount, sharedBy, worktreeDots, worktreeStatus } from "../src/sessions/worktree";

function item(session_id: string, state: SessionState, over: Partial<SessionItem> = {}): SessionItem {
  return {
    session_id,
    title: `Session ${session_id}`,
    agent: "claude",
    workspace_id: "w1",
    free: false,
    movedTo: null,
    workspace: "zwiim · main",
    state,
    live: true,
    request: null,
    activity: null,
    createdAt: 0,
    updatedAt: 0,
    waitingSince: null,
    ...over,
  };
}
const question = (text: string) => ({ kind: "question", questions: [{ question: text }] }) as unknown as AgentRequest;
const waiting = (id: string, ask: string, since = 0) => item(id, "needs_you", { request: question(ask), waitingSince: since });
const working = (id: string, activity: string | null, updatedAt = 0) => item(id, "working", { activity, updatedAt });
const idle = (id: string, updatedAt = 0) => item(id, "idle", { updatedAt });

describe("worktreeStatus", () => {
  it("shows the waiting request first, even with a working session", () => {
    const s = [working("a", "Editing auth.ts"), waiting("b", "Run npm test?")];
    expect(worktreeStatus(s, 3, 14, false)).toEqual({ text: "Run npm test?", tone: "need" });
  });

  it("shows the request that has waited longest", () => {
    const s = [waiting("a", "Newer ask", 9), waiting("b", "Older ask", 2)];
    expect(worktreeStatus(s, null, null, false).text).toBe("Older ask");
  });

  it("shows what the most recently active working agent is doing when nothing waits", () => {
    expect(worktreeStatus([working("a", "Editing auth.ts")], 0, null, false)).toEqual({ text: "Editing auth.ts", tone: "work" });
    const s = [working("a", "Older step", 1), working("b", "Newer step", 5)];
    expect(worktreeStatus(s, 0, null, false).text).toBe("Newer step");
  });

  it("says working when the agent reports no activity", () => {
    expect(worktreeStatus([working("a", null)], 0, null, false)).toEqual({ text: "working", tone: "work" });
  });

  it("falls back to sessions, changes and the PR", () => {
    expect(worktreeStatus([idle("a"), idle("b")], 3, 14, false)).toEqual({ text: "2 sessions · 3 changed · PR #14", tone: "mut" });
    expect(worktreeStatus([idle("a")], 0, null, false).text).toBe("1 session");
    expect(worktreeStatus([], null, null, false).text).toBe("No sessions");
    expect(worktreeStatus([], null, null, true).text).toBe("No sessions · Conflicts");
    expect(worktreeStatus([], 2, 9, true).text).toBe("No sessions · 2 changed · PR #9");
  });
});

describe("worktreeDots", () => {
  it("puts needs-you, then working, then the newest, at most four", () => {
    const s = [idle("old", 1), idle("new", 9), working("w", null), waiting("n", "x"), idle("mid", 5)];
    expect(worktreeDots(s).map((x) => x.session_id)).toEqual(["n", "w", "new", "mid"]);
  });

  it("lists fewer when there are fewer sessions", () => {
    expect(worktreeDots([idle("a")]).map((x) => x.session_id)).toEqual(["a"]);
    expect(worktreeDots([])).toEqual([]);
  });
});

describe("sessionCount", () => {
  it("counts sessions in words", () => {
    expect(sessionCount(1)).toBe("1 session");
    expect(sessionCount(3)).toBe("3 sessions");
    expect(sessionCount(0)).toBe("0 sessions");
  });
});

describe("sharedBy", () => {
  it("names how many sessions share the worktree", () => {
    expect(sharedBy(1)).toBe("shared by 1 session");
    expect(sharedBy(6)).toBe("shared by 6 sessions");
  });

  it("says none rather than shared by 0 sessions", () => {
    expect(sharedBy(0)).toBe("No sessions");
  });
});
