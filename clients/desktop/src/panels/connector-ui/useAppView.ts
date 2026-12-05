import { useEffect, useState, type RefObject } from "react";
import { appViewClose, appViewOpen, appViewPlace, appViewSupported } from "@/lib/app-view-host";
import { isTauri } from "@/lib/bridge";
import { useController } from "@/lib/host-context";
import { covered, openOverlays, type Box } from "@/lib/overlays";
import { zoom } from "@/lib/prefs";
import { appBounds } from "./placement";

/**
 * How an app's card stands: its webview is `open` (over the slot while it
 * can be), or why it isn't: `remote` (this desktop is not on the Host's
 * computer), `unsupported` (macOS before 14), `elsewhere` (not the desktop
 * app), `failed`.
 */
export type AppViewState = "opening" | "open" | "remote" | "unsupported" | "elsewhere" | "failed";

const boxOf = (r: DOMRect): Box => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const same = (a: Box | null, b: Box | null) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

/**
 * Opens app `instanceId`'s webview while its card is mounted and keeps it
 * over `slot`, in logical window pixels, every frame it moves: out of sight
 * at the transcript's edges, under menus and dialogs, and whenever anything
 * else is drawn over the slot. Unmounted (scrolled
 * far away, the chat closed), the webview and its proxy close.
 */
export function useAppView(instanceId: string, slot: RefObject<HTMLElement | null>): AppViewState {
  const controller = useController();
  const [state, setState] = useState<AppViewState>(() => (isTauri() ? "opening" : "elsewhere"));
  useEffect(() => {
    if (!isTauri()) return;
    let gone = false;
    let frame = 0;
    let placed: Box | null = null;
    const follow = () => {
      if (gone) return;
      const el = slot.current;
      const viewport = el?.closest("[data-transcript-viewport]");
      let next: Box | null = null;
      if (el && viewport) {
        const at = appBounds(boxOf(el.getBoundingClientRect()), boxOf(viewport.getBoundingClientRect()), openOverlays());
        const f = zoom();
        next = at && !covered(el) ? { x: at.x * f, y: at.y * f, width: at.width * f, height: at.height * f } : null;
      }
      if (!same(next, placed)) {
        placed = next;
        void appViewPlace(instanceId, next).catch(() => {});
      }
      frame = requestAnimationFrame(follow);
    };
    const opening = (async () => {
      if (!(await appViewSupported())) return setState("unsupported");
      const app = await controller.openConnectorUi(instanceId);
      if (gone) return;
      if (!app.proxy) return setState("remote");
      await appViewOpen(instanceId, app.html, app.proxy);
      if (gone) return;
      setState("open");
      follow();
    })().catch(() => !gone && setState("failed"));
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      // After an open still on its way, so none outlives the card.
      void opening.finally(() => {
        void appViewClose(instanceId).catch(() => {});
        void controller.closeConnectorUi(instanceId).catch(() => {});
      });
    };
  }, [controller, instanceId, slot]);
  return state;
}
