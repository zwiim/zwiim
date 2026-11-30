// Opening settings at a place: a page, and optionally one setting on it, which
// the dialog scrolls to and marks. Anything below the workbench asks for it
// through the context rather than by threading a callback down. A link to a
// page that was merged into another, or to a setting that moved, lands where
// the setting is now.

import { createContext, useContext } from "react";
import type { LegacyTab, SettingsTab } from "@/settings/registry";

/** Where settings open. Each request is a new object, so asking twice marks the setting twice. */
export interface SettingsTarget {
  tab: SettingsTab | LegacyTab;
  settingId?: string;
  /** The workspace the repository page shows, in place of the window's. */
  workspaceId?: string;
}

export type OpenSettings = (target: SettingsTarget) => void;

export const OpenSettingsContext = createContext<OpenSettings | null>(null);

/** Opens settings at a place; null where no settings dialog is offered. */
export function useOpenSettings(): OpenSettings | null {
  return useContext(OpenSettingsContext);
}
