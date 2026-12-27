// How the code surface looks, from the app's own variables, so every palette and both themes apply.

import { EditorView } from "@codemirror/view";

/** Over a line's own tint, never in place of it. */
const over = (color: string) => ({ backgroundImage: `linear-gradient(${color}, ${color})` });

export const codeLook = EditorView.theme({
  "&": { height: "100%", backgroundColor: "transparent", containerType: "inline-size" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "auto" },
  ".cm-content": { padding: "0", caretColor: "var(--foreground)" },
  ".cm-line": { padding: "0 0.75rem" },
  ".cm-gutters": { backgroundColor: "var(--background)", color: "var(--muted-foreground)", border: "none", borderRight: "1px solid var(--border)" },
  ".cm-gutterElement": { padding: "0 0.5rem", textAlign: "right", minWidth: "2rem" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-activeLine": over("var(--muted)"),
  ".cm-activeLine": { backgroundColor: "transparent" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { background: "var(--selection)" },
  "&.cm-focused .cm-matchingBracket, .cm-matchingBracket": { backgroundColor: "var(--accent)", outline: "1px solid var(--border)" },
  "&.cm-focused .cm-nonmatchingBracket, .cm-nonmatchingBracket": { backgroundColor: "transparent", color: "inherit" },
  // The bar over selected lines and the box under them bring their own look.
  ".cm-tooltip": { border: "none", backgroundColor: "transparent", zIndex: "10" },
  // Side by side, the merge view only keeps the sides level: near the end of a file it counts an unchanged line as changed.
  "&.cm-merge-b": { borderLeft: "1px solid var(--border)" },
  "&.cm-merge-a .cm-changedLine, &.cm-merge-b .cm-changedLine": { backgroundColor: "transparent" },
  // A line's tint, over what CodeMirror gives the caret's line and a changed one (its styles come after the app's).
  ".cm-line.bg-add": { backgroundColor: "var(--add-bg)" },
  ".cm-line.bg-del": { backgroundColor: "var(--del-bg)" },
  ".cm-line.bg-muted": { backgroundColor: "var(--muted)" },
  ".cm-line.bg-accent": { backgroundColor: "var(--accent)" },
});
