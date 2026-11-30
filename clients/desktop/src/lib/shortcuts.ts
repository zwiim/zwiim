// Every keyboard shortcut the app owns, in one table, and the one place that
// listens for them. Shell commands subscribe with `useShortcut`; the composer
// reads its own entries (`scope: "composer"`) from its key handler with
// `matches`. Labels and groups are what a command palette or a shortcut sheet
// will list. Combos are written `Mod+Shift+E` and shown through `formatShortcut`.

import { useEffect, useRef } from "react";
import { formatShortcut, platform } from "./platform";

export type ShortcutScope = "app" | "composer" | "review" | "terminal";
export type ShortcutGroup = "General" | "Go" | "View" | "Chat";

type TabNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type ShortcutId =
  | "settings"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset"
  | "new-session"
  | "new-chat"
  | "close-tab"
  | "reopen-tab"
  | `tab-${TabNumber}`
  | "next-tab"
  | "prev-tab"
  | "next-worktree"
  | "prev-worktree"
  | "toggle-sidebar"
  | "toggle-panel"
  | "show-files"
  | "show-review"
  | "show-git"
  | "show-browser"
  | "toggle-terminal"
  | "model-picker"
  | "cycle-mode"
  | "cycle-effort"
  | "stop-agent"
  | "attach"
  | "dictate"
  | "task-list"
  | "review-next"
  | "review-prev"
  | "review-viewed"
  | "terminal-find"
  | "terminal-clear";

export interface Shortcut {
  id: ShortcutId;
  /** `Mod+Shift+E`, `Ctrl+Tab`, `Mod+1`: Mod is ⌘ on a Mac. */
  combo: string;
  label: string;
  group: ShortcutGroup;
  scope: ShortcutScope;
  /** What focus changes, for a shortcut sheet: "In a text field: dictates". */
  note?: string;
  /** Other combos that also run it: keys the app took before the table existed. Not shown. */
  aliases?: readonly string[];
}

const TABS = ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n): Shortcut => ({
  id: `tab-${n}`,
  combo: `Mod+${n}`,
  label: `Go to tab ${n}`,
  group: "Go",
  scope: "app",
}));

export const SHORTCUTS: readonly Shortcut[] = [
  // The old handler took ⌘, or Ctrl+, on any platform, and ⇧ with zoom's keys.
  {
    id: "settings",
    combo: "Mod+,",
    label: "Open settings",
    group: "General",
    scope: "app",
    aliases: ["Meta+,", "Ctrl+,"],
  },
  {
    id: "zoom-in",
    combo: "Mod+=",
    label: "Zoom in",
    group: "General",
    scope: "app",
    aliases: ["Mod+Shift+=", "Mod++", "Mod+Shift++"],
  },
  {
    id: "zoom-out",
    combo: "Mod+-",
    label: "Zoom out",
    group: "General",
    scope: "app",
    aliases: ["Mod+Shift+-"],
  },
  {
    id: "zoom-reset",
    combo: "Mod+0",
    label: "Reset zoom",
    group: "General",
    scope: "app",
  },
  {
    id: "new-session",
    combo: "Mod+N",
    label: "New session",
    group: "Go",
    scope: "app",
  },
  {
    id: "new-chat",
    combo: "Mod+T",
    label: "New chat",
    group: "Go",
    scope: "app",
  },
  {
    id: "close-tab",
    combo: "Mod+W",
    label: "Close tab",
    group: "Go",
    scope: "app",
  },
  {
    id: "reopen-tab",
    combo: "Mod+Shift+T",
    label: "Reopen closed tab",
    group: "Go",
    scope: "app",
  },
  ...TABS,
  {
    id: "next-tab",
    combo: "Ctrl+Tab",
    label: "Next tab",
    group: "Go",
    scope: "app",
  },
  {
    id: "prev-tab",
    combo: "Ctrl+Shift+Tab",
    label: "Previous tab",
    group: "Go",
    scope: "app",
  },
  {
    id: "next-worktree",
    combo: "Mod+Alt+ArrowDown",
    label: "Next worktree",
    group: "Go",
    scope: "app",
  },
  {
    id: "prev-worktree",
    combo: "Mod+Alt+ArrowUp",
    label: "Previous worktree",
    group: "Go",
    scope: "app",
  },
  {
    id: "toggle-sidebar",
    combo: "Mod+B",
    label: "Toggle sidebar",
    group: "View",
    scope: "app",
  },
  {
    id: "toggle-panel",
    combo: "Mod+Alt+B",
    label: "Toggle right panel",
    group: "View",
    scope: "app",
  },
  {
    id: "show-files",
    combo: "Mod+Shift+E",
    label: "Show files",
    group: "View",
    scope: "app",
  },
  {
    id: "show-review",
    combo: "Mod+Shift+R",
    label: "Show review",
    group: "View",
    scope: "app",
  },
  {
    id: "show-git",
    combo: "Mod+Shift+G",
    label: "Show Git",
    group: "View",
    scope: "app",
  },
  {
    id: "show-browser",
    combo: "Mod+Shift+B",
    label: "Show browser",
    group: "View",
    scope: "app",
  },
  {
    id: "toggle-terminal",
    combo: "Ctrl+`",
    label: "Toggle terminal",
    group: "View",
    scope: "app",
  },
  {
    id: "model-picker",
    combo: "Mod+.",
    label: "Choose model",
    group: "Chat",
    scope: "composer",
  },
  {
    id: "cycle-mode",
    combo: "Shift+Tab",
    label: "Cycle mode",
    group: "Chat",
    scope: "composer",
  },
  {
    id: "cycle-effort",
    combo: "Mod+Shift+.",
    label: "Cycle effort",
    group: "Chat",
    scope: "composer",
  },
  {
    id: "stop-agent",
    combo: "Escape",
    label: "Stop the agent",
    group: "Chat",
    scope: "composer",
  },
  {
    id: "attach",
    combo: "Mod+U",
    label: "Attach a file",
    group: "Chat",
    scope: "composer",
  },
  {
    id: "dictate",
    combo: "Mod+E",
    label: "Dictate",
    group: "Chat",
    scope: "composer",
    note: "In the file viewer: edits",
  },
  {
    id: "task-list",
    combo: "Mod+Shift+L",
    label: "Show tasks",
    group: "Chat",
    scope: "app",
  },
  // The Diff review reads these from its own key handler, while it has focus.
  {
    id: "review-next",
    combo: "J",
    label: "Next file in the review",
    group: "View",
    scope: "review",
  },
  {
    id: "review-prev",
    combo: "K",
    label: "Previous file in the review",
    group: "View",
    scope: "review",
  },
  {
    id: "review-viewed",
    combo: "V",
    label: "Mark the file viewed and go on",
    group: "View",
    scope: "review",
  },
  // A focused terminal reads these from its own key handler (it keeps ⌘K, `terminalKeeps`).
  {
    id: "terminal-find",
    combo: "Mod+F",
    label: "Find in the terminal",
    group: "View",
    scope: "terminal",
  },
  {
    id: "terminal-clear",
    combo: "Mod+K",
    label: "Clear the terminal",
    group: "View",
    scope: "terminal",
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

/** Opening settings and zooming work behind a dialog: settings is one, and zoom is the window's own. */
const BEHIND_MODALS: ReadonlySet<ShortcutId> = new Set([
  "settings",
  "zoom-in",
  "zoom-out",
  "zoom-reset",
]);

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
  const s = SHORTCUTS.find((x) => x.scope === "app" && matchesShortcut(e, x));
  return !!s && !!handlerFor(s.id);
}

interface Subscription {
  run: (e: KeyboardEvent) => void;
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

function dispatch(e: KeyboardEvent): void {
  if (e.defaultPrevented) return;
  for (const s of SHORTCUTS) {
    if (s.scope !== "app" || !matchesShortcut(e, s)) continue;
    const handler = handlerFor(s.id);
    if (!handler) return;
    const target = e.target instanceof Element ? e.target : null;
    // An open dialog holds focus, so the key comes from inside it: the shell behind waits either way.
    if (!BEHIND_MODALS.has(s.id) && modalOpen()) return;
    if (target?.closest(".xterm") && terminalKeeps(s)) return;
    e.preventDefault();
    handler.run(e);
    return;
  }
}

/**
 * Run `run` when the app shortcut `id` is pressed, wherever focus is (the
 * dispatcher's rules: not while a modal dialog other than a shell drawer is open, not over what a
 * terminal keeps). While `enabled` is false the key is left alone. The latest
 * `run` is used without resubscribing; if two handlers bind one id, the newest
 * enabled one runs.
 */
export function useShortcut(
  id: ShortcutId,
  run: (e: KeyboardEvent) => void,
  enabled = true,
): void {
  const ref = useRef<Subscription>({ run, enabled });
  ref.current = { run, enabled };
  useEffect(() => {
    let subs = subscribers.get(id);
    if (!subs) subscribers.set(id, (subs = new Set()));
    const first = subscribers.size === 1 && subs.size === 0;
    subs.add(ref);
    if (first) window.addEventListener("keydown", dispatch);
    return () => {
      subs.delete(ref);
      if (subs.size === 0) subscribers.delete(id);
      if (subscribers.size === 0)
        window.removeEventListener("keydown", dispatch);
    };
  }, [id]);
}
