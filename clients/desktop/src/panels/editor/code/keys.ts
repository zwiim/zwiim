// The code surface's keys: CodeMirror's own, less every one the app owns, so ⌘[ goes back and ⌥⌘↓ goes to the next
// worktree with the caret in the code too.

import { defaultKeymap, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { selectNextOccurrence } from "@codemirror/search";
import type { Extension } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers, type KeyBinding } from "@codemirror/view";
import { appShortcut } from "@/lib/shortcuts";

/** Tab types one step of indent at the caret, or moves the selected lines in by one. */
const TAB: KeyBinding = {
  key: "Tab",
  run: (view) => {
    if (view.state.selection.ranges.some((r) => !r.empty)) return indentMore(view);
    view.dispatch(view.state.replaceSelection(view.state.facet(indentUnit)), { scrollIntoView: true, userEvent: "input" });
    return true;
  },
  shift: indentLess,
};
const NEXT_SAME: KeyBinding = { key: "Mod-d", run: selectNextOccurrence, preventDefault: true };

/** CodeMirror runs its "editor" keys before anyone can say no, so these are in a scope of their own. */
const SCOPE = "code";
const scoped = (keys: readonly KeyBinding[]) => keymap.of(keys.map((k) => ({ ...k, scope: SCOPE })));

/** The app's own matcher decides, not a list of names: with ⌘⇧ held a Mac says "a", which reads as ⌘A. */
const run = EditorView.domEventHandlers({
  keydown: (e, view) => !appShortcut(e) && runScopeHandlers(view, e, SCOPE),
});

/** `typed`: the file can be typed into. Read, Tab goes on to the next control. `first` are tried before the rest. */
export function codeKeys(typed: boolean, first: readonly KeyBinding[] = []): Extension {
  return [run, scoped([...first, ...(typed ? [TAB] : []), NEXT_SAME, ...historyKeymap, ...defaultKeymap])];
}
