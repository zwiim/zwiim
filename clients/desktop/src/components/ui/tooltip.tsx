import {
  cloneElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { usePresence } from "@/lib/presence";
import { cn } from "@/lib/utils";
import { originFor, type Side } from "./popover";

/** Exit length (DESIGN.md "Motion": tooltips leave in 100ms). Matches `animate-tooltip-out`. */
const EXIT_MS = 100;
/** Space between the trigger and the tooltip, and the least space kept to the window's edge. */
const GAP = 4;
const MARGIN = 8;

const OPPOSITE: Record<Side, Side> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

type Box = { width: number; height: number };
type Place = { top: number; left: number; side: Side };

/** Where a tooltip of `size` goes against `trigger` (viewport coordinates): on `side`, or the opposite side
 *  when it would leave the window there, then kept `MARGIN` inside the window horizontally. */
function place(trigger: DOMRect, size: Box, wanted: Side): Place {
  const at = (side: Side) => {
    if (side === "top" || side === "bottom")
      return {
        side,
        left: trigger.left + trigger.width / 2 - size.width / 2,
        top:
          side === "top"
            ? trigger.top - GAP - size.height
            : trigger.bottom + GAP,
      };
    return {
      side,
      top: trigger.top + trigger.height / 2 - size.height / 2,
      left:
        side === "left" ? trigger.left - GAP - size.width : trigger.right + GAP,
    };
  };
  // Only the edge it is placed against decides a flip; across, it is clamped instead.
  const blocked = (p: Place) =>
    p.side === "top" || p.side === "bottom"
      ? p.top < MARGIN || p.top + size.height > window.innerHeight - MARGIN
      : p.left < MARGIN || p.left + size.width > window.innerWidth - MARGIN;
  const first = at(wanted);
  const other = at(OPPOSITE[wanted]);
  const p = blocked(first) && !blocked(other) ? other : first;
  const maxLeft = window.innerWidth - MARGIN - size.width;
  return { ...p, left: Math.max(MARGIN, Math.min(p.left, maxLeft)) };
}

type ChildProps = {
  "aria-describedby"?: string;
  onFocus?(e: FocusEvent<HTMLElement>): void;
  onBlur?(e: FocusEvent<HTMLElement>): void;
};

// Mouse focus (a click) should not pop a tooltip; keyboard focus should. Where the engine cannot say, assume keyboard.
const keyboardFocus = (el: Element) => {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
};

/**
 * A label for a control, shown after `delay` on hover and at once on keyboard focus; hidden on leave, blur,
 * press and Esc. The pointer listeners sit on a wrapping span, not the child, because WebKit sends no mouse
 * events to a disabled button (the span takes them in its place); the child only gets `aria-describedby` (while the tooltip is up) and focus
 * handlers. The tooltip is rendered only while shown (and for its exit), into `body` with fixed positioning,
 * so a panel that clips its overflow cannot cut it off; it flips to the other side at the window's edge.
 */
export function Tooltip({
  content,
  children,
  side = "top",
  delay = 500,
  className,
}: {
  content: ReactNode;
  children: ReactElement<ChildProps>;
  side?: Side;
  delay?: number;
  /** For the wrapping span, e.g. `w-full` or `flex-1` when the trigger stretches. */
  className?: string;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const { mounted, state } = usePresence(shown, EXIT_MS);
  const root = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<Place | null>(null);
  // Measured before paint: the first frame is laid out hidden, then placed against the trigger.
  useLayoutEffect(() => {
    if (!shown) return;
    const trigger = root.current?.getBoundingClientRect();
    const size = tip.current?.getBoundingClientRect();
    if (trigger && size) setPos(place(trigger, size, side));
  }, [shown, side, content]);
  useEffect(() => {
    if (!mounted) setPos(null);
  }, [mounted]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hide = () => {
    clearTimeout(timer.current);
    setShown(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!shown) return;
    // Esc always hides a shown tooltip. Only when focus is on its trigger does the tooltip also keep the key
    // from the surface around it (capture); anywhere else the key goes on to whatever has focus.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (root.current?.contains(document.activeElement)) {
        e.stopPropagation();
        e.preventDefault();
      }
      hide();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [shown]);

  const child = children.props;
  // Nothing to say (a row whose text all fits): no tooltip at all.
  const empty = content == null || content === false || content === "";
  const showing = mounted && !empty;
  const describedBy =
    [child["aria-describedby"], showing ? id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <span
      ref={root}
      // WebKit sends no pointer events to a disabled control or to its ancestors, and this span covers the
      // button exactly; letting pointers through the disabled child makes the span the hit target.
      className={cn(
        "inline-flex has-[:disabled]:cursor-not-allowed [&>:disabled]:pointer-events-none",
        className,
      )}
      onPointerEnter={() => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setShown(true), delay);
      }}
      onPointerLeave={hide}
      onPointerDown={hide}
    >
      {cloneElement(children, {
        "aria-describedby": describedBy,
        onFocus: (e) => {
          child.onFocus?.(e);
          if (keyboardFocus(e.currentTarget)) {
            clearTimeout(timer.current);
            setShown(true);
          }
        },
        onBlur: (e) => {
          child.onBlur?.(e);
          hide();
        },
      })}
      {showing &&
        createPortal(
          <span
            ref={tip}
            id={id}
            role="tooltip"
            data-state={state}
            data-side={pos?.side ?? side}
            style={
              {
                position: "fixed",
                top: pos?.top ?? 0,
                left: pos?.left ?? 0,
                visibility: pos ? undefined : "hidden",
                "--origin": originFor(pos?.side ?? side, "center"),
              } as CSSProperties
            }
            className={cn(
              "bg-popover text-popover-foreground border-border rounded-control shadow-pop pointer-events-none z-50 border px-2 py-1 text-xs whitespace-nowrap",
              state === "open" ? "animate-tooltip-in" : "animate-tooltip-out",
            )}
          >
            {content}
          </span>,
          document.body,
        )}
    </span>
  );
}
