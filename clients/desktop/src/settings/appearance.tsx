// The Appearance tab's settings: how this window looks — its theme and
// colors, how big it draws, the fonts code and terminals use, and how a
// markdown file reads. Local to this computer.

import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, FileText, Monitor, Moon, Sun } from "lucide-react";
import { Markdown } from "@/components/Markdown";
import {
  fontChoices,
  fontInstalled,
  installedFonts,
  monoFonts,
  stepZoom,
} from "@/lib/appearance";
import type { FontFamily, NativeBridge } from "@/lib/bridge";
import { editorThemeChoices } from "@/lib/editor-themes";
import { CODE_THEMES, HighlightedCode } from "@/lib/highlight";
import {
  cleanFontName,
  codeLigatures,
  codeTheme,
  editorTheme,
  colorVision,
  fonts,
  markdownStyle,
  palette,
  reduceMotion,
  rememberCodeLigatures,
  rememberCodeTheme,
  rememberEditorTheme,
  rememberColorVision,
  rememberFonts,
  rememberMarkdownStyle,
  rememberPalette,
  rememberReduceMotion,
  rememberSoftDark,
  rememberTheme,
  rememberZoom,
  TERMINAL_SIZE_DEFAULT,
  TERMINAL_SIZE_MAX,
  TERMINAL_SIZE_MIN,
  theme,
  zoom,
  ZOOM_LEVELS,
  softDark,
  type CodeTheme,
  type ColorVision,
  type Fonts,
  type MarkdownStyle,
  type Palette,
  type Theme,
} from "@/lib/prefs";
import { applyTheme } from "@/lib/theme";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { Select } from "@/components/ui/select";
import type { SettingMeta } from "@/settings/registry";
import { SegmentedRow, SelectRow, SettingRow, StepperRow, SwitchRow, useChange, useSaved } from "@/settings/rows";

const THEMES: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

export function ThemeSetting({ setting }: { setting: SettingMeta }) {
  const [current, setCurrent] = useState(theme);
  return (
    <SegmentedRow
      setting={setting}
      value={current}
      options={THEMES.map((t) => ({ value: t.value, label: t.label, icon: <t.icon /> }))}
      onChange={(value) => {
        rememberTheme(value);
        applyTheme(value);
        setCurrent(value);
      }}
    />
  );
}

/** A palette's swatch colors, as the app draws them: light and dark. These match the tokens in styles.css. */
const PALETTES: {
  value: Palette;
  label: string;
  light: PaletteSwatch;
  dark: PaletteSwatch;
}[] = [
  {
    value: "warm",
    label: "Warm",
    light: { background: "#FAF9F6", sidebar: "#F2F1EC", foreground: "#1F1E1C", muted: "#6E6C66", brand: "#2B6CB0" },
    dark: { background: "#1C1B19", sidebar: "#171614", foreground: "#E6E3DD", muted: "#A8A49C", brand: "#7DB3E8" },
  },
  {
    value: "cool",
    label: "Cool",
    light: { background: "#FFFFFF", sidebar: "#F6F8F9", foreground: "#101214", muted: "#5F6368", brand: "#1A68B3" },
    dark: { background: "#121416", sidebar: "#17191B", foreground: "#DFE1E3", muted: "#A3A6A9", brand: "#6CB4F0" },
  },
];

interface PaletteSwatch {
  background: string;
  sidebar: string;
  foreground: string;
  muted: string;
  brand: string;
}

/** Whether the window is drawn dark now, whichever way the theme got it there. */
function useWindowDark(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const watch = new MutationObserver(notify);
      watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      return () => watch.disconnect();
    },
    () => document.documentElement.classList.contains("dark"),
  );
}

/** A small window drawn in one palette's colors: sidebar, a line of text, a dimmer line, the accent. */
function PalettePreview({ colors }: { colors: PaletteSwatch }) {
  return (
    <div
      className="flex h-16 overflow-hidden rounded-md border"
      style={{ backgroundColor: colors.background }}
      data-swatch
      aria-hidden
    >
      <div className="w-1/4" style={{ backgroundColor: colors.sidebar }} />
      <div className="flex flex-1 flex-col justify-center gap-1.5 px-3">
        <div className="h-1.5 w-3/4 rounded-full" style={{ backgroundColor: colors.foreground }} />
        <div className="h-1.5 w-1/2 rounded-full" style={{ backgroundColor: colors.muted }} />
        <div className="size-2.5 rounded-full" style={{ backgroundColor: colors.brand }} />
      </div>
    </div>
  );
}

export function PaletteSetting({ setting }: { setting: SettingMeta }) {
  const current = usePref(palette);
  const saved = useSaved();
  const pick = (value: Palette) => {
    rememberPalette(value);
    saved();
  };
  const dark = useWindowDark();
  const cards = useRef<(HTMLButtonElement | null)[]>([]);

  function move(e: KeyboardEvent, from: number) {
    const step = ["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const to = (from + step + PALETTES.length) % PALETTES.length;
    pick(PALETTES[to]!.value);
    cards.current[to]?.focus();
  }

  return (
    <SettingRow
      setting={setting}
      below={
        <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label={setting.title}>
          {PALETTES.map((p, i) => (
            <button
              key={p.value}
              ref={(el) => {
                cards.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={current === p.value}
              aria-label={p.label}
              tabIndex={current === p.value ? 0 : -1}
              className={cn(
                "hover:bg-muted flex flex-col gap-2 rounded-popover border p-2 text-left transition-[box-shadow,background-color]",
                current === p.value && "ring-ring ring-2",
              )}
              onClick={() => pick(p.value)}
              onKeyDown={(e) => move(e, i)}
            >
              <PalettePreview colors={dark ? p.dark : p.light} />
              <span className="text-ui px-0.5">{p.label}</span>
            </button>
          ))}
        </div>
      }
    />
  );
}

export function ReduceMotionToggle({ setting }: { setting: SettingMeta }) {
  const on = usePref(reduceMotion);
  return <SwitchRow setting={setting} testId="reduce-motion" checked={on} onChange={rememberReduceMotion} />;
}

export function ZoomSetting({ setting }: { setting: SettingMeta }) {
  const current = usePref(zoom);
  const min = ZOOM_LEVELS[0];
  const max = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  return (
    <StepperRow
      setting={setting}
      value={Math.round(current * 100)}
      text={`${Math.round(current * 100)}%`}
      min={Math.round(min * 100)}
      max={Math.round(max * 100)}
      canDown={current > min}
      canUp={current < max}
      isDefault={current === 1}
      onDown={() => rememberZoom(stepZoom(current, -1))}
      onUp={() => rememberZoom(stepZoom(current, 1))}
      onReset={() => rememberZoom(1)}
      onEnd={(end) => rememberZoom(end === "min" ? min : max)}
    />
  );
}

/** One choice in a font picker: a family by name, empty for the default. */
interface FontRow {
  name: string;
  label: string;
  /** The first of the fonts that are not monospace. */
  other?: boolean;
}

/**
 * A font family picked from those installed here, or typed by name; empty for the default.
 * Its preview draws in the font the list is on, so each can be tried before it is picked.
 */
function FontSetting({
  setting,
  bridge,
  font,
  inherited,
  preview,
}: {
  setting: SettingMeta;
  bridge: NativeBridge;
  font: "code" | "terminal";
  /** The family the default draws in; empty for the app's own. */
  inherited: string;
  preview(fontFamily: string): ReactNode;
}) {
  const saved = usePref(() => fonts()[font]);
  const markSaved = useSaved();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [installed, setInstalled] = useState<FontFamily[] | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void installedFonts(bridge).then((list) => live && setInstalled(list));
    setQuery("");
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => {
      live = false;
      document.removeEventListener("pointerdown", close);
    };
  }, [open, bridge]);

  const typed = cleanFontName(query);
  const { mono, other } = fontChoices(installed ?? [], query);
  const rows: FontRow[] = [
    ...(typed ? [] : [{ name: "", label: "Default" }]),
    ...mono.map((name) => ({ name, label: name })),
    ...other.map((name, i) => ({ name, label: name, other: i === 0 })),
  ];
  if (typed && !installed?.some((f) => f.name.toLowerCase() === typed.toLowerCase())) {
    rows.push({ name: typed, label: `Use “${typed}”` });
  }

  useEffect(() => {
    if (open) setAt(Math.max(0, rows.findIndex((r) => r.name === saved)));
    // Only when the list first shows or changes, not on every move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, installed]);

  useEffect(() => {
    root.current?.querySelector(`[data-index="${at}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [at]);

  function pick(row: FontRow | undefined) {
    if (!row) return;
    if (row.name !== saved) {
      rememberFonts({ [font]: row.name } as Partial<Fonts>);
      markSaved();
    }
    close();
  }
  /** Close the list, focus back on its button: the list going leaves focus nowhere, and Tab out of Settings. */
  function close() {
    setOpen(false);
    root.current?.querySelector("button")?.focus({ preventScroll: true });
  }

  const fallback = inherited || "JetBrains Mono";
  const shown = open ? (rows[at]?.name ?? saved) : saved;
  const missing = saved !== "" && fontInstalled(saved) === false;
  return (
    <SettingRow setting={setting} below={preview(monoFonts(shown || inherited))}>
      <div ref={root} className="relative flex flex-col items-end gap-1">
        <button
          type="button"
          className="bg-input/30 hover:bg-muted flex w-48 items-center gap-2 rounded-md border px-2 py-1 text-left text-xs transition-colors"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`${setting.title}: ${saved || "Default"}`}
          onClick={() => setOpen((o) => !o)}
        >
          {saved ? (
            <span className="min-w-0 flex-1 truncate" style={{ fontFamily: monoFonts(saved) }}>
              {saved}
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate">
              Default <span className="text-muted-foreground font-mono">{fallback}</span>
            </span>
          )}
          <ChevronDown className="text-muted-foreground size-3 shrink-0" />
        </button>
        {missing && <span className="text-muted-foreground text-xs">Not installed on this computer</span>}
        {open && (
          <div
            className="bg-popover text-foreground shadow-pop animate-pop-in absolute top-full right-0 z-20 mt-1 flex w-72 origin-top-right flex-col rounded-xl border"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                close();
              } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = rows.length;
                if (n) setAt((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(rows[at]);
              }
            }}
          >
            <input
              className="placeholder:text-muted-foreground border-b bg-transparent px-3 py-2 text-sm outline-none"
              placeholder="Search fonts…"
              aria-label="Search fonts"
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setAt(0);
              }}
            />
            <ul className="max-h-64 overflow-y-auto p-1" role="listbox" aria-label={`${setting.title}s`}>
              {installed === null && <li className="text-muted-foreground px-2 py-2 text-xs">Looking for fonts…</li>}
              {rows.map((r, i) => (
                <Fragment key={`${r.label}:${r.name}`}>
                  {r.other && <li className="text-muted-foreground px-2 pt-2 pb-1 text-xs">Not monospace</li>}
                  <li
                    data-index={i}
                    role="option"
                    aria-selected={r.name === saved}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm",
                      i === at && "bg-muted",
                    )}
                    onPointerEnter={() => setAt(i)}
                    onClick={() => pick(r)}
                  >
                    <Check className={cn("size-3.5 shrink-0", r.name !== saved && "invisible")} />
                    <span
                      className="truncate"
                      style={r.name && r.label === r.name ? { fontFamily: monoFonts(r.name) } : undefined}
                    >
                      {r.label}
                    </span>
                    {r.name === "" && (
                      <span className="text-muted-foreground ml-auto truncate font-mono text-xs">{fallback}</span>
                    )}
                  </li>
                </Fragment>
              ))}
            </ul>
          </div>
        )}
      </div>
    </SettingRow>
  );
}

/** One line of a diff, drawn as the transcript draws one: unchanged, removed or added. */
function DiffLine({ kind, children }: { kind: "" | "-" | "+"; children: string }) {
  return (
    <div className={cn("flex", kind === "+" && "bg-add", kind === "-" && "bg-del")}>
      <span
        className={cn(
          "w-5 shrink-0 text-center select-none",
          kind === "+" && "text-done",
          kind === "-" && "text-destructive",
        )}
      >
        {kind}
      </span>
      <span className="min-w-0 flex-1 truncate pr-3">{children}</span>
    </div>
  );
}

/** A file's change as the transcript shows one, with the glyphs fonts most often confuse. */
function CodePreview({ fontFamily }: { fontFamily: string }) {
  return (
    <div
      className="overflow-hidden rounded-lg border font-mono text-xs whitespace-pre"
      style={{ fontFamily }}
      aria-hidden
      data-testid="code-font-preview"
    >
      <div className="bg-card flex items-center gap-2 border-b px-3 py-2">
        <FileText className="text-muted-foreground size-3.5 shrink-0" />
        <span className="min-w-0 truncate">src/worktree.ts</span>
        <span className="ml-auto flex gap-1">
          <span className="text-done">+1</span>
          <span className="text-destructive">−1</span>
        </span>
      </div>
      <div className="bg-code py-1 leading-5">
        <DiffLine kind="">{"const port = 3000 + id; // 0O 1lI"}</DiffLine>
        <DiffLine kind="-">{'if (name != "") return `${prefix}/${name}`;'}</DiffLine>
        <DiffLine kind="+">{'if (name !== "") return `${prefix}/${name}`;'}</DiffLine>
      </div>
    </div>
  );
}

/** A command and what it printed, in the terminal's colours, font and size. */
function TerminalPreview({ fontFamily }: { fontFamily: string }) {
  const fontSize = usePref(() => fonts().terminalSize);
  return (
    <div
      className="bg-terminal text-terminal-foreground overflow-hidden rounded-lg px-3 py-2 whitespace-pre"
      style={{ fontFamily, fontSize }}
      aria-hidden
      data-testid="terminal-font-preview"
    >
      <div>
        <span className="opacity-60">~/zwiim main</span> ❯ cargo test
      </div>
      <div>running 42 tests</div>
      <div>test result: ok. 42 passed; 0 failed</div>
    </div>
  );
}

export function CodeFontSetting({ setting, bridge }: { setting: SettingMeta; bridge: NativeBridge }) {
  return (
    <FontSetting
      setting={setting}
      bridge={bridge}
      font="code"
      inherited=""
      preview={(f) => <CodePreview fontFamily={f} />}
    />
  );
}

export function TerminalFontSetting({ setting, bridge }: { setting: SettingMeta; bridge: NativeBridge }) {
  const code = usePref(() => fonts().code);
  return (
    <FontSetting
      setting={setting}
      bridge={bridge}
      font="terminal"
      inherited={code}
      preview={(f) => <TerminalPreview fontFamily={f} />}
    />
  );
}

export function TerminalSizeSetting({ setting }: { setting: SettingMeta }) {
  const size = usePref(() => fonts().terminalSize);
  return (
    <StepperRow
      setting={setting}
      value={size}
      text={`${size}px`}
      min={TERMINAL_SIZE_MIN}
      max={TERMINAL_SIZE_MAX}
      canDown={size > TERMINAL_SIZE_MIN}
      canUp={size < TERMINAL_SIZE_MAX}
      isDefault={size === TERMINAL_SIZE_DEFAULT}
      onDown={() => rememberFonts({ terminalSize: size - 1 })}
      onUp={() => rememberFonts({ terminalSize: size + 1 })}
      onReset={() => rememberFonts({ terminalSize: TERMINAL_SIZE_DEFAULT })}
      onEnd={(end) => rememberFonts({ terminalSize: end === "min" ? TERMINAL_SIZE_MIN : TERMINAL_SIZE_MAX })}
    />
  );
}

export function SoftDarkToggle({ setting }: { setting: SettingMeta }) {
  const on = usePref(softDark);
  return <SwitchRow setting={setting} testId="soft-dark" checked={on} onChange={rememberSoftDark} />;
}

const COLOR_VISIONS: { value: ColorVision; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "red_green", label: "Red-green" },
  { value: "blue_yellow", label: "Blue-yellow" },
];

export function ColorVisionSetting({ setting }: { setting: SettingMeta }) {
  const current = usePref(colorVision);
  return <SelectRow setting={setting} value={current} options={COLOR_VISIONS} onChange={rememberColorVision} />;
}

export function CodeLigaturesToggle({ setting }: { setting: SettingMeta }) {
  const on = usePref(codeLigatures);
  return <SwitchRow setting={setting} testId="code-ligatures" checked={on} onChange={rememberCodeLigatures} />;
}

const CODE_THEME_OPTIONS = CODE_THEMES.map((t) => ({ value: t.id, label: t.label }));

const CODE_THEME_SAMPLE = `// Branch names for new worktrees
export function branchFor(task: Task, prefix = "zwiim") {
  const slug = task.title.replace(/\\W+/g, "-");
  return \`\${prefix}/\${slug}-\${task.id % 1000}\`;
}`;

export function CodeThemeSetting({ setting }: { setting: SettingMeta }) {
  const current = usePref(codeTheme);
  const [error, run] = useChange();
  return (
    <SettingRow
      error={error}
      setting={setting}
      below={
        <pre
          className="bg-code overflow-hidden rounded-lg border px-4 py-3 font-mono text-xs leading-5"
          aria-hidden
          data-testid="code-theme-preview"
        >
          <code>
            <HighlightedCode code={CODE_THEME_SAMPLE} lang="typescript" />
          </code>
        </pre>
      }
    >
      <div className="w-48">
        <Select
          label={setting.title}
          value={current}
          onChange={(v) => run(() => rememberCodeTheme(v))}
          options={CODE_THEME_OPTIONS}
        />
      </div>
    </SettingRow>
  );
}

/** The Editor's theme in each kind of window. */
const WINDOWS = [
  { dark: false, label: "Light", choices: editorThemeChoices(false) },
  { dark: true, label: "Dark", choices: editorThemeChoices(true) },
];

export function EditorThemeSetting({ setting }: { setting: SettingMeta }) {
  return (
    <SettingRow setting={setting}>
      <div className="flex flex-col gap-2">
        {WINDOWS.map((w) => (
          <EditorThemeChoice key={w.label} title={setting.title} {...w} />
        ))}
      </div>
    </SettingRow>
  );
}

function EditorThemeChoice({ title, dark, label, choices }: { title: string } & (typeof WINDOWS)[number]) {
  const chosen = usePref(() => editorTheme(dark));
  return (
    <div className="flex items-center justify-end gap-2.5">
      <span className="text-muted-foreground text-xs" aria-hidden>
        {label}
      </span>
      <div className="w-48">
        <Select
          label={`${title}, ${label.toLowerCase()}`}
          value={choices.some((c) => c.value === chosen) ? chosen : choices[0]!.value}
          onChange={(v) => rememberEditorTheme(dark, v)}
          options={choices}
        />
      </div>
    </div>
  );
}

const MARKDOWN_STYLES: { value: MarkdownStyle; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "book", label: "Book" },
];

const MARKDOWN_SAMPLE = `### Release notes

The host now **keeps** each terminal's output across restarts, so a long build is never lost.

> Read the changelog for everything else.`;

export function MarkdownStyleSetting({ setting }: { setting: SettingMeta }) {
  const current = usePref(markdownStyle);
  return (
    <SegmentedRow
      value={current}
      options={MARKDOWN_STYLES}
      onChange={rememberMarkdownStyle}
      setting={setting}
      below={
        <div className="bg-card overflow-hidden rounded-lg border" aria-hidden data-testid="markdown-style-preview">
          <Markdown
            text={MARKDOWN_SAMPLE}
            className={current === "book" ? "markdown-book px-6 py-4" : "px-4 py-3"}
          />
        </div>
      }
    />
  );
}
