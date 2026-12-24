import { forkRefusalText, ZwiimClientError, type HistoryTurn, type SessionSummary, type SessionView, type WorkspaceInfo } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import { moveBlocked, moveError, moveTurn, placeName } from "../src/sessions/move";

const turn = (turn_id: string, fork_targets?: string[]) => ({ turn_id, fork_targets }) as unknown as HistoryTurn;

const workspace = (id: string, over: Partial<WorkspaceInfo> = {}): WorkspaceInfo => ({
  workspace_id: id,
  name: id,
  alias: null,
  kind: "root",
  parent_workspace_id: null,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  is_git_repo: true,
  display_path: null,
  ...over,
});
const WORKSPACES = [workspace("zwiim"), workspace("fix", { kind: "worktree", parent_workspace_id: "zwiim", branch: "fix-auth" })];

const chat = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: "c1",
  workspace_id: null,
  title: "A chat",
  agent: "claude_code" as SessionSummary["agent"],
  status: "pending_review",
  live: false,
  created_at: "2026-12-24T10:00:00Z",
  updated_at: "2026-12-24T10:00:00Z",
  ...over,
});
const view = (over: Partial<SessionView> = {}) =>
  ({ attach: "live", agentStatus: "connected", history: [turn("t1", ["worktree"])], ...over }) as unknown as SessionView;

const blocked = (over: Partial<Parameters<typeof moveBlocked>[0]> = {}) =>
  moveBlocked({ chat: chat(), view: view(), online: true, workspaces: WORKSPACES, ...over });

describe("where a move starts", () => {
  it("is the last turn the Host offers the worktree target at", () => {
    expect(moveTurn([turn("t1", ["worktree"]), turn("t2", ["worktree"]), turn("t3", [])])?.turn_id).toBe("t2");
    expect(moveTurn([turn("t1"), turn("t2", ["current"])])).toBeNull();
    expect(moveTurn(null)).toBeNull();
    expect(moveTurn([])).toBeNull();
  });

  it("names a worktree by its repository, or says it is gone", () => {
    expect(placeName("fix", WORKSPACES)).toBe("zwiim · fix-auth");
    expect(placeName("gone", WORKSPACES)).toBe("a worktree");
    expect(placeName("fix", null)).toBe("a worktree");
  });
});

describe("why a chat cannot move", () => {
  it("can when it is idle, online and has a turn to carry", () => {
    expect(blocked()).toBeNull();
  });

  it("says where it already went", () => {
    const moved_to = { session_id: "n1", workspace_id: "fix", title: null };
    expect(blocked({ chat: chat({ moved_to }) })).toBe("Already moved to zwiim · fix-auth.");
    expect(blocked({ chat: chat({ moved_to: { ...moved_to, workspace_id: "gone" } }) })).toBe("Already moved to a worktree.");
  });

  it("asks to reconnect, wait for the agent, or send a message first", () => {
    expect(blocked({ online: false })).toBe("Reconnect to move this chat.");
    expect(blocked({ view: view({ agentStatus: "prompting" }) })).toBe("Wait for the agent to finish, then move it.");
    expect(blocked({ chat: chat({ live: true, status: "in_progress" }), view: undefined })).toBe(
      "Wait for the agent to finish, then move it.",
    );
    expect(blocked({ view: view({ history: [turn("t1", [])] }) })).toBe("Send a message first, then move it.");
  });

  it("does not call a chat empty before its history has loaded", () => {
    expect(blocked({ view: view({ history: null }) })).toBeNull();
    expect(blocked({ view: undefined })).toBeNull();
  });

  it("says a chat the Host no longer lists is gone", () => {
    expect(blocked({ chat: undefined })).toBe("This chat is gone.");
  });
});

describe("a move that failed", () => {
  const e = (code: string) => new ZwiimClientError(code, "x", 400);
  it("explains the Host's refusals", () => {
    expect(moveError(e("fork_unavailable"), "Mac")).toMatch(/can't move now/);
    expect(moveError(e("root_workspace"), "Mac")).toBe("Pick a worktree, not a repository.");
    expect(moveError(e("not_found"), "Mac")).toBe("That worktree or this chat is gone.");
    expect(moveError(e("workspace_removed"), "Mac")).toBe("That worktree was archived. Pick another.");
    // Anything else the fork refuses with is the SDK's to say.
    expect(moveError(e("turn_in_progress"), "Mac")).toBe(forkRefusalText(e("turn_in_progress")));
    expect(moveError(e("turn_in_progress"), "Mac")).not.toBe("Couldn't move this chat. Try again.");
  });

  it("says when the outcome is unknown or the Mac is out of reach", () => {
    expect(moveError(e("unknown_outcome"), "Mac")).toMatch(/Not sure the move went through.*Mac/);
    expect(moveError(e("network"), "Mac")).toBe("Not connected to Mac. Try again when it's back.");
    expect(moveError(e("timeout"), "Mac")).toMatch(/Not connected/);
    expect(moveError(new Error("boom"), "Mac")).toBe("Couldn't move this chat. Try again.");
  });
});
