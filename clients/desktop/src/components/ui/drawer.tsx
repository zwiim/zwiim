import { useLayoutEffect, useRef } from "react";
import { usePresence } from "@/lib/presence";
import { cn } from "@/lib/utils";
import { trapTab } from "./dialog";

/** The drawer's exit (DESIGN.md "Motion": drawers leave in 200ms). */
const EXIT_MS = 200;

/**
 * Escape belongs to something inside the drawer, not to the drawer: a field (a
 * rename cancels), an open menu, list, inline confirm or popup, or a terminal
 * (vim, less). Many of them close on a window listener, which runs after this
 * one, so they cannot claim the key first. A popup that portals out still has
 * its trigger inside, marked expanded; a disclosure (a folded row) is expanded
 * too but has no popup, and does not count. A list that is always there (the
 * Git tab's commits, `data-standing`) is not a popup either. The scrim and the
 * shortcut still close the drawer.
 */
function keepsEscape(target: Element, drawer: Element): boolean {
  if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm')) return true;
  return popupOpen(drawer);
}

/** A menu, list or inline confirm is open in `el`: Escape is that popup's. */
export function popupOpen(el: Element): boolean {
  return !!el.querySelector(
    '[role="menu"], [role="listbox"]:not([data-standing]), [role="alertdialog"], [aria-haspopup]:not([aria-haspopup="false"])[aria-expanded="true"]',
  );
}

/** What a column spreads on itself while it is a drawer. */
export type DrawerProps = Pick<
  React.ComponentProps<"aside">,
  "role" | "aria-modal" | "aria-label" | "aria-hidden" | "inert" | "tabIndex" | "className" | "style" | "onKeyDown"
> & { "data-state"?: "open" | "closed"; "data-app-shortcuts"?: "" };

/**
 * Makes a shell column (the sidebar or the right panel) a drawer while the
 * window is too narrow to dock it: the same element, so its contents keep
 * their place in the tree and their state when the window crosses a
 * breakpoint. As a drawer the column is fixed to its edge and slides in over a
 * scrim; the column spreads `props` and renders `scrim` just before itself.
 * Escape and a click on the scrim close it. Focus moves in on open, Tab
 * cycles inside, and on close focus goes back to what opened it, or to the
 * center (`[data-shell-center]`) once that is gone. Its contents stay mounted
 * while it is closed. Open, it is modal, but the shell's shortcuts still run
 * over it (`data-app-shortcuts`): ⌘B closes the sidebar's. While `enabled` is
 * false (the column docks) it adds nothing.
 */
export function useDrawer({
  open: wanted,
  enabled,
  side,
  width,
  label,
  onClose,
}: {
  open: boolean;
  enabled: boolean;
  side: "left" | "right";
  width: number;
  label: string;
  onClose(): void;
}): { ref: React.RefObject<HTMLElement | null>; props: DrawerProps; scrim: React.ReactNode } {
  const open = enabled && wanted;
  const { mounted, state } = usePresence(open, EXIT_MS);
  const ref = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);

  /** Focus leaves with the drawer: back to its opener, or to the center once that is gone. */
  function giveBack(node: HTMLElement | null) {
    const now = document.activeElement;
    // Focus that went somewhere else on its own stays there.
    if (now && now !== document.body && !node?.contains(now)) return;
    const back = opener.current;
    if (back?.isConnected && !back.closest("[inert]")) back.focus();
    else document.querySelector<HTMLElement>("[data-shell-center]")?.focus();
  }

  // In the effect, not its cleanup: React puts focus back where it was after a commit's mutations.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!open) {
      if (wasOpen.current) giveBack(node);
      wasOpen.current = false;
      return;
    }
    wasOpen.current = true;
    const active = document.activeElement;
    // A Strict Mode re-run finds focus already inside: the opener stays the one before.
    // Nothing focused (body) is no opener: closing then goes to the center.
    if (active instanceof HTMLElement && !node?.contains(active))
      opener.current = active === document.body ? null : active;
    if (!node?.contains(document.activeElement)) node?.focus();
    // Unmounted while open (its workspace went); a Strict Mode re-run keeps the node.
    return () =>
      queueMicrotask(() => {
        if (!node?.isConnected) giveBack(node);
      });
  }, [open]);

  if (!enabled) return { ref, props: {}, scrim: null };
  return {
    ref,
    scrim: mounted ? (
      <div
        className={cn(
          "animate-fade-in data-[state=closed]:animate-fade-out bg-scrim fixed inset-0 z-40",
          !open && "pointer-events-none",
        )}
        data-state={state}
        aria-hidden
        onPointerDown={onClose}
        // The press's mousedown would move focus to the page, after it went back to the opener.
        onMouseDown={(e) => e.preventDefault()}
      />
    ) : null,
    props: {
      // Only an open drawer is a dialog: closed, it is out of view and must not count as one.
      role: open ? "dialog" : undefined,
      "aria-modal": open || undefined,
      "aria-label": label,
      "aria-hidden": !open || undefined,
      inert: !open,
      "data-app-shortcuts": "",
      "data-state": state,
      tabIndex: -1,
      className: cn(
        "shadow-pop fixed inset-y-0 z-40 focus:outline-none",
        side === "left"
          ? "animate-drawer-left-in data-[state=closed]:animate-drawer-left-out left-0 border-r"
          : "animate-drawer-in data-[state=closed]:animate-drawer-out right-0 border-l",
        !mounted && "hidden",
        !open && "pointer-events-none",
      ),
      // Never wider than the window leaves room for: a strip of the center stays in view.
      style: { width, maxWidth: "calc(100vw - 48px)" },
      onKeyDown: (e) => {
        // A dialog opened from inside portals elsewhere; its keys are its own.
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (e.key === "Escape") {
          if (!e.defaultPrevented && !keepsEscape(e.target as Element, e.currentTarget)) onClose();
          return;
        }
        trapTab(e, ref.current);
      },
    },
  };
}
