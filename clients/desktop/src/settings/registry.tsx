// Every settings page and setting, declared once. The dialog's navigation and
// pages are built from these lists, and search reads every row from here, so a
// page or setting this window does not offer is left out in one place.
// Whether something is offered depends on what this window can do (its
// bridge, its host), never on the OS by name.

import type { ComponentType, ReactNode } from "react";
import {
  Blocks,
  Bot,
  FolderGit2,
  GitBranch,
  Globe,
  Info,
  Mic,
  Palette,
  ScrollText,
  Settings2,
  Smartphone,
  UserRound,
  Wrench,
} from "lucide-react";
import { LONG_PASTE_CHARS } from "@/attachments/long-paste";
import { ARCHIVE_DELETES_FOLDER, EDITOR_THEME } from "@/constants";
import { hint } from "@/lib/shortcuts";
import type { AccountState } from "@/lib/account";
import type { NativeBridge } from "@/lib/bridge";
import { deviceNoun, formatShortcut } from "@/lib/platform";
import { AboutUpdates, DiagnosticsSection } from "@/panels/About";
import { AccountPanel } from "@/panels/Account";
import { ConnectionModeChooser, type RemoteLink } from "@/panels/ConnectionStatus";
import { CONTEXT_NEARLY_FULL } from "@/panels/ContextRing";
import { DevicesSettings } from "@/panels/Devices";
import { InstructionsPage } from "@/panels/Instructions";
import {
  CodeFontSetting,
  CodeLigaturesToggle,
  CodeThemeSetting,
  EditorThemeSetting,
  ColorVisionSetting,
  MarkdownStyleSetting,
  PaletteSetting,
  ReduceMotionToggle,
  SoftDarkToggle,
  TerminalFontSetting,
  TerminalSizeSetting,
  ThemeSetting,
  ZoomSetting,
} from "@/settings/appearance";
import { AdvancedSettings } from "@/settings/advanced";
import { AgentsPage, DELEGATION_DESCRIPTION, EXPLAIN_CHANGES_DESCRIPTION, EXPLAIN_CHANGES_TITLE } from "@/settings/agents";
import {
  AlwaysShowContextToggle,
  FollowUpModeSetting,
  LongPasteToggle,
  SendKeySetting,
  TurnNotifyToggle,
  TurnSoundToggle,
} from "@/settings/chat";
import { ExtensionsSettings } from "@/settings/extensions";
import { FoldFinishedTurnsToggle, HostLoginToggle, KeepReachable } from "@/settings/general";
import { GitPage } from "@/settings/git";
import { BrowserSettings } from "@/settings/browser";
import { PromptsSettings } from "@/settings/prompts";
import { RepositorySettings } from "@/settings/repository";
import { SettingGroup } from "@/settings/rows";
import { VOICE_SETTINGS } from "@/settings/voice";

/** The pages, in the order the navigation lists them. */
export type SettingsTab =
  | "general"
  | "appearance"
  | "voice"
  | "account"
  | "agents"
  | "instructions"
  | "git"
  | "repository"
  | "devices"
  | "browser"
  | "extensions"
  | "advanced"
  | "about";

/** Pages that were merged into others; links to them still open where their settings went. */
export type LegacyTab = "models" | "prompts" | "github" | "connection";

export const LEGACY_TABS: Record<LegacyTab, SettingsTab> = {
  models: "agents",
  prompts: "instructions",
  github: "git",
  connection: "devices",
};

/** The navigation's groups: what is this app's own, and what this Mac keeps for every device. */
export type SettingsGroup = "This app" | "This Mac";

/** The sidebar's groups, in order. */
export const GROUPS: readonly SettingsGroup[] = ["This app", "This Mac"];

/** What a group's caption says on hover. */
export const GROUP_HINTS: Record<SettingsGroup, string> = {
  "This app": "Kept by this app on this computer",
  "This Mac": "Shared by every device that reaches this Mac",
};

/** The tag a row carries when it breaks its page's scope. */
export const THIS_MAC_ONLY = "This Mac only";
export const THIS_COMPUTER = "This computer";

/** What decides which pages and settings this window offers, and what they draw with. */
export interface SettingsContext {
  bridge: NativeBridge;
  /** The host shown is on another computer. */
  remote: boolean;
  account: AccountState;
  link?: RemoteLink;
  updateHint: boolean;
  githubOffered: boolean;
  /** The host keeps settings every device shares (capability `settings`). */
  hostSettings: boolean;
  /** The host keeps the user's instructions for agents (capability `host.instructions`). */
  instructions: boolean;
  /** The host keeps how it names and deletes branches (capability `settings.git`). */
  gitSettings: boolean;
  /** The host can archive a worktree and keep its folder (`useKeepFolder`). */
  keepFolder: boolean;
  /** The host keeps how agents write pull requests and name branches (capability `settings.prompts`). */
  promptSettings: boolean;
  /** The host keeps each repository's scripts (capability `repository.settings`). */
  repositorySettings: boolean;
  /** The host keeps its terminal and push settings, and names its folders (capability `settings.advanced`). */
  advancedSettings: boolean;
  /** The host runs a browser (capability `browser`). */
  browser: boolean;
  /** The host has extensions for the Editor (capability `extensions`). */
  extensions: boolean;
  /** The host can put a message into an agent's running turn (capability `session.steer`). */
  steer: boolean;
  /** The host takes files with a message (capability `attachments`). */
  attachments: boolean;
  /** The host can turn on GitHub's auto-merge for a pull request (capability `git.pr_auto_merge`). */
  autoMerge: boolean;
  /** The host lets agents hand tasks to other agents, on asking (capability `settings.delegation`). */
  delegationSettings: boolean;
  /** The host can have agents explain their changes (capability `workspace.review_reasons`). */
  explainChanges: boolean;
  /** What the window shows, whose repository the Repository page opens on. */
  workspaceId?: string | null;
  /** The setting a link or a search opened, so a page can open what holds it. */
  settingId?: string;
}

export interface TabDef {
  id: SettingsTab;
  label: string;
  icon: ComponentType<{ className?: string }>;
  group: SettingsGroup;
  /** More words a search should find it by. */
  keywords?: string[];
  available?(ctx: SettingsContext): boolean;
  /** A dot beside the label, named by this text; absent when there is nothing to point at. */
  hint?(ctx: SettingsContext): string | null;
  /** False (or false for this window) for a "This Mac" page that still works while the Mac is out of reach. */
  needsMac?: boolean | ((ctx: SettingsContext) => boolean);
  /** A page that draws its own rows; drawn before the page's registry rows. */
  panel?(ctx: SettingsContext): ReactNode;
}

/** What a row shows of its setting, and what search will match. */
export interface SettingMeta {
  id: string;
  title: string;
  description?: string;
  /** The tag a row carries when it breaks its page's scope ("This Mac only"). */
  scope?: string;
}

export interface SettingDef extends SettingMeta {
  tab: SettingsTab;
  /** The heading the row sits under on its page. */
  group?: string;
  /** More words a search should find it by. */
  keywords?: string[];
  available?(ctx: SettingsContext): boolean;
  /**
   * Draws the row. Absent for a row its page's panel draws: it is declared
   * here so search finds it, and the panel marks it with the same id.
   */
  render?(ctx: SettingsContext, setting: SettingMeta): ReactNode;
}

export const TABS: readonly TabDef[] = [
  {
    id: "general",
    label: "General",
    icon: Settings2,
    group: "This app",
    keywords: ["composer", "conversation", "notifications"],
  },
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    group: "This app",
    keywords: ["look", "display", "theme", "font", "size", "zoom", "color", "accessibility", "markdown"],
  },
  {
    id: "voice",
    label: "Voice",
    icon: Mic,
    group: "This app",
    keywords: ["dictation", "speech", "microphone", "talk", "whisper", "parakeet", "transcribe"],
    available: (ctx) => !!ctx.bridge.voice,
  },
  {
    id: "account",
    label: "Account",
    icon: UserRound,
    group: "This app",
    keywords: ["sign in", "sign out", "google", "email", "local mode"],
    panel: (ctx) => <AccountPanel state={ctx.account} />,
  },
  {
    id: "agents",
    label: "Agents & models",
    icon: Bot,
    group: "This Mac",
    keywords: [
      "claude",
      "codex",
      "opencode",
      "sign in",
      "login",
      "api key",
      "provider",
      "default",
      "model",
      "effort",
      "thinking",
      "reasoning",
      "plan",
      "mode",
      "delegate",
      "delegation",
      "subagent",
      "explain",
      "why",
    ],
    panel: (ctx) => (
      <AgentsPage hostSettings={ctx.hostSettings} delegation={ctx.delegationSettings} explainChanges={ctx.explainChanges} />
    ),
  },
  {
    id: "instructions",
    label: "Instructions",
    icon: ScrollText,
    group: "This Mac",
    keywords: ["custom", "agent", "rules", "repository", "merge", "conflicts", "system prompt", "prompts", "pull request", "branch"],
    available: (ctx) => ctx.instructions || ctx.promptSettings,
    panel: (ctx) => (
      <InstructionsPage
        workspaceId={ctx.workspaceId ?? null}
        instructions={ctx.instructions}
        prompts={ctx.promptSettings && <PromptsSettings />}
      />
    ),
  },
  {
    id: "git",
    label: "Git & GitHub",
    icon: GitBranch,
    group: "This Mac",
    keywords: ["branch", "prefix", "username", "delete", "worktree", "pull request", "merge", "github", "push", "upstream"],
    available: (ctx) => ctx.githubOffered || ctx.gitSettings || ctx.advancedSettings || ctx.autoMerge,
    panel: (ctx) => <GitPage ctx={ctx} />,
  },
  {
    id: "repository",
    label: "Repository",
    icon: FolderGit2,
    group: "This Mac",
    keywords: ["setup", "run", "archive", "script", "worktree", "install", "env", "cleanup", "dev server", "port", "preview", "url", "open", "browser"],
    available: (ctx) => ctx.repositorySettings,
    panel: (ctx) => <RepositorySettings workspaceId={ctx.workspaceId} />,
  },
  {
    id: "devices",
    label: "Devices",
    icon: Smartphone,
    group: "This Mac",
    keywords: ["pair", "qr", "phone", "ipad", "mobile", "revoke", "remote access", "relay", "network", "lan", "connection"],
    // This Mac's devices are its own; a window on a remote Mac shows how it reaches it.
    available: (ctx) => !ctx.remote || !!ctx.link,
    // How a remote Mac is reached is this app's to choose, and most needed while it is out of reach.
    needsMac: (ctx) => !ctx.remote,
    panel: (ctx) =>
      ctx.remote ? (
        ctx.link && (
          <>
            <SettingGroup title="Connection" />
            <ConnectionModeChooser link={ctx.link} />
          </>
        )
      ) : (
        <DevicesSettings bridge={ctx.bridge} />
      ),
  },
  {
    id: "browser",
    label: "Browser",
    icon: Globe,
    group: "This Mac",
    keywords: ["tabs", "popups", "windows", "limit", "downloads", "passwords", "sites", "dev server", "agent"],
    available: (ctx) => ctx.browser,
    panel: (ctx) => <BrowserSettings bridge={ctx.bridge} remote={ctx.remote} />,
  },
  {
    id: "extensions",
    label: "Extensions",
    icon: Blocks,
    group: "This Mac",
    keywords: ["editor", "vscode", "vs code", "plugin", "snippets", "completion", "javascript", "react", "python"],
    available: (ctx) => ctx.extensions,
    panel: () => <ExtensionsSettings />,
  },
  {
    id: "advanced",
    label: "Advanced",
    icon: Wrench,
    group: "This Mac",
    keywords: ["scrollback", "terminal", "output", "history", "folders", "path", "diagnostics", "bug report"],
    panel: (ctx) => (
      <>
        {ctx.advancedSettings && <AdvancedSettings bridge={ctx.bridge} remote={ctx.remote} />}
        <SettingGroup title="Diagnostics" />
        <DiagnosticsSection bridge={ctx.bridge} />
      </>
    ),
  },
  {
    id: "about",
    label: "About",
    icon: Info,
    group: "This Mac",
    keywords: ["update", "version", "release", "restart"],
    // This app's version and updates need no Mac.
    needsMac: false,
    hint: (ctx) => (ctx.updateHint ? "Update available" : null),
    panel: (ctx) => <AboutUpdates bridge={ctx.bridge} remote={ctx.remote} />,
  },
];

/** Rows a page's panel draws, declared for search. */
function drawnBy(tab: SettingsTab, rows: (Omit<SettingDef, "tab" | "render">)[]): SettingDef[] {
  return rows.map((r) => ({ ...r, tab }));
}

export const SETTINGS: readonly SettingDef[] = [
  // General
  {
    id: "send-key",
    tab: "general",
    group: "Composer",
    title: "Send messages with",
    description: "The other key starts a new line. Shift+Enter always does.",
    keywords: ["enter", "return", "keyboard", "shortcut", "newline", "submit"],
    render: (_, s) => <SendKeySetting setting={s} />,
  },
  {
    id: "follow-up-mode",
    tab: "general",
    group: "Composer",
    title: "While an agent works, a message",
    description: `Steered messages go into the agent's running turn where it takes them, else they wait. ${formatShortcut("Mod+Shift+Enter")} does the other.`,
    keywords: ["queue", "steer", "follow-up", "interrupt", "running", "turn", "busy"],
    available: (ctx) => ctx.steer,
    render: (_, s) => <FollowUpModeSetting setting={s} />,
  },
  {
    id: "long-paste",
    tab: "general",
    group: "Composer",
    title: "Attach long pastes as a file",
    description: `Pasted text over ${LONG_PASTE_CHARS.toLocaleString("en-US")} characters goes with the message as a text file, not into the box.`,
    keywords: ["paste", "clipboard", "long", "text", "attachment", "file", "convert"],
    available: (ctx) => ctx.attachments,
    render: (_, s) => <LongPasteToggle setting={s} />,
  },
  {
    id: "fold-finished-turns",
    tab: "general",
    group: "Conversation",
    title: "Finished turns start folded",
    description: "A turn's thinking, tool calls and the messages between them sit under one line once it ends. ⌥-click a line to fold or open every turn.",
    keywords: ["tool", "calls", "expand", "collapse", "fold", "thinking", "verbose", "transcript", "chat", "turn", "activity"],
    render: (_, s) => <FoldFinishedTurnsToggle setting={s} />,
  },
  {
    id: "always-show-context",
    tab: "general",
    group: "Conversation",
    title: "Always show context usage",
    description: `Off, the ring beside send appears only once the context window is ${Math.round(CONTEXT_NEARLY_FULL * 100)}% full.`,
    keywords: ["context", "window", "tokens", "usage", "ring", "limit", "full"],
    render: (_, s) => <AlwaysShowContextToggle setting={s} />,
  },
  {
    id: "turn-notify",
    tab: "general",
    group: "When an agent finishes",
    title: "Notify me",
    description: "While this window is in the background.",
    keywords: ["notification", "alert", "done", "finished", "ready"],
    available: (ctx) => !!ctx.bridge.notifier,
    render: (_, s) => <TurnNotifyToggle setting={s} />,
  },
  {
    id: "turn-sound",
    tab: "general",
    group: "When an agent finishes",
    title: "Play a sound",
    keywords: ["sound", "chime", "audio", "alert", "done", "finished"],
    render: (_, s) => <TurnSoundToggle setting={s} />,
  },
  // Appearance
  {
    id: "palette",
    tab: "appearance",
    group: "Look",
    title: "Palette",
    keywords: ["warm", "cool", "colors", "theme", "palette"],
    render: (_, s) => <PaletteSetting setting={s} />,
  },
  {
    id: "theme",
    tab: "appearance",
    group: "Look",
    title: "Theme",
    keywords: ["dark", "light", "mode", "color"],
    render: (_, s) => <ThemeSetting setting={s} />,
  },
  {
    id: "soft-dark",
    tab: "appearance",
    group: "Look",
    title: "Softer dark theme",
    description: "Lighter greys and dimmer text when the theme is dark, for less glare.",
    keywords: ["low contrast", "contrast", "dim", "glare", "night", "eyes", "color"],
    render: (_, s) => <SoftDarkToggle setting={s} />,
  },
  {
    id: "color-vision",
    tab: "appearance",
    group: "Look",
    title: "Color vision",
    description: "Done and failed in colors that stay apart with red-green or blue-yellow color blindness.",
    keywords: [
      "accessible",
      "accessibility",
      "colorblind",
      "color blind",
      "deuteranopia",
      "protanopia",
      "tritanopia",
      "red",
      "green",
      "diff",
    ],
    render: (_, s) => <ColorVisionSetting setting={s} />,
  },
  {
    id: "zoom",
    tab: "appearance",
    group: "Look",
    title: "Zoom",
    description:
      `How big everything in the window draws. ${formatShortcut("Mod+=")} and ${formatShortcut("Mod+-")} ` +
      `change it, ${formatShortcut("Mod+0")} resets it.`,
    keywords: ["scale", "size", "bigger", "smaller", "text", "ui"],
    available: (ctx) => !!ctx.bridge.zoom,
    render: (_, s) => <ZoomSetting setting={s} />,
  },
  {
    id: "reduce-motion",
    tab: "appearance",
    group: "Motion",
    title: "Reduce motion",
    description: "Stops animations in Zwiim even when the system allows them.",
    keywords: ["animation", "motion", "accessibility", "vestibular"],
    render: (_, s) => <ReduceMotionToggle setting={s} />,
  },
  {
    id: "code-font",
    tab: "appearance",
    group: "Code",
    title: "Code font",
    description: "For code, diffs and paths.",
    keywords: ["monospace", "typeface", "family", "mono"],
    render: (ctx, s) => <CodeFontSetting bridge={ctx.bridge} setting={s} />,
  },
  {
    id: "code-ligatures",
    tab: "appearance",
    group: "Code",
    title: "Code ligatures",
    description: "Where the code font has them, pairs like != and => draw as one glyph. The terminal never does.",
    keywords: ["ligature", "font", "glyph", "arrow", "diff", "mono"],
    render: (_, s) => <CodeLigaturesToggle setting={s} />,
  },
  {
    id: "code-theme",
    tab: "appearance",
    group: "Code",
    title: "Code theme",
    description: "The colors code draws in, in the transcript, the file viewer and diffs. Each follows light or dark.",
    keywords: ["syntax", "highlight", "color", "colour", "github", "catppuccin", "solarized", "vitesse", "rose pine", "one dark"],
    render: (_, s) => <CodeThemeSetting setting={s} />,
  },
  {
    id: "editor-theme",
    tab: "appearance",
    group: "Code",
    title: EDITOR_THEME,
    description: `For the Editor’s code only, with the theme’s own background. ${hint("palette")}, then ${EDITOR_THEME}, tries them on the open file.`,
    keywords: ["syntax", "color", "colour", "vscode", "dracula", "tokyo night", "nord", "monokai", "gruvbox", "night owl", "dark+", "background"],
    render: (_, s) => <EditorThemeSetting setting={s} />,
  },
  {
    id: "terminal-font",
    tab: "appearance",
    group: "Terminal",
    title: "Terminal font",
    description: "By default, the code font.",
    keywords: ["monospace", "typeface", "family", "mono", "shell"],
    render: (ctx, s) => <TerminalFontSetting bridge={ctx.bridge} setting={s} />,
  },
  {
    id: "terminal-size",
    tab: "appearance",
    group: "Terminal",
    title: "Terminal text size",
    keywords: ["font", "size", "bigger", "smaller", "shell"],
    render: (_, s) => <TerminalSizeSetting setting={s} />,
  },
  {
    id: "markdown-style",
    tab: "appearance",
    group: "Files",
    title: "Markdown files",
    description: "How a markdown file's preview reads: like the chat, or set as a book page.",
    keywords: ["markdown", "md", "preview", "readme", "serif", "reading", "typography", "book"],
    render: (_, s) => <MarkdownStyleSetting setting={s} />,
  },

  // Voice
  ...VOICE_SETTINGS,

  // Account
  ...drawnBy("account", [
    { id: "account", title: "Account", description: "Who is signed in on this computer.", keywords: ["sign in", "sign out", "google", "local mode"] },
  ]),

  // Agents & models
  ...drawnBy("agents", [
    {
      id: "agents-summary",
      group: "Your agents",
      title: "Your agents",
      description: "Which agents are ready; Manage agents… sets up the others.",
      keywords: ["set up", "setup", "download", "install"],
    },
    {
      id: "agent-sign-in",
      group: "Your agents",
      title: "Sign in to an agent",
      description: "Each agent's account sign-in, API keys and sign-out, in the Agents library (Manage agents…).",
      keywords: ["sign in", "sign out", "login", "api key", "key", "provider", "account", "claude", "codex", "opencode"],
    },
    {
      id: "delegation",
      group: "Delegation",
      title: "Let agents delegate",
      description: DELEGATION_DESCRIPTION,
      keywords: ["delegate", "delegation", "subagent", "hand off", "multi-agent"],
      available: (ctx) => ctx.delegationSettings,
    },
    {
      id: "explain-changes",
      group: "Review",
      title: EXPLAIN_CHANGES_TITLE,
      description: EXPLAIN_CHANGES_DESCRIPTION,
      keywords: ["why", "reason", "explain", "review", "editor", "tokens"],
      available: (ctx) => ctx.explainChanges,
    },
    {
      id: "default-agent",
      group: "New chats start with",
      title: "Agent",
      description: "The agent a new chat starts with.",
      keywords: ["default"],
      available: (ctx) => ctx.hostSettings,
    },
    {
      id: "claude_code-model",
      group: "New chats start with",
      title: "Claude Code model",
      keywords: ["default", "opus", "sonnet", "haiku"],
      available: (ctx) => ctx.hostSettings,
    },
    {
      id: "claude_code-effort",
      group: "New chats start with",
      title: "Claude Code effort",
      keywords: ["default", "thinking", "reasoning"],
      available: (ctx) => ctx.hostSettings,
    },
    {
      id: "codex-model",
      group: "New chats start with",
      title: "Codex model",
      keywords: ["default", "gpt"],
      available: (ctx) => ctx.hostSettings,
    },
    {
      id: "codex-effort",
      group: "New chats start with",
      title: "Codex thinking level",
      keywords: ["default", "effort", "reasoning"],
      available: (ctx) => ctx.hostSettings,
    },
    {
      id: "claude_code-mode",
      group: "New chats start with",
      title: "Claude Code mode",
      keywords: ["default", "mode", "plan", "ask", "auto", "manual", "accept edits", "bypass permissions"],
      available: (ctx) => ctx.hostSettings,
    },
    {
      id: "codex-mode",
      group: "New chats start with",
      title: "Codex mode",
      keywords: ["default", "mode", "read-only", "workspace", "auto review", "full access"],
      available: (ctx) => ctx.hostSettings,
    },
  ]),

  // Instructions
  ...drawnBy("instructions", [
    {
      id: "instructions-general",
      group: "Every repository",
      title: "For every chat",
      description: "What every agent should know about all work.",
      keywords: ["instructions", "rules", "system prompt"],
      available: (ctx) => ctx.instructions,
    },
    {
      id: "instructions-conflicts",
      group: "Every repository",
      title: "When resolving conflicts",
      keywords: ["instructions", "merge", "conflicts"],
      available: (ctx) => ctx.instructions,
    },
    {
      id: "prompt-pull-request",
      group: "Every repository",
      title: "When opening a pull request",
      keywords: ["pull request", "pr", "prompt", "draft"],
      available: (ctx) => ctx.promptSettings,
    },
    {
      id: "prompt-branch-name",
      group: "Every repository",
      title: "When naming a branch",
      keywords: ["branch", "name", "prompt"],
      available: (ctx) => ctx.promptSettings,
    },
    {
      id: "instructions-repo-general",
      group: "This repository",
      title: "For every chat in this repository",
      description: "Added after the ones for every repository. Its worktrees use these too.",
      keywords: ["instructions", "repository", "workspace"],
      available: (ctx) => ctx.instructions,
    },
    {
      id: "instructions-repo-conflicts",
      group: "This repository",
      title: "When resolving conflicts in this repository",
      keywords: ["instructions", "repository", "workspace", "merge", "conflicts"],
      available: (ctx) => ctx.instructions,
    },
  ]),

  // Git & GitHub
  ...drawnBy("git", [
    {
      id: "github-account",
      group: "GitHub",
      title: "GitHub account",
      description: "The GitHub CLI's sign-in on the host.",
      keywords: ["github", "sign in", "gh", "cli"],
      available: (ctx) => ctx.githubOffered,
    },
    {
      id: "branch-prefix",
      group: "Branches",
      title: "Branch name prefix",
      keywords: ["branch", "prefix", "username", "custom"],
      available: (ctx) => ctx.gitSettings,
    },
    {
      id: "branch-prefix-custom",
      group: "Branches",
      title: "Custom prefix",
      keywords: ["branch", "prefix", "team"],
      available: (ctx) => ctx.gitSettings,
    },
    {
      id: "delete-branch-on-remove",
      group: "Branches",
      title: "Delete the branch when removing a worktree",
      keywords: ["branch", "delete", "worktree", "archive", "remove"],
      available: (ctx) => ctx.gitSettings,
    },
    {
      id: "archive-deletes-checkout",
      group: "Branches",
      title: ARCHIVE_DELETES_FOLDER,
      keywords: ["folder", "delete", "worktree", "archive", "hide", "restore", "keep"],
      available: (ctx) => ctx.gitSettings && ctx.keepFolder,
    },
    {
      id: "push-sets-upstream",
      group: "Pushing and merging",
      title: "Set upstream on plain git push",
      keywords: ["push", "upstream", "git", "track", "remote"],
      available: (ctx) => ctx.advancedSettings,
    },
  ]),
  {
    id: "auto-merge",
    tab: "git",
    group: "Pushing and merging",
    scope: THIS_COMPUTER,
    title: "Auto-merge",
    description:
      "Offer Auto-merge on a pull request still waiting on checks or review, so GitHub merges it once they pass. " +
      "The repository must allow auto-merge on GitHub. Off leaves only Merge.",
    keywords: ["merge", "automerge", "checks", "pull request", "pr", "github"],
    available: (ctx) => ctx.autoMerge,
  },

  // Repository
  ...drawnBy("repository", [
    { id: "repository-pick", title: "Repository", description: "Which repository these are for.", keywords: ["choose", "pick"] },
    { id: "conductor-import", title: "Import from Conductor", keywords: ["conductor", "import", "scripts"] },
    { id: "script-setup", group: "Scripts", title: "Setup script", keywords: ["install", "setup", "new worktree"] },
    { id: "script-run", group: "Scripts", title: "Run script", keywords: ["dev server", "run", "port"] },
    { id: "script-archive", group: "Scripts", title: "Archive script", keywords: ["cleanup", "archive", "remove"] },
    { id: "files-copy", group: "New worktrees get", title: "Files to copy", keywords: [".env", "ignored", "copy"] },
    { id: "env", group: "New worktrees get", title: "Environment variables", keywords: ["env", "variables", "keychain", "secrets"] },
    { id: "preview-urls", group: "New worktrees get", title: "Preview URLs", keywords: ["preview", "url", "open", "browser", "port"] },
    { id: "browser-profile", group: "Browser", title: "Browser profile", keywords: ["browser", "profile", "cookies", "sign in", "login", "shared"] },
  ]).map((s) => ({ ...s, available: (ctx: SettingsContext) => ctx.repositorySettings })),

  // Devices
  {
    id: "host-login",
    tab: "devices",
    group: "This Mac",
    scope: THIS_MAC_ONLY,
    title: "Start the host when you log in",
    description:
      "So your other devices can reach this computer without opening the app. Takes effect at your next login.",
    keywords: ["startup", "launch", "boot", "background"],
    available: (ctx) => !ctx.remote && !!ctx.bridge.hostLogin,
    render: (ctx, s) => <HostLoginToggle bridge={ctx.bridge} setting={s} />,
  },
  {
    id: "keep-reachable",
    tab: "devices",
    group: "This Mac",
    scope: THIS_MAC_ONLY,
    title: `Keep ${deviceNoun()} reachable`,
    keywords: ["sleep", "awake", "lid", "battery", "power"],
    available: (ctx) => !ctx.remote,
    render: (ctx, s) => <KeepReachable bridge={ctx.bridge} setting={s} />,
  },
  ...drawnBy("devices", [
    {
      id: "remote-access",
      group: "How your devices reach this Mac",
      title: "Remote access",
      description: "Through Zwiim Cloud's encrypted relay, from anywhere.",
      keywords: ["cloud", "relay", "remote"],
      available: (ctx) => !ctx.remote,
    },
    {
      id: "lan-access",
      group: "How your devices reach this Mac",
      title: "Local network",
      description: "Paired devices on this network connect directly, without Zwiim Cloud.",
      keywords: ["lan", "wifi", "network", "direct"],
      available: (ctx) => !ctx.remote,
    },
    {
      id: "paired-devices",
      group: "Paired devices",
      title: "Paired devices",
      keywords: ["phone", "ipad", "revoke", "browser access"],
      available: (ctx) => !ctx.remote,
    },
    {
      id: "pair-device",
      group: "Paired devices",
      title: "Pair a device",
      keywords: ["pair", "qr", "phone", "scan"],
      available: (ctx) => !ctx.remote,
    },
    {
      id: "connection-mode",
      group: "Connection",
      title: "Connection",
      description: "How this computer reaches the Mac: directly, or through Zwiim Cloud.",
      keywords: ["relay", "network", "lan", "remote", "cloud", "local only"],
      available: (ctx) => ctx.remote && !!ctx.link,
    },
  ]),

  // Browser
  ...drawnBy("browser", [
    { id: "browser-agent-passwords", group: "Agents", title: "Let agents type passwords on any site", keywords: ["passwords", "login"] },
    { id: "browser-agent-ask-sites", group: "Agents", title: "Ask before agents open new sites", keywords: ["sites", "allow", "ask"] },
    { id: "browser-open-dev-servers", group: "Agents", title: "Open dev servers in the session's tab", keywords: ["dev server", "localhost"] },
    { id: "browser-session-tabs", group: "Agents", title: "Tabs per session", keywords: ["tabs", "popups", "windows", "limit"] },
    { id: "browser-timeline-mb", group: "Agent activity", title: "Recording per session", keywords: ["recording", "timeline", "steps", "size"] },
    { id: "browser-timeline-days", group: "Agent activity", title: "Keep recordings for", keywords: ["recording", "timeline", "days"] },
    { id: "browser-search-engine", group: "Search and downloads", title: "Search engine", keywords: ["google", "duckduckgo", "brave", "address bar"] },
  ]).map((s) => ({ ...s, available: (ctx: SettingsContext) => ctx.browser })),
  {
    id: "browser-downloads",
    tab: "browser",
    group: "Search and downloads",
    scope: THIS_MAC_ONLY,
    title: "Downloads",
    keywords: ["downloads", "folder", "save"],
    available: (ctx) => ctx.browser && !ctx.remote,
  },
  {
    id: "browser-auto-open",
    tab: "browser",
    group: "Agents",
    scope: THIS_COMPUTER,
    title: "When an agent opens a page",
    description:
      "Show it brings the Browser forward on the page, or shows it small in the corner while you're working in the panel. Show it small always uses the corner.",
    keywords: ["auto", "open", "picture in picture", "pip", "small", "agent", "page", "tab", "follow"],
    available: (ctx) => ctx.browser,
  },

  // Advanced
  ...drawnBy("advanced", [
    {
      id: "terminal-scrollback",
      group: "Terminal",
      title: "Terminal output to keep",
      keywords: ["scrollback", "terminal", "output", "history"],
      available: (ctx) => ctx.advancedSettings,
    },
    {
      id: "host-folders",
      group: "Folders",
      title: "Folders",
      description: "Where the host keeps worktrees and repositories.",
      keywords: ["folders", "path", "worktrees", "repositories", "finder"],
      available: (ctx) => ctx.advancedSettings,
    },
    {
      id: "diagnostics",
      group: "Diagnostics",
      title: "Diagnostics",
      description: "Versions and the host's state, for a bug report. No keys or chat text.",
      keywords: ["diagnostics", "bug", "report", "support", "copy"],
    },
  ]),

  // About
  ...drawnBy("about", [
    { id: "updates", title: "Updates", description: "This app's version, and checking for updates.", keywords: ["update", "version", "restart"] },
    {
      id: "beta-updates",
      title: "Get beta updates",
      keywords: ["beta", "channel", "early"],
      available: (ctx) => !!ctx.bridge.updates,
    },
  ]),
];

export function visibleTabs(ctx: SettingsContext, tabs: readonly TabDef[] = TABS): TabDef[] {
  return tabs.filter((t) => t.available?.(ctx) ?? true);
}

/** The settings `tab` offers in this window, those its panel draws included. */
export function visibleSettings(
  tab: SettingsTab,
  ctx: SettingsContext,
  settings: readonly SettingDef[] = SETTINGS,
): SettingDef[] {
  return settings.filter((s) => s.tab === tab && (s.available?.(ctx) ?? true));
}

/**
 * Where a link lands: a page merged into another opens that one, and a
 * setting opens the page it is on now, whatever page the link named.
 */
export function landingTab(tab: SettingsTab | LegacyTab, settingId?: string): SettingsTab {
  const declared = settingId ? SETTINGS.find((s) => s.id === settingId)?.tab : undefined;
  return declared ?? (tab in LEGACY_TABS ? LEGACY_TABS[tab as LegacyTab] : (tab as SettingsTab));
}

/** What is wrong with a registry: an id used twice, a setting in a page that is not declared. */
export function registryProblems(
  tabs: readonly TabDef[] = TABS,
  settings: readonly SettingDef[] = SETTINGS,
): string[] {
  const problems: string[] = [];
  const tabIds = new Set<string>();
  for (const t of tabs) {
    if (tabIds.has(t.id)) problems.push(`tab "${t.id}" is declared twice`);
    tabIds.add(t.id);
  }
  const settingIds = new Set<string>();
  for (const s of settings) {
    if (settingIds.has(s.id)) problems.push(`setting "${s.id}" is declared twice`);
    settingIds.add(s.id);
    if (!tabIds.has(s.tab)) problems.push(`setting "${s.id}" is in unknown tab "${s.tab}"`);
  }
  return problems;
}
