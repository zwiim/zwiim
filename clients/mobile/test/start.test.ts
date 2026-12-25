import { buildWorkspaceTree, ZwiimClientError, type AgentSummary, type AttachmentTarget, type ModesOption, type SessionOptions, type WorkspaceInfo } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import {
  agentNote,
  canStart,
  choiceValue,
  defaultAgent,
  draftLost,
  filesTarget,
  confirmBeforeStart,
  modeChoosable,
  modeValue,
  offeredAgents,
  startChoices,
  startError,
  startOptions,
  startParams,
  startRowSub,
  startTarget,
  type StartTarget,
} from "../src/sessions/start";
import { EMPTY_PENDING, pendingReducer, uploadPending, type DraftRef, type PendingAction, type PendingFile, type PendingState } from "../src/attachments/pending";
import { worktreeChoices } from "../src/host/workspace";
import { worktreeSessions } from "../src/sessions/worktree";

const ws = (id: string, over: Partial<WorkspaceInfo> = {}): WorkspaceInfo => ({
  workspace_id: id,
  name: id,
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
  ...over,
});
const wt = (id: string, root: string, over: Partial<WorkspaceInfo> = {}) =>
  ws(id, { kind: "worktree", parent_workspace_id: root, branch: `zwiim/${id}`, base_branch: "main", ...over });

const LIST = [
  ws("zwiim", { display_path: "~/code/zwiim" }),
  wt("fix", "zwiim", { branch: "fix-auth" }),
  wt("old", "zwiim", { removed: true, branch: "old-branch" }),
  ws("notes", { is_git_repo: false, branch: null }),
];

const OPTIONS: SessionOptions = {
  model: {
    current: "sonnet",
    values: [
      { value: "sonnet", label: "Claude Sonnet", description: null },
      { value: "opus", label: "Claude Opus", description: "Most capable" },
    ],
  },
  effort: { current: "medium", values: ["low", "medium", "high"].map((v) => ({ value: v, label: v, description: null })) },
  modes: {
    current: "default",
    ask_first: "default",
    values: [
      { value: "default", label: "Manual", description: null, kind: "standard" },
      { value: "plan", label: "Plan", description: null, kind: "plan" },
      { value: "bypassPermissions", label: "Bypass permissions", description: null, kind: "full_access" },
    ],
  },
};
const CLAUDE_MODES = OPTIONS.modes!;
const GEMINI_MODES: ModesOption = {
  current: "yolo",
  ask_first: "default",
  values: ["default", "autoEdit", "yolo"].map((v) => ({ value: v, label: v, description: null, kind: null })),
};

const agent = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
  agent: id,
  name: id,
  available: true,
  reason: null,
  support: "experimental",
  adapter: null,
  options: null,
  effort_by_model: {},
  commands: null,
  ...over,
});
const CLAUDE = agent("claude_code", { name: "Claude Code", support: "supported", options: OPTIONS });

const ready = (id: string): StartTarget => startTarget(LIST, id);

describe("a first prompt with files", () => {
  const files = [{ type: "attachment" as const, attachment_id: "att-1" }];
  it("sends the text, then the files, and may carry files alone", () => {
    const both = startParams({ target: ready("fix"), agent: CLAUDE, picks: {}, prompt: " read this ", files, client_message_id: "m" });
    expect(both?.blocks).toEqual([{ type: "text", text: "read this" }, ...files]);
    const only = startParams({ target: ready("fix"), agent: CLAUDE, picks: {}, prompt: "  ", files, client_message_id: "m" });
    expect(only?.blocks).toEqual(files);
    expect(startParams({ target: ready("fix"), agent: CLAUDE, picks: {}, prompt: "", files: [], client_message_id: "m" })).toBeNull();
  });

  it("asks to attach again when the Host lost a file", () => {
    expect(startError(new ZwiimClientError("attachment_not_found", "gone", 404), "Mac", null)).toBe(
      "An attachment is no longer available. Attach it again.",
    );
  });
});

describe("the start row's line under its title", () => {
  it("names where New session would start", () => {
    expect(startRowSub(ready("fix"), "workspaces")).toBe("in zwiim · fix-auth");
    expect(startRowSub(startTarget(LIST, "zwiim"), "workspaces")).toBe("in zwiim · new worktree");
  });

  it("asks to pick a worktree when there is none to start in", () => {
    expect(startRowSub(startTarget([], null), "workspaces")).toBe("Pick a worktree");
    expect(startRowSub(startTarget(LIST, "old"), "workspaces")).toBe("Pick a worktree");
    expect(startRowSub(startTarget(null, null), "workspaces")).toBe("Pick a worktree");
  });

  it("says what a chat is in Chats, whatever worktree there is", () => {
    expect(startRowSub(ready("fix"), "chats")).toBe("No project needed. Move it into a worktree any time.");
    expect(startRowSub(startTarget([], null), "chats")).toBe("No project needed. Move it into a worktree any time.");
  });

  it("follows the same default as New session's own", () => {
    expect(startRowSub(filesTarget(LIST, null), "workspaces")).toBe("in zwiim · fix-auth");
  });
});

describe("a new chat", () => {
  const chat: StartTarget = { kind: "free" };
  const base = { target: chat, agent: CLAUDE, picks: {}, prompt: "hi", client_message_id: "m" };
  const files = [{ type: "attachment" as const, attachment_id: "att-1" }];

  it("starts with no workspace", () => {
    expect(canStart(base)).toBe(true);
    const params = startParams(base)!;
    expect(params).toMatchObject({ agent: "claude_code", blocks: [{ type: "text", text: "hi" }] });
    expect(params).not.toHaveProperty("workspace_id");
    expect(params).not.toHaveProperty("draft_id");
  });

  it("names the draft its files went to", () => {
    expect(startParams({ ...base, files, draft_id: "d1" })).toMatchObject({ draft_id: "d1", blocks: [{ type: "text" }, ...files] });
    expect(startParams({ ...base, prompt: " ", files, draft_id: "d1" })?.blocks).toEqual(files);
  });

  it("needs a prompt or a file, and a runnable agent", () => {
    expect(startParams({ ...base, prompt: " " })).toBeNull();
    expect(canStart({ ...base, prompt: " ", files })).toBe(true);
    expect(canStart({ ...base, agent: null })).toBe(false);
  });

  it("is never sent to a workspace start, which has no draft", () => {
    const params = startParams({ target: ready("fix"), agent: CLAUDE, picks: {}, prompt: "hi", draft_id: "d1", client_message_id: "m" })!;
    expect(params.workspace_id).toBe("fix");
    expect(params).not.toHaveProperty("draft_id");
  });

  it("says its draft is gone, not a workspace, when the start named one", () => {
    const gone = "An attachment is no longer available. Attach it again.";
    expect(startError(new ZwiimClientError("not_found", "gone", 404), "Mac", null, "d1")).toBe(gone);
    expect(startError(new ZwiimClientError("invalid_input", "taken", 400), "Mac", null, "d1")).toBe(gone);
    expect(startError(new ZwiimClientError("not_found", "gone", 404), "Mac", null)).toMatch(/workspace is gone/);
  });

  it("blames no draft when a text-only start was refused", () => {
    // Nothing was attached, so nothing is to be attached again.
    expect(startError(new ZwiimClientError("invalid_input", "no", 400), "Mac", null)).toBe("Couldn't start the session. Try again.");
    expect(draftLost(new ZwiimClientError("invalid_input", "no", 400), undefined)).toBe(false);
  });

  it("loses its draft only to a refusal that names it", () => {
    expect(draftLost(new ZwiimClientError("not_found", "x", 404), "d1")).toBe(true);
    expect(draftLost(new ZwiimClientError("invalid_input", "x", 400), "d1")).toBe(true);
    expect(draftLost(new ZwiimClientError("network", "x", 0), "d1")).toBe(false);
    expect(draftLost(new ZwiimClientError("agent_not_installed", "x", 400), "d1")).toBe(false);
  });

  it("goes up again to a new draft after the Host lost the first", async () => {
    const draft: DraftRef = { current: null };
    let state: PendingState = pendingReducer(EMPTY_PENDING, {
      type: "add",
      files: [{ id: "a", name: "a.pdf", size: 1, mime_type: "application/pdf", uri: "file:///a.pdf" }],
    });
    const dispatch = (a: PendingAction) => (state = pendingReducer(state, a));
    const targets: unknown[] = [];
    const put = (draft_id: string) => async (_f: PendingFile, to: AttachmentTarget) => {
      targets.push(to);
      return { attachment_id: `att-${draft_id}`, name: "a.pdf", size: 1, mime_type: "application/pdf", draft_id };
    };
    const describe = () => "x";

    const first = (await uploadPending(state.files, { draft: true }, put("d1"), dispatch, describe, draft))!;
    const request = startParams({ ...base, files: first, draft_id: draft.current ?? undefined })!;
    expect(request.draft_id).toBe("d1");

    // The start is refused: the draft is dropped, and the file goes to a new one.
    const refusal = new ZwiimClientError("not_found", "gone", 404);
    expect(draftLost(refusal, request.draft_id)).toBe(true);
    draft.current = null;
    dispatch({ type: "forget_uploads" });
    const again = (await uploadPending(state.files, { draft: true }, put("d2"), dispatch, describe, draft))!;
    expect(targets).toEqual([{ draft: true }, { draft: true }]);
    expect(startParams({ ...base, files: again, draft_id: draft.current ?? undefined })?.draft_id).toBe("d2");
  });
});

describe("New session's first target: the choice in Files", () => {
  it("opens a chosen root on the worktree Files shows there, else a new worktree in that root", () => {
    expect(filesTarget(LIST, "zwiim")).toMatchObject({ kind: "ready", workspace: { workspace_id: "fix" } });
    expect(filesTarget([LIST[0]!], "zwiim")).toMatchObject({ kind: "new_worktree", root: { workspace_id: "zwiim" } });
    expect(filesTarget(LIST, "notes")).toMatchObject({ kind: "new_worktree", root: { workspace_id: "notes" } });
  });

  it("says a chosen worktree was removed instead of swapping in another", () => {
    expect(filesTarget(LIST, "old")).toEqual({ kind: "removed", label: "zwiim · old-branch" });
    expect(filesTarget(LIST, "fix")).toMatchObject({ kind: "ready", workspace: { workspace_id: "fix" } });
  });

  it("defaults only when nothing known was chosen", () => {
    expect(filesTarget(LIST, null)).toMatchObject({ kind: "ready", workspace: { workspace_id: "fix" } });
    expect(filesTarget(LIST, "missing")).toMatchObject({ kind: "ready", workspace: { workspace_id: "fix" } });
    expect(filesTarget(null, "fix")).toEqual({ kind: "loading" });
  });
});

describe("where a new session starts", () => {
  it("starts a repository's root in a new worktree, as Desktop does", () => {
    const root = LIST[0]!;
    expect(startTarget(LIST, "zwiim")).toEqual({ kind: "new_worktree", root, label: "zwiim · new worktree" });
    // Nothing chosen: the worktree Files shows.
    expect(startTarget(LIST, null)).toMatchObject({ kind: "ready", workspace: { workspace_id: "fix" } });
    // With no worktree anywhere, the first root, in a new worktree.
    expect(startTarget([root], null)).toEqual({ kind: "new_worktree", root, label: "zwiim · new worktree" });
    // Start can go, but there is no worktree to send yet.
    const input = { target: startTarget(LIST, "zwiim"), agent: CLAUDE, picks: {}, prompt: "hi", client_message_id: "m" };
    expect(canStart(input)).toBe(true);
    expect(startParams(input)).toBeNull();
  });

  it("starts a plain folder in a new worktree too: the Host runs nothing in a root", () => {
    const notes = LIST.find((w) => w.workspace_id === "notes")!;
    expect(startTarget(LIST, "notes")).toEqual({ kind: "new_worktree", root: notes, label: "notes · new worktree" });
    expect(startTarget([notes], null)).toEqual({ kind: "new_worktree", root: notes, label: "notes · new worktree" });
  });

  it("can start only with a live target, a runnable agent and something to send", () => {
    const base = { target: ready("fix"), agent: CLAUDE, picks: {}, prompt: "hi", client_message_id: "m" };
    expect(canStart(base)).toBe(true);
    expect(canStart({ ...base, target: startTarget(LIST, "old") })).toBe(false);
    expect(canStart({ ...base, target: startTarget(null, null) })).toBe(false);
    expect(canStart({ ...base, agent: null })).toBe(false);
    expect(canStart({ ...base, prompt: " " })).toBe(false);
  });

  it("starts in the chosen worktree, labelled workspace · worktree", () => {
    expect(ready("fix")).toMatchObject({ kind: "ready", workspace: { workspace_id: "fix" }, label: "zwiim · fix-auth" });
    const params = startParams({ target: ready("fix"), agent: CLAUDE, picks: {}, prompt: "hi", client_message_id: "m" });
    expect(params?.workspace_id).toBe("fix");
  });

  it("never swaps a chosen worktree for its root", () => {
    // Removed: no target at all, not the root that Files falls back to.
    expect(startTarget(LIST, "old")).toEqual({ kind: "removed", label: "zwiim · old-branch" });
    // Gone from the host entirely.
    expect(startTarget(LIST, "vanished")).toEqual({ kind: "removed", label: null });
    // Only when nothing was ever chosen does it default, to the worktree Files shows.
    expect(startTarget(LIST, null)).toMatchObject({ kind: "ready", workspace: { workspace_id: "fix" } });
    expect(startTarget(null, "fix")).toEqual({ kind: "loading" });
    expect(startTarget([], null)).toEqual({ kind: "none" });
  });

  it("can't start in a removed worktree", () => {
    const target = startTarget(LIST, "old");
    expect(startParams({ target, agent: CLAUDE, picks: {}, prompt: "hi", client_message_id: "m" })).toBeNull();
    const tree = buildWorkspaceTree({ workspaces: LIST, sessionsByWorkspace: {}, sessions: {} });
    expect(worktreeChoices(tree, "zwiim").map((n) => n.workspace.workspace_id)).toEqual(["fix"]);
  });
});

describe("the session.start request", () => {
  it("sends every option the agent offers, as Desktop does", () => {
    const params = startParams({
      target: ready("fix"),
      agent: CLAUDE,
      picks: { model: "opus", effort: "high", mode_id: "plan" },
      prompt: "  fix the login bug \n",
      client_message_id: "msg-1",
    });
    expect(params).toEqual({
      workspace_id: "fix",
      agent: "claude_code",
      blocks: [{ type: "text", text: "fix the login bug" }],
      client_message_id: "msg-1",
      options: { model: "opus", effort: "high", mode_id: "plan" },
    });
  });

  it("sends model and effort as the agent has them, and mode only when changed", () => {
    expect(startOptions(OPTIONS, {})).toEqual({ model: "sonnet", effort: "medium" });
    expect(startOptions({ ...OPTIONS, modes: CLAUDE_MODES }, {}).mode_id).toBeUndefined();
    expect(startOptions(OPTIONS, { mode_id: "default" })).toEqual({ model: "sonnet", effort: "medium" });
    expect(startOptions({ ...OPTIONS, modes: CLAUDE_MODES }, { mode_id: "plan" }).mode_id).toBe("plan");
    expect(startOptions(OPTIONS, { mode_id: "bypassPermissions" })).toEqual({ model: "sonnet", effort: "medium", mode_id: "bypassPermissions" });
    // A pick the agent no longer offers falls back to its own.
    expect(startOptions(OPTIONS, { model: "gone" }).model).toBe("sonnet");
    expect(startOptions({ ...OPTIONS, modes: CLAUDE_MODES }, { mode_id: "gone" }).mode_id).toBeUndefined();
    // Codex's plan switch only when picked, and only where it has one.
    expect(startOptions({ ...OPTIONS, plan: false }, { plan: true }).plan).toBe(true);
    expect(startOptions(OPTIONS, { plan: true }).plan).toBeUndefined();
  });

  it("offers and sends the effort of the model picked, none on a model without one", () => {
    const low_high = { current: "low", values: ["low", "high"].map((v) => ({ value: v, label: v, description: null })) };
    const claude = agent("claude_code", { options: OPTIONS, effort_by_model: { sonnet: low_high, opus: null } });
    // Sonnet (the agent's model) has run here: its own levels, not the agent-wide ones.
    expect(startChoices(claude, {})?.effort).toEqual(low_high);
    expect(startOptions(startChoices(claude, {}), {})).toEqual({ model: "sonnet", effort: "low" });
    // Opus offers none: no Effort row, and none is sent even if one was picked.
    const opus = { model: "opus", effort: "high" };
    expect(startChoices(claude, opus)?.effort).toBeNull();
    const params = startParams({ target: ready("fix"), agent: claude, picks: opus, prompt: "hi", client_message_id: "m" });
    expect(params?.options).toEqual({ model: "opus" });
    // Back on Sonnet the pick holds while that model offers it.
    expect(startOptions(startChoices(claude, { ...opus, model: "sonnet" }), { ...opus, model: "sonnet" })).toEqual({ model: "sonnet", effort: "high" });
    // A model that hasn't run here yet keeps the agent-wide effort.
    expect(startChoices(agent("claude_code", { options: OPTIONS }), { model: "opus" })?.effort).toEqual(OPTIONS.effort);
  });

  it("sends no options for an agent that hasn't advertised any", () => {
    const params = startParams({ target: ready("fix"), agent: agent("codex"), picks: {}, prompt: "hi", client_message_id: "m" });
    expect(params).toEqual({ workspace_id: "fix", agent: "codex", blocks: [{ type: "text", text: "hi" }], client_message_id: "m" });
  });

  it("needs a runnable agent and a prompt", () => {
    const base = { target: ready("fix"), picks: {}, client_message_id: "m" };
    expect(startParams({ ...base, agent: CLAUDE, prompt: "   " })).toBeNull();
    expect(startParams({ ...base, agent: null, prompt: "hi" })).toBeNull();
    expect(startParams({ ...base, agent: agent("gemini", { available: false, reason: "not_installed" }), prompt: "hi" })).toBeNull();
  });
});

describe("the choices", () => {
  it("defaults to the first available agent and names why others can't run", () => {
    const list = [agent("gemini", { available: false, reason: "not_installed" }), agent("codex", { support: "supported" }), CLAUDE];
    expect(defaultAgent(list)).toBe("codex");
    expect(defaultAgent([list[0]!])).toBeNull();
    expect(defaultAgent(null)).toBeNull();
    expect(agentNote(list[0]!)).toBe("not installed");
    expect(agentNote(agent("x", { available: false, reason: "unsupported_platform" }))).toBe("not supported here");
    expect(agentNote(agent("x", { available: false, reason: "disabled" }))).toBe("disabled");
    expect(agentNote(agent("x", { available: false, reason: "installing" }))).toBe("setting up");
    expect(agentNote(agent("x", { available: false, reason: "needs_network" }))).toBe("setup needs network");
    expect(agentNote(agent("x", { available: false, reason: "setup_failed" }))).toBe("setup failed");
    expect(agentNote(CLAUDE)).toBeNull();
  });

  it("offers only Claude Code and Codex for a new session", () => {
    const list = [agent("gemini", { support: "experimental" }), agent("codex", { support: "supported" }), CLAUDE];
    expect(offeredAgents(list)?.map((a) => a.agent)).toEqual(["codex", CLAUDE.agent]);
    expect(offeredAgents(null)).toBeNull();
  });

  it("labels agents Zwiim does not support yet, and prefers a supported one", () => {
    const list = [agent("gemini"), agent("opencode", { available: false, reason: "not_installed" }), CLAUDE];
    expect(agentNote(list[0]!)).toBe("experimental");
    expect(agentNote(list[1]!)).toBe("not installed");
    expect(defaultAgent(list)).toBe("claude_code");
    expect(defaultAgent([list[0]!])).toBe("gemini");
    // The host's default agent comes first while it can run.
    expect(defaultAgent([CLAUDE, { ...agent("codex"), default: true }])).toBe("codex");
    expect(defaultAgent([CLAUDE, { ...list[1]!, default: true }])).toBe("claude_code");
  });

  it("asks before starting in the agent's full-access mode unless asked here already", () => {
    const fullAccess = { ...CLAUDE_MODES, current: "bypassPermissions" };
    // Shown as the start (a Host default, or the agent's own config): asks on Start.
    expect(confirmBeforeStart(fullAccess, "bypassPermissions", null)).toBe(true);
    expect(confirmBeforeStart(fullAccess, "bypassPermissions", "bypassPermissions")).toBe(false);
    expect(confirmBeforeStart(CLAUDE_MODES, "default", null)).toBe(false);
    // Untagged modes never ask.
    expect(confirmBeforeStart(GEMINI_MODES, "yolo", null)).toBe(false);
    expect(confirmBeforeStart(null, null, null)).toBe(false);
  });

  it("shows the pick while offered, else the agent's current", () => {
    expect(choiceValue(OPTIONS.model!, "opus")).toBe("opus");
    expect(choiceValue(OPTIONS.model!, "gone")).toBe("sonnet");
    expect(modeValue(CLAUDE_MODES, undefined)).toBe("default");
    expect(modeValue(CLAUDE_MODES, "plan")).toBe("plan");
    expect(modeValue(GEMINI_MODES, undefined)).toBe("yolo");
    expect(modeValue(null, "plan")).toBeNull();
    expect(modeChoosable(CLAUDE_MODES)).toBe(true);
    expect(modeChoosable({ ...CLAUDE_MODES, values: CLAUDE_MODES.values.slice(0, 1) })).toBe(false);
    expect(modeChoosable(null)).toBe(false);
  });

  it("says why a start failed", () => {
    const err = (code: string) => new ZwiimClientError(code, "x");
    expect(startError(err("workspace_removed"), "Studio", null)).toBe("That worktree was archived. Choose another workspace.");
    expect(startError(err("root_workspace"), "Studio", null)).toBe("Sessions run in a worktree, not the workspace folder. Choose a worktree.");
    expect(startError(err("agent_not_installed"), "Studio", "Codex")).toBe("Codex isn't installed on Studio.");
    expect(startError(err("unknown_outcome"), "Studio", null)).toBe("Not sure the session started. Check Sessions before starting again.");
    expect(startError(err("network"), "Studio", null)).toBe("Not connected to Studio. Try again when it's back.");
    expect(startError(new Error("boom"), "Studio", null)).toBe("Couldn't start the session. Try again.");
  });
});

describe("a worktree's session strip", () => {
  it("names a worktree by branch and a plain folder by name; an unlisted one has no strip", () => {
    const state = { workspaces: LIST, sessionsByWorkspace: {}, sessions: {} };
    expect(worktreeSessions(state, "fix")).toEqual({ workspace_id: "fix", label: "⎇ fix-auth", removed: false, sessions: [] });
    expect(worktreeSessions(state, "notes")?.label).toBe("notes");
    expect(worktreeSessions(state, "old")?.removed).toBe(true);
    expect(worktreeSessions(state, "vanished")).toBeNull();
  });
});
