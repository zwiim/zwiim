import { createContext } from "react";
import type { PageBlock } from "@/lib/page-handoff";

/** What a terminal hands to the rest of the window (client-only; the Host runs nothing for them). */
export interface TerminalActions {
  /** Show an `http(s)` address in the Zwiim browser, on a tab of the person's own. */
  openUrl(url: string): void;
  /** Open a worktree's file in the viewer. */
  openFile?(workspaceId: string, path: string): void;
  /** Hand `block` to the worktree's chat on screen, else its newest, and show that chat. */
  addToChat?(workspaceId: string, block: Omit<PageBlock, "id">): void;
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
