// Values the desktop uses in more than one place (CLAUDE.md, "One place for
// shared values"). Design values live in `styles.css`.

/** The mark some text files begin with. It is no part of the text, and goes back in front of it. */
export const BOM = "\uFEFF";

/** What a device asking to pair wants, after its name: the prompt's title and its label. */
export const PAIR_ASKS = "wants to connect to this Mac";

/** The Host revision that clears a browser profile and opens the sign-in window. */
export const BROWSER_PROFILE_REVISION = 68;
/** The Host revision that can archive a worktree and keep its folder (`keep_checkout`). */
export const KEEP_FOLDER_REVISION = 72;
/** The Host revision that can remove a repository deleting its worktrees' folders, hidden ones too. */
export const REMOVE_FOLDERS_REVISION = 74;
/** The repository removal's switch: its row and its label. */
export const DELETE_FOLDERS = "Delete the folders";
/** The Settings → Git switch for what archiving does with a worktree's folder: its row and its search entry. */
export const ARCHIVE_DELETES_FOLDER = "Delete the folder when archiving a worktree";
/** Bringing back a hidden worktree, from its row's menu and its banner. */
export const RESTORE_LABEL = "Restore";
/** The chat column beside an expanded browser, in a worktree or a chat. */
export const WIDE_CHAT = 400;

/** The Chats landing's heading and the line under it (a worktree's landing names its worktree). */
export const CHATS_HEADING = "What do you want to work on?";
export const CHATS_SUB = "No project needed. Move it into a worktree any time.";
export const WORKTREE_SUB = "The agent works in this worktree. Files, Diff and Git are on the right.";

/** A landing starter: its label, and the text it puts in the composer. */
export interface Starter {
  label: string;
  text: string;
}
export const CHAT_STARTERS: readonly Starter[] = [
  { label: "Explain an error", text: "Explain this error and how to fix it:\n" },
  { label: "Compare two options", text: "Compare these two options for me: " },
  { label: "Write a shell command", text: "Write a shell command that " },
  { label: "Summarize a page", text: "Summarize this page: https://" },
];
export const WORKTREE_STARTERS: readonly Starter[] = [
  { label: "Review my changes", text: "Review the uncommitted changes in this worktree." },
  { label: "Fix failing tests", text: "Run the tests and fix what fails." },
  { label: "Explain this code", text: "Give me a tour of this codebase." },
  { label: "Write the commit", text: "Write a commit message for the staged changes." },
];

/** What a chat that waits on the person says, beside its amber diamond. */
export const WAITING_LABEL = "Waiting on you";

/** How long the landing fades before the first send starts the session; matches `--animate-landing-out`. */
export const LANDING_OUT_MS = 140;

/** How many worktrees "Where it runs" lists, the ones worked in last. */
export const RECENT_WORKTREES = 6;

/** What a chat with no title, a new chat's tab and button, and a chat with no place are called. */
export const UNTITLED_CHAT = "Untitled chat";
export const NEW_CHAT = "New chat";
export const NO_WORKSPACE = "No workspace";

/** What a chat's move says it is, in a button, a menu item, a palette row and a dialog. */
export const MOVE_LABEL = "Move to worktree…";

/** The palette's row for it. */
export const MOVE_CHAT_LABEL = "Move chat to worktree…";

/** How a chat that moved says where it went (sentence case; lower-case inside a line), and how an entry that cannot run says so. */
export const MOVED_TO = "Moved to";
export const UNAVAILABLE = "Unavailable";

/** The names of the tab strips, which a focus that lost its place looks for. */
export const OPEN_TABS = "Open tabs";
export const OPEN_CHATS = "Open chats";

/** What the connectors dialog calls a chat's place: connectors on for every workspace are the ones a chat gets. */
export const CONNECTORS_IN_CHATS = "In chats";
export const CONNECTORS_NOT_IN_CHATS = "Not on in chats";
export const CONNECTORS_ONLY_SOME_WORKSPACES = "Only in some workspaces";
export const CONNECTORS_NOT_ALLOWED_ANYWHERE = "Not allowed anywhere yet";
export const CONNECTORS_EVERY_WORKSPACE_AND_CHATS = "All workspaces and chats";
export const CONNECTORS_CHATS_RULE = "Chats use the connectors that are on for every workspace.";
export const CONNECTORS_AGENTS_IN_CHATS = "Agents in chats and every workspace";

/** The view of a worktree around its code. */
export const EDITOR_LABEL = "Editor";
/** The setting for its code's colors, also a step of the palette; and the choice that has none of its own. */
export const EDITOR_THEME = "Editor theme";
export const SAME_AS_CODE_THEME = "Same as Code theme";
/** The Editor's code area, and its strip of the worktree's sessions. */
export const CODE_LABEL = "Code";
export const SESSIONS_LABEL = "Sessions";
/** The Editor's side pane and the tools that fill it, as the rail and the pane name them. */
export const EXPLORER_LABEL = "Explorer";
export const EXPLORER_PANE = "editor-explorer";
export const SEARCH_IN_FILES = "Search in files";

/** What starting a session is called, and one with no title. */
export const NEW_SESSION = "New session";
export const UNTITLED_SESSION = "Untitled session";

/** Every edge that sizes a column or the terminals says this. */
export const DRAG_TO_RESIZE = "Drag to resize";
/** How far one arrow key moves the terminals' edge, and the height of their folded bar. */
export const TERMINAL_STEP = 0.05;
export const TERMINAL_BAR = "2.25rem";

/** Going to a line of the open file: the command, its key's label and the palette's row. */
export const GO_TO_LINE = "Go to line";
export const TYPE_ITS_NUMBER = "Type its number";
export const FORMAT_FILE = "Format file";
export const FORMAT_LINES = "Format selection";
export const WRAP_LINES = "Wrap long lines";
/** A changed file's old lines beside its new ones. */
export const SIDE_BY_SIDE = "Side by side";
/** What an agent and the person changed: the Explorer's tool, and a file's view. */
export const CHANGES_LABEL = "Changes";
/** A stretch of lines left out of a comparison. */
export const unmodifiedLines = (n: number) => `${n} unmodified ${n === 1 ? "line" : "lines"}`;

/** The width from which old and new lines fit side by side, and the review's header has its switch for it (`@xl`, 36rem). */
export const SPLIT_ROOM = 576;

/** Opens what the agent asks to change, on the code. */
export const SHOW_THE_CHANGE = "Show the change";

/** The most characters of selected lines a message quotes; past it the agent is told where to read them. */
export const QUOTED_CHARS = 20_000;

/** The least time Follow shows a file before it goes to another: several agents may write at once. */
export const FOLLOW_SETTLE_MS = 1_500;
/** How long after a turn ends a file written by it may still be told: the Host gathers changes before it says so. */
export const FOLLOW_AFTER_MS = 2_000;
/** The most tabs Follow leaves open; the oldest closes for the next. */
export const FOLLOW_TABS = 8;
/** The most changed files Follow reads to see which lines changed; past it, it goes by their counts alone. */
export const FOLLOW_READS = 20;
