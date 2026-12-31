import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./button";

/** The exit animation's length (DESIGN.md "Motion": dialogs leave in 150ms). */
const EXIT_MS = 150;

/** What a `DialogHeader` tells its dialog: it is there (so it labels the dialog), and whether it has a description. */
type HeaderState = { description: boolean } | null;
const DialogContext = createContext<{
  titleId: string;
  descriptionId: string;
  setHeader(header: HeaderState): void;
  dismissible: boolean;
  onClose(): void;
} | null>(null);

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** `box` is the open modal shown last, so the one on top: exit copies and closed drawers are not open. */
function topmost(box: HTMLElement | null): boolean {
  const open = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].filter(
    (m) => !m.closest('[aria-hidden="true"], [inert]'),
  );
  return open.at(-1) === box;
}

/** Keeps Tab and ⇧Tab cycling inside `box`, a modal surface (a dialog or a drawer). */
export function trapTab(e: React.KeyboardEvent, box: HTMLElement | null): void {
  if (e.key !== "Tab" || e.defaultPrevented) return;
  const items = [...(box?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(
    (el) => !el.hidden && el.getClientRects().length > 0,
  );
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) {
    e.preventDefault();
    return;
  }
  if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

/**
 * A centered modal over the window: the scrim fades, the panel pops. Escape and
 * a click on the scrim close it unless `dismissible` is false (an action is
 * running). Focus moves in on open, Tab cycles inside, and focus goes back to
 * what had it once the dialog is gone. It renders into `body`, so no ancestor
 * stacking context or transform can trap it under the page. The parent unmounts it to close; a
 * still copy of it then plays the exit, so `onClose` stays immediate. An `instant` dialog (one
 * opened many times a day, like the palette) shows at once; only its close fades. One that changes
 * how the window looks as it is used stands `aside`, at its trailing edge, and the window is not dimmed.
 */
export function Dialog({
  onClose,
  dismissible = true,
  instant = false,
  aside = false,
  className,
  children,
  ...panel
}: React.ComponentProps<"div"> & { onClose(): void; dismissible?: boolean; instant?: boolean; aside?: boolean }) {
  const overlay = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [header, setHeader] = useState<HeaderState>(null);
  const box = useRef<HTMLDivElement>(null);
  // Read while rendering: by the first effect an autoFocus field already has focus.
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  const latest = useRef({ onClose, dismissible });
  latest.current = { onClose, dismissible };

  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Of stacked dialogs (the palette over Settings), only the top one closes.
      if (e.key === "Escape" && latest.current.dismissible && topmost(box.current)) latest.current.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useLayoutEffect(() => {
    const node = overlay.current;
    return () => {
      // A Strict Mode re-run keeps the node; only a real close removes it.
      queueMicrotask(() => {
        if (!node || node.isConnected) return;
        if (opener?.isConnected && (document.activeElement === document.body || document.activeElement === null)) {
          opener.focus();
        }
        // Its exit plays from a copy; under reduced motion the swapped tokens make that a fade (DESIGN.md "Motion").
        const ghost = node.cloneNode(true) as HTMLElement;
        ghost.setAttribute("aria-hidden", "true");
        ghost.setAttribute("data-dialog-ghost", "");
        ghost.inert = true;
        ghost.style.pointerEvents = "none";
        ghost.querySelectorAll("[data-state]").forEach((el) => el.setAttribute("data-state", "closed"));
        // A copy to look at only: no ids or test ids that would name it alongside the page's own.
        [ghost, ...ghost.querySelectorAll("[id], [data-testid]")].forEach((el) => {
          el.removeAttribute("id");
          el.removeAttribute("data-testid");
        });
        ghost.setAttribute("data-state", "closed");
        document.body.appendChild(ghost);
        setTimeout(() => ghost.remove(), EXIT_MS);
      });
    };
  }, [opener]);

  return (
    <DialogContext.Provider value={{ titleId, descriptionId, setHeader, dismissible, onClose }}>
      {createPortal(
    <div
      ref={overlay}
      className={cn(
        "fixed inset-0 z-50 grid place-items-center p-6",
        aside ? "justify-items-end" : "bg-scrim",
        instant ? "data-[state=closed]:animate-fade-out" : "presence-fade",
      )}
      data-state="open"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && dismissible) onClose();
      }}
      // A press on the scrim itself would move focus to the page, away from the dialog or its opener.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) e.preventDefault();
      }}
    >
      <div
        ref={box}
        className={cn(
          "bg-popover text-foreground ring-border shadow-pop data-[state=closed]:animate-dialog-out flex w-full flex-col rounded-dialog ring-1 focus:outline-none",
          !instant && "animate-dialog-in",
          className,
        )}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        data-state="open"
        aria-labelledby={header && !panel["aria-label"] ? titleId : undefined}
        aria-describedby={header?.description ? descriptionId : undefined}
        {...panel}
        onKeyDown={(e) => {
          panel.onKeyDown?.(e);
          trapTab(e, box.current);
        }}
      >
        {children}
      </div>
    </div>,
    document.body,
  )}
    </DialogContext.Provider>
  );
}

/**
 * The dialog's one header: the title (which labels the dialog), an optional line under it, and the
 * close button, always top-right. The button closes through the dialog's `onClose` unless given its own,
 * and is disabled while the dialog is not `dismissible`.
 */
export function DialogHeader({ title, description, onClose }: { title: string; description?: string; onClose?(): void }) {
  const dialog = useContext(DialogContext);
  const setHeader = dialog?.setHeader;
  const hasDescription = Boolean(description);
  useLayoutEffect(() => {
    setHeader?.({ description: hasDescription });
    return () => setHeader?.(null);
  }, [setHeader, hasDescription]);
  return (
    <div className="flex items-start justify-between gap-3 p-4 pb-0">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id={dialog?.titleId} className="text-lg font-semibold">
          {title}
        </h2>
        {description && (
          <p id={dialog?.descriptionId} className="text-muted-foreground text-ui">
            {description}
          </p>
        )}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Close"
        disabled={dialog ? !dialog.dismissible : false}
        onClick={onClose ?? dialog?.onClose}
      >
        <X />
      </Button>
    </div>
  );
}
