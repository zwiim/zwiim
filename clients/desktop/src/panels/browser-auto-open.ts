// The Browser opening itself when an agent opens a page (spec 7.4.4). Only a
// new tab of the session on screen counts, opened while its agent works;
// a navigation never does, so nothing flickers mid-turn.

import { useEffect, useRef, useState, type RefObject } from "react";
import { isSessionWorking, sessionTabs } from "@zwiim/sdk";
import { useController, useHost } from "@/lib/host-context";
import { usePanelBusy } from "@/lib/panel-busy";
import { browserAutoOpen, type BrowserAutoOpen } from "@/lib/prefs";
import { PIP_DONE_MS, type PipState } from "@/panels/BrowserPip";

/**
 * What a new agent tab does: open the closed panel on Browser, switch the
 * open panel to it, show it small (the picture-in-picture and a dot on the
 * Browser tab), or nothing.
 */
/** How long "Hidden for this tab" stays after ×. */
const NOTE_MS = 2200;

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

function useSessionWorking(workspaceId: string, sessionId: string | null): boolean {
  return useHost((s) => {
    const summary = sessionId ? s.sessionsByWorkspace[workspaceId]?.find((x) => x.session_id === sessionId) : undefined;
    return summary ? isSessionWorking(summary, s.sessions[summary.session_id]) : false;
  });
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
  const working = useSessionWorking(workspaceId, sessionId);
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
 * agent tab does, keeps the dot on the Browser tab until it is shown, and
 * keeps the picture-in-picture (spec 7.4.5).
 *
 * The picture-in-picture starts with the tab, follows the agent to its other
 * tabs, and hides while the Browser tab is on screen; leaving the Browser
 * while the agent is still at work brings it back. When the agent closes the
 * tab or its turn ends it shows "Done" for PIP_DONE_MS, then goes. × hides
 * it for that tab only.
 */
export function useBrowserAutoOpen({
  workspaceId,
  sessionId,
  panel,
  shown,
  onBrowser,
  docked,
  onShow,
  parked = false,
  browserShown = false,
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
  /** The Editor has the panel's place: a new page only sets the dot, and shows no picture over the code. */
  parked?: boolean;
  /** Parked, the browser is on screen as the Editor's tab. */
  browserShown?: boolean;
}) {
  const controller = useController();
  useEffect(() => controller.watchBrowser(), [controller]);
  const busy = usePanelBusy(panel);
  const [dot, setDot] = useState(false);
  const [pip, setPip] = useState<PipState | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState(false);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(false), NOTE_MS);
    return () => clearTimeout(t);
  }, [note]);
  const onScreen = parked ? browserShown : shown && onBrowser;
  useEffect(() => {
    if (onScreen) setDot(false);
  }, [onScreen]);
  useEffect(() => {
    setDot(false);
    setPip(null);
    setHidden(new Set());
  }, [sessionId]);
  useEffect(() => {
    if (parked) setPip(null);
  }, [parked]);
  useAgentNewTab(workspaceId, sessionId, (tabId) => {
    if (parked) return void (!browserShown && browserAutoOpen() !== "off" && setDot(true));
    const action = autoOpenAction({ setting: browserAutoOpen(), shown, onBrowser, busy: busy(), docked });
    if (action === "none") return;
    if (sessionId) setPip({ workspaceId, sessionId, tabId, small: false, done: false });
    if (action === "small") setDot(true);
    else onShow(tabId);
  });

  // The agent moving to another of the session's tabs takes the picture with it.
  const agentTab = useHost((s) => {
    const a = s.browser.agentTab;
    if (!a || !sessionId) return null;
    return sessionTabs(s.browser, sessionId).some((t) => t.tab_id === a.tab_id) ? a.tab_id : null;
  });
  useEffect(() => {
    if (agentTab) setPip((p) => (p && !p.done && p.tabId !== agentTab ? { ...p, tabId: agentTab } : p));
  }, [agentTab]);
  // The agent at work in one of the session's tabs, a new one or not, starts
  // the picture too: it shows whenever the Browser tab is not on screen.
  const working = useSessionWorking(workspaceId, sessionId);
  const agentSeq = useHost((s) => s.browser.agentTab?.seq ?? 0);
  const lastSeq = useRef(agentSeq);
  useEffect(() => {
    if (agentSeq <= lastSeq.current) return;
    lastSeq.current = agentSeq;
    if (parked || !agentTab || !sessionId || !working || browserAutoOpen() === "off") return;
    setPip((p) => (p && !p.done ? p : { workspaceId, sessionId, tabId: agentTab, small: false, done: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentSeq]);
  // The tab closed, or the turn over: "Done", then gone.
  const open = useHost((s) => !!pip && s.browser.tabs.some((t) => t.tab_id === pip.tabId));
  useEffect(() => {
    if (pip && !pip.done && (!open || !working)) setPip({ ...pip, done: true });
  }, [pip, open, working]);
  const done = !!pip?.done;
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setPip(null), PIP_DONE_MS);
    return () => clearTimeout(t);
  }, [done]);

  return {
    dot,
    /** The picture-in-picture while it shows; null when hidden or gone. */
    // Until the reset above lands, another chat's picture never shows (nor streams).
    pip: pip && pip.sessionId === sessionId && !onScreen && !hidden.has(pip.tabId) ? pip : null,
    shrink: () => setPip((p) => p && { ...p, small: true }),
    grow: () => setPip((p) => p && { ...p, small: false }),
    hide: (tabId: string) => {
      setHidden((h) => new Set([...h, tabId]));
      setNote(true);
    },
    /** Said for a moment after × hid it. */
    note: note ? "Hidden for this tab. The Browser tab still shows it." : null,
  };
}
