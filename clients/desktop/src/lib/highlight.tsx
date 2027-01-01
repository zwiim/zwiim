// Syntax colors for code: transcript code blocks, the file viewer and diffs.
// Grammars and themes load on first use, so a window that never shows code
// never pays for them; until a language is ready its code draws plain.
//
// Each token carries both the light and the dark color as CSS variables
// (`--tok-light`, `--tok-dark`), and styles.css picks one by the window's
// theme, so switching light and dark never re-colors anything.

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Grammar, GrammarState, HighlighterCore, ThemedToken, ThemeRegistration, ThemeRegistrationResolved } from "shiki/core";
import { bundledLanguages } from "shiki/langs";
import { Coloring } from "@/lib/coloring";
import { COPYLEFT_GRAMMARS } from "@/lib/copyleft-grammars";
import { editorThemeOf } from "@/lib/editor-themes";
import { forWebKit } from "@/lib/line-start";
import { AS_CODE_THEME, codeTheme, editorTheme, type CodeTheme } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";

export type { ThemedToken };

/** The themes code draws in, in a light and in a dark window. */
export interface Looks {
  light: string;
  dark: string;
}
/** A code theme as the picker offers it. */
export interface CodeThemeDef extends Looks {
  id: CodeTheme;
  label: string;
}

export const CODE_THEMES: readonly CodeThemeDef[] = [
  { id: "zwiim", label: "Zwiim", light: "zwiim", dark: "zwiim" },
  { id: "github", label: "GitHub", light: "github-light", dark: "github-dark" },
  { id: "one", label: "One", light: "one-light", dark: "one-dark-pro" },
  { id: "catppuccin", label: "Catppuccin", light: "catppuccin-latte", dark: "catppuccin-mocha" },
  { id: "vitesse", label: "Vitesse", light: "vitesse-light", dark: "vitesse-dark" },
  { id: "solarized", label: "Solarized", light: "solarized-light", dark: "solarized-dark" },
  { id: "rose-pine", label: "Rosé Pine", light: "rose-pine-dawn", dark: "rose-pine" },
];

/** Past these, code draws plain: highlighting it would stall the window. */
export const MAX_HIGHLIGHT_CHARS = 200_000;
export const MAX_HIGHLIGHT_LINES = 5_000;

const LANGUAGE_BY_NAME: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  cmakelists: "cmake",
  gemfile: "ruby",
  rakefile: "ruby",
  podfile: "ruby",
  justfile: "just",
};

/** Endings no grammar goes by. */
const LANGUAGE_BY_ENDING: Record<string, string> = { pcss: "postcss", htm: "html" };

/** The grammar for a language name or alias, as a fenced block names it; null for none. */
export function languageId(name: string | undefined): string | null {
  const lang = name?.trim().toLowerCase();
  if (!lang || lang === "text" || lang === "plaintext" || lang === "txt") return null;
  return Object.hasOwn(bundledLanguages, lang) && !COPYLEFT_GRAMMARS.includes(lang) ? lang : null;
}

/** The grammar for a file, by its name or extension; null for none. */
export function languageFor(path: string): string | null {
  const name = (path.split("/").pop() ?? path).toLowerCase();
  const stem = name.replace(/\.txt$/, "");
  if (LANGUAGE_BY_NAME[stem]) return LANGUAGE_BY_NAME[stem]!;
  if (name.startsWith("dockerfile")) return "dockerfile";
  const dot = name.lastIndexOf(".");
  return dot > 0 || (dot === 0 && name.length > 1) ? languageId(LANGUAGE_BY_ENDING[name.slice(dot + 1)] ?? name.slice(dot + 1)) : null;
}

/**
 * The Zwiim theme: every color is a CSS variable (`--syntax-*`) that
 * styles.css sets for light and dark from the app's own palette.
 */
async function zwiimTheme(): Promise<ThemeRegistration> {
  const { createCssVariablesTheme } = await import("shiki/core");
  return createCssVariablesTheme({ name: "zwiim", variablePrefix: "--syntax-" });
}

let highlighter: Promise<HighlighterCore> | null = null;

function core(): Promise<HighlighterCore> {
  highlighter ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine, defaultJavaScriptRegexConstructor }] = await Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
    ]);
    return createHighlighterCore({
      engine: createJavaScriptRegexEngine({
        forgiving: true,
        regexConstructor: (pattern) => defaultJavaScriptRegexConstructor(forWebKit(pattern), { target: "auto" }),
      }),
      themes: [zwiimTheme()],
      langs: [],
    });
  })();
  return highlighter;
}

/** What is loaded: kept apart from the highlighter so a render can ask without waiting. */
let ready: HighlighterCore | null = null;
const loading = new Map<string, Promise<void>>();
/** Goes up as a language loads: that may make others anew (Markdown, for a language in it), and where they stood means nothing after. */
let grammars = 0;

function load(key: string, run: (h: HighlighterCore) => Promise<void>): Promise<void> {
  let p = loading.get(key);
  if (!p) {
    p = core().then(async (h) => {
      await run(h);
      ready = h;
    });
    // A grammar that fails to load leaves its code plain; a later try may succeed.
    p.catch(() => loading.delete(key));
    loading.set(key, p);
  }
  return p;
}

function themesOf(theme: CodeTheme): CodeThemeDef {
  return CODE_THEMES.find((t) => t.id === theme) ?? CODE_THEMES[0]!;
}

/** The themes that could not be loaded: the Editor does without them. */
const broken = new Set<string>();

/** The theme chosen for the Editor alone; null where it follows the code theme. */
export function ownEditorTheme(dark: boolean): string | null {
  const id = editorTheme(dark);
  return id !== AS_CODE_THEME && !broken.has(id) && editorThemeOf(id)?.dark === dark ? id : null;
}

/** What the Editor's code draws in. */
export function editorLooks(): Looks {
  const code = themesOf(codeTheme());
  return { light: ownEditorTheme(false) ?? code.light, dark: ownEditorTheme(true) ?? code.dark };
}

/** A theme as it was loaded; null until then. */
export const loadedTheme = (id: string): ThemeRegistrationResolved | null => (ready?.getLoadedThemes().includes(id) ? ready.getTheme(id) : null);

/** Loads a theme, for its colors alone. */
export const loadTheme = (id: string) =>
  load(`theme:${id}`, (h) => h.loadTheme(editorThemeOf(id)!.load)).catch((e: unknown) => {
    broken.add(id);
    throw e;
  });

/** Loads a language and a theme pair; resolves once code in them can be colored. */
export async function prepare(lang: string, theme: CodeTheme | Looks): Promise<void> {
  const looks = typeof theme === "string" ? themesOf(theme) : theme;
  await Promise.all([
    load(`lang:${lang}`, async (h) => {
      await h.loadLanguage(bundledLanguages[lang as keyof typeof bundledLanguages]);
      grammars++;
    }),
    ...[looks.light, looks.dark].filter((t) => t !== "zwiim").map(loadTheme),
  ]);
}

function loaded(lang: string, def: Looks): boolean {
  if (!ready) return false;
  const themes = ready.getLoadedThemes();
  return ready.getLoadedLanguages().includes(lang) && themes.includes(def.light) && themes.includes(def.dark);
}

/** One look of a theme and a language's grammar in it, for an editor that colors line by line. */
export interface LineGrammar {
  /** The look's name: tokens of another look number their colors differently. */
  look: string;
  /** The grammar to read a line with. Asked for before each line: other code may have been colored in between. */
  grammar(): Grammar;
  /** The color of each number in a token: a hex, or a `var()` of the app's own theme. */
  colors: readonly string[];
}

/** Null until `prepare` has loaded both. */
export function lineGrammar(lang: string, looks: Looks, dark: boolean): LineGrammar | null {
  if (!loaded(lang, looks)) return null;
  const h = ready!;
  const look = dark ? looks.dark : looks.light;
  const { theme: resolved, colorMap } = h.setTheme(look);
  return {
    look,
    grammar: () => {
      h.setTheme(look);
      return h.getLanguage(lang);
    },
    // The app's theme has stand-ins where its variables go.
    colors: colorMap.map((c) => (c && resolved.colorReplacements?.[c.toLowerCase()]) || c),
  };
}

/** Whether code this size is colored at all. */
export function highlightable(code: string): boolean {
  if (code.length > MAX_HIGHLIGHT_CHARS) return false;
  let lines = 1;
  for (let i = code.indexOf("\n"); i !== -1; i = code.indexOf("\n", i + 1)) {
    if (++lines > MAX_HIGHLIGHT_LINES) return false;
  }
  return true;
}

/**
 * The colored lines of `code`, one token list per line, or null while its
 * language or theme is still loading, or when it is too big to color.
 */
export function tokensNow(code: string, lang: string | null, theme: CodeTheme): ThemedToken[][] | null {
  if (!lang || !highlightable(code)) return null;
  const def = themesOf(theme);
  if (!loaded(lang, def)) return null;
  try {
    return colored(code, lang, def).tokens;
  } catch {
    return null;
  }
}

/** `code` in both of the theme's looks, from where `grammarState` left off. */
function colored(code: string, lang: string, { light, dark }: CodeThemeDef, grammarState?: GrammarState) {
  const { tokens, grammarState: after } = ready!.codeToTokens(code, {
    lang,
    // Each theme goes over the code again: one that is both is asked for once.
    themes: light === dark ? { light } : { light, dark },
    defaultColor: false,
    cssVariablePrefix: "--tok-",
    tokenizeMaxLineLength: 1000,
    tokenizeTimeLimit: 500,
    grammarState,
  });
  for (const line of tokens) for (const t of line) t.htmlStyle = lookOf(t.htmlStyle as Record<string, string>, light === dark);
  return { tokens, after };
}

/** The looks tokens have: a few dozen, each kept once however many tokens have it. */
const tokenLooks = new Map<string, Record<string, string>>();
function lookOf(style: Record<string, string>, both: boolean): Record<string, string> {
  const key = `${both} ${Object.entries(style).join()}`;
  let look = tokenLooks.get(key);
  if (!look) {
    look = { ...style };
    if (both) for (const k of Object.keys(style)) look[k.replace("--tok-light", "--tok-dark")] = style[k]!;
    tokenLooks.set(key, look);
  }
  return look;
}

/** How long coloring keeps the window at once: as a text shows, and each time after. Half a frame, so the rest has the other. */
const FIRST_MS = 12;
const SLICE_MS = 8;
/** How often what a long text has so far is drawn. */
const DRAW_MS = 120;

/** The texts last colored, each with its language and theme, and how many had loaded: the same file in another view has its colors at once. */
let recent: { key: string; with: number; coloring: Coloring }[] = [];
/** The characters they may have together, but for the last one. */
const RECENT_CHARS = 500_000;
/** A text shorter than this is colored as fast as it is found. */
const WORTH_KEEPING = 4_000;

function coloringOf(key: string, text: string, lang: string, def: CodeThemeDef): Coloring {
  const at = recent.find((r) => r.key === key && r.with === grammars && r.coloring.text === text);
  const coloring =
    at?.coloring.copy() ??
    new Coloring(text, (line, before) => {
      const { tokens, after } = colored(line.replace(/\r$/, ""), lang, def, before);
      return { tokens: tokens[0] ?? [], after };
    });
  if (text.length < WORTH_KEEPING) return coloring;
  let room = RECENT_CHARS;
  // The one it was copied from goes: they have the same lines.
  recent = [{ key, with: grammars, coloring }, ...recent.filter((r) => r !== at && r.with === grammars && (room -= r.coloring.text.length) > 0)];
  return coloring;
}

/** Each line's tokens; undefined for one not colored yet. */
export type ColoredLines = readonly (readonly ThemedToken[] | undefined)[];

/**
 * Colored lines for each text, in the chosen code theme, or null for one not
 * colored (yet). What changes in a text is colored at once; a long one comes
 * a stretch at a time, its other lines undefined until then. Re-renders as
 * they come, once a language loads and when the theme changes.
 */
export function useHighlighted(texts: readonly string[], lang: string | null): (ColoredLines | null)[] {
  const theme = usePref(codeTheme);
  const [version, setVersion] = useState(0);
  const own = useRef<{ key: string; with: number; colorings: (Coloring | null)[] }>({ key: "", with: 0, colorings: [] });
  const wanted = useMemo(() => lang !== null && texts.some(highlightable), [lang, texts]);
  const { tokens, finished } = useMemo(() => {
    const def = themesOf(theme);
    const none = { tokens: texts.map((): ColoredLines | null => null), finished: true };
    if (!lang || !loaded(lang, def)) return none;
    const key = `${lang} ${def.id}`;
    if (own.current.key !== key) own.current = { key, with: grammars, colorings: [] };
    if (own.current.with !== grammars) own.current.colorings.forEach((c) => c?.forget());
    own.current.with = grammars;
    const { colorings } = own.current;
    let finished = true;
    const tokens = texts.map((text, i) => {
      if (!highlightable(text)) return (colorings[i] = null);
      const coloring = (colorings[i] ??= coloringOf(key, text, lang, def));
      coloring.update(text);
      coloring.work(FIRST_MS);
      finished &&= coloring.finished;
      return coloring.tokens;
    });
    return { tokens, finished };
    // `version` re-reads once a load lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texts, lang, theme, version]);
  const missing = wanted && tokens.every((t) => t === null);
  useEffect(() => {
    if (!missing || !lang) return;
    let live = true;
    prepare(lang, themesOf(theme)).then(
      () => live && setVersion((v) => v + 1),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [missing, lang, theme]);
  // What is left, a slice at a time.
  useEffect(() => {
    if (finished) return;
    const { colorings } = own.current;
    const loadedThen = grammars;
    const drawn = performance.now();
    let timer = setTimeout(function slice() {
      // With other grammars it begins again.
      if (grammars === loadedThen) colorings.find((c) => c && !c.finished)?.work(SLICE_MS);
      const over = grammars !== loadedThen || colorings.every((c) => !c || c.finished);
      if (over || performance.now() - drawn > DRAW_MS) setVersion((v) => v + 1);
      else timer = setTimeout(slice);
    });
    return () => clearTimeout(timer);
  }, [tokens, finished]);
  return tokens;
}

/** One line's tokens, each colored by the window's theme. */
export function TokenLine({ tokens }: { tokens: readonly ThemedToken[] }) {
  return tokens.map((t, i) => (
    <span key={i} className="tok" style={t.htmlStyle as React.CSSProperties}>
      {t.content}
    </span>
  ));
}

/** Code in one language, colored once its grammar is ready; its text is the code exactly. */
export function HighlightedCode({ code, lang }: { code: string; lang: string | null }) {
  const [tokens] = useHighlighted([code], lang);
  if (!tokens) return code;
  return code.split("\n").map((text, i) => (
    <Fragment key={i}>
      {i > 0 && "\n"}
      {tokens[i] ? <TokenLine tokens={tokens[i]} /> : text}
    </Fragment>
  ));
}
