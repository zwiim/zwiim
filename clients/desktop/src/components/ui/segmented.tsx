import { Fragment, useId, useRef, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Tooltip } from "./tooltip";

type Option<T extends string> = {
  value: T;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  reason?: string;
  /** What the option does, shown on hover. */
  title?: string;
  /** A label that may run long (a branch name): it gives way to the others and shows in full on hover. */
  long?: boolean;
  /** How many things wait on the person here: an amber count after the label, read as "n waiting on you". Nothing at 0. */
  badge?: number;
  /** Extra props on this option's button, such as the handlers of a drop target. */
  optionProps?: HTMLAttributes<HTMLButtonElement>;
};

/**
 * One choice from a few, as a radiogroup with a roving tab stop. Arrows move and choose, skipping disabled
 * options. A disabled option is `aria-disabled`, not `disabled`, so a screen reader still finds it; its
 * `reason` is read through `aria-describedby` and shown as a tooltip on hover.
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
  size = "default",
  stretch,
}: {
  value: T;
  options: Option<T>[];
  onChange(value: T): void;
  label: string;
  /** Every option off at once, as while the host is out of reach. */
  disabled?: boolean;
  /** `sm`: 24px options in 12px type, for a dense surface such as the model picker. */
  size?: "default" | "sm";
  /** Fill the row, the options sharing it equally (a switch under a sidebar's header). */
  stretch?: boolean;
}) {
  if (disabled) options = options.map((o) => ({ ...o, disabled: true }));
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const enabled = options.flatMap((o, i) => (o.disabled ? [] : [i]));
  // With every option off, the chosen one still takes Tab, so it can be read.
  const selected =
    enabled.find((i) => options[i].value === value) ?? enabled[0] ?? Math.max(0, options.findIndex((o) => o.value === value));

  const go = (index: number | undefined) => {
    if (index === undefined) return;
    onChange(options[index].value);
    refs.current[index]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent, from: number) => {
    const at = enabled.indexOf(from);
    const step = (by: number) => enabled[(at + by + enabled.length) % enabled.length];
    const target: Record<string, number | undefined> = {
      ArrowRight: step(1),
      ArrowDown: step(1),
      ArrowLeft: step(-1),
      ArrowUp: step(-1),
      Home: enabled[0],
      End: enabled[enabled.length - 1],
    };
    if (!(e.key in target)) return;
    e.preventDefault();
    if (at >= 0) go(target[e.key]);
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        // Light: an outlined track under a white, outlined chip, so the choice reads on any surface (the
        // sidebar, a card, the page) and the other options keep their contrast. Dark keeps its own look.
        "bg-secondary ring-border dark:ring-0 max-w-full items-center gap-0.5 rounded-control p-0.5 ring-1 ring-inset",
        stretch ? "flex w-full" : "inline-flex",
        // Only a label that can be cut gives way to what is beside the control.
        options.some((o) => o.long) && "min-w-0",
        size === "sm" ? "h-7" : "h-8",
      )}
    >
      {options.map((o, i) => {
        const reasonId = o.disabled && o.reason ? `${id}-${i}` : undefined;
        const button = (
          <button
            {...o.optionProps}
            ref={(n) => void (refs.current[i] = n)}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            aria-disabled={o.disabled ? true : undefined}
            aria-describedby={reasonId}
            tabIndex={i === selected ? 0 : -1}
            onClick={() => !o.disabled && onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            title={o.title ?? (o.long ? o.label : undefined)}
            className={cn(
              o.long ? "min-w-0" : "shrink-0",
              stretch && "flex-1 justify-center",
              "inline-flex items-center gap-1.5 rounded-control whitespace-nowrap transition-[background-color,color,box-shadow] duration-120 ease-std [&_svg]:size-4 [&_svg]:shrink-0",
              size === "sm" ? "h-6 px-2.5 text-xs" : "text-ui h-7 px-3",
              o.value === value
                ? "bg-popover dark:bg-background ring-border dark:ring-0 text-foreground shadow-sm ring-1"
                : "text-muted-foreground",
              o.disabled
                ? "cursor-not-allowed opacity-50"
                : o.value !== value && "hover:text-foreground",
              // Last, so what an option asks for wins over the state's colours.
              o.optionProps?.className,
            )}
          >
            {o.icon}
            {o.long ? <span className="truncate">{o.label}</span> : o.label}
            {!!o.badge && (
              <>
                <span
                  className="bg-warn/15 text-warn-text grid h-4 min-w-4 place-items-center rounded-full px-1 text-2xs font-semibold tabular-nums"
                  aria-hidden
                >
                  {o.badge}
                </span>
                <span className="sr-only">{`, ${o.badge} waiting on you`}</span>
              </>
            )}
          </button>
        );
        return (
          <Fragment key={o.value}>
            {o.disabled && o.reason ? <Tooltip content={o.reason}>{button}</Tooltip> : button}
            {reasonId && (
              <span id={reasonId} className="sr-only">
                {o.reason}
              </span>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
