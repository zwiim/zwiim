import { useEffect, useRef, useState, type RefObject } from "react";
import { appViewClose, appViewOpen, appViewPlace, appViewSend, appViewSupported } from "@/lib/app-view-host";
import { isTauri, openLink } from "@/lib/bridge";
import { useController } from "@/lib/host-context";
import { covered, openOverlays, type Box } from "@/lib/overlays";
import { zoom } from "@/lib/prefs";
import { appBridge, type AppBridge } from "./bridge";
import { appBounds } from "./placement";

/**
 * How an app's card stands: its webview is `open` (over the slot while it
 * can be), or why it isn't: `remote` (this desktop is not on the Host's
 * computer), `unsupported` (macOS before 14), `elsewhere` (not the desktop
 * app), `failed`.
 */
export type AppViewState = "opening" | "open" | "remote" | "unsupported" | "elsewhere" | "failed";

/** A link the app asked to open, waiting on the person. */
export interface LinkAsk {
  url: string;
  decide(open: boolean): void;
}

/** The room an app gets until it says how tall it is, and its bounds. */
export const APP_HEIGHT = { initial: 360, min: 160, max: 720 } as const;

/** How many apps may be open at once. */
export const MAX_OPEN_APPS = 3;

// The apps open now, longest open first: whether each is in view, and what
// folds it.
const live: { shown(): boolean; fold(): void }[] = [];

// Keys that scroll the chat when no field has them.
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Whether `e` is the person starting to scroll `viewport`, not the chat moving itself. */
function scrollsChat(e: Event, viewport: Element): boolean {
  if (e.type === "wheel" || e.type === "touchmove") return true;
  if (e.type === "pointerdown") return e.target === viewport; // its scrollbar
  if (e instanceof KeyboardEvent && SCROLL_KEYS.has(e.key)) {
    const field = e.target instanceof HTMLElement && e.target.closest("input, textarea, select, button, [contenteditable]");
    return !field;
  }
  return false;
}

// Each app still closing, by instance: it opens again only once closed, or
// the old close would take down the new webview and proxy.
const closing = new Map<string, Promise<unknown>>();

const boxOf = (r: DOMRect): Box => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const same = (a: Box | null, b: Box | null) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

/**
 * Opens app `instanceId`'s webview while its card is mounted, talks MCP
 * Apps with it (its calls go to its connector), and keeps it
 * over `slot`, in logical window pixels, every frame it moves: out of sight
 * at the transcript's edges, under menus and dialogs, and whenever anything
 * else is drawn over the slot. A message it sends goes to `draft`. Past
 * `MAX_OPEN_APPS`, the one open longest, out of view if one is, gets `fold`;
 * so does every open app once the person starts scrolling the chat (a
 * native view can't keep up with it). Unmounted (scrolled
 * far away, the chat closed), the webview and its proxy close.
 */
export function useAppView(
  instanceId: string,
  slot: RefObject<HTMLElement | null>,
  draft: (text: string) => boolean,
  fold: () => void,
): { state: AppViewState; height: number; link: LinkAsk | null } {
  const controller = useController();
  const [state, setState] = useState<AppViewState>(() => (isTauri() ? "opening" : "elsewhere"));
  const [height, setHeight] = useState<number>(APP_HEIGHT.initial);
  const [link, setLink] = useState<LinkAsk | null>(null);
  const drafts = useRef(draft);
  drafts.current = draft;
  const folds = useRef(fold);
  folds.current = fold;
  useEffect(() => {
    if (!isTauri()) return;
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
    let frame = 0;
    let placed: Box | null = null;
    let bridge: AppBridge | null = null;
    // Folding or closing: out of sight now, not where it last was until it closes.
    let hidden = false;
    const hide = () => {
      hidden = true;
      placed = null;
      void appViewPlace(instanceId, null).catch(() => {});
    };
    const me = { shown: () => placed !== null, fold: () => folds.current() };
    live.push(me);
    if (live.length > MAX_OPEN_APPS) (live.find((a) => a !== me && !a.shown()) ?? live[0]).fold();
    const chat = slot.current?.closest("[data-transcript-viewport]");
    const onIntent = (e: Event) => {
      if (!chat || !scrollsChat(e, chat)) return;
      hide();
      folds.current();
    };
    const intents = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const type of intents) chat?.addEventListener(type, onIntent, { passive: true });
    const follow = () => {
      if (gone) return;
      const el = slot.current;
      const viewport = el?.closest("[data-transcript-viewport]");
      let next: Box | null = null;
      if (el && viewport) {
        const at = appBounds(boxOf(el.getBoundingClientRect()), boxOf(viewport.getBoundingClientRect()), openOverlays());
        const f = zoom();
        next = at && !hidden && !covered(el) ? { x: at.x * f, y: at.y * f, width: at.width * f, height: at.height * f } : null;
      }
      if (!same(next, placed)) {
        placed = next;
        void appViewPlace(instanceId, next).catch(() => {});
      }
      frame = requestAnimationFrame(follow);
    };
    const opening = (async () => {
      await closing.get(instanceId);
      if (gone) return;
      if (!(await appViewSupported())) return setState("unsupported");
      const app = await controller.openConnectorUi(instanceId);
      if (gone) return;
      if (!app.proxy) return setState("remote");
      bridge = appBridge(
        app,
        {
          send: (message) => void appViewSend(instanceId, message).catch(() => {}),
          call: async (method, params) => (await controller.callConnectorUi(instanceId, method, params)).result,
          resize: (h) => !gone && setHeight(Math.round(Math.min(APP_HEIGHT.max, Math.max(APP_HEIGHT.min, h)))),
          openLink: askLink,
          draft: (text) => !gone && drafts.current(text),
          scroll: (dy) => {
            const viewport = slot.current?.closest("[data-transcript-viewport]");
            if (gone || !viewport) return;
            // The person's own scroll, so the chat stops following the reply.
            viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: dy, bubbles: true }));
            viewport.scrollBy({ top: dy / zoom() });
          },
        },
        { theme: document.documentElement.classList.contains("dark") ? "dark" : "light" },
      );
      await appViewOpen(instanceId, app.html, app.proxy, bridge.receive);
      if (gone) return;
      setState("open");
      follow();
    })().catch(() => !gone && setState("failed"));
    return () => {
      live.splice(live.indexOf(me), 1);
      for (const type of intents) chat?.removeEventListener(type, onIntent);
      asking?.(false);
      gone = true;
      cancelAnimationFrame(frame);
      hide();
      // After an open still on its way, so none outlives the card; the app
      // gets to finish first.
      const closed = opening
        .then(() => bridge?.teardown("closed"))
        .finally(() =>
          Promise.allSettled([appViewClose(instanceId), controller.closeConnectorUi(instanceId)]),
        );
      closing.set(instanceId, closed);
      void closed.finally(() => closing.get(instanceId) === closed && closing.delete(instanceId));
    };
  }, [controller, instanceId, slot]);
  return { state, height, link };
}
