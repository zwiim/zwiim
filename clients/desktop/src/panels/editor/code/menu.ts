// Zwiim's own commands in the code's right-click menu, which is Monaco's. Their keys are only shown there: the file's own
// key handler is what answers them.

import type { editor, IDisposable } from "monaco-editor/editor/editor.api.js";
import { shortcut, type ShortcutId } from "@/lib/shortcuts";
import type { Monaco } from "./monaco";

export interface MenuItem {
  id: ShortcutId;
  /** It is about the lines selected, and there only while some are. */
  ofLines?: boolean;
  run(): void;
}

/** After Cut, Copy and Paste: Monaco draws its groups by name. */
const GROUP = "z_zwiim";
/** What Monaco calls having lines selected. It knows by the time the menu opens: a right-click elsewhere lets go of them first. */
const HAS_LINES = "editorHasSelection";
/** Nothing sets this, so a key that waits for it never runs. */
const NEVER = "zwiimShownOnly";

/** `Mod+Shift+F` as Monaco has it: its modifiers are bits, and a letter's key has its name. */
function keyOf(monaco: Monaco, combo: string): number {
  const { KeyCode, KeyMod } = monaco;
  const mods: Record<string, number> = { Mod: KeyMod.CtrlCmd, Shift: KeyMod.Shift, Alt: KeyMod.Alt };
  return combo.split("+").reduce((key, part) => key | (mods[part] ?? KeyCode[`Key${part}` as keyof typeof KeyCode]), 0);
}

/** Has `items` in the menu of `e`, in their order, until it is disposed of. */
export function putInMenu(monaco: Monaco, e: editor.IStandaloneCodeEditor, items: readonly MenuItem[]): IDisposable {
  const put = items.map(({ id, ofLines, run }, i) => {
    const { label, combo } = shortcut(id);
    return e.addAction({
      id,
      label,
      keybindings: [keyOf(monaco, combo)],
      keybindingContext: NEVER,
      precondition: ofLines ? HAS_LINES : undefined,
      contextMenuGroupId: GROUP,
      contextMenuOrder: i + 1,
      run,
    });
  });
  return { dispose: () => put.forEach((p) => p.dispose()) };
}
