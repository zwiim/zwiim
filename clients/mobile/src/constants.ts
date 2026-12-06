// Values the app uses in more than one place (CLAUDE.md, "One place for
// shared values"). Design values (colors, type, spacing, motion) live in
// `src/ui/tokens.ts`.

// ─── Copy ────────────────────────────────────────────────────────────────

/** Interface text shown in more than one place. */
export const COPY = {
  back: "Back",
  cancel: "Cancel",
  checkAgain: "Check again",
  close: "Close",
  continueWithGoogle: "Continue with Google",
  copied: "Copied",
  findInFile: "Find in file",
  highlightColor: "Highlight color",
  merge: "Merge",
  moveToGroup: "Move to group",
  newSession: "New session",
  newWorkspace: "New workspace",
  newWorktree: "New worktree",
  notAHostId: "Not a host id",
  notConnected: "Not connected to the host",
  reconnecting: "Reconnecting…",
  rename: "Rename",
  resetToHere: "Reset to here",
  retry: "Retry",
  reviewAll: "Review all",
  searchWorkspaces: "Search workspaces",
  send: "Send",
  share: "Share",
  showLess: "Show less",
  signIn: "Sign in",
  signOut: "Sign out",
  stopAgent: "Stop agent",
  tabMac: "Mac",
  tabSessions: "Sessions",
  tryAgain: "Try again",
  tryAgainPeriod: "Try again.",
  tryAgainWhenBack: "Try again when it's back.",
  turnOnAuto: "Turn on Auto",
  unsureRefreshed: "Not sure that went through. Refreshed from your Mac.",
  upOneFolder: "Up one folder",
} as const;

/** The sample request the highlight previews show. */
export const HIGHLIGHT_PREVIEW = { title: "Write buoy/client.py", action: "Review" } as const;

// ─── Time and size ──────────────────────────────────────────────────────

export const MS_PER_SECOND = 1000;
export const SECONDS_PER_MINUTE = 60;
export const SECONDS_PER_HOUR = 3600;
export const SECONDS_PER_DAY = 86_400;
export const BYTES_PER_KIB = 1024;

/** While the highlight picker drags, the app recolors at most this often. */
export const HIGHLIGHT_COMMIT_MS = 60;

/** How long a "Copied" confirmation stays before the control returns. */
export const COPIED_FEEDBACK_MS = 1500;

// ─── Storage keys ───────────────────────────────────────────────────────

/** The vault item holding the Appearance settings. */
export const APPEARANCE_KEY = "appearance";
