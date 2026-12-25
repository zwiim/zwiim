import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronRight } from "lucide-react";
import { currentMode, isFullAccess, MODE_KIND, type ChoiceOption, type ModesOption } from "@zwiim/sdk";
import { Menu, MenuItem, MenuSwitch } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import { type Thinking } from "./model-picker-state";
import { modeIcon } from "./OptionsBar";

/** A setting row's fill on hover and focus, and the ring the keyboard's highlight wears (as a model row's). */
const rowState = "outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-brand focus-visible:ring-[1.5px] focus-visible:ring-inset";
/** The rows the arrows walk, in order. */
const ROW = "data-setting-row";
/** The side menu's edge to the panel (Popover's `ml-1`), its frame (border and `p-1`) and the room kept to the window. */
const SIDE_GAP = 4;
const SIDE_INSET = 5;
const SIDE_EDGE = 8;

/** Where the arrows leave the rows: past the first (`up`) or the last (`down`). */
export type Leave = "up" | "down";

/**
 * The settings under the divider, one row each in the panel's row system: Thinking ›, Mode ›, Speed › open a
 * side menu of every value (✓ on the one in effect); Fast and Codex's Plan mode are switch rows. Thinking lists
 * only the levels on offer, the ones the model can't use closed with the reason; Mode lists the agent's own
 * modes with what each does, its full-access ones last, below a rule, in brand. ↑↓ walk the rows (`onLeave`
 * past either end), → or ↵ open a side menu, ← or Esc close it, Space flips a switch.
 */
export function PickerSettings({
  thinking,
  effort,
  fast,
  speed = null,
  modes,
  plan,
  hints = null,
  bounds,
  onEffort,
  onFast,
  onSpeed = () => {},
  onMode,
  onPlan,
  onLeave,
  children,
}: {
  thinking: Thinking;
  /** The level in effect. */
  effort: string | null;
  /** Null where the model has no fast mode. */
  fast: boolean | null;
  /** The agent's own speeds for the model, the one in effect current; null where it has none. */
  speed?: ChoiceOption | null;
  /** The agent's own modes, the one in effect current; null where the agent has none. */
  modes: ModesOption | null;
  /** Codex's plan switch; null without one. */
  plan: boolean | null;
  /** The composer's keys that cycle effort and mode, shown on their rows; null where they don't apply. */
  hints?: { effort: string; mode: string } | null;
  /** The edges a side menu stays within (the chat column's); the window's without them. */
  bounds?: { left: number; right: number } | null;
  onEffort(value: string): void;
  onFast(on: boolean): void;
  onSpeed?(value: string): void;
  onMode(value: string): void;
  onPlan(on: boolean): void;
  onLeave?(at: Leave): void;
  /** Below the settings: the question before a new chat. */
  children?: ReactNode;
}) {
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.defaultPrevented) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(`[${ROW}]`)];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    // A key from a side menu is the menu's.
    if (at < 0) return;
    e.preventDefault();
    const next = at + (e.key === "ArrowDown" ? 1 : -1);
    if (next < 0 || next >= rows.length) onLeave?.(next < 0 ? "up" : "down");
    else rows[next]!.focus();
  }

  const shownMode = modes ? currentMode(modes) : null;
  const fullAccess = isFullAccess(modes);
  const ModeIcon = modeIcon(shownMode?.kind ?? null);
  const level = thinking.levels?.find((l) => l.value === effort);
  return (
    <div className="flex shrink-0 flex-col border-t px-3 py-1.5" onKeyDown={onKey}>
      {thinking.levels ? (
        <SubmenuRow
          label="Thinking"
          value={level?.label ?? effort ?? "Default"}
          hint={hints?.effort}
          bounds={bounds}
          items={thinking.levels.map((l) => ({
            value: l.value,
            label: l.label,
            detail: l.reason,
            disabled: !!l.reason,
          }))}
          current={effort}
          onPick={onEffort}
        />
      ) : (
        <div className="picker-row">
          <span className="text-foreground shrink-0">Thinking</span>
          <span className="picker-trail min-w-0">
            <span className="truncate">{thinking.note}</span>
          </span>
        </div>
      )}
      {modes && (
        <SubmenuRow
          label="Mode"
          value={shownMode?.label ?? modes.current}
          valueClass={fullAccess ? "text-brand" : shownMode?.kind === MODE_KIND.plan ? "text-plan" : undefined}
          icon={<ModeIcon aria-hidden className="size-3.5 shrink-0" />}
          hint={hints?.mode}
          bounds={bounds}
          menuClass="w-80"
          items={modes.values.map((v) => ({ value: v.value, label: v.label, detail: v.description, kind: v.kind }))}
          current={modes.current}
          onPick={onMode}
        />
      )}
      {speed && (
        <SubmenuRow
          label="Speed"
          value={speed.values.find((v) => v.value === speed.current)?.label ?? speed.current}
          bounds={bounds}
          menuClass="w-72"
          items={speed.values.map((v) => ({ value: v.value, label: v.label, detail: v.description }))}
          current={speed.current}
          onPick={onSpeed}
        />
      )}
      {fast != null && <SwitchRow label="Fast" on={fast} onChange={onFast} />}
      {plan != null && <SwitchRow label="Plan mode" on={plan} onChange={onPlan} />}
      {children}
    </div>
  );
}

/** A setting that is on or off: the row is the switch, so a click, ↵ or Space flips it and the panel stays. */
function SwitchRow({ label, on, onChange }: { label: string; on: boolean; onChange(on: boolean): void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      {...{ [ROW]: "" }}
      onClick={() => onChange(!on)}
      className={cn("picker-row", rowState)}
    >
      <span className="text-foreground">{label}</span>
      <span className="picker-trail shrink-0">
        <MenuSwitch on={on} />
      </span>
    </button>
  );
}

interface Item {
  value: string;
  label: string;
  /** What it does, or why it is closed. */
  detail: string | null;
  disabled?: boolean;
  /** A mode's kind: its icon tile, and full access apart in brand. */
  kind?: string | null;
}

/**
 * A setting with a few values: the row shows the one in effect and ›, and opens a side menu of all of them
 * beside the panel (right, or left where the right has no room), level with the row and kept on screen.
 */
function SubmenuRow({
  label,
  value,
  valueClass,
  icon,
  hint,
  bounds,
  menuClass = "w-64",
  items,
  current,
  onPick,
}: {
  label: string;
  value: string;
  valueClass?: string;
  icon?: ReactNode;
  hint?: string;
  bounds?: { left: number; right: number } | null;
  menuClass?: string;
  items: Item[];
  current: string | null;
  onPick(value: string): void;
}) {
  const [open, setOpen] = useState(false);
  /** Opened from the keyboard: focus goes to the value in effect. */
  const [keyed, setKeyed] = useState(false);
  /** Where it opens against the panel; `left` (from the panel's left edge) where neither side has room. */
  const [place, setPlace] = useState<{ side: "left" | "right"; top: number; left?: number } | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();

  function show(byKey: boolean) {
    setKeyed(byKey);
    setOpen(true);
  }

  // Beside the panel (the row's positioned box), its first item level with the row, flipped and clamped to stay in
  // view; with no room on either side (a narrow column) it lies over the panel's own right edge. A closed menu keeps
  // its place while it fades.
  useLayoutEffect(() => {
    if (!open) return;
    const row = anchor.current;
    const menu = document.getElementById(id);
    const box = row?.offsetParent?.getBoundingClientRect();
    if (!row || !menu || !box) return;
    const r = row.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    const left = (bounds?.left ?? 0) + SIDE_EDGE;
    const right = (bounds?.right ?? window.innerWidth) - SIDE_EDGE;
    const roomRight = right - box.right - SIDE_GAP;
    const roomLeft = box.left - SIDE_GAP - left;
    let top = r.top - box.top - SIDE_INSET;
    top = Math.max(top - Math.max(0, box.top + top + m.height - (window.innerHeight - SIDE_EDGE)), SIDE_EDGE - box.top);
    if (roomRight >= m.width || roomLeft >= m.width) setPlace({ side: roomRight >= m.width ? "right" : "left", top });
    else setPlace({ side: "right", top, left: Math.max(left, right - m.width) - box.left });
  }, [open, id, bounds]);

  useEffect(() => {
    if (!open || !keyed) return;
    const menu = document.getElementById(id);
    (
      menu?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ??
      menu?.querySelector<HTMLElement>('[role="menuitemradio"]:not(:disabled)')
    )?.focus();
  }, [open, keyed, id]);

  // The agent's full-access modes stand apart, below a rule.
  const apart = (i: number) => items[i]!.kind === MODE_KIND.fullAccess && i > 0 && items[i - 1]!.kind !== MODE_KIND.fullAccess;
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={`${label}: ${value}`}
        aria-haspopup="menu"
        aria-expanded={open}
        {...{ [ROW]: "" }}
        onClick={(e) => (open ? setOpen(false) : show(e.detail === 0))}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "Enter") return;
          e.preventDefault();
          show(true);
        }}
        className={cn("picker-row", rowState, open && "bg-muted")}
      >
        <span className="text-foreground shrink-0">{label}</span>
        <span className="picker-trail min-w-0">
          {hint && <span aria-hidden>{hint}</span>}
          <span className={cn("flex min-w-0 items-center gap-1.5 text-ui", valueClass)}>
            {icon}
            <span className="truncate">{value}</span>
          </span>
          <ChevronRight aria-hidden className="text-faint size-3.5 shrink-0" />
        </span>
      </button>
      <Menu
        id={id}
        open={open}
        anchor={anchor}
        side={place?.side ?? "right"}
        align="start"
        label={label}
        style={place ? { top: place.top, ...(place.left !== undefined && { left: place.left, marginLeft: 0 }) } : undefined}
        className={menuClass}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft") return;
          e.preventDefault();
          setOpen(false);
          anchor.current?.focus();
        }}
        onClose={(how) => {
          setOpen(false);
          // Tab leaves from the row, so the panel's Tab order goes on from there.
          if (how === "tab") anchor.current?.focus();
        }}
      >
        {items.map((item, i) => {
          const on = item.value === current;
          const risky = item.kind === MODE_KIND.fullAccess;
          const Icon = item.kind !== undefined ? modeIcon(item.kind) : null;
          return (
            <Fragment key={item.value}>
              {apart(i) && <div className="bg-border mx-1 my-1 h-px" role="separator" />}
              <MenuItem
                aria-label={item.label}
                checked={on}
                disabled={item.disabled}
                onSelect={() => !on && onPick(item.value)}
                className={cn(
                  Icon && item.detail && "h-auto py-1.5",
                  risky && "hover:bg-brand-soft focus-visible:bg-brand-soft",
                )}
              >
                {Icon && (
                  <span
                    aria-hidden
                    className={cn(
                      "rounded-control grid size-6 shrink-0 place-items-center",
                      risky
                        ? "bg-brand-soft text-brand"
                        : item.kind === MODE_KIND.plan
                          ? "bg-plan-soft text-plan"
                          : on
                            ? "bg-background text-foreground shadow-sm"
                            : "bg-secondary text-muted-foreground",
                    )}
                  >
                    <Icon className="size-3.5" />
                  </span>
                )}
                {Icon ? (
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={cn("truncate font-medium", risky && "text-brand")}>{item.label}</span>
                    {item.detail && <span className="text-muted-foreground truncate text-xs">{item.detail}</span>}
                  </span>
                ) : (
                  <>
                    <span className="shrink-0">{item.label}</span>
                    {item.detail && <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{item.detail}</span>}
                  </>
                )}
                <Check aria-hidden className={cn("text-brand ml-auto size-3.5 shrink-0", !on && "invisible")} />
              </MenuItem>
            </Fragment>
          );
        })}
      </Menu>
    </>
  );
}
