// The macOS menu bar, from the shortcut registry: built once, its items on
// while something on screen runs their command, and a click runs the command
// through `runCommand`, the palette's and the sheet's path.
//
// Keys stay the keyboard's. The web view sees a key before the menu does, and
// the menu only hears one the page left unhandled. The dispatcher marks every
// registry key it takes as handled, also one its rules hold back (a dialog open,
// a terminal that keeps it), so such a key never reaches the menu. As a last
// guard, a menu event for a command that ran from its key just now is dropped.

import { useEffect } from "react";
import type { MenuBar } from "@/lib/bridge";
import {
  commandEnabled,
  menuCommands,
  menuSpec,
  modalOpen,
  onCommandsChanged,
  ranFromKeyAt,
  runCommand,
  runsBehindModals,
  type ShortcutId,
} from "@/lib/shortcuts";

/** How long after a command ran from its key a menu event for it counts as that key's echo. */
export const KEY_ECHO_MS = 500;

/**
 * Whether a menu click on `id` runs it: not when the command just ran from its
 * key (the accelerator's echo); not while a dialog holds the shell (the key's rule).
 */
export function menuClickRuns(id: ShortcutId, now: number): boolean {
  const ran = ranFromKeyAt(id);
  if (ran !== undefined && now - ran < KEY_ECHO_MS) return false;
  return runsBehindModals(id) || !modalOpen();
}

/** Builds the menu bar once `menu` is there, keeps its items' state in step, and runs its clicks. */
export function useAppMenu(menu: MenuBar | undefined): void {
  useEffect(() => {
    if (!menu) return;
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
      if (known && menuClickRuns(known, performance.now())) runCommand(known);
    };
    menu.set(menuSpec(), click).then(
      () => {
        built = true;
        sync();
      },
      () => {},
    );
    return off;
  }, [menu]);
}
