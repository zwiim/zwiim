import { describe, expect, it } from "vitest";
import type { SessionSummary, WorkspaceInfo } from "@zwiim/sdk";
import { needingYou, nextNeedingYou } from "@/lib/jump";

const ws = (id: string) => ({ workspace_id: id }) as WorkspaceInfo;
const s = (id: string, attention?: "needs_you" | "failed") => ({ session_id: id, attention }) as SessionSummary;

describe("jump to what needs you", () => {
  const byWorkspace = {
    a: [s("a1", "needs_you"), s("a2")],
    b: [s("b1", "needs_you"), s("b2", "failed"), s("b3", "needs_you")],
  };

  it("lists the shown worktree's waiting sessions first, then the others in order", () => {
    expect(needingYou(byWorkspace, [ws("a"), ws("b")], "b").map((c) => c.sessionId)).toEqual(["b1", "b3", "a1"]);
    expect(needingYou(byWorkspace, [ws("a"), ws("b")], null).map((c) => c.sessionId)).toEqual(["a1", "b1", "b3"]);
  });

  it("puts the chats with no workspace after the worktrees, or first while a chat is shown", () => {
    const chats = [s("c1", "needs_you"), s("c2"), s("c3", "needs_you")];
    const ids = (shown: string | null, first: boolean) =>
      needingYou(byWorkspace, [ws("a"), ws("b")], shown, chats, first).map((c) => [c.workspaceId, c.sessionId]);
    expect(ids("a", false)).toEqual([["a", "a1"], ["b", "b1"], ["b", "b3"], [null, "c1"], [null, "c3"]]);
    expect(ids(null, true)).toEqual([[null, "c1"], [null, "c3"], ["a", "a1"], ["b", "b1"], ["b", "b3"]]);
    // ⌘J from a chat goes on to the next, then out to the worktrees, then round.
    const waiting = needingYou(byWorkspace, [ws("a"), ws("b")], null, chats, true);
    expect(nextNeedingYou(waiting, "c1")?.sessionId).toBe("c3");
    expect(nextNeedingYou(waiting, "c3")).toMatchObject({ workspaceId: "a", sessionId: "a1" });
  });

  it("goes to the next one after the chat shown, wrapping, and nowhere when none waits", () => {
    const waiting = needingYou(byWorkspace, [ws("a"), ws("b")], "a");
    expect(nextNeedingYou(waiting, "a2")?.sessionId).toBe("a1");
    expect(nextNeedingYou(waiting, "a1")?.sessionId).toBe("b1");
    expect(nextNeedingYou(waiting, "b3")?.sessionId).toBe("a1");
    expect(nextNeedingYou([], "a1")).toBeNull();
  });
});
