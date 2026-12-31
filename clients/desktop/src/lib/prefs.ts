// Client preferences: what this Desktop last showed and how its window was
// laid out. Local to this client and never authoritative — a remembered
// workspace or session the host no longer lists is simply ignored.

import type { ConnectionMode } from "@zwiim/sdk";
import { EDITOR_CHAT, EXPLORER, PANEL, SIDEBAR } from "./shell";

const PREFIX = "zwiim.desktop.";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

const listeners = new Set<() => void>();

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage full or unavailable: preferences are best effort.
  }
  for (const listener of listeners) listener();
}

/** Called after any preference is written here; returns the unsubscribe. */
export function onPrefsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export interface LastSelection {
  workspaceId: string | null;
  sessionId: string | null;
}

/** Per host: a different host has different workspaces and sessions. */
export function lastSelection(hostId: string): LastSelection {
  const v = read<Partial<LastSelection>>(`last.${hostId}`, {});
  return {
    workspaceId: typeof v.workspaceId === "string" ? v.workspaceId : null,
    sessionId: typeof v.sessionId === "string" ? v.sessionId : null,
  };
}

export function rememberSelection(hostId: string, selection: LastSelection): void {
  write(`last.${hostId}`, selection);
}

/** What the sidebar folds away: every workspace, repositories whose worktrees are hidden, and groups. */
export interface SidebarFolds {
  workspaces: boolean;
  repositories: string[];
  groups: string[];
}

export function sidebarFolds(): SidebarFolds {
  const v = read<Partial<SidebarFolds>>("folds", {});
  return {
    workspaces: v.workspaces === true,
    repositories: Array.isArray(v.repositories) ? v.repositories.filter((id) => typeof id === "string") : [],
    groups: Array.isArray(v.groups) ? v.groups.filter((id) => typeof id === "string") : [],
  };
}

export function rememberSidebarFolds(folds: SidebarFolds): void {
  write("folds", folds);
}

export interface SidebarLayout {
  width: number;
  collapsed: boolean;
}

export function sidebarLayout(): SidebarLayout {
  const v = read<Partial<SidebarLayout>>("sidebar", {});
  const width = typeof v.width === "number" ? v.width : SIDEBAR.initial;
  // A width stored under older, wider ranges clamps into today's.
  return {
    width: Math.min(SIDEBAR.max, Math.max(SIDEBAR.min, width)),
    collapsed: v.collapsed === true,
  };
}

export function rememberSidebar(layout: SidebarLayout): void {
  write("sidebar", layout);
}

/** What the sidebar lists: the workspaces' tree, or the chats that have no workspace. */
export type SidebarView = "workspaces" | "chats";

export function sidebarView(): SidebarView {
  return read<string>("sidebar-view", "workspaces") === "chats" ? "chats" : "workspaces";
}

export function rememberSidebarView(view: SidebarView): void {
  write("sidebar-view", view);
}

/** The chats pinned to the top of Chats, newest pin last: per host, and a preference of this computer, not the Host's. */
export function pinnedChats(hostId: string): string[] {
  const v = read<unknown>(`pinned.${hostId}`, []);
  return Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
}

/** Pins a chat, or unpins it when it is pinned; returns whether it is pinned now. */
export function togglePinnedChat(hostId: string, sessionId: string): boolean {
  const all = pinnedChats(hostId);
  const on = !all.includes(sessionId);
  write(`pinned.${hostId}`, on ? [...all, sessionId] : all.filter((id) => id !== sessionId));
  return on;
}

export const TERMINAL_MIN = 0.2;
export const TERMINAL_MAX = 0.8;
const TERMINAL_DEFAULT = 0.4;

/** The right-hand panel: its width, and the terminal's share of its height. */
export interface PanelLayout {
  width: number;
  collapsed: boolean;
  terminal: number;
  terminalCollapsed: boolean;
}

export function panelLayout(): PanelLayout {
  const v = read<Partial<PanelLayout>>("panel", {});
  const width = typeof v.width === "number" ? v.width : PANEL.initial;
  const terminal = typeof v.terminal === "number" ? v.terminal : TERMINAL_DEFAULT;
  return {
    width: Math.min(PANEL.max, Math.max(PANEL.min, width)),
    collapsed: v.collapsed === true,
    terminal: Math.min(TERMINAL_MAX, Math.max(TERMINAL_MIN, terminal)),
    terminalCollapsed: v.terminalCollapsed === true,
  };
}

export function rememberPanel(layout: PanelLayout): void {
  write("panel", layout);
}

/** The Explorer's two lists, one over the other. */
export type ExplorerSection = "files" | "changes";

/** The Editor's columns: the Explorer's and the conversation's widths, whether the person hid each, and which of the Explorer's lists are folded. */
export interface EditorLayout {
  explorer: number;
  chat: number;
  explorerHidden: boolean;
  chatHidden: boolean;
  folded: Record<ExplorerSection, boolean>;
}

export function editorLayout(): EditorLayout {
  const v = read<Partial<EditorLayout>>("editor", {});
  const explorer = typeof v.explorer === "number" ? v.explorer : EXPLORER.initial;
  const chat = typeof v.chat === "number" ? v.chat : EDITOR_CHAT.initial;
  return {
    explorer: Math.min(EXPLORER.max, Math.max(EXPLORER.min, explorer)),
    chat: Math.min(EDITOR_CHAT.max, Math.max(EDITOR_CHAT.min, chat)),
    explorerHidden: v.explorerHidden === true,
    chatHidden: v.chatHidden === true,
    folded: { files: v.folded?.files === true, changes: v.folded?.changes === true },
  };
}

export function rememberEditorLayout(layout: EditorLayout): void {
  write("editor", layout);
}

/** The worktrees shown in the Editor view; the others show in Chat. Per host. */
export function inEditor(hostId: string): string[] {
  const v = read<unknown>(`in-editor.${hostId}`, []);
  return Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
}

export function rememberInEditor(hostId: string, ids: string[]): void {
  write(`in-editor.${hostId}`, ids);
}

/** Model and effort last chosen for an agent; a new session starts from them if still offered. */
export interface AgentChoices {
  model: string | null;
  effort: string | null;
}

export function agentChoices(agent: string): AgentChoices {
  const v = read<Partial<AgentChoices>>(`agent.${agent}`, {});
  return {
    model: typeof v.model === "string" ? v.model : null,
    effort: typeof v.effort === "string" ? v.effort : null,
  };
}

export function rememberAgentChoices(agent: string, choices: Partial<AgentChoices>): void {
  const next = agentChoices(agent);
  if (choices.model) next.model = choices.model;
  if (choices.effort) next.effort = choices.effort;
  write(`agent.${agent}`, next);
}

/** A model, by the agent that runs it: the same model id under two agents is two choices. */
export interface ModelRef {
  agent: string;
  model: string;
}

function modelRefs<T extends ModelRef>(key: string, pick: (v: Partial<T>) => T | null): T[] {
  const v = read<unknown>(key, []);
  return Array.isArray(v) ? v.flatMap((e) => (e && typeof e === "object" ? (pick(e as Partial<T>) ?? []) : [])) : [];
}

function refOf(v: Partial<ModelRef>): ModelRef | null {
  return typeof v.agent === "string" && typeof v.model === "string" ? { agent: v.agent, model: v.model } : null;
}

function sameModel(a: ModelRef, b: ModelRef): boolean {
  return a.agent === b.agent && a.model === b.model;
}

export function favoriteModels(): ModelRef[] {
  return modelRefs<ModelRef>("models.favorites", refOf);
}

/** Stars or unstars a model; returns whether it is a favorite now. */
export function toggleFavoriteModel(ref: ModelRef): boolean {
  const all = favoriteModels();
  const on = !all.some((f) => sameModel(f, ref));
  write("models.favorites", on ? [...all, { agent: ref.agent, model: ref.model }] : all.filter((f) => !sameModel(f, ref)));
  return on;
}

/** The effort last chosen on a model; effort belongs to the model. */
export function modelEffort(ref: ModelRef): string | null {
  const v = read<Record<string, unknown>>("models.effort", {});
  const effort = v && typeof v === "object" ? v[`${ref.agent}/${ref.model}`] : null;
  return typeof effort === "string" ? effort : null;
}

export function rememberModelEffort(ref: ModelRef, effort: string): void {
  const v = read<Record<string, unknown>>("models.effort", {});
  write("models.effort", { ...(v && typeof v === "object" ? v : {}), [`${ref.agent}/${ref.model}`]: effort });
}

/** Whether fast mode was last turned on for a model; it starts off. */
export function modelFast(ref: ModelRef): boolean {
  const v = read<Record<string, unknown>>("models.fast", {});
  return !!v && typeof v === "object" && v[`${ref.agent}/${ref.model}`] === true;
}

export function rememberModelFast(ref: ModelRef, on: boolean): void {
  const v = read<Record<string, unknown>>("models.fast", {});
  write("models.fast", { ...(v && typeof v === "object" ? v : {}), [`${ref.agent}/${ref.model}`]: on });
}

/** The first-run choice between signing in and local use was made. */
export function welcomed(): boolean {
  return read<boolean>("welcomed", false) === true;
}

export function rememberWelcomed(): void {
  write("welcomed", true);
}

/** Which host this Desktop shows: this computer's, or one on another computer. */
export type HostChoice = { kind: "local" } | { kind: "remote"; hostId: string };

export function hostChoice(): HostChoice {
  const v = read<Partial<{ kind: string; hostId: unknown }>>("host", {});
  return v.kind === "remote" && typeof v.hostId === "string" ? { kind: "remote", hostId: v.hostId } : { kind: "local" };
}

export function rememberHostChoice(choice: HostChoice): void {
  write("host", choice);
}

/**
 * How a host on another computer is reached: directly on this network when
 * it is there (`auto`), only directly (`local`), or only through Zwiim Cloud
 * (`cloud`).
 */
export function connectionMode(): ConnectionMode {
  const v = read<unknown>("connection_mode", "auto");
  return v === "local" || v === "cloud" ? v : "auto";
}

export function rememberConnectionMode(mode: ConnectionMode): void {
  write("connection_mode", mode);
}

/** The window's look: the system's, or always light or dark. */
export type Theme = "system" | "light" | "dark";

export function theme(): Theme {
  const v = read<unknown>("theme", "system");
  return v === "light" || v === "dark" ? v : "system";
}

export function rememberTheme(value: Theme): void {
  write("theme", value);
}

/** How big the whole window draws, as its zoom factor. */
export const ZOOM_LEVELS = [0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;

export function zoom(): number {
  const v = read<unknown>("zoom", 1);
  return ZOOM_LEVELS.find((z) => z === v) ?? 1;
}

export function rememberZoom(value: number): void {
  write("zoom", ZOOM_LEVELS.find((z) => z === value) ?? 1);
}

/** The longest font name kept. */
export const MAX_FONT_NAME = 64;

/** A font family's name as one CSS string can hold it: no quotes, backslashes or line breaks. */
export function cleanFontName(name: string): string {
  return name.replace(/["\\\r\n]/g, "").trim().slice(0, MAX_FONT_NAME);
}

/** The fonts code and the terminal use, by family name; empty for the app's own. */
export interface Fonts {
  code: string;
  terminal: string;
  /** The terminal's text size, in pixels. */
  terminalSize: number;
}

export const TERMINAL_SIZE_MIN = 9;
export const TERMINAL_SIZE_MAX = 24;
export const TERMINAL_SIZE_DEFAULT = 12;

export function fonts(): Fonts {
  const v = read<Partial<Fonts>>("fonts", {});
  const size = typeof v.terminalSize === "number" ? Math.round(v.terminalSize) : TERMINAL_SIZE_DEFAULT;
  return {
    code: typeof v.code === "string" ? cleanFontName(v.code) : "",
    terminal: typeof v.terminal === "string" ? cleanFontName(v.terminal) : "",
    terminalSize: Math.min(TERMINAL_SIZE_MAX, Math.max(TERMINAL_SIZE_MIN, size)),
  };
}

export function rememberFonts(patch: Partial<Fonts>): void {
  write("fonts", { ...fonts(), ...patch });
}

/** The terminal stays dark whatever the window's theme ("Always dark" in its ⋯ menu). */
export function terminalDark(): boolean {
  return read<unknown>("terminal_dark", false) === true;
}

export function rememberTerminalDark(on: boolean): void {
  write("terminal_dark", on);
}

/** Whether code draws a font's ligatures, `!=` and `=>` as one glyph each. */
export function codeLigatures(): boolean {
  return read<unknown>("code_ligatures", true) !== false;
}

export function rememberCodeLigatures(on: boolean): void {
  write("code_ligatures", on);
}

/** The window's color set: warm neutrals, or the cooler greys. */
export type Palette = "warm" | "cool";

export function palette(): Palette {
  return read<unknown>("palette", "warm") === "cool" ? "cool" : "warm";
}

export function rememberPalette(value: Palette): void {
  write("palette", value);
}

/** Whether Zwiim stops its own animations even when the system allows them. */
export function reduceMotion(): boolean {
  return read<unknown>("reduce_motion", false) === true;
}

export function rememberReduceMotion(on: boolean): void {
  write("reduce_motion", on);
}

/** Whether the dark theme draws with less contrast: lifted greys, dimmer text. */
export function softDark(): boolean {
  return read<unknown>("soft_dark", false) === true;
}

export function rememberSoftDark(on: boolean): void {
  write("soft_dark", on);
}

/** Done and failed in the usual green and red, or in colors told apart without red-green or blue-yellow vision. */
export type ColorVision = "default" | "red_green" | "blue_yellow";

export function colorVision(): ColorVision {
  const v = read<unknown>("color_vision", "default");
  return v === "red_green" || v === "blue_yellow" ? v : "default";
}

export function rememberColorVision(value: ColorVision): void {
  write("color_vision", value);
}

/** The colors code draws in: Zwiim's own, or a well-known theme in its light or dark variant. */
export type CodeTheme = "zwiim" | "github" | "one" | "catppuccin" | "vitesse" | "solarized" | "rose-pine";

const CODE_THEME_IDS: readonly CodeTheme[] = ["zwiim", "github", "one", "catppuccin", "vitesse", "solarized", "rose-pine"];

export function codeTheme(): CodeTheme {
  const v = read<unknown>("code_theme", "zwiim");
  return CODE_THEME_IDS.find((t) => t === v) ?? "zwiim";
}

export function rememberCodeTheme(value: CodeTheme): void {
  write("code_theme", value);
}

/** The Editor's code is drawn as the code theme says, in the app's own background. */
export const AS_CODE_THEME = "code";
/** A theme being looked at before it is chosen: the Editor shows it in the place of the chosen one. */
let tried: string | null = null;

/** The theme of the Editor's code in a light or a dark window: `AS_CODE_THEME`, or an id from editor-themes.ts. */
export function editorTheme(dark: boolean): string {
  const v = tried ?? read<unknown>(dark ? "editor_theme_dark" : "editor_theme_light", AS_CODE_THEME);
  return typeof v === "string" ? v : AS_CODE_THEME;
}

export function rememberEditorTheme(dark: boolean, value: string): void {
  tried = null;
  write(dark ? "editor_theme_dark" : "editor_theme_light", value);
}

/** Show `value` in the Editor without choosing it; null goes back to the chosen one. */
export function tryEditorTheme(value: string | null): void {
  if (tried === value) return;
  tried = value;
  for (const listener of listeners) listener();
}

/** How a markdown file's preview reads: like the transcript, or set as a book page. */
export type MarkdownStyle = "default" | "book";

export function markdownStyle(): MarkdownStyle {
  return read<unknown>("markdown_style", "default") === "book" ? "book" : "default";
}

export function rememberMarkdownStyle(value: MarkdownStyle): void {
  write("markdown_style", value);
}

/** Long lines wrap in the Editor's code. */
export function codeWrap(): boolean {
  return read<unknown>("code_wrap", false) === true;
}

export function rememberCodeWrap(on: boolean): void {
  write("code_wrap", on);
}

/** How a changed file reads: one column, or old and new side by side. */
export type DiffLayout = "unified" | "split";

export function diffLayout(): DiffLayout {
  return read<unknown>("diff_layout", "unified") === "split" ? "split" : "unified";
}

export function rememberDiffLayout(value: DiffLayout): void {
  write("diff_layout", value);
}

/** The Diff tab leaves out changes that only touch whitespace. */
export function diffHideWhitespace(): boolean {
  return read<unknown>("diff_hide_whitespace", false) === true;
}

export function rememberDiffHideWhitespace(on: boolean): void {
  write("diff_hide_whitespace", on);
}

/** The Files list shows what `.gitignore` names. */
export function filesIgnored(): boolean {
  return read<unknown>("files_ignored", false) === true;
}

export function rememberFilesIgnored(on: boolean): void {
  write("files_ignored", on);
}

/** The Files list shows dotfiles. */
export function filesHidden(): boolean {
  return read<unknown>("files_hidden", false) === true;
}

export function rememberFilesHidden(on: boolean): void {
  write("files_hidden", on);
}

/** Which key sends a message: Enter (Shift+Enter for a new line), or Mod+Enter (Enter for a new line). */
export type SendKey = "enter" | "mod_enter";

export function sendKey(): SendKey {
  return read<unknown>("send_key", "enter") === "mod_enter" ? "mod_enter" : "enter";
}

export function rememberSendKey(value: SendKey): void {
  write("send_key", value);
}

/** What sending does while an agent works: wait for its turn to end, or go into the turn. */
export type FollowUpMode = "queue" | "steer";

export function followUpMode(): FollowUpMode {
  return read<unknown>("follow_up_mode", "queue") === "steer" ? "steer" : "queue";
}

export function rememberFollowUpMode(value: FollowUpMode): void {
  write("follow_up_mode", value);
}

/** Whether a long paste into a composer goes with the message as a text file. */
export function autoConvertLongText(): boolean {
  return read<unknown>("auto_convert_long_text", true) !== false;
}

export function rememberAutoConvertLongText(on: boolean): void {
  write("auto_convert_long_text", on);
}

/** Whether the context ring shows all the time; off, only once the window is nearly full. */
export function alwaysShowContext(): boolean {
  return read<unknown>("always_show_context", true) !== false;
}

export function rememberAlwaysShowContext(on: boolean): void {
  write("always_show_context", on);
}

/**
 * Whether a finished turn's work (its thinking, tool calls and the messages
 * between them) starts folded under its one line. On unless turned off;
 * someone who had every tool call shown keeps their turns open.
 */
export function foldFinishedTurns(): boolean {
  return read<unknown>("fold_finished_turns", read<unknown>("expand_tool_calls", false) !== true) !== false;
}

export function rememberFoldFinishedTurns(on: boolean): void {
  write("fold_finished_turns", on);
}

/** Whether a change gone to in the Editor's review opens to why it was made. */
export function openReasons(): boolean {
  return read<unknown>("open_reasons", true) !== false;
}

export function rememberOpenReasons(on: boolean): void {
  write("open_reasons", on);
}

/** Whether a pull request waiting on checks offers Auto-merge. Off leaves plain Merge. */
export function autoMergeButton(): boolean {
  return read<unknown>("auto_merge_button", true) !== false;
}

export function rememberAutoMergeButton(on: boolean): void {
  write("auto_merge_button", on);
}

/** What happens when an agent finishes a turn. */
export interface TurnAlerts {
  /** A system notification, while this window is not in front. */
  notify: boolean;
  sound: boolean;
}

export function turnAlerts(): TurnAlerts {
  const v = read<Partial<TurnAlerts>>("turn_alerts", {});
  return { notify: v.notify !== false, sound: v.sound === true };
}

export function rememberTurnAlerts(alerts: Partial<TurnAlerts>): void {
  write("turn_alerts", { ...turnAlerts(), ...alerts });
}

/** Dictation runs on this computer, including when the composer reaches a remote host. */
export interface VoicePrefs {
  enabled: boolean;
  mode: "auto" | "hold" | "toggle";
  model: string;
  language: string;
  input: string;
  silenceSecs: number;
  removeFillers: boolean;
  vocabulary: { word: string; heardAs: string }[];
  gpu: boolean;
  keepLoadedSecs: number;
}

export function voice(): VoicePrefs {
  const raw = read<unknown>("voice", {});
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<VoicePrefs>;
  return {
    enabled: typeof v.enabled === "boolean" ? v.enabled : true,
    mode: v.mode === "hold" || v.mode === "toggle" ? v.mode : "auto",
    model: typeof v.model === "string" && v.model ? v.model : "parakeet-tdt-v3",
    language: typeof v.language === "string" && v.language ? v.language : "auto",
    input: typeof v.input === "string" ? v.input : "",
    silenceSecs: [0, 30, 60, 120].includes(v.silenceSecs as number) ? v.silenceSecs! : 60,
    removeFillers: typeof v.removeFillers === "boolean" ? v.removeFillers : true,
    vocabulary: Array.isArray(v.vocabulary)
      ? v.vocabulary.flatMap((entry) =>
          entry && typeof entry.word === "string" && entry.word.trim()
            ? [{ word: entry.word.trim(), heardAs: typeof entry.heardAs === "string" ? entry.heardAs.trim() : "" }]
            : [],
        )
      : [],
    gpu: typeof v.gpu === "boolean" ? v.gpu : true,
    keepLoadedSecs: [0, 300, 900, -1].includes(v.keepLoadedSecs as number) ? v.keepLoadedSecs! : 900,
  };
}

export function rememberVoice(patch: Partial<VoicePrefs>): void {
  write("voice", { ...voice(), ...patch });
}

/** What happens when an agent opens a page (spec 7.4): show it in the Browser tab, show it small, or neither. */
export type BrowserAutoOpen = "show" | "small" | "off";

export function browserAutoOpen(): BrowserAutoOpen {
  const v = read<unknown>("browser_auto_open", "show");
  return v === "small" || v === "off" ? v : "show";
}

export function rememberBrowserAutoOpen(value: BrowserAutoOpen): void {
  write("browser_auto_open", value);
}

/** Whether the Browser tab's agent steps strip is folded to its header row. */
export function browserStepsFolded(): boolean {
  return read<unknown>("browser_steps_folded", false) === true;
}

export function rememberBrowserStepsFolded(on: boolean): void {
  write("browser_steps_folded", on);
}
