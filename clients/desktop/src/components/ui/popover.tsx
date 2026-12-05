import {
  useEffect,
  useImperativeHandle,
  useRef,
  type AriaRole,
  type CSSProperties,
  type ComponentProps,
  type RefObject,
} from "react";
import { usePresence } from "@/lib/presence";
import { cn } from "@/lib/utils";

export type Side = "top" | "bottom" | "left" | "right";
export type Align = "start" | "center" | "end";

/** Exit length of a popover and a frequent menu (DESIGN.md "Motion": 130ms). Matches `animate-popover-out` / `animate-menu-out`. */
const EXIT_MS = 130;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const PLACE: Record<Side, string> = {
  bottom: "top-full mt-1",
  top: "bottom-full mb-1",
  right: "left-full ml-1",
  left: "right-full mr-1",
};
const ALIGN_ACROSS: Record<"x" | "y", Record<Align, string>> = {
  x: { start: "left-0", center: "left-1/2 -translate-x-1/2", end: "right-0" },
  y: { start: "top-0", center: "top-1/2 -translate-y-1/2", end: "bottom-0" },
};

/** Where a surface grows from: the edge facing its anchor, at the aligned end (bottom + start is "top left"). */
export function originFor(side: Side, align: Align): string {
  const facing = { bottom: "top", top: "bottom", right: "left", left: "right" }[
    side
  ];
  const vertical = side === "top" || side === "bottom";
  const across =
    align === "center"
      ? "center"
      : vertical
        ? align === "start"
          ? "left"
          : "right"
        : align === "start"
          ? "top"
          : "bottom";
  return `${facing} ${across}`;
}

/** The nearest box above `el` that cuts off what overflows it (a scroll area, a panel), or the window's. */
export function clipBox(el: Element): DOMRect {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") return at.getBoundingClientRect();
  }
  return new DOMRect(0, 0, window.innerWidth, window.innerHeight);
}

/** The classes that put a surface against an anchor: render it inside the `relative` box that hugs the anchor. */
export function placement(side: Side, align: Align): string {
  const vertical = side === "top" || side === "bottom";
  return cn("absolute", PLACE[side], ALIGN_ACROSS[vertical ? "x" : "y"][align]);
}

export type PopoverProps = Omit<ComponentProps<"div">, "role" | "children"> & {
  open: boolean;
  /** `escape`: Esc was pressed (focus is back on the anchor); `outside`: a pointer went down away from both. */
  onClose(how: "escape" | "outside"): void;
  /** The control that opens it. Render the popover as its sibling, inside the same `relative` box. */
  anchor: RefObject<HTMLElement | null>;
  side?: Side;
  align?: Align;
  /** A surface opened many times a day (a menu): it appears at once and only fades out. */
  frequent?: boolean;
  /** Its accessible name. */
  label: string;
  role?: AriaRole;
  children?: React.ReactNode;
};

/**
 * A surface anchored to a control, with no portal: absolute in the anchor's positioned parent. Esc closes it
 * and returns focus to the anchor; a press anywhere outside it and the anchor closes it without taking focus
 * from what was pressed. A closed popover stays mounted, inert, while its exit plays. The parent owns `open`.
 */
export function Popover({
  open,
  onClose,
  anchor,
  side = "bottom",
  align = "start",
  frequent = false,
  label,
  role = "dialog",
  className,
  style,
  onKeyDown,
  ref,
  children,
  ...rest
}: PopoverProps) {
  const own = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => own.current as HTMLDivElement);
  const presence = usePresence(open, EXIT_MS);
  const latest = useRef(onClose);
  latest.current = onClose;

  // A popover that is not a menu takes focus when it opens (a click does not focus a button in WebKit, and
  // Esc follows focus): the first focusable thing in it, else the popover itself. A Menu does its own.
  useEffect(() => {
    const box = own.current;
    if (!open || frequent || !box || box.contains(document.activeElement))
      return;
    (box.querySelector<HTMLElement>(FOCUSABLE) ?? box).focus();
  }, [open, frequent]);

  // Esc belongs to the surface that has focus: a key pressed in the popover or on its anchor closes it and
  // goes no further, so an enclosing dialog or popover stays open and a key pressed elsewhere is not taken.
  useEffect(() => {
    if (!open) return;
    const onAnchorKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      latest.current("escape");
      anchor.current?.focus();
    };
    const onDown = (e: Event) => {
      const target = e.target as Node;
      if (own.current?.contains(target) || anchor.current?.contains(target))
        return;
      latest.current("outside");
    };
    const trigger = anchor.current;
    trigger?.addEventListener("keydown", onAnchorKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      trigger?.removeEventListener("keydown", onAnchorKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [open, anchor]);

  if (!presence.mounted) return null;
  const closed = presence.state === "closed";
  return (
    <div
      {...rest}
      ref={own}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        e.preventDefault();
        latest.current("escape");
        anchor.current?.focus();
      }}
      role={role}
      aria-label={label}
      tabIndex={-1}
      data-state={presence.state}
      // Native views over the page (an MCP App) keep out of its way.
      data-overlay=""
      aria-hidden={closed || undefined}
      inert={closed}
      style={{ ...style, "--origin": originFor(side, align) } as CSSProperties}
      className={cn(
        "bg-popover text-popover-foreground border-border rounded-popover shadow-pop z-30 border outline-none",
        placement(side, align),
        closed
          ? frequent
            ? "animate-menu-out pointer-events-none"
            : "animate-popover-out pointer-events-none"
          : !frequent && "animate-popover-in",
        className,
      )}
    >
      {children}
    </div>
  );
}
