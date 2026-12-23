import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HostClient, HostController, ZwiimClientError, type HistoryTurn, type SessionSummary, type SessionView, type WorkspaceInfo } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { moveBlocked, moveError, moveTurn, placeName, useMoveChat } from "@/lib/move-chat";
import { FakeTransport, tick } from "./fakes";

const turn = (id: string, fork_targets?: HistoryTurn["fork_targets"]): HistoryTurn => ({
  turn_id: id,
  role: id.startsWith("u") ? "user" : "agent",
  fork_targets,
  blocks: [],
  timestamp: "",
  completed_at: null,
  duration_ms: null,
  model: null,
  usage: null,
});
const chat = (extra: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: "c1",
  workspace_id: null,
  title: "Trip budget",
  agent: "claude_code",
  status: "pending_review",
  live: false,
  created_at: "",
  updated_at: "",
  ...extra,
});
const ws = (id: string, extra: Partial<WorkspaceInfo> = {}): WorkspaceInfo => ({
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
  ...extra,
});
const workspaces = [ws("r"), ws("w", { kind: "worktree", parent_workspace_id: "r", branch: "zwiim/w" })];
const view = (extra: Partial<SessionView> = {}) => ({ history: [turn("u1"), turn("a1", ["worktree"])], movedTo: null, ...extra }) as SessionView;
const ok = { online: true, workspaces };

describe("what moves a chat", () => {
  it("starts from the last turn the Host offers worktree at, and from none once it stopped offering it", () => {
    expect(moveTurn([turn("u1"), turn("a1", ["worktree"]), turn("u2"), turn("a2", ["worktree"])])?.turn_id).toBe("a2");
    expect(moveTurn([turn("u1"), turn("a1", ["current"])])).toBeNull();
    expect(moveTurn(null)).toBeNull();
  });

  it("names a worktree by its repository and branch", () => {
    expect(placeName("w", workspaces)).toBe("r · zwiim/w");
    expect(placeName("gone", workspaces)).toBe("a worktree");
  });
});

describe("why a chat cannot move", () => {
  it("says nothing when it can, and why when it cannot", () => {
    expect(moveBlocked({ chat: chat(), view: view(), ...ok })).toBeNull();
    expect(moveBlocked({ chat: chat(), view: undefined, ...ok })).toBeNull();
    expect(moveBlocked({ chat: chat(), view: view(), online: false, workspaces })).toBe("Reconnect to move this chat.");
    expect(moveBlocked({ chat: chat({ live: true, status: "in_progress" }), view: undefined, ...ok })).toBe(
      "Wait for the agent to finish, then move it.",
    );
    expect(moveBlocked({ chat: chat(), view: view({ history: [] }), ...ok })).toBe("Send a message first, then move it.");
    expect(moveBlocked({ chat: undefined, view: undefined, ...ok })).toBe("This chat is gone.");
  });

  it("says where a chat that moved went, from its summary, and forgets it when the Host does", () => {
    const to = { session_id: "n1", workspace_id: "w", title: null };
    expect(moveBlocked({ chat: chat({ moved_to: to }), view: undefined, ...ok })).toBe("Already moved to r · zwiim/w.");
    // The list is the newer word: a view that remembers a move the list no longer has does not block it.
    expect(moveBlocked({ chat: chat(), view: view({ movedTo: to }), ...ok })).toBeNull();
  });

  it("reads the Host's refusals", () => {
    const refused = (code: string) => new ZwiimClientError(code as never, "x");
    expect(moveError(refused("fork_unavailable"))).toMatch(/can't move now/);
    expect(moveError(refused("root_workspace"))).toBe("Pick a worktree, not a repository.");
    expect(moveError(new Error("boom"))).toBe("boom");
  });
});

describe("moving", () => {
  async function mount(t: FakeTransport) {
    const client = new HostClient({ transport: t });
    const controller = new HostController(client);
    client.start();
    await tick();
    const hook = renderHook(() => useMoveChat(), { wrapper: ({ children }) => <HostProvider value={controller}>{children}</HostProvider> });
    return { move: hook.result.current, controller };
  }

  it("forks the last exchange into the worktree, and keeps the chat's agent unless another is picked", async () => {
    const t = new FakeTransport();
    t.handlers["session.fork"] = () => ({ session_id: "n1", workspace_id: "w" });
    t.handlers["session.set_agent"] = (p) => ({ session_id: p.session_id, options: {} });
    const { move, controller } = await mount(t);
    expect(await move({ sessionId: "c1", turnId: "a1", workspaceId: "w", agent: "claude_code", from: "claude_code" })).toEqual({
      session_id: "n1",
      workspace_id: "w",
    });
    expect(t.calls.find((c) => c.op === "session.fork")!.params).toEqual({ session_id: "c1", turn_id: "a1", target: "worktree", workspace_id: "w" });
    expect(t.calls.some((c) => c.op === "session.set_agent")).toBe(false);
    await move({ sessionId: "c1", turnId: "a1", workspaceId: "w", agent: "codex", from: "claude_code" });
    expect(t.calls.find((c) => c.op === "session.set_agent")!.params).toMatchObject({ session_id: "n1", agent: "codex" });
    controller.dispose();
  });

  it("moves, but says so when the agent asked for was refused", async () => {
    const t = new FakeTransport();
    t.handlers["session.fork"] = () => ({ session_id: "n1", workspace_id: "w" });
    t.handlers["session.set_agent"] = () => {
      throw new Error("no");
    };
    const { move, controller } = await mount(t);
    const moved = await move({ sessionId: "c1", turnId: "a1", workspaceId: "w", agent: "codex", from: "claude_code" });
    expect(moved).toMatchObject({ session_id: "n1", note: "Codex could not take over, so this session kept Claude Code." });
    controller.dispose();
  });

  it("throws the Host's refusal, and starts no agent change", async () => {
    const t = new FakeTransport();
    t.handlers["session.fork"] = () => {
      throw new ZwiimClientError("fork_unavailable" as never, "x");
    };
    const { move, controller } = await mount(t);
    await expect(move({ sessionId: "c1", turnId: "a1", workspaceId: "w", agent: "codex", from: "claude_code" })).rejects.toMatchObject({ code: "fork_unavailable" });
    expect(t.calls.some((c) => c.op === "session.set_agent")).toBe(false);
    controller.dispose();
  });
});
