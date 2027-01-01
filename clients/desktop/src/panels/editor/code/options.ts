// How every code editor in the Editor is set up: the typed file, and both sides of its changes.

import type { editor } from "monaco-editor/editor/editor.api.js";
import { codeLigatures } from "@/lib/prefs";
import type { Monaco } from "./monaco";
import { giveKeysBack } from "./app-keys";
import { startColors } from "./coloring";
import { offerSnippets } from "./snippets";

export { CODE, HAS_COLORS } from "./coloring";
/** What the code itself is typed into, or read with: Monaco's boxes are inside its element too. */
export const CODE_INPUT = ".inputarea, .native-edit-context";

let ready = false;
/** What is Monaco's as a whole, once: the app's colors and keys, what it suggests, and its font once that has loaded. */
export function setUp(monaco: Monaco): void {
  if (ready) return;
  ready = true;
  startColors(monaco);
  giveKeysBack(monaco);
  offerSnippets(monaco);
  let drawn = "";
  const useFont = () => {
    const font = { fontFamily: fontFamily(), fontLigatures: codeLigatures() };
    if (JSON.stringify(font) === drawn) return;
    drawn = JSON.stringify(font);
    for (const e of monaco.editor.getEditors()) e.updateOptions(font);
    // Measured before the font is there, the caret would stand beside the letters.
    void document.fonts?.load(`${FONT_PX}px ${font.fontFamily}`).then(() => monaco.editor.remeasureFonts(), () => {});
  };
  useFont();
  // The settings for both are put on the page.
  new MutationObserver(useFont).observe(document.documentElement, { attributes: true });
}

const page = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const FONT_PX = 13;
const LINE_PX = 21;
const px = (name: string, or: number) => Number.parseFloat(page(name)) || or;
const fontFamily = () => page("--font-mono") || "monospace";

export function codeOptions({ label, typed, wrap }: { label: string; typed: boolean; wrap: boolean }): editor.IEditorOptions & editor.IGlobalEditorOptions {
  return {
    ariaLabel: label,
    // A screen reader has the lines at the caret either way. "on" would also measure every line on the page to wrap it, which
    // stops the window for seconds in a long file.
    accessibilitySupport: "auto",
    readOnly: !typed,
    domReadOnly: !typed,
    wordWrap: wrap ? "on" : "off",
    fontFamily: fontFamily(),
    fontSize: px("--text-code", FONT_PX),
    lineHeight: px("--text-code--line-height", LINE_PX),
    fontLigatures: codeLigatures(),
    automaticLayout: true,
    // Without it WebKit holds on to far more memory for the lines it has drawn.
    disableLayerHinting: true,
    scrollBeyondLastLine: false,
    glyphMargin: false,
    lineNumbersMinChars: 3,
    renderLineHighlight: "all",
    renderLineHighlightOnlyWhenFocus: true,
    folding: true,
    stickyScroll: { enabled: true },
    bracketPairColorization: { enabled: true },
    guides: { indentation: true, highlightActiveIndentation: true },
    wordBasedSuggestions: "matchingDocuments",
    // The app's own find, and what it drops where, are not Monaco's.
    dropIntoEditor: { enabled: false },
    links: false,
    // A file keeps the characters it has.
    unusualLineTerminators: "off",
    fixedOverflowWidgets: true,
    scrollbar: { useShadows: false },
    cursorWidth: 2,
    tabFocusMode: !typed,
  };
}

/** The file drawn small beside the code. Its letters are blocks: drawn as letters it takes hundreds of megabytes to scroll. */
export const minimap = (on: boolean): editor.IEditorOptions => ({ minimap: { enabled: on, renderCharacters: false, showSlider: "always" } });
