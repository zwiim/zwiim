// A worktree's tools (DESIGN.md, Screen 5): the side button over the page and
// the drawer it opens, with Changes, Files, Terminal and the PR. The Session
// screen shows them over its transcript; the Worktree screen over its empty
// chat, for a worktree with no session yet.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { conflictView, type ConflictView, type PrEntry, type WorkspaceInfo } from "@zwiim/sdk";
import { useCurrentHost, useHostState, type Loaded } from "../app/hooks";
import { prHeader, type PrHeader } from "../host/pr";
import { contextLabel, terminalsIn } from "../host/workspace";
import { offeredTool } from "../sessions/side-button";
import { worktreeSessions, type WorktreeSessions } from "../sessions/worktree";
import { currentHost } from "../services";
import { FileDiff, Folder, GitPullRequest, SquareTerminal } from "../ui/icons";
import { useTheme } from "../ui/theme";
import { useChanges, type Changes } from "./FilesScreens";
import { useHostName } from "./HostFrame";
import { PrPanel, toneColor, usePr, type PrOverrides } from "./PrPanel";
import { SideButton, type Tool, type WorktreeTool } from "./SideButton";
import { ChangesPanel, FilesPanel, TerminalPanel, WorktreeDrawer } from "./WorktreeDrawer";

export interface WorktreeToolsState {
  /** The worktree's sessions; null until the host lists it. */
  worktree: WorktreeSessions | null;
  /** The worktree while it's live (listed, not removed): its tools need it. */
  workspace: WorkspaceInfo | null;
  changes: Loaded<Changes>;
  /** The drawer's panel; null while it's closed. */
  tool: Tool | null;
  setTool(tool: Tool | null): void;
  closeDrawer(): void;
  conflicts: ConflictView | null;
  prEntry: PrEntry | undefined;
  prOverrides: PrOverrides;
  head: PrHeader;
  prColor: string | null;
  changed: number;
  terminalRunning: boolean;
  /** Kept the same while nothing in it changes: the side button skips the stream's re-renders. */
  tools: WorktreeTool[];
}

export function useWorktreeTools(
  workspace_id: string | null,
  { session_id, initialTool = null }: { session_id: string | null; initialTool?: Tool | null },
): WorktreeToolsState {
  const theme = useTheme();
  const state = useHostState();
  const connected = useCurrentHost().view?.status === "live";
  const worktree = useMemo(
    () => (workspace_id ? worktreeSessions(state, workspace_id, currentHost.requestSeenAt) : null),
    [state.workspaces, state.sessionsByWorkspace, state.sessions, workspace_id],
  );
  const workspace = state.workspaces?.find((w) => w.workspace_id === workspace_id && !w.removed) ?? null;
  const changes = useChanges(workspace);
  const [tool, setTool] = useState<Tool | null>(initialTool);
  const closeDrawer = useCallback(() => setTool(null), []);
  // Another worktree is another set of tools: the drawer closes. Not on the first worktree seen
  // (it may arrive a render late), so a drawer asked for on opening stays open.
  const seenWorktree = useRef<string | null>(null);
  useEffect(() => {
    const id = worktree?.workspace_id ?? null;
    if (id === null) return;
    if (seenWorktree.current !== null && seenWorktree.current !== id) setTool(null);
    seenWorktree.current = id;
  }, [worktree?.workspace_id]);
  const conflicts = worktree ? conflictView(state, worktree.workspace_id, session_id) : null;
  const prEntry = worktree ? state.prs[worktree.workspace_id] : undefined;
  // The pill and the PR panel read one PR, with what this phone just did to it.
  const prOverrides = usePr(worktree?.workspace_id ?? "", prEntry);
  const head = prHeader(prOverrides.pr, conflicts, !!prEntry?.error, connected);
  const prColor = head.pill ? toneColor(head.pill.tone, theme) : null;
  const changed = changes.data?.items.length ?? 0;
  const terminalRunning = workspace ? terminalsIn(state.terminals, workspace.workspace_id).some((t) => t.alive) : false;
  const tools = useMemo<WorktreeTool[]>(
    () => [
      { tool: "changes", label: "Changes", icon: FileDiff, badge: changed ? String(changed) : null },
      { tool: "files", label: "Files", icon: Folder },
      { tool: "terminal", label: "Terminal", icon: SquareTerminal, dot: terminalRunning ? theme.mut : null },
      ...(head.tool ? [{ tool: "pr" as const, label: head.tool, icon: GitPullRequest, dot: prColor }] : []),
    ],
    [changed, terminalRunning, head.tool, prColor, theme.mut],
  );
  // A tool no longer offered (the PR after Continue) closes the drawer rather than leave it blank.
  const shownTool = offeredTool(tool, tools.map((t) => t.tool));
  useEffect(() => {
    if (tool && !shownTool) setTool(null);
  }, [tool, shownTool]);
  return {
    worktree,
    workspace,
    changes,
    tool: shownTool,
    setTool,
    closeDrawer,
    conflicts,
    prEntry,
    prOverrides,
    head,
    prColor,
    changed,
    terminalRunning,
    tools,
  };
}

/** The side button for these tools. */
export function WorktreeSideButton({ tools, draggable }: { tools: WorktreeToolsState; draggable: boolean }) {
  return (
    <SideButton
      changed={tools.changed}
      running={tools.terminalRunning}
      prColor={tools.prColor}
      draggable={draggable}
      tools={tools.tools}
      onTool={tools.setTool}
    />
  );
}

/** The drawer for these tools; nothing while the worktree isn't live. */
export function WorktreeToolsDrawer({
  tools,
  canAsk,
  onAskFix,
}: {
  tools: WorktreeToolsState;
  /** A session here can take "Ask the agent to fix it". */
  canAsk: boolean;
  onAskFix(prompt: string): void;
}) {
  const { view: connection } = useCurrentHost();
  const { workspaces } = useHostState();
  const name = useHostName();
  const { worktree, workspace, changes } = tools;
  if (!workspace || !worktree) return null;
  const connected = connection?.status === "live";
  const here = worktree.sessions.length;
  const subtitle = [contextLabel(workspaces, workspace.workspace_id)?.workspace, `shared by ${here} ${here === 1 ? "session" : "sessions"}`]
    .filter(Boolean)
    .join(" · ");
  return (
    <WorktreeDrawer
      tool={tools.tool}
      title={worktree.label}
      subtitle={subtitle}
      tools={tools.tools}
      onTool={tools.setTool}
      onClose={tools.closeDrawer}
      panels={{
        changes: (active) => <ChangesPanel workspace={workspace} changes={changes} active={active} />,
        files: (active) => <FilesPanel workspace={workspace} changes={changes} active={active} />,
        terminal: (active) => (
          <TerminalPanel
            workspace={workspace}
            scope={contextLabel(workspaces, workspace.workspace_id)?.worktree ?? worktree.label}
            active={active}
          />
        ),
        pr: () => (
          <PrPanel
            workspace_id={workspace.workspace_id}
            overrides={tools.prOverrides}
            entry={tools.prEntry}
            workspace={workspace}
            compat={connection?.compat ?? null}
            conflicts={tools.conflicts}
            connected={connected}
            hostName={name}
            canAsk={canAsk && connected}
            onAskFix={onAskFix}
          />
        ),
      }}
    />
  );
}
