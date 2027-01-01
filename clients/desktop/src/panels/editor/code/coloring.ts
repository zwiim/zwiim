// Code's colors in Monaco: the highlighter the rest of the app uses reads each line, in the person's code theme, and the
// editor around the code takes the app's own colors. Monaco and the highlighter keep a line's tokens in the same form.

import { INITIAL, type StateStack } from "shiki/textmate";
import type { languages } from "monaco-editor/editor/editor.api.js";
import { editorLooks, languageFor, lineGrammar, loadedTheme, loadTheme, ownEditorTheme, prepare, type LineGrammar } from "@/lib/highlight";
import { onPrefsChange } from "@/lib/prefs";
import { isDark } from "@/lib/theme";
import type { Monaco } from "./monaco";
import { colorsFrom, type ThemeColors } from "./theme-colors";

/** What the code's own element carries (`data-code`): its keys are the code's, and its colors the Editor's theme's. */
export const CODE = "data-code";
/** Monaco's name for what has its theme's colors. The code's own element has it, as Monaco draws its menu there, beside the editor. */
export const HAS_COLORS = "monaco-component";
const THEME = "zwiim";
const PLAIN = "plaintext";
/** A longer line stays plain, as it does elsewhere: a grammar can take seconds over one. */
const LONGEST = 1000;
/** How long a grammar may take over one line. */
const LINE_MS = 500;
/** The part of a token's number that names its language, and its color when it has the theme's plain one. */
const LANGUAGE_BITS = 0xff;
const PLAIN_COLOR = 1 << 15;
/** Where a theme has its background among its colors: the app's own stands behind every code theme. */
const BACKGROUND = 2;

const root = document.documentElement;

/** The editor's own colors, from the app's. */
const PARTS: Record<string, string> = {
  "editor.background": "--background",
  "editor.foreground": "--foreground",
  "editorCursor.foreground": "--foreground",
  "editorLineNumber.foreground": "--muted-foreground",
  "editorLineNumber.activeForeground": "--foreground",
  "editor.selectionBackground": "--selection",
  "editor.inactiveSelectionBackground": "--selection",
  "editor.selectionHighlightBackground": "--accent",
  "editor.wordHighlightBackground": "--accent",
  "editor.wordHighlightStrongBackground": "--accent",
  "editor.lineHighlightBackground": "--muted",
  "editorBracketMatch.background": "--accent",
  "editorBracketMatch.border": "--border",
  "editorBracketHighlight.foreground1": "--syntax-token-keyword",
  "editorBracketHighlight.foreground2": "--syntax-token-constant",
  "editorBracketHighlight.foreground3": "--syntax-token-string",
  "editorIndentGuide.background1": "--border",
  "editorIndentGuide.activeBackground1": "--faint",
  "editorStickyScroll.background": "--background",
  "editorStickyScroll.border": "--border",
  "editorStickyScrollHover.background": "--card",
  "editorWidget.background": "--popover",
  "editorWidget.foreground": "--popover-foreground",
  "editorWidget.border": "--border",
  "editorSuggestWidget.selectedBackground": "--accent",
  "editorSuggestWidget.selectedForeground": "--foreground",
  "editorSuggestWidget.highlightForeground": "--brand",
  "editorSuggestWidget.focusHighlightForeground": "--brand",
  "editorHoverWidget.background": "--popover",
  "list.hoverBackground": "--muted",
  "menu.background": "--popover",
  "menu.foreground": "--popover-foreground",
  "menu.selectionBackground": "--accent",
  "menu.selectionForeground": "--foreground",
  "menu.separatorBackground": "--border",
  "diffEditor.insertedLineBackground": "--add-bg",
  "diffEditor.removedLineBackground": "--del-bg",
  "diffEditor.insertedTextBackground": "color-mix(in srgb, var(--done) 25%, transparent)",
  "diffEditor.removedTextBackground": "color-mix(in srgb, var(--destructive) 25%, transparent)",
  "diffEditorGutter.insertedLineBackground": "--add-bg",
  "diffEditorGutter.removedLineBackground": "--del-bg",
  "diffEditorOverview.insertedForeground": "--done",
  "diffEditorOverview.removedForeground": "--destructive",
  "diffEditor.unchangedRegionBackground": "--card",
  "diffEditor.unchangedRegionForeground": "--muted-foreground",
  "diffEditor.border": "--border",
  "minimap.background": "--background",
  "minimapGutter.addedBackground": "--done",
  "minimapGutter.deletedBackground": "--destructive",
  "scrollbarSlider.background": "--input",
  "scrollbarSlider.hoverBackground": "--input",
  "scrollbarSlider.activeBackground": "--input",
  "textLink.foreground": "--brand",
  "textLink.activeForeground": "--brand",
};
/** Drawn by nothing in the app, so not here either. */
const NOT_DRAWN = ["editor.lineHighlightBorder", "editorOverviewRuler.border", "focusBorder", "contrastBorder", "scrollbar.shadow", "diffEditor.unchangedRegionShadow", "diffEditor.diagonalFill", "widget.shadow"];
const CLEAR = "#00000000";

const two = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
/** Any color the page can write, as Monaco reads them. `var()`s are followed. */
function hexOf(color: string, probe: HTMLElement): string {
  if (/^#([\da-f]{6}|[\da-f]{8})$/i.test(color)) return color;
  probe.style.color = "";
  probe.style.color = color;
  const said = getComputedStyle(probe).color;
  if (said.startsWith("#")) return said;
  const [r = 0, g = 0, b = 0, a = 1] = [...said.replace(/^color\(\S+/, "").matchAll(/-?[\d.]+(?:e-?\d+)?/g)].map(Number);
  const scale = said.startsWith("color(") ? 255 : 1;
  return `#${two(r * scale)}${two(g * scale)}${two(b * scale)}${a < 1 ? two(a * 255) : ""}`;
}
/** What `var(--name)` stands for; other colors as they are. */
function followed(color: string, page: CSSStyleDeclaration): string {
  const name = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
  return name ? page.getPropertyValue(name).trim() || page.getPropertyValue("--syntax-foreground").trim() || "#808080" : color;
}

/** Where the grammar stands between two lines. */
class State implements languages.IState {
  constructor(readonly stack: StateStack) {}
  clone() {
    return this;
  }
  equals(other: languages.IState) {
    return other instanceof State && (other === this || this.stack.equals(other.stack));
  }
}

/** Each language in use, by its id here: the highlighter's name for it, and the look and grammar it is read with now. */
const inUse = new Map<string, { lang: string; look: string; grammar: unknown }>();

function provide(monaco: Monaco, id: string, reads: LineGrammar): void {
  const language = monaco.languages.getEncodedLanguageId(id);
  const plain = () => new Uint32Array([0, PLAIN_COLOR | language]);
  monaco.languages.setTokensProvider(id, {
    getInitialState: () => new State(INITIAL),
    tokenizeEncoded(line, state) {
      if (line.length > LONGEST) return { tokens: plain(), endState: state };
      try {
        const { tokens, ruleStack } = reads.grammar().tokenizeLine2(line, (state as State).stack, LINE_MS);
        for (let i = 1; i < tokens.length; i += 2) tokens[i] = ((tokens[i]! & ~LANGUAGE_BITS) | language) >>> 0;
        return { tokens, endState: new State(ruleStack) };
      } catch {
        // A grammar that fails on a line leaves it plain.
        return { tokens: plain(), endState: state };
      }
    },
  });
}

/** The app's variables as the Editor's own theme has them, for all that is drawn in the code. */
let sheet: HTMLStyleElement | null = null;
function setVars(own: ThemeColors | null): void {
  sheet ??= document.head.appendChild(document.createElement("style"));
  const vars = Object.entries(own?.vars ?? {}).map(([name, c]) => `${name}: ${c};`);
  const rule = vars.length ? `[${CODE}] { ${vars.join(" ")} background-color: var(--background); }` : "";
  if (sheet.textContent !== rule) sheet.textContent = rule;
}

let drawnOnce = false;
/** Give Monaco the colors as they are now, and have each language read in the look they are of. */
function restyle(monaco: Monaco): void {
  const looks = editorLooks();
  const id = ownEditorTheme(isDark());
  const theme = id && loadedTheme(id);
  // Until it has loaded, what is drawn stays: half of one theme and half of another is neither.
  if (id && !theme && drawnOnce) return;
  drawnOnce = true;
  const page = getComputedStyle(root);
  const probe = root.appendChild(document.createElement("span"));
  probe.hidden = true;
  const appColor = (c: string) => hexOf(followed(c, page), probe);
  const own = theme ? colorsFrom(theme, isDark(), { done: appColor("var(--done)"), destructive: appColor("var(--destructive)"), brand: appColor("var(--brand)") }) : null;
  setVars(own);
  const color = (c: string) => appColor(c.replace(/var\((--[\w-]+)\)/g, (all, name: string) => own?.vars[name] ?? all));
  const parts = Object.entries(PARTS).map(([part, c]) => [part, color(c.startsWith("--") ? `var(${c})` : c)]);
  monaco.editor.defineTheme(THEME, {
    base: isDark() ? "vs-dark" : "vs",
    inherit: true,
    rules: [],
    colors: { ...Object.fromEntries([...parts, ...NOT_DRAWN.map((part) => [part, CLEAR])]), ...own?.parts },
  });
  monaco.editor.setTheme(THEME);
  let colors: readonly string[] | null = null;
  for (const [id, language] of inUse) {
    const reads = lineGrammar(language.lang, looks, isDark());
    if (!reads) continue;
    colors = reads.colors;
    // A palette changes the colors, not the tokens; another look numbers them its own way, and a language loaded since may
    // have made this one's grammar anew.
    const grammar = reads.grammar();
    if (language.look !== reads.look || language.grammar !== grammar) provide(monaco, id, reads);
    Object.assign(language, { look: reads.look, grammar });
  }
  if (colors) monaco.languages.setColorMap(colors.map((c, i) => (i === BACKGROUND ? color("var(--background)") : c ? color(c) : "")));
  probe.remove();
}

async function load(monaco: Monaco, lang: string): Promise<void> {
  await prepare(lang, editorLooks());
  restyle(monaco);
}

let started = false;
/** From now on Monaco has the app's colors, and follows its theme, palette and code theme. */
export function startColors(monaco: Monaco): void {
  if (started) return;
  started = true;
  restyle(monaco);
  new MutationObserver(() => restyle(monaco)).observe(root, { attributes: true });
  let drawn = "";
  const follow = () => {
    const looks = editorLooks();
    if (`${looks.light} ${looks.dark}` === drawn) return;
    drawn = `${looks.light} ${looks.dark}`;
    // A file may have no language, so its own theme is asked for by itself.
    const own = [ownEditorTheme(false), ownEditorTheme(true)].filter((t) => t !== null);
    const langs = [...inUse.values()].map(({ lang }) => prepare(lang, looks));
    void Promise.allSettled([...own.map(loadTheme), ...langs]).then(() => {
      // One that could not be loaded is done without, which is another look.
      follow();
      restyle(monaco);
    });
  };
  follow();
  onPrefsChange(follow);
}

/** What a language Monaco has nothing on gets: enough to close and match brackets. */
const PAIRS: [string, string][] = [["{", "}"], ["[", "]"], ["(", ")"]];
const CLOSED = [...PAIRS, ['"', '"'], ["'", "'"]].map(([open, close]) => ({ open: open!, close: close! }));
/** Languages Monaco has nothing on whose comments start with "#". */
const HASH = new Set(["toml", "just", "makefile", "make", "cmake", "nix", "fish", "nginx", "dotenv", "env"]);

/** Monaco's name for the language of a file at `path`, which the highlighter colors once its grammar has loaded. */
export function languageOf(monaco: Monaco, path: string): string {
  const lang = languageFor(path);
  if (!lang) return PLAIN;
  // Its own id: Monaco has one language where the highlighter has several (ts and tsx), and none for some.
  const id = `${THEME}-${lang}`;
  if (inUse.has(id)) return id;
  inUse.set(id, { lang, look: "", grammar: null });
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  // `loader` brings what Monaco knows of it: comments, brackets, when to indent.
  const known = monaco.languages.getLanguages().find(
    (l) => l.id === lang || l.aliases?.some((a) => a.toLowerCase() === lang) || l.extensions?.some((e) => name.endsWith(e)) || l.filenames?.some((f) => f.toLowerCase() === name),
  ) as (languages.ILanguageExtensionPoint & { loader?(): Promise<{ conf: languages.LanguageConfiguration }> }) | undefined;
  monaco.languages.register({ id });
  if (known?.loader) known.loader().then(({ conf }) => monaco.languages.setLanguageConfiguration(id, conf), () => {});
  else
    monaco.languages.setLanguageConfiguration(id, {
      brackets: PAIRS,
      autoClosingPairs: CLOSED,
      surroundingPairs: CLOSED,
      ...(HASH.has(lang) && { comments: { lineComment: "#" } }),
    });
  load(monaco, lang).catch(() => {});
  return id;
}
