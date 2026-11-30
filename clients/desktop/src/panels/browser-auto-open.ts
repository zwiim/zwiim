// The Browser opening itself when an agent opens a page (spec 7.4.4). Only a
// new tab of the session on screen counts, opened while its agent works;
// a navigation never does, so nothing flickers mid-turn.

import { useEffect, useRef, useState, type RefObject } from "react";
import { isSessionWorking, sessionTabs } from "@zwiim/sdk";
import { useController, useHost } from "@/lib/host-context";
import { usePanelBusy } from "@/lib/panel-busy";
import { browserAutoOpen, type BrowserAutoOpen } from "@/lib/prefs";

/**
 * What a new agent tab does: open the closed panel on Browser, switch the
 * open panel to it, show it small (the picture-in-picture and a dot on the
 * Browser tab), or nothing.
 */
export type AutoOpen = "open" | "switch" | "small" | "none";

export function autoOpenAction({
  setting,
  shown,
  onBrowser,
  busy,
  docked,
}: {
  setting: BrowserAutoOpen;
  /** The panel's contents are in view. */
  shown: boolean;
  /** Its Browser tab is the one selected. */
  onBrowser: boolean;
  /** The person is busy in the panel (`usePanelBusy`). */
  busy: boolean;
  /** The panel docks beside the chat rather than opening as a drawer over it. */
  docked: boolean;
}): AutoOpen {
  if (setting === "off") return "none";
  // Already on screen: the Browser follows the agent to its tab itself.
  if (shown && onBrowser) return "none";
  if (setting === "small") return "small";
  // A drawer would cover the chat and take the focus: it shows small instead.
  if (!shown) return docked ? "open" : "small";
  return busy ? "small" : "switch";
}

/**
 * Calls `onNewTab` with each tab the session's agent opens while it works.
 * The first snapshot, a reconnect and a change of session count no tab as new.
 */
export function useAgentNewTab(workspaceId: string, sessionId: string | null, onNewTab: (tabId: string) => void): void {
  const ids = useHost((s) =>
    s.browser.status === "live" && sessionId
      ? sessionTabs(s.browser, sessionId)
          .map((t) => t.tab_id)
          .join("\n")
      : null,
  );
  const working = useHost((s) => {
    const summary = sessionId ? s.sessionsByWorkspace[workspaceId]?.find((x) => x.session_id === sessionId) : undefined;
    return summary ? isSessionWorking(summary, s.sessions[summary.session_id]) : false;
  });
  const known = useRef<{ sessionId: string; ids: Set<string> } | null>(null);
  const latest = useRef({ onNewTab, working });
  latest.current = { onNewTab, working };
  useEffect(() => {
    if (ids === null || !sessionId) {
      known.current = null;
      return;
    }
    const list = ids ? ids.split("\n") : [];
    const was = known.current?.sessionId === sessionId ? known.current.ids : null;
    known.current = { sessionId, ids: new Set(list) };
    if (!was || !latest.current.working) return;
    const fresh = list.filter((id) => !was.has(id));
    if (fresh.length > 0) latest.current.onNewTab(fresh.at(-1)!);
  }, [ids, sessionId]);
}

/**
 * The right panel's side of auto-open: it watches the browser (so a page an
 * agent opens is seen before the Browser tab ever was), decides what each new
 * agent tab does, and keeps the dot on the Browser tab until it is shown.
 */
export function useBrowserAutoOpen({
  workspaceId,
  sessionId,
  panel,
  shown,
  onBrowser,
  docked,
  onShow,
}: {
  workspaceId: string;
  sessionId: string | null;
  /** The panel's contents, where presses and keys make the person busy. */
  panel: RefObject<HTMLElement | null>;
  shown: boolean;
  onBrowser: boolean;
  docked: boolean;
  /** Bring the Browser tab forward, open, on this tab. */
  onShow(tabId: string): void;
}) {
  const controller = useController();
  useEffect(() => controller.watchBrowser(), [controller]);
  const busy = usePanelBusy(panel);
  const [dot, setDot] = useState(false);
  const onScreen = shown && onBrowser;
  useEffect(() => {
    if (onScreen) setDot(false);
  }, [onScreen]);
  useEffect(() => setDot(false), [sessionId]);
  useAgentNewTab(workspaceId, sessionId, (tabId) => {
    const action = autoOpenAction({ setting: browserAutoOpen(), shown, onBrowser, busy: busy(), docked });
    if (action === "open" || action === "switch") onShow(tabId);
    else if (action === "small") setDot(true);
  });
  return { dot };
}
