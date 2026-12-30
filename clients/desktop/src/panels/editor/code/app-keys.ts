// The keys the app owns work with the caret in the code: Monaco has commands of its own on many of them, and takes them off.

import { platform } from "@/lib/platform";
import { SHORTCUTS } from "@/lib/shortcuts";
import type { Monaco } from "./monaco";

/** Not the app's everywhere: its find and replace, the switch of Changes and Edit, and what Monaco's own find and list of commands go by. */
const MORE = ["Mod+F", "Mod+Alt+F", "Mod+H", "Mod+E", "Mod+G", "Mod+Shift+G", "F3", "Shift+F3", "F1"];
/** Typed in, the code has these for itself, as people know them from other editors. */
const TYPED: Record<string, true> = { "Mod+/": true };

const NAMES: Record<string, string> = {
  "`": "Backquote",
  ".": "Period",
  ",": "Comma",
  "-": "Minus",
  "=": "Equal",
  "+": "Equal",
  "/": "Slash",
  "[": "BracketLeft",
  "]": "BracketRight",
  ArrowUp: "UpArrow",
  ArrowDown: "DownArrow",
};

/** `Mod+Shift+E` as Monaco numbers it; null for a key it has no name for. */
export function keybindingOf(monaco: Monaco, combo: string): number | null {
  const { KeyCode, KeyMod } = monaco;
  const plus = combo.endsWith("++");
  const parts = (plus ? combo.slice(0, -2) : combo).split("+");
  const key = plus ? "+" : parts.pop()!;
  const name = NAMES[key] ?? (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key);
  const code = (KeyCode as unknown as Record<string, number>)[name];
  if (code === undefined) return null;
  // Monaco's two names swap places off a Mac, where Mod is Control.
  const [meta, ctrl] = platform() === "macos" ? [KeyMod.CtrlCmd, KeyMod.WinCtrl] : [KeyMod.WinCtrl, KeyMod.CtrlCmd];
  const mods: Record<string, number> = { Mod: KeyMod.CtrlCmd, Meta: meta, Ctrl: ctrl, Alt: KeyMod.Alt, Shift: KeyMod.Shift };
  return parts.reduce((all, m) => all | (mods[m] ?? 0), code);
}

let given = false;
export function giveKeysBack(monaco: Monaco): void {
  if (given) return;
  given = true;
  const combos = [...SHORTCUTS.filter((s) => s.scope === "app").flatMap((s) => [s.combo, ...(s.aliases ?? [])]), ...MORE];
  monaco.editor.addKeybindingRules(
    [...new Set(combos)].flatMap((combo) => {
      const keybinding = keybindingOf(monaco, combo);
      return keybinding === null ? [] : [{ keybinding, command: null, ...(TYPED[combo] && { when: "editorReadonly" }) }];
    }),
  );
}
