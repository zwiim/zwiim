// The session's side button (DESIGN.md, Screen 5): where it may sit on the
// transcript, which way its tools fan out, when it may be dragged, and the
// spot it was left at, kept for this phone.

import type { SessionView } from "@zwiim/sdk";
import type { LayoutPrefs } from "../platform/capabilities";
import { SIDE_BUTTON_DEFAULT_BOTTOM } from "../constants";
import { space } from "../ui/tokens";
import { turnRunning } from "./transcript";

/** The least room between the button and either end of the transcript. */
export const SIDE_EDGE_GAP = space.sm;

/** A spot (points above the transcript's bottom) kept inside the track; a track too short keeps it low. */
export function clampBottom(bottom: number, track: number, button: number): number {
  "worklet";
  return Math.max(SIDE_EDGE_GAP, Math.min(bottom, track - button - SIDE_EDGE_GAP));
}

/** The tools open toward the larger side: down when the button sits in the upper half. */
export function fanDirection(bottom: number, track: number, button: number): "up" | "down" {
  return bottom + button / 2 > track / 2 ? "down" : "up";
}

/** While the agent works the button stays put, so it can't be moved by a finger meant for the chat. */
export const canDragSideButton = (view: SessionView | undefined): boolean => !turnRunning(view);

/** The spot, read at launch; a move shows at once and is kept for the next launch. */
export class SideButtonStore {
  readonly #prefs: LayoutPrefs;
  #bottom = SIDE_BUTTON_DEFAULT_BOTTOM;

  constructor(prefs: LayoutPrefs) {
    this.#prefs = prefs;
  }

  get bottom(): number {
    return this.#bottom;
  }

  async load(): Promise<void> {
    this.#bottom = (await this.#prefs.sideButton()) ?? SIDE_BUTTON_DEFAULT_BOTTOM;
  }

  set(bottom: number): void {
    this.#bottom = Math.round(bottom);
    // A failed write keeps the spot for this run.
    void this.#prefs.setSideButton(this.#bottom).catch(() => {});
  }
}

/** The drawer's tool while it is still offered: a PR continued past or gone closes its panel. */
export function offeredTool<T extends string>(tool: T | null, offered: readonly T[]): T | null {
  return tool !== null && offered.includes(tool) ? tool : null;
}

/**
 * Padding that keeps an inverted list's content clear of the button on the
 * screen's right edge. Android inverts a list by mirroring it on both axes, so
 * the content's left side is drawn on the right there.
 */
export function invertedListInset(os: string, inset: number): { paddingLeft: number } | { paddingRight: number } {
  return os === "android" ? { paddingLeft: inset } : { paddingRight: inset };
}
