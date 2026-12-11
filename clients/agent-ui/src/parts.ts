/**
 * The rules each part follows, whatever draws it: what a button's click
 * sends, a slider's step, a gauge's fill, a rating's stars, an avatar's
 * initials and tone, a grid's column width, which links open, a sparkline's
 * line.
 */

import { GRID_COLUMN, RATING_STARS, SPARKLINE } from "./constants";
import { displayValue, type OpenUrlRequest } from "./functions";
import { resolve } from "./store";
import type { A2uiComponent, Scope, SurfaceState } from "./types";

/** A button's event, for the agent: its name, its values now, and what the person sees sent. */
export interface SurfaceAction {
  name: string;
  context: Record<string, unknown>;
  userMessage?: string;
}

/**
 * What a Button's click does: send its event to the agent, ask to open the
 * link its `openUrl` names, or nothing.
 */
export function buttonClick(
  c: A2uiComponent,
  state: SurfaceState,
  scope?: Scope,
): { action: SurfaceAction } | { openUrl: string } | null {
  const action = (c.action ?? {}) as { event?: Record<string, unknown>; functionCall?: unknown };
  if (action.event) {
    const event = action.event;
    const userMessage = event.userMessage === undefined ? undefined : displayValue(resolve(event.userMessage, state, scope));
    return {
      action: {
        name: String(event.name),
        context: (resolve(event.context ?? {}, state, scope) ?? {}) as Record<string, unknown>,
        ...(userMessage !== undefined && { userMessage }),
      },
    };
  }
  if (action.functionCall) {
    const out = resolve(action.functionCall, state, scope);
    if (out && typeof out === "object" && typeof (out as OpenUrlRequest).openUrl === "string") {
      return { openUrl: (out as OpenUrlRequest).openUrl };
    }
  }
  return null;
}

/** A slider's step: its divisions' size, else whole numbers over a range of 10 or more, else a hundredth. */
export function sliderStep(min: number, max: number, steps: number): number {
  if (Number.isFinite(steps) && steps > 0) return (max - min) / steps;
  return max - min >= 10 ? 1 : (max - min) / 100 || 1;
}

/** The choices after picking `value`: just it when one is allowed, else it toggled. */
export function pickChoice(chosen: ReadonlySet<string>, value: string, single: boolean): string[] {
  if (single) return [value];
  return chosen.has(value) ? [...chosen].filter((x) => x !== value) : [...chosen, value];
}

/** A gauge's range (0..100 unless set), its value clamped to it, and its share as a percent. */
export function gaugeOf(rawValue: unknown, rawMin: unknown, rawMax: unknown) {
  const min = Number(rawMin ?? 0) || 0;
  const maxN = Number(rawMax ?? 100);
  const max = Number.isFinite(maxN) && maxN > min ? maxN : min + 100;
  const n = Number(rawValue);
  const value = Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min;
  return { min, max, value, share: ((value - min) / (max - min)) * 100 };
}

/** A rating's star count (1–10, default 5) and its value clamped to them. */
export function ratingOf(rawValue: unknown, rawMax: unknown) {
  const wanted = typeof rawMax === "number" ? Math.round(rawMax) : RATING_STARS.default;
  const max = Math.min(Math.max(wanted, 1), RATING_STARS.max);
  const n = Number(rawValue);
  return { max, value: Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0 };
}

/** Up to two initials, and which of `tones` tones the name always gets. Never an image. */
export function avatarOf(name: string, tones: number): { initials: string; tone: number } {
  const trimmed = name.trim();
  const initials = trimmed
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toLocaleUpperCase())
    .join("");
  let hash = 0;
  for (const ch of trimmed) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return { initials, tone: hash % tones };
}

/** A grid's least column width, kept within its bounds. */
export function gridColumnWidth(raw: unknown): number {
  const width = typeof raw === "number" ? raw : GRID_COLUMN.default;
  return Math.min(Math.max(width, GRID_COLUMN.min), GRID_COLUMN.max);
}

/**
 * Whether a link is a web one (`http:` or `https:` with a host), around any
 * spaces; any other (`tel:`, `intent:`, an app's scheme) is never opened. Not
 * `URL`: React Native's lacks `protocol`.
 */
export function isWebUrl(url: string): boolean {
  return /^https?:\/\/[^\s/?#]+/i.test(url.trim());
}

/** A sparkline's points in its box, scaled to fit; null under two numbers. */
export function sparklinePoints(values: unknown): [number, number][] | null {
  if (!Array.isArray(values)) return null;
  const nums = values.map(Number).filter(Number.isFinite);
  if (nums.length < 2) return null;
  const lo = Math.min(...nums);
  const span = Math.max(...nums) - lo || 1;
  const band = SPARKLINE.bottom - SPARKLINE.top;
  return nums.map((n, i) => [(i / (nums.length - 1)) * SPARKLINE.width, SPARKLINE.bottom - ((n - lo) / span) * band]);
}
