// Values the app uses in more than one place (CLAUDE.md, "One place for
// shared values"). Design values (colors, type, spacing, motion) live in
// `src/ui/tokens.ts`.

// ─── Copy ────────────────────────────────────────────────────────────────

/** Interface text shown in more than one place. */
export const COPY = {
  clickAllow: "Click Allow on your Mac",
  sameDigits: "when it shows the same 4 digits as this phone",
  /** U+FE0E: Android draws the cloud as text, not a color emoji. */
  viaCloudPaired: "☁\uFE0E via Zwiim Cloud · paired",
  back: "Back",
  cancel: "Cancel",
  /** An Agent UI picker with nothing chosen yet. */
  choose: "Choose…",
  chat: "Chat",
  chats: "Chats",
  checkAgain: "Check again",
  chatSub: "No project needed. Move it into a worktree any time.",
  close: "Close",
  continueWithGoogle: "Continue with Google",
  copied: "Copied",
  delete: "Delete",
  deleteChat: "Delete chat",
  findInFile: "Find in file",
  findWorkspace: "Find a workspace",
  highlightColor: "Highlight color",
  merge: "Merge",
  movedTo: "Moved to",
  moveToGroup: "Move to group",
  moveToWorktree: "Move to worktree…",
  newChat: "New chat",
  newSession: "New session",
  newTerminal: "New terminal",
  newWorkspace: "New workspace",
  newWorktree: "New worktree",
  notAHostId: "Not a host id",
  noWorkspace: "No workspace",
  noWorkspaces: "No workspaces yet",
  notConnected: "Not connected to the host",
  noUncommitted: "No uncommitted changes",
  pickWorktree: "Pick a worktree",
  reconnecting: "Reconnecting…",
  rename: "Rename",
  resetToHere: "Reset to here",
  retry: "Retry",
  reviewAll: "Review all",
  searchWorkspaces: "Search workspaces",
  searchModels: "Search models",
  send: "Send",
  share: "Share",
  showLess: "Show less",
  stopAgent: "Stop agent",
  tabMac: "Mac",
  tabSessions: "Sessions",
  tabWorkspaces: "Workspaces",
  tryAgain: "Try again",
  tryAgainPeriod: "Try again.",
  tryAgainWhenBack: "Try again when it's back.",
  /** Before the agent's full-access mode: "Turn on ⟨its name⟩". */
  turnOn: "Turn on",
  keepAsking: "Keep asking",
  fullAccessBody: "The agent will run commands and edit files in this workspace without asking you first.",
  unsureRefreshed: "Not sure that went through. Refreshed from your Mac.",
  upOneFolder: "Up one folder",
} as const;

/** What a failed call says when the host cannot be reached. */
export const notConnectedText = (host: string) => `Not connected to ${host}. ${COPY.tryAgainWhenBack}`;

/** Where a chat went once its worktree is gone from the Host. */
export const PLACE_GONE = "a worktree";

/** The line under the connecting step rail: how far connecting to the Mac has got (`connectRail`). */
export const CONNECT_STEP_COPY = {
  reaching: "Reaching your Mac…",
  securing: "Securing…",
  loadingSessions: "Loading sessions…",
  loadingWorkspaces: "Loading workspaces…",
  count: (n: number, of: number) => `${n} of ${of}`,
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

/** A long session's transcript draws this many of its newest rows first, and this many more on each scroll up. */
export const TRANSCRIPT_PAGE = 30;

/**
 * FlatList's `strictMode` (in its Flow props, missing from its TypeScript types): a cell re-renders only when its row
 * or index changes, not on every render of the list, which a streaming session triggers many times a second.
 */
export const STRICT_LIST = { strictMode: true };

/** How long a "Copied" confirmation stays before the control returns. */
export const COPIED_FEEDBACK_MS = 1500;

/** Where the session's side button sits until moved: points above the bottom of the transcript. */
export const SIDE_BUTTON_DEFAULT_BOTTOM = 88;

/** How far a finger moves on the side button before it is a drag, not a tap. */
export const SIDE_DRAG_SLOP = 6;

// ─── Storage keys ───────────────────────────────────────────────────────

/** The vault item holding the Appearance settings. */
export const APPEARANCE_KEY = "appearance";

/** The vault item holding where the session's side button was left. */
export const SIDE_BUTTON_KEY = "side-button";
