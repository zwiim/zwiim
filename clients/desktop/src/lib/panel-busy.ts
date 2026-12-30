// Whether the person is busy in the right panel (spec 7.4.4): a page an agent
// opens must not pull the panel away from them then. Busy means a file being
// edited, focus in a field of the panel (the terminal, a commit message, a
// question about a line), or a press or a key in the panel within the last
// BUSY_MS.

import { useCallback, useEffect, useRef, type RefObject } from "react";

/** How long a press or a key in the panel keeps the person busy there. */
export const BUSY_MS = 4000;

/** Marks a file editor's text, wherever it is: focus there is editing. */
export const FILE_EDITOR = "data-file-editor";

/** Marks a file's lines, page or changes that are read: they scroll with the keyboard once focused. */
export const CODE_SCROLL = "data-code-scroll";

/** Where focus is typing: a text field, an editable region, or a terminal. */
const TYPING =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [contenteditable=""], [contenteditable="true"], .xterm';

/** Asked at the moment it matters; reads the clock and the focus then. */
export function usePanelBusy(panel: RefObject<HTMLElement | null>): () => boolean {
  const last = useRef(-Infinity);
  useEffect(() => {
    const touched = (e: Event) => {
      if (e.target instanceof Node && panel.current?.contains(e.target)) last.current = Date.now();
    };
    document.addEventListener("pointerdown", touched, true);
    document.addEventListener("keydown", touched, true);
    return () => {
      document.removeEventListener("pointerdown", touched, true);
      document.removeEventListener("keydown", touched, true);
    };
  }, [panel]);
  return useCallback(() => {
    const at = document.activeElement;
    if (at?.closest(`[${FILE_EDITOR}]`)) return true;
    if (at && panel.current?.contains(at) && at.closest(TYPING)) return true;
    return Date.now() - last.current < BUSY_MS;
  }, [panel]);
}
