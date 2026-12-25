import { act, render } from "@testing-library/react";
import { vi } from "vitest";
import {
  HostClient,
  HostController,
  ZwiimClientError,
  type AgentStatus,
  type HistoryTurn,
  type PlanContinues,
  type Progress,
  type SavedPlan,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { SessionPanel } from "@/panels/SessionPanel";

import { FakeTransport, tick } from "./fakes";

// A session with a plan, on a fake Host: what the plan and Tasks tests share.

export const titles = ["Map the reconnect paths", "Patch the LAN client", "Run the LAN tests", "Update the docs", "Ship it"];

export const working: Progress = {
  steps: titles.map((title, i) => ({ title, status: i < 2 ? "completed" : i === 2 ? "in_progress" : "pending" })),
  completed: 2,
  total: 5,
};

export const stopped: SavedPlan = {
  steps: titles.map((title, i) => ({ title, status: i < 2 ? "completed" : "pending" })),
  completed: 2,
  total: 5,
  plan_id: "p1",
  agent: "claude_code",
  state: "interrupted",
  resumable: true,
};

const workspace = (parent: string | null, removed = false): WorkspaceInfo => ({
  workspace_id: "w1",
  name: "repo",
  alias: null,
  kind: parent === null ? "root" : "worktree",
  parent_workspace_id: parent,
  branch: "zwiim/w1",
  base_branch: null,
  base_commit: null,
  removed,
  checkout_kept: false,
  is_git_repo: true,
  display_path: null,
});

const session = (session_id: string, title: string) => ({
  session_id,
  workspace_id: "w1",
  agent: "claude_code",
  title,
  status: "active",
  live: true,
  created_at: "",
  updated_at: "",
});

export const turn = (turn_id: string, role: string, blocks: HistoryTurn["blocks"]): HistoryTurn => ({
  turn_id,
  role,
  blocks,
  timestamp: "",
  completed_at: null,
  duration_ms: null,
  model: null,
  usage: null,
});

export async function mountPlan(
  t: FakeTransport,
  opts: {
    sessionId?: string;
    status?: AgentStatus;
    progress?: Progress | null;
    usage?: { used: number | null; size: number | null } | null;
    /** The running turn's message, so the turn settles when it ends. */
    sent?: { message_id: string; blocks: { type: "text"; text: string }[] } | null;
    lastError?: { message: string; code: string } | null;
    history?: {
      turns?: HistoryTurn[];
      progress?: SavedPlan | null;
      continues?: PlanContinues | null;
      continued_in?: { session_id: string } | null;
    };
    parent?: string | null;
    removed?: boolean;
  } = {},
) {
  const sessionId = opts.sessionId ?? "s1";
  t.handlers["workspace.list"] = () => [workspace(opts.parent === undefined ? "w0" : opts.parent, opts.removed)];
  t.handlers["session.list"] = () => [session("s1", "Fix LAN reconnect"), session("s2", "Fix LAN reconnect (continued)")];
  t.handlers["session.history"] = (p) => ({ session_id: p.session_id, turns: [], ...opts.history });
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  await controller.refreshAgents();
  await controller.refreshWorkspaces();
  await controller.refreshSessions("w1");
  const onSessionStarted = vi.fn();
  render(
    <HostProvider value={controller}>
      <SessionPanel workspaceId="w1" sessionId={sessionId} onSessionStarted={onSessionStarted} />
    </HostProvider>,
  );
  await tick();
  await act(async () => {
    t.frame({
      type: "snapshot",
      subscription_id: "sub-1",
      session_id: sessionId,
      epoch: "e1",
      event_seq: 1,
      snapshot: {
        status: opts.status ?? "connected",
        live_message: null,
        tool_calls: [],
        pending_request: null,
        pending_user_message: opts.sent ?? null,
        last_error: opts.lastError ?? null,
        usage: opts.usage ?? null,
        options: null,
        commands: [],
        progress: opts.progress ?? null,
      },
    });
  });
  await tick();
  return { controller, onSessionStarted };
}

export const historyReads = (t: FakeTransport) => t.calls.filter((c) => c.op === "session.history").length;
export const continueCalls = (t: FakeTransport) => t.calls.filter((c) => c.op === "session.continue_plan").length;
export const refuse = (t: FakeTransport, code: string) => {
  t.handlers["session.continue_plan"] = () => {
    throw new ZwiimClientError(code as never, "refused", 409);
  };
};

