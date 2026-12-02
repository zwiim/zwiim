// Whether the window should move, and how to change its look without a flash of motion.

import { reduceMotion } from "@/lib/prefs";

/**
 * Whether animations should be skipped: Zwiim's Reduce motion setting, or the
 * system's. `unknown` is the answer where the window cannot tell.
 */
export function prefersReducedMotion(unknown = false): boolean {
  if (reduceMotion()) return true;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? unknown;
}

/**
 * Runs `change` with every transition off, so a theme or palette switch lands
 * at once instead of fading; transitions return on the next frame.
 */
export function withoutTransitions(change: () => void): void {
  const root = document.documentElement;
  root.classList.add("switching-theme");
  change();
  // Reading a style forces the new look to compute while transitions are off.
  void getComputedStyle(root).opacity;
  requestAnimationFrame(() => root.classList.remove("switching-theme"));
}
