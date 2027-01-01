// Every keyboard shortcut the app owns, in one table, and the one place that
// listens for them. Shell commands subscribe with `useShortcut`; the composer
// reads its own entries (`scope: "composer"`) from its key handler with
// `matches`. The ⌘K palette, the ⌘/ sheet, the menu bar and tooltip hints all
// read this table, and all run a command through `runCommand`, so a combo or a
// label changed here changes everywhere. Combos are written `Mod+Shift+E` and
// shown through `formatShortcut`.

import { EDITOR_LABEL, FORMAT_FILE, FORMAT_LINES, GO_TO_LINE, NEW_CHAT, NEW_SESSION, SEARCH_IN_FILES, WRAP_LINES } from "@/constants";
import { createContext, useContext, useEffect, useRef } from "react";
import { formatShortcut, platform } from "./platform";

export type ShortcutScope = "app" | "composer" | "review" | "code" | "terminal";
/** The sections of the ⌘/ sheet. */
export type ShortcutGroup = "Anywhere" | "Sessions and worktrees" | "Composer" | "Panels" | "Diff" | "Editor" | "Terminal";

type TabNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type ShortcutId =
  | "palette"
  | "open-file"
  | "shortcut-sheet"
  | "agents"
  | "settings"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset"
  | "new-session"
  | "new-chat"
  | "new-chat-anywhere"
  | "show-workspaces"
  | "show-chats"
  | "close-tab"
  | "reopen-tab"
  | `tab-${TabNumber}`
  | "next-tab"
  | "prev-tab"
  | "next-worktree"
  | "prev-worktree"
  | "jump"
  | "toggle-sidebar"
  | "toggle-panel"
  | "toggle-editor"
  | "show-files"
  | "show-review"
  | "show-git"
  | "show-browser"
  | "search-files"
  | "toggle-terminal"
  | "model-picker"
  | "cycle-mode"
  | "cycle-effort"
  | "stop-agent"
  | "attach"
  | "dictate"
  | "task-list"
  | "change-next"
  | "change-prev"
  | "change-keep"
  | "change-undo"
  | "change-ask"
  | "change-why"
  | "review-next"
  | "review-prev"
  | "review-viewed"
  | "review-open"
  | "next-area"
  | "prev-area"
  | "go-back"
  | "go-forward"
  | "go-to-line"
  | "format-file"
  | "format-lines"
  | "wrap-lines"
  | "edit-lines"
  | "ask-lines"
  | "note-lines"
  | "terminal-find"
  | "terminal-clear";

export interface Shortcut {
  id: ShortcutId;
  /** `Mod+Shift+E`, `Ctrl+Tab`, `Mod+1`: Mod is ⌘ on a Mac. */
  combo: string;
  label: string;
  group: ShortcutGroup;
  scope: ShortcutScope;
  /** What focus changes, for the shortcut sheet: "In the file viewer: edits". */
  note?: string;
  /** Other combos that also run it: keys the app took before the table existed. Not shown. */
  aliases?: readonly string[];
  /** The palette lists it, though its keys are read elsewhere than by the app. */
  inPalette?: boolean;
}

const TABS = ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n): Shortcut => ({
  id: `tab-${n}`,
  combo: `Mod+${n}`,
  label: `Go to tab ${n}`,
  group: "Sessions and worktrees",
  scope: "app",
}));

export const SHORTCUTS: readonly Shortcut[] = [
  {
    id: "palette",
    combo: "Mod+K",
    label: "Search or run a command",
    group: "Anywhere",
    scope: "app",
    note: "In the terminal: clears it",
  },
  {
    id: "open-file",
    combo: "Mod+P",
    label: "Open a file",
    group: "Anywhere",
    scope: "app",
    note: "In the page: prints it",
  },
  {
    id: "shortcut-sheet",
    combo: "Mod+/",
    label: "Keyboard shortcuts",
    group: "Anywhere",
    scope: "app",
  },
  // The old handler took ⌘, or Ctrl+, on any platform, and ⇧ with zoom's keys.
  {
    id: "settings",
    combo: "Mod+,",
    label: "Open settings",
    group: "Anywhere",
    scope: "app",
    aliases: ["Meta+,", "Ctrl+,"],
  },
  {
    id: "agents",
    combo: "Mod+Shift+A",
    label: "Manage agents",
    group: "Anywhere",
    scope: "app",
  },
  {
    id: "zoom-in",
    combo: "Mod+=",
    label: "Zoom in",
    group: "Anywhere",
    scope: "app",
    aliases: ["Mod+Shift+=", "Mod++", "Mod+Shift++"],
  },
  {
    id: "zoom-out",
    combo: "Mod+-",
    label: "Zoom out",
    group: "Anywhere",
    scope: "app",
    aliases: ["Mod+Shift+-"],
  },
  {
    id: "zoom-reset",
    combo: "Mod+0",
    label: "Actual size",
    group: "Anywhere",
    scope: "app",
  },
  {
    id: "new-session",
    combo: "Mod+N",
    label: NEW_SESSION,
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "new-chat",
    combo: "Mod+T",
    label: "New tab",
    group: "Sessions and worktrees",
    scope: "app",
    note: "In the page: opens a tab",
  },
  {
    id: "new-chat-anywhere",
    combo: "Mod+Alt+N",
    label: NEW_CHAT,
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "show-workspaces",
    combo: "Mod+Alt+1",
    label: "Show Workspaces",
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "show-chats",
    combo: "Mod+Alt+2",
    label: "Show Chats",
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "close-tab",
    combo: "Mod+W",
    label: "Close tab",
    group: "Sessions and worktrees",
    scope: "app",
    note: "In the page: closes its tab",
  },
  {
    id: "reopen-tab",
    combo: "Mod+Shift+T",
    label: "Reopen closed tab",
    group: "Sessions and worktrees",
    scope: "app",
  },
  ...TABS,
  {
    id: "next-tab",
    combo: "Ctrl+Tab",
    label: "Next tab",
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "prev-tab",
    combo: "Ctrl+Shift+Tab",
    label: "Previous tab",
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "next-worktree",
    combo: "Mod+Alt+ArrowDown",
    label: "Next worktree",
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "prev-worktree",
    combo: "Mod+Alt+ArrowUp",
    label: "Previous worktree",
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "jump",
    combo: "Mod+J",
    label: "Jump to what needs you",
    group: "Sessions and worktrees",
    scope: "app",
  },
  {
    id: "toggle-sidebar",
    combo: "Mod+B",
    label: "Show or hide sidebar",
    group: "Panels",
    scope: "app",
  },
  {
    id: "toggle-panel",
    combo: "Mod+Alt+B",
    label: "Show or hide right panel",
    group: "Panels",
    scope: "app",
  },
  {
    id: "toggle-editor",
    combo: "Mod+Alt+E",
    label: `${EDITOR_LABEL} or chat`,
    group: "Panels",
    scope: "app",
  },
  {
    id: "show-files",
    combo: "Mod+Shift+E",
    label: "Files",
    group: "Panels",
    scope: "app",
  },
  {
    id: "show-review",
    combo: "Mod+Shift+R",
    label: "Review changes",
    group: "Panels",
    scope: "app",
  },
  {
    id: "show-git",
    combo: "Mod+Shift+G",
    label: "Git",
    group: "Panels",
    scope: "app",
  },
  {
    id: "show-browser",
    combo: "Mod+Shift+B",
    label: "Browser",
    group: "Panels",
    scope: "app",
  },
  {
    id: "search-files",
    combo: "Mod+Shift+F",
    label: SEARCH_IN_FILES,
    group: "Panels",
    scope: "app",
    note: "In the Editor",
  },
  {
    id: "toggle-terminal",
    combo: "Ctrl+`",
    label: "Terminal",
    group: "Panels",
    scope: "app",
  },
  {
    id: "model-picker",
    combo: "Mod+.",
    label: "Agent, model and effort",
    group: "Composer",
    scope: "composer",
  },
  {
    id: "cycle-mode",
    combo: "Shift+Tab",
    label: "Next mode",
    group: "Composer",
    scope: "composer",
  },
  // Moved from ⌘⇧/ (⌘?), which is the macOS Help search. The old combo is no
  // alias: the Help menu keeps it.
  {
    id: "cycle-effort",
    combo: "Mod+Shift+.",
    label: "Next effort",
    group: "Composer",
    scope: "composer",
  },
  {
    id: "stop-agent",
    combo: "Escape",
    label: "Stop the agent",
    group: "Composer",
    scope: "composer",
    note: "With no approval card open",
  },
  {
    id: "attach",
    combo: "Mod+U",
    label: "Attach files",
    group: "Composer",
    scope: "composer",
  },
  {
    id: "dictate",
    combo: "Mod+E",
    label: "Dictate",
    group: "Composer",
    scope: "composer",
    note: "In the file viewer: edits",
  },
  {
    id: "task-list",
    combo: "Mod+Shift+L",
    label: "Show tasks",
    group: "Composer",
    scope: "app",
  },
  // The Diff review reads these from its own key handler, while it has focus.
  {
    id: "review-next",
    combo: "J",
    label: "Next file",
    group: "Diff",
    scope: "review",
  },
  {
    id: "review-prev",
    combo: "K",
    label: "Previous file",
    group: "Diff",
    scope: "review",
  },
  {
    id: "review-viewed",
    combo: "V",
    label: "Mark viewed and go on",
    group: "Diff",
    scope: "review",
  },
  {
    id: "review-open",
    combo: "O",
    label: "Open the file",
    group: "Diff",
    scope: "review",
  },
  {
    id: "next-area",
    combo: "F6",
    label: "Next area",
    group: "Editor",
    scope: "app",
  },
  {
    id: "prev-area",
    combo: "Shift+F6",
    label: "Previous area",
    group: "Editor",
    scope: "app",
  },
  {
    id: "go-back",
    combo: "Mod+[",
    label: "Go back",
    group: "Editor",
    scope: "app",
    note: "In the page: its history",
  },
  {
    id: "go-forward",
    combo: "Mod+]",
    label: "Go forward",
    group: "Editor",
    scope: "app",
    note: "In the page: its history",
  },
  {
    id: "go-to-line",
    combo: "Ctrl+G",
    label: GO_TO_LINE,
    group: "Editor",
    scope: "app",
  },
  {
    id: "edit-lines",
    combo: "Mod+I",
    label: "Edit the selected lines",
    group: "Editor",
    scope: "app",
  },
  {
    id: "ask-lines",
    combo: "Mod+L",
    label: "Ask about the selected lines",
    group: "Editor",
    scope: "app",
    note: "In the page: its address",
  },
  {
    id: "note-lines",
    combo: "Mod+Shift+M",
    label: "Note on the selected lines",
    group: "Editor",
    scope: "app",
  },
  // The changes to review read these from their own key handler: nothing is typed there.
  { id: "change-next", combo: "J", label: "Next change", group: "Editor", scope: "code", note: "In what is to review" },
  { id: "change-prev", combo: "K", label: "Previous change", group: "Editor", scope: "code", note: "In what is to review" },
  { id: "change-keep", combo: "Y", label: "Keep the change", group: "Editor", scope: "code", note: "In what is to review" },
  { id: "change-undo", combo: "N", label: "Undo the change", group: "Editor", scope: "code", note: "In what is to review" },
  { id: "change-ask", combo: "A", label: "Ask about the change", group: "Editor", scope: "code", note: "In what is to review" },
  { id: "change-why", combo: "W", label: "Why it was changed", group: "Editor", scope: "code", note: "In what is to review" },
  // An open file reads this from its own key handler: elsewhere it types a letter (Ï).
  { id: "format-file", combo: "Shift+Alt+F", label: FORMAT_FILE, group: "Editor", scope: "code", inPalette: true },
  { id: "format-lines", combo: "Mod+Shift+Alt+F", label: FORMAT_LINES, group: "Editor", scope: "code", inPalette: true },
  // An open file reads this from its own key handler, and only where it types nothing: ⌥Z is a letter on some keyboards.
  {
    id: "wrap-lines",
    combo: "Alt+Z",
    label: WRAP_LINES,
    group: "Editor",
    scope: "code",
    note: "In a file's changes",
  },
  // A focused terminal reads these from its own key handler (it keeps ⌘K, `terminalKeeps`).
  {
    id: "terminal-find",
    combo: "Mod+F",
    label: "Find",
    group: "Terminal",
    scope: "terminal",
    note: "In the terminal",
  },
  {
    id: "terminal-clear",
    combo: "Mod+K",
    label: "Clear",
    group: "Terminal",
    scope: "terminal",
    note: "In the terminal",
  },
];

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));

export function shortcut(id: ShortcutId): Shortcut {
  const found = BY_ID.get(id);
  if (!found) throw new Error(`unknown shortcut ${id}`);
  return found;
}

/**
 * A terminal shortcut's combo on this platform. Off a Mac, Mod is Ctrl, and
 * Ctrl+F or Ctrl+K belong to the shell: there it is Ctrl+Shift instead.
 */
export function terminalCombo(id: "terminal-find" | "terminal-clear", p = platform()): string {
  const combo = shortcut(id).combo;
  return p === "macos" ? combo : combo.replace(/^Mod\+/, "Ctrl+Shift+");
}

/** The shortcut as this platform shows it: `⌘⇧E`. */
export function hint(id: ShortcutId): string {
  return formatShortcut(shortcut(id).combo);
}

/** The parts of a key event a combo is checked against (a DOM or a React event). */
interface KeyLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** Keys whose physical `e.code` stands in when Shift or Option change what they type. */
const CODES: Record<string, string> = {
  "`": "Backquote",
  ".": "Period",
  ",": "Comma",
  "-": "Minus",
  "=": "Equal",
};

function parse(combo: string): { mods: Set<string>; key: string } {
  // A "+" key ends the combo: "Mod++" is ⌘ and the plus key.
  const plus = combo.endsWith("+") && combo.length > 1;
  const parts = (plus ? combo.slice(0, -1) : combo).split("+");
  return plus
    ? { mods: new Set(parts.filter(Boolean)), key: "+" }
    : { mods: new Set(parts.slice(0, -1)), key: parts[parts.length - 1] };
}

/**
 * The event is this combo, with exactly its modifiers held. Mod is ⌘ on a Mac
 * and Ctrl elsewhere; Ctrl is always Control, so on a Mac ⌘ must be up.
 * The key compares case-insensitively; digits and punctuation fall back to
 * `e.code` because Shift changes what they type. A letter does too once Option
 * is in the combo (⌥B types ∫), but never otherwise, so other layouts keep
 * their own letters.
 */
export function matches(e: KeyLike, combo: string): boolean {
  const { mods, key } = parse(combo);
  const mac = platform() === "macos";
  const mod = mods.has("Mod");
  if (e.metaKey !== (mods.has("Meta") || (mod && mac))) return false;
  if (e.ctrlKey !== (mods.has("Ctrl") || (mod && !mac))) return false;
  if (e.altKey !== mods.has("Alt")) return false;
  if (e.shiftKey !== mods.has("Shift")) return false;
  const want = key.toLowerCase();
  if (e.key.toLowerCase() === want) return true;
  if (/^[0-9]$/.test(key)) return e.code === `Digit${key}`;
  if (CODES[key]) return e.code === CODES[key];
  return (
    mods.has("Alt") &&
    /^[a-z]$/i.test(key) &&
    e.code === `Key${key.toUpperCase()}`
  );
}

const matchesShortcut = (e: KeyLike, s: Shortcut) =>
  matches(e, s.combo) || (s.aliases?.some((a) => matches(e, a)) ?? false);

/** The key event is this command's combo, or one of its aliases. */
export function matchesCommand(e: KeyLike, id: ShortcutId): boolean {
  return matchesShortcut(e, shortcut(id));
}

/**
 * What works behind a dialog: settings is one, zoom is the window's own, and
 * the palette, ⌘P and the sheet open over anything (and toggle each other).
 */
const BEHIND_MODALS: ReadonlySet<ShortcutId> = new Set([
  "palette",
  "open-file",
  "shortcut-sheet",
  "settings",
  "zoom-in",
  "zoom-out",
  "zoom-reset",
]);

/** The command still runs while a modal dialog is open. */
export function runsBehindModals(id: ShortcutId): boolean {
  return BEHIND_MODALS.has(id);
}

/**
 * What a focused terminal keeps for itself: ⌘K, and every key without Mod
 * (Ctrl+Tab, Ctrl+letters, Tab). The one exception is the terminal's own
 * toggle: from inside the terminal a person must be able to hide it.
 */
function terminalKeeps(s: Shortcut): boolean {
  if (s.id === "toggle-terminal") return false;
  return s.combo === "Mod+K" || !s.combo.split("+").includes("Mod");
}

/**
 * A key a focused browser page leaves to the app: an app shortcut someone
 * handles. The page keeps its own (⌘T, ⌘W, ⌘P and the rest of
 * `browserShortcut`), which its panel takes before asking, and every key that
 * is no app shortcut: typing, Tab, Esc, ⌘A, ⌘C and the like.
 */
export function appTakesFromPage(e: KeyLike): boolean {
  const s = appShortcut(e);
  return !!s && !!handlerFor(s.id);
}

/** The app shortcut this key is, whether or not something handles it now. */
export function appShortcut(e: KeyLike): Shortcut | undefined {
  return SHORTCUTS.find((x) => x.scope === "app" && matchesShortcut(e, x));
}

interface Subscription {
  /** No event when the palette, the sheet or the menu bar runs it. */
  run: (e?: KeyboardEvent) => void;
  enabled: boolean;
}

/** Subscribers per id, in mount order. */
const subscribers = new Map<ShortcutId, Set<{ current: Subscription }>>();

/** The newest enabled subscriber of an id: of two that bind it, the later one wins. */
function handlerFor(id: ShortcutId): Subscription | null {
  const subs = subscribers.get(id);
  if (!subs) return null;
  let found: Subscription | null = null;
  for (const sub of subs) if (sub.current.enabled) found = sub.current;
  return found;
}

/**
 * A modal dialog is open (that `target`, if given, is not inside): what holds
 * the shell's keys. A closing dialog's exit copy is hidden (and inert) on its
 * outer wrapper, not on the box itself, so it does not count. A shell drawer is
 * modal too, but marks itself `data-app-shortcuts`: the shell's keys still work
 * over it.
 */
export function modalOpen(target?: EventTarget | null): boolean {
  const inside = target instanceof Node ? target : null;
  return [...document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-app-shortcuts])')].some(
    (m) => !m.closest('[aria-hidden="true"], [inert]') && !(inside && m.contains(inside)),
  );
}

/** When each command last ran from its key, so the menu bar can tell its accelerator's echo. */
const keyRuns = new Map<ShortcutId, number>();

/** When `id` last ran from its key (`performance.now()`); undefined if never. */
export function ranFromKeyAt(id: ShortcutId): number | undefined {
  return keyRuns.get(id);
}

function dispatch(e: KeyboardEvent): void {
  if (e.defaultPrevented) return;
  for (const s of SHORTCUTS) {
    if (s.scope !== "app" || !matchesShortcut(e, s)) continue;
    const handler = handlerFor(s.id);
    if (!handler) return;
    const target = e.target instanceof Element ? e.target : null;
    // An open dialog holds focus, so the key comes from inside it: the shell behind waits either
    // way. A key held back is still marked handled, so the menu bar never runs it in its place.
    const held = (!BEHIND_MODALS.has(s.id) && modalOpen()) || (target?.closest(".xterm") && terminalKeeps(s));
    e.preventDefault();
    if (held) return;
    keyRuns.set(s.id, performance.now());
    handler.run(e);
    return;
  }
}

/** Whether the commands of what is below it are on; false for a surface that is mounted but out of view. */
export const ShortcutsOn = createContext(true);

/**
 * Run `run` when the app shortcut `id` is pressed, wherever focus is (the
 * dispatcher's rules: not while a modal dialog other than a shell drawer is open, not over what a
 * terminal keeps), or when `runCommand(id)` asks. While `enabled` is false the key is left alone
 * and the command is off. The latest `run` is used without resubscribing; if two handlers bind
 * one id, the newest enabled one runs. A composer entry is never dispatched from the keyboard
 * (the composer reads its own keys): binding one only lets the palette and the menu run it.
 */
export function useShortcut(
  id: ShortcutId,
  run: (e?: KeyboardEvent) => void,
  enabled = true,
): void {
  // A surface kept mounted but out of view (the worktree, behind the chats) turns its commands off.
  const on = useContext(ShortcutsOn);
  enabled = enabled && on;
  const ref = useRef<Subscription>({ run, enabled });
  ref.current = { run, enabled };
  useEffect(changed, [id, enabled]);
  useEffect(() => {
    let subs = subscribers.get(id);
    if (!subs) subscribers.set(id, (subs = new Set()));
    const first = subscribers.size === 1 && subs.size === 0;
    subs.add(ref);
    if (first) window.addEventListener("keydown", dispatch);
    return () => {
      subs.delete(ref);
      changed();
      if (subs.size === 0) subscribers.delete(id);
      if (subscribers.size === 0)
        window.removeEventListener("keydown", dispatch);
    };
  }, [id]);
}

/** Who wants to know when a command turns on or off (the menu bar). */
const listeners = new Set<() => void>();
let pending = false;

/** A command's handler came, went, or turned on or off: tell the listeners once, after this render. */
function changed(): void {
  if (pending || listeners.size === 0) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    for (const l of listeners) l();
  });
}

/** Calls `listener` whenever a command turns on or off; returns the unsubscribe. */
export function onCommandsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Something on screen runs `id` now. */
export function commandEnabled(id: ShortcutId): boolean {
  return handlerFor(id) !== null;
}

/**
 * Run the command `id` as its key would, from the palette, the sheet or the
 * menu bar: the one dispatch path they share. It runs whatever dialog is open
 * (the palette is one as it closes); the menu bar checks the modal rule itself.
 * False when nothing on screen runs it.
 */
export function runCommand(id: ShortcutId): boolean {
  const handler = handlerFor(id);
  if (!handler) return false;
  handler.run();
  return true;
}

/** The app menu's own commands, between About and Services. */
export const APP_MENU: readonly ShortcutId[] = ["settings"];

/** The menus of the macOS menu bar, in order, after the app menu and Edit. "-" is a separator. */
export const MENU_BAR: readonly { title: string; items: readonly (ShortcutId | "-")[] }[] = [
  { title: "File", items: ["new-session", "new-chat-anywhere", "new-chat", "-", "close-tab", "reopen-tab"] },
  {
    title: "View",
    items: [
      "palette",
      "-",
      "show-workspaces",
      "show-chats",
      "toggle-sidebar",
      "toggle-panel",
      "toggle-editor",
      "show-files",
      "show-review",
      "show-git",
      "show-browser",
      "toggle-terminal",
      "-",
      "zoom-in",
      "zoom-out",
      "zoom-reset",
    ],
  },
  {
    title: "Go",
    items: ["jump", "-", "next-tab", "prev-tab", "next-worktree", "prev-worktree", "-", "open-file"],
  },
  { title: "Agent", items: ["model-picker", "stop-agent", "task-list", "-", "agents"] },
  // The Window menu is the system's own (minimize, zoom); the shell fills it.
  { title: "Window", items: [] },
  { title: "Help", items: ["shortcut-sheet"] },
];

/** A menu item as the shell builds it: the command, its label, and its accelerator in Tauri's words (none for a bare key). */
export interface MenuItemSpec {
  id: ShortcutId;
  label: string;
  accelerator: string | null;
}

export interface MenuBarSpec {
  app: MenuItemSpec[];
  menus: { title: string; items: (MenuItemSpec | null)[] }[];
}

/** What the shell's menu bar is built from: `APP_MENU` and `MENU_BAR`, with each command's label and combo. */
export function menuSpec(): MenuBarSpec {
  const item = (id: ShortcutId): MenuItemSpec => ({ id, label: shortcut(id).label, accelerator: accelerator(shortcut(id).combo) });
  return {
    app: APP_MENU.map(item),
    menus: MENU_BAR.map((m) => ({ title: m.title, items: m.items.map((id) => (id === "-" ? null : item(id))) })),
  };
}

/** Every command the menu bar carries. */
export function menuCommands(): ShortcutId[] {
  return [...APP_MENU, ...MENU_BAR.flatMap((m) => m.items.filter((i): i is ShortcutId => i !== "-"))];
}

/**
 * A combo in Tauri's accelerator words: `Mod+Shift+E` is `CmdOrCtrl+Shift+E`. A key with no
 * Mod, Ctrl or Alt (Esc, ⇧Tab) gets none: AppKit gives a menu's key equivalents their key before
 * the page, so a bare Esc there would be taken from every field, dialog and terminal.
 */
export function accelerator(combo: string): string | null {
  const mods = parse(combo).mods;
  if (!mods.has("Mod") && !mods.has("Ctrl") && !mods.has("Alt") && !mods.has("Meta")) return null;
  return combo.replace(/^Mod\+/, "CmdOrCtrl+");
}
