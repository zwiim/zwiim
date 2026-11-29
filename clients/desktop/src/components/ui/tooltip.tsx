import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { usePresence } from "@/lib/presence";
import { cn } from "@/lib/utils";
import { originFor, placement, type Side } from "./popover";

/** Exit length (DESIGN.md "Motion": tooltips leave in 100ms). Matches `animate-tooltip-out`. */
const EXIT_MS = 100;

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
 * events to a disabled button; the child only gets `aria-describedby` (while the tooltip is up) and focus
 * handlers. The tooltip is rendered only while shown (and for its exit).
 */
export function Tooltip({
  content,
  children,
  side = "top",
  delay = 500,
}: {
  content: ReactNode;
  children: ReactElement<ChildProps>;
  side?: Side;
  delay?: number;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const { mounted, state } = usePresence(shown, EXIT_MS);
  const root = useRef<HTMLSpanElement>(null);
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
  const describedBy =
    [child["aria-describedby"], mounted ? id : undefined]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <span
      ref={root}
      className="relative inline-flex"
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
      {mounted && (
        <span
          id={id}
          role="tooltip"
          data-state={state}
          style={{ "--origin": originFor(side, "center") } as CSSProperties}
          className={cn(
            "bg-popover text-popover-foreground border-border rounded-control shadow-pop pointer-events-none z-50 border px-2 py-1 text-xs whitespace-nowrap",
            placement(side, "center"),
            state === "open" ? "animate-tooltip-in" : "animate-tooltip-out",
          )}
        >
          {content}
        </span>
      )}
    </span>
  );
}
