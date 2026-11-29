import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { usePresence } from "@/lib/presence";
import { cn } from "@/lib/utils";
import { trapTab } from "./dialog";

/** The drawer's exit (DESIGN.md "Motion": drawers leave in 200ms). */
const EXIT_MS = 200;

/**
 * A side column over the window, sliding in from its edge over a scrim (the
 * shell's sidebar or panel when the window is too narrow to dock it). Escape
 * and a click on the scrim close it. Focus moves in on open, Tab cycles inside,
 * and on close focus goes back to what opened it, or to the center
 * (`[data-shell-center]`) once that is gone. It renders into `body`, so the
 * shell's clipped columns cannot hide it. Its contents stay mounted while it is
 * closed, so they keep their state. It is modal, but the shell's shortcuts
 * still run over it (`data-app-shortcuts`): ⌘B closes the sidebar's.
 */
export function Drawer({
  open,
  side,
  width,
  onClose,
  className,
  children,
  ...box
}: React.ComponentProps<"div"> & { open: boolean; side: "left" | "right"; width: number; onClose(): void }) {
  const { mounted, state } = usePresence(open, EXIT_MS);
  const ref = useRef<HTMLDivElement>(null);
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
    // Unmounted while open (the shell changed mode); a Strict Mode re-run keeps the node.
    return () =>
      queueMicrotask(() => {
        if (!node?.isConnected) giveBack(node);
      });
  }, [open]);

  return createPortal(
    <div
      className={cn("fixed inset-0 z-40", !mounted && "hidden", !open && "pointer-events-none")}
      aria-hidden={!open || undefined}
      inert={!open}
    >
      <div
        className="animate-fade-in data-[state=closed]:animate-fade-out bg-scrim absolute inset-0"
        data-state={state}
        onPointerDown={onClose}
      />
      <div
        ref={ref}
        // Only an open drawer is a dialog: closed, it is out of view and must not count as one.
        role={open ? "dialog" : undefined}
        aria-modal={open || undefined}
        data-app-shortcuts=""
        tabIndex={-1}
        data-state={state}
        className={cn(
          "bg-sidebar text-sidebar-foreground border-sidebar-border shadow-pop absolute inset-y-0 flex flex-col focus:outline-none",
          side === "left"
            ? "animate-drawer-left-in data-[state=closed]:animate-drawer-left-out left-0 border-r"
            : "animate-drawer-in data-[state=closed]:animate-drawer-out right-0 border-l",
          className,
        )}
        // Never wider than the window leaves room for: a strip of the center stays in view.
        style={{ width, maxWidth: "calc(100vw - 48px)" }}
        {...box}
        onKeyDown={(e) => {
          box.onKeyDown?.(e);
          // A dialog opened from inside portals elsewhere; its keys are its own.
          if (!e.currentTarget.contains(e.target as Node)) return;
          // A terminal keeps Escape (vim, less); the scrim and the shortcut still close.
          if (e.key === "Escape" && !e.defaultPrevented && !(e.target as Element).closest(".xterm")) {
            onClose();
            return;
          }
          trapTab(e, ref.current);
        }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
