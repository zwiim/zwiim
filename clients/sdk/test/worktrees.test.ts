import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostController } from "../src/client/controller";
import {
  busyDetails,
  dirtyDetails,
  largeFolderDetails,
  largeFolderText,
  publishFailedDetails,
  ZwiimClientError,
} from "../src/client/errors";
import { HostClient } from "../src/client/host-client";
import { reduceHost, initialHostState, type HostState } from "../src/state/store";
import { buildWorkspaceTree, openTarget, selectWorkspaceTree } from "../src/state/workspaces";
import { LocalTransport } from "../src/transport/local";
import type { SessionSummary, WorkspaceInfo } from "../src/types/protocol";
import { FakeTransport, flush, hello } from "./fakes";

const root: WorkspaceInfo = {
  workspace_id: "root",
  name: "repo",
  alias: null,
  kind: "root",
  parent_workspace_id: null,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  checkout_kept: false,
  is_git_repo: true,
  display_path: null,
};
const wt = (id: string, extra: Partial<WorkspaceInfo> = {}): WorkspaceInfo => ({
  workspace_id: id,
  name: id,
  alias: null,
  kind: "worktree",
  parent_workspace_id: "root",
  branch: `zwiim/${id}`,
  base_branch: "main",
  base_commit: "3f9e".padEnd(40, "0"),
  removed: false,
  checkout_kept: false,
  is_git_repo: true,
  display_path: null,
  ...extra,
});
const session = (id: string, workspace_id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: id,
  workspace_id,
  title: null,
  agent: "claude_code",
  status: "pending_review",
  live: false,
  created_at: "2026-09-24T00:00:00Z",
  updated_at: "2026-09-24T00:00:00Z",
  ...extra,
});
const hostError = (code: string, details?: Record<string, unknown>) =>
  new ZwiimClientError(code, code, 409, details);

function stateWith(workspaces: WorkspaceInfo[], sessions: Record<string, SessionSummary[]>): HostState {
  let s = reduceHost(initialHostState(), { type: "workspaces", workspaces });
  for (const [workspace_id, list] of Object.entries(sessions)) {
    s = reduceHost(s, { type: "sessions", workspace_id, sessions: list });
  }
  return s;
}

function setup() {
  const transport = new FakeTransport();
  const client = new HostClient({ transport, random: () => 0.5 });
  const controller = new HostController(client);
  return { transport, client, controller, store: controller.store };
}

async function goLive(t: ReturnType<typeof setup>) {
  t.client.start();
  await flush();
  t.transport.channel.open();
  await flush();
}

describe("workspace tree", () => {
  it("nests worktrees under their root with sessions and working counts", () => {
    const s = stateWith([root, wt("a"), wt("b")], {
      root: [session("s0", "root")],
      a: [
        session("s1", "a", { live: true, status: "in_progress" }),
        session("s2", "a", { live: true, status: "pending_review" }),
        session("s3", "a", { live: false, status: "in_progress" }),
      ],
    });
    const tree = buildWorkspaceTree(s);
    expect(tree.map((n) => n.workspace.workspace_id)).toEqual(["root"]);
    const [a, b] = tree[0]!.worktrees;
    expect(tree[0]!.sessions?.map((x) => x.session_id)).toEqual(["s0"]);
    expect([a!.workspace.workspace_id, a!.sessions?.length, a!.working]).toEqual(["a", 3, 1]);
    // Not loaded yet is not the same as empty.
    expect([b!.workspace.workspace_id, b!.sessions, b!.working]).toEqual(["b", null, 0]);
  });

  it("prefers an attached session's live status over the polled list", () => {
    let s = stateWith([root], { root: [session("s1", "root", { live: true, status: "pending_review" })] });
    expect(buildWorkspaceTree(s)[0]!.working).toBe(0);
    s = reduceHost(s, {
      type: "session_frame",
      session_id: "s1",
      frame: {
        type: "snapshot",
        epoch: "e",
        seq: 1,
        snapshot: {
          status: "prompting",
          live_message: null,
          tool_calls: [],
          pending_request: null,
          pending_user_message: null,
          last_error: null,
          usage: null,
          options: null,
          commands: [],
        },
      },
    });
    expect(buildWorkspaceTree(s)[0]!.working).toBe(1);
  });

  it("keeps a removed worktree and an orphan visible, and memoizes", () => {
    const s = stateWith([root, wt("gone", { removed: true, branch: null }), wt("orphan", { parent_workspace_id: "x" })], {});
    const tree = selectWorkspaceTree(s);
    expect(tree.map((n) => n.workspace.workspace_id)).toEqual(["root", "orphan"]);
    expect(tree[0]!.worktrees[0]!.workspace.removed).toBe(true);
    expect(selectWorkspaceTree({ ...s, connection: { ...s.connection } })).toBe(tree);
  });

  it("drops session lists of workspaces the host stopped listing", () => {
    let s = stateWith([root, wt("a")], { root: [], a: [session("s1", "a")] });
    s = reduceHost(s, { type: "workspaces", workspaces: [root] });
    expect(Object.keys(s.sessionsByWorkspace)).toEqual(["root"]);
  });
});

describe("openTarget", () => {
  it("opens the worktree whose newest session was prompted last", () => {
    const state = stateWith(
      [root, wt("a"), wt("b"), wt("c")],
      {
        a: [session("s1", "a", { updated_at: "2026-10-06T10:00:00Z" }), session("s3", "a", { updated_at: "2026-10-06T11:00:00Z" })],
        b: [session("s2", "b", { updated_at: "2026-10-06T12:00:00Z" })],
      },
    );
    expect(openTarget(state, "root")?.workspace_id).toBe("b");
  });

  it("falls back to the last live worktree, skipping removed ones", () => {
    const state = stateWith([root, wt("a"), wt("b"), wt("c", { removed: true })], {});
    expect(openTarget(state, "root")?.workspace_id).toBe("b");
  });

  it("never returns the root or another root's worktree", () => {
    const other = { ...root, workspace_id: "other" };
    const state = stateWith([root, other, wt("x", { parent_workspace_id: "other" })], {});
    expect(openTarget(state, "root")).toBeNull();
  });

  it("ignores sessions of a removed worktree", () => {
    const state = stateWith(
      [root, wt("a"), wt("gone", { removed: true })],
      { gone: [session("s1", "gone", { updated_at: "2026-10-06T12:00:00Z" })] },
    );
    expect(openTarget(state, "root")?.workspace_id).toBe("a");
  });
});

describe("worktree operations", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("creates a worktree from the host's answer, as a mutating request", async () => {
    const t = setup();
    t.transport.handlers["workspace.create_worktree"] = () => wt("a");
    const created = await t.controller.createWorktree("root");
    expect(created.branch).toBe("zwiim/a");
    const req = t.transport.requests.at(-1)!;
    expect([req.op, req.params, req.options]).toEqual([
      "workspace.create_worktree",
      { workspace_id: "root" },
      { mutating: true },
    ]);
    expect(t.store.getState().workspaces).toEqual([created]);
    expect(t.store.getState().sessionsByWorkspace.a).toEqual([]);

    await t.controller.createWorktree("root", { base: "origin/main" });
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "root", base: "origin/main" });
  });

  it("starts a worktree from a pull request without setup, and keeps the fetch out of the store", async () => {
    const t = setup();
    const fetch = { status: "failed", branch: "origin/fix", message: "Couldn't fetch origin/fix from origin" } as const;
    t.transport.handlers["workspace.create_worktree"] = () => ({ ...wt("a"), fetch });
    const created = await t.controller.createWorktree("root", { from_pr: 12, run_setup: false });
    expect(created.fetch).toEqual(fetch);
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "root", from_pr: 12, run_setup: false });
    expect(t.store.getState().workspaces).toEqual([wt("a")]);

    // Setup on is the Host's default: not sent.
    await t.controller.createWorktree("root", { run_setup: true });
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "root" });
  });

  it("removes a worktree deleting its branch only when asked", async () => {
    const t = setup();
    t.transport.handlers["workspace.remove_worktree"] = () => ({
      workspace_id: "a",
      parent_workspace_id: "root",
      kept_sessions: 0,
    });
    await t.controller.removeWorktree("a", { delete_branch: false });
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "a", delete_branch: false });
    await t.controller.removeWorktree("a");
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "a" });
    // Only a forced removal names what it discards.
    await t.controller.removeWorktree("a", { force: true, discard: ["x.ts"] });
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "a", force: true, discard: ["x.ts"] });
    await t.controller.removeWorktree("a", { discard: ["x.ts"] });
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "a" });
  });

  it("restores a hidden worktree, as a mutating request, and shows it live at once", async () => {
    const t = setup();
    t.store.dispatch({ type: "workspaces", workspaces: [root, wt("a", { removed: true, checkout_kept: true, branch: null })] });
    t.transport.handlers["workspace.restore_worktree"] = () => wt("a");
    expect(await t.controller.restoreWorktree("a")).toEqual(wt("a"));
    const req = t.transport.requests.at(-1)!;
    expect([req.op, req.params, req.options]).toEqual([
      "workspace.restore_worktree",
      { workspace_id: "a" },
      { mutating: true },
    ]);
    expect(t.store.getState().workspaces).toEqual([root, wt("a")]);
  });

  it("continues a worktree after its merged PR, as a mutating request, and shows the new branch at once", async () => {
    const t = setup();
    t.store.dispatch({ type: "workspaces", workspaces: [root, wt("a")] });
    const next = wt("a", { branch: "zwiim/b", base_branch: "origin/main" });
    t.transport.handlers["workspace.continue"] = () => next;
    expect(await t.controller.continueWorkspace("a", 71)).toEqual(next);
    const req = t.transport.requests.at(-1)!;
    expect([req.op, req.params, req.options]).toEqual([
      "workspace.continue",
      { workspace_id: "a", number: 71 },
      { mutating: true },
    ]);
    expect(t.store.getState().workspaces).toEqual([root, next]);
  });

  it("asks a session to resolve conflicts, as a mutating request", async () => {
    const t = setup();
    t.transport.handlers["workspace.resolve_conflicts"] = () => ({ base: "origin/main", files: ["a.txt"] });
    expect(await t.controller.resolveConflicts("a", "s1")).toEqual({ base: "origin/main", files: ["a.txt"] });
    let req = t.transport.requests.at(-1)!;
    expect([req.op, req.params, req.options]).toEqual([
      "workspace.resolve_conflicts",
      { workspace_id: "a", session_id: "s1" },
      { mutating: true },
    ]);

    await t.controller.resolveConflicts("a", "s1", "rebase");
    req = t.transport.requests.at(-1)!;
    expect(req.params).toEqual({ workspace_id: "a", session_id: "s1", strategy: "rebase" });
  });

  it("surfaces busy and dirty refusals with their details", async () => {
    const t = setup();
    t.transport.handlers["workspace.remove_worktree"] = (p) => {
      throw p.force
        ? hostError("workspace_busy", { live_sessions: 2, terminals: 1, session_ids: ["s1", "s2"] })
        : hostError("workspace_dirty", { changes: 3 });
    };
    const dirty = await t.controller.removeWorktree("a").catch((e: ZwiimClientError) => e);
    expect(dirtyDetails(dirty)).toEqual({ changes: 3 });
    expect(busyDetails(dirty)).toBeNull();
    const busy = await t.controller.removeWorktree("a", { force: true }).catch((e: ZwiimClientError) => e);
    expect(busyDetails(busy)).toEqual({ live_sessions: 2, terminals: 1, session_ids: ["s1", "s2"] });
    expect(t.transport.requests.map((r) => r.params)).toEqual([
      { workspace_id: "a" },
      { workspace_id: "a", force: true },
    ]);
    expect(t.transport.requests.every((r) => r.options?.mutating)).toBe(true);
    expect(t.transport.count("workspace.list")).toBe(0);
  });

  it("stops a session's agent once, as a mutation, and never retries an unknown outcome", async () => {
    const t = setup();
    t.transport.handlers["session.stop"] = () => ({});
    await t.controller.stopSession("s1");
    expect(t.transport.requests.at(-1)).toEqual({
      op: "session.stop",
      params: { session_id: "s1" },
      options: { mutating: true },
    });
    t.transport.handlers["session.stop"] = () => {
      throw new ZwiimClientError("unknown_outcome", "response lost");
    };
    await expect(t.controller.stopSession("s2")).rejects.toMatchObject({ code: "unknown_outcome" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.transport.requests.filter((r) => r.op === "session.stop").map((r) => r.params)).toEqual([
      { session_id: "s1" },
      { session_id: "s2" },
    ]);
  });

  it("follows removal through the feed: a worktree with sessions stays, removed", async () => {
    const t = setup();
    t.transport.handlers["workspace.list"] = () => [root, wt("a"), wt("b")];
    t.transport.handlers["session.list"] = (p) => (p.workspace_id === "a" ? [session("s1", "a")] : []);
    t.transport.handlers["workspace.remove_worktree"] = (p) => {
      if (p.workspace_id === "a") {
        t.transport.feedEvent("workspace.changed", { workspace: wt("a", { removed: true, branch: null }) });
        return { workspace_id: "a", parent_workspace_id: "root", kept_sessions: 1 };
      }
      t.transport.feedEvent("workspace.removed", { workspace_id: "b" });
      return { workspace_id: "b", parent_workspace_id: "root", kept_sessions: 0 };
    };
    await goLive(t);
    const listsBefore = t.transport.requests.length;
    expect((await t.controller.removeWorktree("a", { force: true })).kept_sessions).toBe(1);
    await t.controller.removeWorktree("b");
    const nodes = selectWorkspaceTree(t.store.getState())[0]!.worktrees;
    expect(nodes.map((n) => [n.workspace.workspace_id, n.workspace.removed, n.sessions?.map((s) => s.session_id)])).toEqual([
      ["a", true, ["s1"]],
    ]);
    expect(t.transport.requests.length - listsBefore).toBe(2);
  });

  it("removes a repository once, as a mutation, following the feed", async () => {
    const t = setup();
    t.transport.handlers["workspace.list"] = () => [root, wt("a")];
    t.transport.handlers["session.list"] = () => [];
    t.transport.handlers["workspace.remove"] = (p) => {
      if (!p.force) throw hostError("workspace_dirty", { changes: 2 });
      t.transport.feedEvent("workspace.removed", { workspace_id: "a" });
      t.transport.feedEvent("workspace.removed", { workspace_id: "root" });
      return { workspace_id: "root", archived_worktrees: ["a"] };
    };
    await goLive(t);
    const dirty = await t.controller.removeWorkspace("root").catch((e: ZwiimClientError) => e);
    expect(dirtyDetails(dirty)).toEqual({ changes: 2 });
    expect(await t.controller.removeWorkspace("root", { force: true })).toEqual({
      workspace_id: "root",
      archived_worktrees: ["a"],
    });
    const sent = t.transport.requests.filter((r) => r.op === "workspace.remove");
    expect(sent.map((r) => [r.params, r.options])).toEqual([
      [{ workspace_id: "root" }, { mutating: true }],
      [{ workspace_id: "root", force: true }, { mutating: true }],
    ]);
    await flush();
    expect(selectWorkspaceTree(t.store.getState())).toEqual([]);
  });

  it("removes a repository keeping or deleting its folders only when asked", async () => {
    const t = setup();
    t.transport.handlers["workspace.remove"] = () => ({
      workspace_id: "root",
      archived_worktrees: ["a"],
      deleted_worktrees: ["b"],
    });
    expect((await t.controller.removeWorkspace("root", { keep_checkout: false })).deleted_worktrees).toEqual(["b"]);
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "root", keep_checkout: false });
    await t.controller.removeWorkspace("root", { force: true, keep_checkout: true });
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "root", force: true, keep_checkout: true });
    await t.controller.removeWorkspace("root");
    expect(t.transport.requests.at(-1)!.params).toEqual({ workspace_id: "root" });
  });

  it("deletes a session once, following the feed", async () => {
    const t = setup();
    t.transport.handlers["workspace.list"] = () => [root, wt("a")];
    t.transport.handlers["session.list"] = (p) => (p.workspace_id === "a" ? [session("s1", "a"), session("s2", "a")] : []);
    t.transport.handlers["session.delete"] = (p) => {
      if (p.session_id === "s2") throw hostError("turn_in_progress");
      t.transport.feedEvent("session.removed", { session_id: "s1", workspace_id: "a" });
      return {};
    };
    await goLive(t);
    await t.controller.deleteSession("s1");
    const busy = await t.controller.deleteSession("s2").catch((e: ZwiimClientError) => e);
    expect((busy as ZwiimClientError).code).toBe("turn_in_progress");
    expect(t.store.getState().sessionsByWorkspace.a!.map((s) => s.session_id)).toEqual(["s2"]);
    const deletes = t.transport.requests.filter((r) => r.op === "session.delete");
    expect(deletes.map((r) => [r.params, r.options?.mutating])).toEqual([
      [{ session_id: "s1" }, true],
      [{ session_id: "s2" }, true],
    ]);
  });

  it("loads a diff, and one file's patch", async () => {
    const t = setup();
    t.transport.handlers["git.diff"] = (p) => ({
      base_commit: "abc",
      files: [{ path: "a.txt", change: "added", additions: 1, deletions: 0, binary: false, too_large: false, untracked: true }],
      truncated: false,
      ...(p.file ? { patch: "+x\n" } : {}),
    });
    expect((await t.controller.loadDiff("a")).files[0]!.untracked).toBe(true);
    expect((await t.controller.loadDiff("a", "a.txt")).patch).toBe("+x\n");
    expect(t.transport.requests.map((r) => [r.params, r.options?.mutating ?? false])).toEqual([
      [{ workspace_id: "a" }, false],
      [{ workspace_id: "a", file: "a.txt" }, false],
    ]);
  });

  it("sends diff options only to a Host with diff scopes", async () => {
    const t = setup();
    t.transport.handlers["git.diff"] = () => ({ base_commit: null, files: [], truncated: false });
    await goLive(t);
    await t.controller.loadDiff("a", "p.png", { scope: "last_commit", renames: true, images: true, whole_file: false });
    await t.controller.loadDiff("a", undefined, { ignore_whitespace: true, scope: undefined });
    expect(t.transport.requests.filter((r) => r.op === "git.diff").map((r) => r.params)).toEqual([
      { workspace_id: "a", file: "p.png", scope: "last_commit", renames: true, images: true },
      { workspace_id: "a", ignore_whitespace: true },
    ]);

    const old = setup();
    old.transport.handlers["host.hello"] = () => hello({ capabilities: [] });
    old.transport.handlers["git.diff"] = () => ({ base_commit: null, files: [], truncated: false });
    await goLive(old);
    await old.controller.loadDiff("a", undefined, { scope: "uncommitted", renames: true });
    expect(old.transport.requests.filter((r) => r.op === "git.diff").map((r) => r.params)).toEqual([{ workspace_id: "a" }]);
  });

  it("rejects a send in a removed worktree without resending or re-listing", async () => {
    const t = setup();
    for (const op of ["session.send", "session.start"] as const) {
      t.transport.handlers[op] = () => {
        throw new ZwiimClientError("workspace_removed", "The workspace was removed", 410);
      };
    }
    await expect(
      t.controller.sendMessage({ session_id: "s1", blocks: [{ type: "text", text: "hi" }] }),
    ).rejects.toMatchObject({ code: "workspace_removed" });
    await expect(
      t.controller.startSession({ workspace_id: "a", agent: "claude_code", blocks: [] }),
    ).rejects.toMatchObject({ code: "workspace_removed" });
    await flush();
    expect(t.transport.count("session.send")).toBe(1);
    expect(t.transport.count("workspace.list")).toBe(0);
    expect(t.store.getState().sessions.s1).toBeUndefined();
  });

  it("rebuilds the whole tree from the host on reconnect", async () => {
    const t = setup();
    let working = true;
    t.transport.handlers["workspace.list"] = () => [root, wt("a"), wt("b")];
    t.transport.handlers["session.list"] = (p) =>
      p.workspace_id === "a" ? [session("s1", "a", { live: working, status: "in_progress" })] : [];
    await goLive(t);
    expect(selectWorkspaceTree(t.store.getState())[0]!.worktrees.map((n) => n.working)).toEqual([1, 0]);

    working = false;
    t.transport.channel.drop();
    await vi.advanceTimersByTimeAsync(500);
    t.transport.channel.open();
    await flush();
    expect(t.transport.count("session.list")).toBe(0);
    expect(selectWorkspaceTree(t.store.getState())[0]!.worktrees.map((n) => n.working)).toEqual([0, 0]);
  });
});

describe("LocalTransport error details", () => {
  it("passes the host's details through, and only objects", async () => {
    const reply = (details: unknown) =>
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { code: "workspace_busy", message: "busy", details } }), {
          status: 409,
        }),
      );
    let t = new LocalTransport({ url: "http://h", token: "t", fetch: reply({ live_sessions: 2, terminals: 1 }) });
    const fail = (tr: LocalTransport) =>
      tr.request("workspace.remove_worktree", { workspace_id: "a" }).then(
        () => null,
        (e: ZwiimClientError) => e,
      );
    const e = (await fail(t))!;
    // A host that names no sessions reads as none named.
    expect([e.code, e.status, busyDetails(e)]).toEqual([
      "workspace_busy",
      409,
      { live_sessions: 2, terminals: 1, session_ids: [] },
    ]);
    t = new LocalTransport({ url: "http://h", token: "t", fetch: reply([1]) });
    const e2 = (await fail(t))!;
    expect(e2.details).toBeUndefined();
  });

  it("names the operation a busy repository is in, and only as text", () => {
    const busy = (details: Record<string, unknown>) =>
      busyDetails(new ZwiimClientError("workspace_busy", "busy", 409, details));
    const none = { live_sessions: 0, terminals: 0, session_ids: [] };
    expect(busy({ ...none, operation: "rebase" })).toStrictEqual({ ...none, operation: "rebase" });
    // Agents running, or an operation the host could not name: no operation.
    expect(busy({ live_sessions: 1, terminals: 0, session_ids: ["s1"] })).toStrictEqual({
      live_sessions: 1,
      terminals: 0,
      session_ids: ["s1"],
    });
    expect(busy({ ...none, operation: 7 })).toStrictEqual(none);
  });
});

describe("adding a large folder", () => {
  it("surfaces large_folder details and re-sends with allow_large only when asked", async () => {
    const t = setup();
    await goLive(t);
    const { controller, transport } = t;
    transport.handlers["workspace.add"] = (p: Record<string, unknown>) => {
      if (!p.allow_large) throw new ZwiimClientError("large_folder", "big", 409, { files: 5001, bytes: 10, at_least: true });
      return root;
    };
    const e = await controller.addWorkspace("/tmp/big").catch((x) => x);
    expect(largeFolderDetails(e)).toEqual({ files: 5001, bytes: 10, at_least: true });
    await controller.addWorkspace("/tmp/big", { allowLarge: true });
    await controller.addWorkspaceAt(["big"], { allowLarge: true });
    transport.handlers["workspace.add"] = () => root;
    await controller.addWorkspaceAt(["small"]);
    expect(transport.requests.filter((r) => r.op === "workspace.add").map((r) => r.params)).toEqual([
      { path: "/tmp/big" },
      { path: "/tmp/big", allow_large: true },
      { home_path: ["big"], allow_large: true },
      { home_path: ["small"] },
    ]);
  });

  it("words the size for the prompt", () => {
    expect(largeFolderText({ files: 5001, bytes: 10, at_least: true })).toBe("more than 5,000 files");
    expect(largeFolderText({ files: 12, bytes: 600 * 1024 * 1024, at_least: true })).toBe("more than 500 MB");
    expect(largeFolderText({ files: 12431, bytes: 1932735283, at_least: false })).toBe("12,431 files (1.8 GB)");
    expect(largeFolderText({ files: 1, bytes: 3 * 1024 * 1024, at_least: false })).toBe("1 file (3 MB)");
    expect(largeFolderDetails(new ZwiimClientError("workspace_dirty", "x", 409, { changes: 1 }))).toBeNull();
  });
});

describe("publishing", () => {
  it("reads whether a failed publish still created the GitHub repository", () => {
    expect(publishFailedDetails(new ZwiimClientError("publish_failed", "x", 500, { created_on_github: true }))).toEqual({
      created_on_github: true,
    });
    expect(publishFailedDetails(new ZwiimClientError("publish_failed", "x", 500, { created_on_github: false }))).toEqual(
      { created_on_github: false },
    );
    expect(publishFailedDetails(new ZwiimClientError("workspace_dirty", "x", 409, { changes: 1 }))).toBeNull();
  });
});
