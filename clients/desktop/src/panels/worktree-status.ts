import { isSessionWorking, type SessionSummary, type SessionView } from "@zwiim/sdk";

/** The most urgent state across a worktree's sessions, most urgent first. */
export type WorktreeState = "needs_you" | "failed" | "working" | "idle";

export type WorktreeStatus = {
  state: WorktreeState;
  /** Its open sessions: the ones that show as its center tabs. */
  count: number;
  /** The dot in words, never colour alone: "2 sessions, 1 needs you". */
  label: string;
};

/**
 * A sidebar worktree's dot and count. needs you > failed > working > idle. Needs you and failed come from
 * the Host's session summaries (`attention`), working from the agent's status, so streamed output never
 * changes it.
 */
export function worktreeStatus(
  sessions: readonly SessionSummary[] | null,
  views: Readonly<Record<string, SessionView>> = {},
): WorktreeStatus {
  const list = sessions ?? [];
  let needs = 0;
  let failed = 0;
  let working = 0;
  for (const s of list) {
    if (s.attention === "needs_you") needs++;
    else if (s.attention === "failed") failed++;
    else if (isSessionWorking(s, views[s.session_id])) working++;
  }
  const state: WorktreeState = needs > 0 ? "needs_you" : failed > 0 ? "failed" : working > 0 ? "working" : "idle";
  const parts = [
    `${list.length} ${list.length === 1 ? "session" : "sessions"}`,
    needs > 0 && `${needs} needs you`,
    failed > 0 && `${failed} failed`,
    working > 0 && `${working} working`,
  ].filter((p): p is string => typeof p === "string");
  return { state, count: list.length, label: parts.join(", ") };
}
