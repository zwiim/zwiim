// The Editor's parts as places for the keyboard: F6 goes round the ones on screen, and Esc and the skip links come back to
// one. Each part carries `data-editor-area`; where focus lands in it is decided here.

import { CODE_SCROLL, FILE_EDITOR } from "@/lib/panel-busy";
import { focusOn } from "./code/focus";

/** In the order F6 visits them. */
const AREAS = ["title", "rail", "explorer", "tabs", "code", "terminal", "composer"] as const;
export type Area = (typeof AREAS)[number];

/** What takes focus in each, best first; else the part itself. */
const TARGETS: Record<Area, readonly string[]> = {
  title: ["button"],
  rail: ['[role="tab"][tabindex="0"]'],
  explorer: ['[data-row][tabindex="0"]', "input", "button"],
  tabs: ['[aria-current="page"]', "button"],
  code: [`[${FILE_EDITOR}]`, `[${CODE_SCROLL}]`],
  composer: ['[data-testid="composer"] textarea:not(:disabled)'],
  // Its bar, not the shell in it: a terminal keeps F6 and Esc for itself.
  terminal: ['[data-terminal-tab][aria-selected="true"]', "[data-new-terminal]", "button"],
};

const onScreen = (el: Element) => !el.closest('[hidden], [inert], [aria-hidden="true"], .invisible');

const find = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)].find(onScreen);

/** Put focus in `area`; false when it is not on screen. */
export function focusArea(area: Area): boolean {
  const part = find(document, `[data-editor-area="${area}"]`);
  if (!part) return false;
  for (const selector of TARGETS[area]) {
    const target = find(part, selector);
    if (!target) continue;
    focusOn(target);
    return true;
  }
  part.focus();
  return true;
}

/** Go to the next part on screen after the one with focus, or (-1) the one before. */
export function nextArea(by: 1 | -1): void {
  const from = document.activeElement?.closest<HTMLElement>("[data-editor-area]")?.dataset.editorArea as Area | undefined;
  let at = from ? AREAS.indexOf(from) : by === 1 ? -1 : 0;
  for (let i = 0; i < AREAS.length; i++) {
    at = (at + by + AREAS.length) % AREAS.length;
    if (focusArea(AREAS[at]!)) return;
  }
}
