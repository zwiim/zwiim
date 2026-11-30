import { createContext } from "react";

/** What a terminal hands to the rest of the window (client-only; the Host runs nothing for them). */
export interface TerminalActions {
  /** Show an `http(s)` address in the Zwiim browser, on a tab of the person's own. */
  openUrl(url: string): void;
}

export const TerminalActionsContext = createContext<TerminalActions | null>(null);

/** An address the terminal may open: `http` or `https` only, never a shell, `file:` or app scheme. */
export function webAddress(text: string): string | null {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}
