// The macOS menu bar, from the shortcut registry: built once, its items on
// while something on screen runs their command, and a click runs the command
// through `runCommand`, the palette's and the sheet's path.
//
// Keys stay the keyboard's. The web view sees a key before the menu does, and
// the menu only hears one the page left alone. Such a key already went through
// the dispatcher's rules (a dialog open, a terminal or a page that keeps it), so
// a menu event that echoes a key just pressed is dropped: an accelerator never
// runs a command twice, nor one its key's rules held back.

import { useEffect } from "react";
import type { MenuBar } from "@/lib/bridge";
import {
  commandEnabled,
  matchesCommand,
  menuCommands,
  menuSpec,
  modalOpen,
  onCommandsChanged,
  runCommand,
  runsBehindModals,
  type ShortcutId,
} from "@/lib/shortcuts";

/** How long after a key a menu event counts as that key's echo. */
export const KEY_ECHO_MS = 500;

export interface PressedKey {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  at: number;
}

/**
 * Whether a menu click on `id` runs it: not when it echoes `last`, a key for that
 * command pressed just before; not while a dialog holds the shell (the key's rule).
 */
export function menuClickRuns(id: ShortcutId, last: PressedKey | null, now: number): boolean {
  if (last && now - last.at < KEY_ECHO_MS && matchesCommand(last, id)) return false;
  return runsBehindModals(id) || !modalOpen();
}

/** Builds the menu bar once `menu` is there, keeps its items' state in step, and runs its clicks. */
export function useAppMenu(menu: MenuBar | undefined): void {
  useEffect(() => {
    if (!menu) return;
    let last: PressedKey | null = null;
    // Seen first, whatever handles the key after (a terminal, a page, a field).
    const note = (e: KeyboardEvent) => {
      const { key, code, metaKey, ctrlKey, altKey, shiftKey } = e;
      last = { key, code, metaKey, ctrlKey, altKey, shiftKey, at: performance.now() };
    };
    window.addEventListener("keydown", note, true);
    const ids = menuCommands();
    let sent: string | null = null;
    let built = false;
    const sync = () => {
      if (!built) return;
      const enabled = Object.fromEntries(ids.map((id) => [id, commandEnabled(id)]));
      const key = JSON.stringify(enabled);
      if (key === sent) return;
      sent = key;
      void menu.enable(enabled).catch(() => {});
    };
    const off = onCommandsChanged(sync);
    const click = (id: string) => {
      const known = ids.find((x) => x === id);
      if (known && menuClickRuns(known, last, performance.now())) runCommand(known);
    };
    menu.set(menuSpec(), click).then(
      () => {
        built = true;
        sync();
      },
      () => {},
    );
    return () => {
      window.removeEventListener("keydown", note, true);
      off();
    };
  }, [menu]);
}
