// The themes code can be drawn in, each loaded when it is chosen. They are listed one by one because each has its own
// license (tm-themes, NOTICE): all of these are MIT or Apache-2.0. "aurora-x" is GPL-3.0 and must stay out of the app.

import type { ThemeRegistration } from "shiki/core";
import { SAME_AS_CODE_THEME } from "@/constants";
import { AS_CODE_THEME } from "@/lib/prefs";

export interface EditorTheme {
  id: string;
  label: string;
  /** Made for a dark window. */
  dark: boolean;
  load(): Promise<{ default: ThemeRegistration }>;
}

export const EDITOR_THEMES: readonly EditorTheme[] = [
  { id: "andromeeda", label: "Andromeeda", dark: true, load: () => import("shiki/themes/andromeeda.mjs") },
  { id: "ayu-dark", label: "Ayu Dark", dark: true, load: () => import("shiki/themes/ayu-dark.mjs") },
  { id: "ayu-light", label: "Ayu Light", dark: false, load: () => import("shiki/themes/ayu-light.mjs") },
  { id: "ayu-mirage", label: "Ayu Mirage", dark: true, load: () => import("shiki/themes/ayu-mirage.mjs") },
  { id: "catppuccin-frappe", label: "Catppuccin Frappé", dark: true, load: () => import("shiki/themes/catppuccin-frappe.mjs") },
  { id: "catppuccin-latte", label: "Catppuccin Latte", dark: false, load: () => import("shiki/themes/catppuccin-latte.mjs") },
  { id: "catppuccin-macchiato", label: "Catppuccin Macchiato", dark: true, load: () => import("shiki/themes/catppuccin-macchiato.mjs") },
  { id: "catppuccin-mocha", label: "Catppuccin Mocha", dark: true, load: () => import("shiki/themes/catppuccin-mocha.mjs") },
  { id: "dark-plus", label: "Dark+ (VS Code)", dark: true, load: () => import("shiki/themes/dark-plus.mjs") },
  { id: "dracula", label: "Dracula", dark: true, load: () => import("shiki/themes/dracula.mjs") },
  { id: "dracula-soft", label: "Dracula Soft", dark: true, load: () => import("shiki/themes/dracula-soft.mjs") },
  { id: "everforest-dark", label: "Everforest Dark", dark: true, load: () => import("shiki/themes/everforest-dark.mjs") },
  { id: "everforest-light", label: "Everforest Light", dark: false, load: () => import("shiki/themes/everforest-light.mjs") },
  { id: "github-dark", label: "GitHub Dark", dark: true, load: () => import("shiki/themes/github-dark.mjs") },
  { id: "github-dark-default", label: "GitHub Dark Default", dark: true, load: () => import("shiki/themes/github-dark-default.mjs") },
  { id: "github-dark-dimmed", label: "GitHub Dark Dimmed", dark: true, load: () => import("shiki/themes/github-dark-dimmed.mjs") },
  { id: "github-dark-high-contrast", label: "GitHub Dark High Contrast", dark: true, load: () => import("shiki/themes/github-dark-high-contrast.mjs") },
  { id: "github-light", label: "GitHub Light", dark: false, load: () => import("shiki/themes/github-light.mjs") },
  { id: "github-light-default", label: "GitHub Light Default", dark: false, load: () => import("shiki/themes/github-light-default.mjs") },
  { id: "github-light-high-contrast", label: "GitHub Light High Contrast", dark: false, load: () => import("shiki/themes/github-light-high-contrast.mjs") },
  { id: "gruvbox-dark-hard", label: "Gruvbox Dark Hard", dark: true, load: () => import("shiki/themes/gruvbox-dark-hard.mjs") },
  { id: "gruvbox-dark-medium", label: "Gruvbox Dark Medium", dark: true, load: () => import("shiki/themes/gruvbox-dark-medium.mjs") },
  { id: "gruvbox-dark-soft", label: "Gruvbox Dark Soft", dark: true, load: () => import("shiki/themes/gruvbox-dark-soft.mjs") },
  { id: "gruvbox-light-hard", label: "Gruvbox Light Hard", dark: false, load: () => import("shiki/themes/gruvbox-light-hard.mjs") },
  { id: "gruvbox-light-medium", label: "Gruvbox Light Medium", dark: false, load: () => import("shiki/themes/gruvbox-light-medium.mjs") },
  { id: "gruvbox-light-soft", label: "Gruvbox Light Soft", dark: false, load: () => import("shiki/themes/gruvbox-light-soft.mjs") },
  { id: "horizon", label: "Horizon", dark: true, load: () => import("shiki/themes/horizon.mjs") },
  { id: "horizon-bright", label: "Horizon Bright", dark: false, load: () => import("shiki/themes/horizon-bright.mjs") },
  { id: "houston", label: "Houston", dark: true, load: () => import("shiki/themes/houston.mjs") },
  { id: "kanagawa-dragon", label: "Kanagawa Dragon", dark: true, load: () => import("shiki/themes/kanagawa-dragon.mjs") },
  { id: "kanagawa-lotus", label: "Kanagawa Lotus", dark: false, load: () => import("shiki/themes/kanagawa-lotus.mjs") },
  { id: "kanagawa-wave", label: "Kanagawa Wave", dark: true, load: () => import("shiki/themes/kanagawa-wave.mjs") },
  { id: "laserwave", label: "LaserWave", dark: true, load: () => import("shiki/themes/laserwave.mjs") },
  { id: "light-plus", label: "Light+ (VS Code)", dark: false, load: () => import("shiki/themes/light-plus.mjs") },
  { id: "material-theme", label: "Material Theme", dark: true, load: () => import("shiki/themes/material-theme.mjs") },
  { id: "material-theme-darker", label: "Material Theme Darker", dark: true, load: () => import("shiki/themes/material-theme-darker.mjs") },
  { id: "material-theme-lighter", label: "Material Theme Lighter", dark: false, load: () => import("shiki/themes/material-theme-lighter.mjs") },
  { id: "material-theme-ocean", label: "Material Theme Ocean", dark: true, load: () => import("shiki/themes/material-theme-ocean.mjs") },
  { id: "material-theme-palenight", label: "Material Theme Palenight", dark: true, load: () => import("shiki/themes/material-theme-palenight.mjs") },
  { id: "min-dark", label: "Min Dark", dark: true, load: () => import("shiki/themes/min-dark.mjs") },
  { id: "min-light", label: "Min Light", dark: false, load: () => import("shiki/themes/min-light.mjs") },
  { id: "monokai", label: "Monokai", dark: true, load: () => import("shiki/themes/monokai.mjs") },
  { id: "night-owl", label: "Night Owl", dark: true, load: () => import("shiki/themes/night-owl.mjs") },
  { id: "night-owl-light", label: "Night Owl Light", dark: false, load: () => import("shiki/themes/night-owl-light.mjs") },
  { id: "nord", label: "Nord", dark: true, load: () => import("shiki/themes/nord.mjs") },
  { id: "one-dark-pro", label: "One Dark Pro", dark: true, load: () => import("shiki/themes/one-dark-pro.mjs") },
  { id: "one-light", label: "One Light", dark: false, load: () => import("shiki/themes/one-light.mjs") },
  { id: "plastic", label: "Plastic", dark: true, load: () => import("shiki/themes/plastic.mjs") },
  { id: "poimandres", label: "Poimandres", dark: true, load: () => import("shiki/themes/poimandres.mjs") },
  { id: "red", label: "Red", dark: true, load: () => import("shiki/themes/red.mjs") },
  { id: "rose-pine", label: "Rosé Pine", dark: true, load: () => import("shiki/themes/rose-pine.mjs") },
  { id: "rose-pine-dawn", label: "Rosé Pine Dawn", dark: false, load: () => import("shiki/themes/rose-pine-dawn.mjs") },
  { id: "rose-pine-moon", label: "Rosé Pine Moon", dark: true, load: () => import("shiki/themes/rose-pine-moon.mjs") },
  { id: "slack-dark", label: "Slack Dark", dark: true, load: () => import("shiki/themes/slack-dark.mjs") },
  { id: "slack-ochin", label: "Slack Ochin", dark: false, load: () => import("shiki/themes/slack-ochin.mjs") },
  { id: "snazzy-light", label: "Snazzy Light", dark: false, load: () => import("shiki/themes/snazzy-light.mjs") },
  { id: "solarized-dark", label: "Solarized Dark", dark: true, load: () => import("shiki/themes/solarized-dark.mjs") },
  { id: "solarized-light", label: "Solarized Light", dark: false, load: () => import("shiki/themes/solarized-light.mjs") },
  { id: "synthwave-84", label: "Synthwave '84", dark: true, load: () => import("shiki/themes/synthwave-84.mjs") },
  { id: "tokyo-night", label: "Tokyo Night", dark: true, load: () => import("shiki/themes/tokyo-night.mjs") },
  { id: "vesper", label: "Vesper", dark: true, load: () => import("shiki/themes/vesper.mjs") },
  { id: "vitesse-black", label: "Vitesse Black", dark: true, load: () => import("shiki/themes/vitesse-black.mjs") },
  { id: "vitesse-dark", label: "Vitesse Dark", dark: true, load: () => import("shiki/themes/vitesse-dark.mjs") },
  { id: "vitesse-light", label: "Vitesse Light", dark: false, load: () => import("shiki/themes/vitesse-light.mjs") },
];

export const editorThemeOf = (id: string) => EDITOR_THEMES.find((t) => t.id === id);

/** What can be chosen for a light or a dark window. */
export const editorThemeChoices = (dark: boolean): { value: string; label: string }[] => [
  { value: AS_CODE_THEME, label: SAME_AS_CODE_THEME },
  ...EDITOR_THEMES.filter((t) => t.dark === dark).map((t) => ({ value: t.id, label: t.label })),
];
