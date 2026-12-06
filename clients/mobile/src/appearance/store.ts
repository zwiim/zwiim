// The Appearance settings while the app runs: the theme and the needs-you
// highlight. Screens read them through `useAppearance()`; a change shows at
// once and is kept for the next launch.

import type { AppearanceChoice, AppearancePrefs, ThemeChoice } from "../platform/capabilities";
import { DEFAULT_HIGHLIGHT } from "../ui/tokens";
import { normalizeHex } from "./color";

export class AppearanceStore {
  readonly #prefs: AppearancePrefs;
  readonly #listeners = new Set<() => void>();
  #state: AppearanceChoice = { theme: "system", highlight: DEFAULT_HIGHLIGHT };

  constructor(prefs: AppearancePrefs) {
    this.#prefs = prefs;
  }

  get state(): AppearanceChoice {
    return this.#state;
  }

  /** Reads the kept choice; until then the defaults apply. */
  async load(): Promise<void> {
    this.#set(await this.#prefs.appearance(), false);
  }

  setTheme(theme: ThemeChoice): void {
    this.#set({ ...this.#state, theme }, true);
  }

  /** Anything but a six-digit hex color is ignored. */
  setHighlight(hex: string): void {
    const highlight = normalizeHex(hex);
    if (highlight) this.#set({ ...this.#state, highlight }, true);
  }

  /**
   * Shows a highlight without keeping it: the picker while a finger drags.
   * Keeping only the final color means writes can't land out of order.
   */
  previewHighlight(hex: string): void {
    const highlight = normalizeHex(hex);
    if (highlight) this.#set({ ...this.#state, highlight }, false);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #set(next: AppearanceChoice, keep: boolean): void {
    this.#state = next;
    for (const l of this.#listeners) l();
    // A failed write keeps the choice for this run; the next launch reads the last kept one.
    if (keep) void this.#prefs.setAppearance(next).catch(() => {});
  }
}
