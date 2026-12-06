import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { appViewClose, appViewOpen } from "@/lib/app-view-host";
import { isTauri, openLink } from "@/lib/bridge";
import { useController, useRemoteHost } from "@/lib/host-context";
import { appBridge, type AppBridge, type DisplayMode } from "./bridge";

/**
 * How an app's card stands: its page is `open` in the card's frame, or why
 * it isn't: `elsewhere` (not the desktop app), `remote` (the Host is on
 * another computer, where apps show), `left` (its frame loaded another
 * page, so it was closed), `failed`.
 */
export type AppViewState = "opening" | "open" | "elsewhere" | "remote" | "left" | "failed";

/** A link the app asked to open, waiting on the person. */
export interface LinkAsk {
  url: string;
  decide(open: boolean): void;
}

/** The room an app gets until it says how tall it is, and its bounds. */
export const APP_HEIGHT = { initial: 360, min: 160, max: 720 } as const;

/** Whether the app shows over the window, and what changes that. */
export interface AppDisplay {
  expanded: boolean;
  setExpanded(expanded: boolean): void;
}

/** How many apps may be open at once. */
export const MAX_OPEN_APPS = 3;

// Each app open now, longest open first: what folds it, and its frame.
interface Live {
  fold(): void;
  frame: RefObject<HTMLIFrameElement | null>;
}
const live: Live[] = [];

/** Whether `frame` shows any of itself in the window. */
function inView(frame: HTMLIFrameElement | null): boolean {
  if (!frame) return false;
  const r = frame.getBoundingClientRect();
  return r.bottom > 0 && r.top < window.innerHeight;
}

// Each app still closing, by instance: it opens again only once closed, or
// the old close would drop the new page.
const closing = new Map<string, Promise<unknown>>();

/**
 * Opens app `instanceId`'s page for `frame` while its card is mounted and
 * talks MCP Apps with it over `postMessage` (its calls go to its connector).
 * A message it sends goes to `draft`. `finish` asks the app to wrap up
 * before it is folded; past `MAX_OPEN_APPS`, the one open longest that is
 * out of view gets `fold`, else the one open longest. It may ask to show over the window or back in
 * its card (`display`), and is told when that changes. Unmounted (folded,
 * the chat closed), its page is dropped.
 */
export function useAppView(
  instanceId: string,
  frame: RefObject<HTMLIFrameElement | null>,
  draft: (text: string) => boolean,
  fold: () => void,
  display: AppDisplay,
): { state: AppViewState; height: number; link: LinkAsk | null; finish(): Promise<void>; loaded(): void } {
  const controller = useController();
  const remote = useRemoteHost();
  const [state, setState] = useState<AppViewState>(() => (!isTauri() ? "elsewhere" : remote ? "remote" : "opening"));
  const [height, setHeight] = useState<number>(APP_HEIGHT.initial);
  const [link, setLink] = useState<LinkAsk | null>(null);
  const drafts = useRef(draft);
  drafts.current = draft;
  const folds = useRef(fold);
  folds.current = fold;
  const displays = useRef(display);
  displays.current = display;
  const bridged = useRef<AppBridge | null>(null);
  // The mode the app was last told; it starts inline.
  const told = useRef<DisplayMode>("inline");
  useEffect(() => {
    const mode: DisplayMode = display.expanded ? "fullscreen" : "inline";
    if (told.current === mode) return;
    told.current = mode;
    bridged.current?.displayModeChanged(mode);
  }, [display.expanded]);
  const finish = useCallback(async () => bridged.current?.teardown("closed"), []);
  // The frame loads its page once. Another load is the app taking its frame
  // somewhere else, out of its CSP: that page is never heard, and the app
  // closes.
  const loads = useRef(0);
  const loaded = useCallback(() => {
    if (++loads.current < 2) return;
    bridged.current = null;
    setState("left");
    void appViewClose(instanceId).catch(() => {});
  }, [instanceId]);
  useEffect(() => {
    if (!isTauri() || remote) return;
    let gone = false;
    // One link asked at a time: a newer ask declines the one before.
    let asking: LinkAsk["decide"] | null = null;
    const askLink = (url: string) =>
      new Promise<boolean>((resolve) => {
        asking?.(false);
        const decide = (open: boolean) => {
          if (asking !== decide) return;
          asking = null;
          if (!gone) setLink(null);
          if (open) void openLink(url).catch(() => {});
          resolve(open);
        };
        asking = decide;
        setLink({ url, decide });
      });
    const me: Live = { fold: () => folds.current(), frame };
    live.push(me);
    if (live.length > MAX_OPEN_APPS) {
      const others = live.filter((l) => l !== me);
      (others.find((l) => !inView(l.frame.current)) ?? others[0])!.fold();
    }
    // The app posts to its parent, this window; only its own frame is heard.
    const onMessage = (e: MessageEvent) => {
      const own = frame.current?.contentWindow;
      if (own && e.source === own) bridged.current?.receive(e.data);
    };
    window.addEventListener("message", onMessage);
    const opening = (async () => {
      await closing.get(instanceId);
      if (gone) return;
      const app = await controller.openConnectorUi(instanceId);
      if (gone) return;
      bridged.current = appBridge(
        app,
        {
          send: (message) => frame.current?.contentWindow?.postMessage(message, "*"),
          call: async (method, params) => (await controller.callConnectorUi(instanceId, method, params)).result,
          resize: (h) => !gone && setHeight(Math.round(Math.min(APP_HEIGHT.max, Math.max(APP_HEIGHT.min, h)))),
          openLink: askLink,
          draft: (text) => !gone && drafts.current(text),
          displayMode: (requested) => {
            if (!gone && (requested === "fullscreen" || requested === "inline")) {
              displays.current.setExpanded(requested === "fullscreen");
              return requested;
            }
            return displays.current.expanded ? "fullscreen" : "inline";
          },
        },
        { theme: document.documentElement.classList.contains("dark") ? "dark" : "light" },
      );
      await appViewOpen(instanceId, app.html, app.csp);
      if (!gone) setState("open");
    })().catch(() => !gone && setState("failed"));
    return () => {
      live.splice(live.indexOf(me), 1);
      asking?.(false);
      gone = true;
      bridged.current = null;
      window.removeEventListener("message", onMessage);
      // After an open still on its way, so none outlives the card.
      const closed = opening.finally(() => appViewClose(instanceId).catch(() => {}));
      closing.set(instanceId, closed);
      void closed.finally(() => closing.get(instanceId) === closed && closing.delete(instanceId));
    };
  }, [controller, remote, instanceId, frame, finish]);
  return { state, height, link, finish, loaded };
}
