import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";
import { Kbd } from "./kbd";
import { Popover, type PopoverProps } from "./popover";

/*
 * Menu: a frequent Popover (`role="menu"`, no enter animation, 130ms fade-out).
 *   onClose(how: "escape" | "outside" | "select" | "tab")
 *     escape  Esc was pressed; focus is back on the anchor.
 *     outside a pointer went down away from the menu and its anchor.
 *     select  a MenuItem was chosen: focus moved to the anchor first, then its onSelect ran (so a dialog
 *             it opens returns focus to the anchor).
 *     tab     Tab or Shift+Tab was pressed in the menu; the key is not cancelled, so focus moves on.
 *   Arrow Up/Down wrap over the enabled items (menuitem and menuitemradio), Home/End jump; opened from the keyboard it focuses the
 *   first item, opened by a pointer it focuses the menu itself, so no item wears the keyboard ring.
 *   Items are out of the Tab order (`tabIndex={-1}`); only the arrows move between them.
 */

/**
 * A menu's enabled, shown items. Never hide a MenuItem with CSS (`display:none`): render it or not. A hidden item can't
 * take focus, so it would strand the keyboard; these skip `hidden` and `aria-hidden` items as a backstop.
 */
const ITEMS = [
  '[role="menuitem"]:not(:disabled):not([hidden]):not([aria-hidden="true"])',
  '[role="menuitemradio"]:not(:disabled):not([hidden]):not([aria-hidden="true"])',
].join(", ");

/** Arrow Up/Down, Home and End move focus between a menu's enabled items (the ARIA menu pattern). */
export function moveMenuFocus(e: ReactKeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const items = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>(
      ITEMS,
    ),
  );
  if (items.length === 0) return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? items.length - 1
        : e.key === "ArrowDown"
          ? (i + 1) % items.length
          : (i <= 0 ? items.length : i) - 1;
  items[next].focus();
}

// Whether the last click came from a pointer: pressing Enter or Space on a button clicks it with detail 0.
let clickedByPointer = false;
if (typeof window !== "undefined")
  window.addEventListener(
    "click",
    (e) => (clickedByPointer = e.detail > 0),
    true,
  );

/** Focus for a menu that just opened: its first item from the keyboard; from a pointer, the menu, so no item wears the keyboard ring. */
export function focusMenu(menu: HTMLElement | null) {
  (clickedByPointer
    ? menu
    : menu?.querySelector<HTMLElement>(ITEMS)
  )?.focus();
}

const MenuContext = createContext<{
  anchor: RefObject<HTMLElement | null>;
  close(): void;
} | null>(null);

export type MenuProps = Omit<PopoverProps, "frequent" | "role" | "onClose"> & {
  onClose(how: "escape" | "outside" | "select" | "tab"): void;
};

export function Menu({
  open,
  anchor,
  onClose,
  onKeyDown,
  children,
  ...rest
}: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) focusMenu(ref.current);
  }, [open]);
  return (
    <Popover
      {...rest}
      ref={ref}
      anchor={anchor}
      open={open}
      onClose={onClose}
      frequent
      role="menu"
      onKeyDown={(e) => {
        onKeyDown?.(e);
        moveMenuFocus(e);
        if (e.key === "Tab") onClose("tab");
      }}
      className={cn("flex min-w-44 flex-col gap-0.5 p-1", rest.className)}
    >
      <MenuContext.Provider value={{ anchor, close: () => onClose("select") }}>
        {children}
      </MenuContext.Provider>
    </Popover>
  );
}

export function MenuItem({
  onSelect,
  disabled,
  shortcut,
  checked,
  className,
  children,
  ...rest
}: Omit<ComponentProps<"button">, "onClick" | "role"> & {
  onSelect?(): void;
  /** A combo such as `"Mod+K"`, shown in this platform's keys by `Kbd`. */
  shortcut?: string;
  /** One of a few the menu chooses between: a `menuitemradio`, chosen or not. */
  checked?: boolean;
}) {
  const menu = useContext(MenuContext);
  return (
    <button
      type="button"
      {...rest}
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      tabIndex={-1}
      disabled={disabled}
      onClick={(e) => {
        // An item that is `aria-disabled` stays in the menu, read and focusable, and does nothing.
        if (rest["aria-disabled"]) return;
        // The menu goes inert as it closes; focus still in it would fall to body. Hand it to the trigger
        // first, so a dialog that `onSelect` opens takes the trigger as the place to return to.
        const list = e.currentTarget.closest('[role="menu"]');
        if (list?.contains(document.activeElement))
          menu?.anchor.current?.focus();
        onSelect?.();
        menu?.close();
      }}
      className={cn(
        "rounded-control text-ui hover:bg-muted focus-visible:bg-muted flex h-8 w-full items-center gap-2 px-2 text-left transition-colors duration-120 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {shortcut && <Kbd keys={shortcut} />}
    </button>
  );
}

/** A switch drawn inside a menu item, which is the control: the item toggles it. */
export function MenuSwitch({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "ml-auto inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors duration-120",
        on ? "bg-brand" : "bg-control-off",
      )}
    >
      <span
        className={cn(
          "size-3 rounded-full bg-white shadow-sm transition-[translate] duration-150",
          on ? "translate-x-3" : "translate-x-0",
        )}
      />
    </span>
  );
}
