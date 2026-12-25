import { Fragment, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { currentMode, isFullAccess, MODE_KIND, type ChoiceOption, type ModesOption } from "@zwiim/sdk";
import { Menu, MenuItem } from "@/components/ui/menu";
import { SegmentedControl } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { type Thinking } from "./model-picker-state";
import { modeIcon } from "./OptionsBar";

/** A row: its label, then its controls, which wrap in their own column, never under the label. */
const section = "flex items-start gap-x-2.5 px-2.5 py-1";
const label = "text-muted-foreground flex h-7 w-[58px] shrink-0 items-center text-xs";
const controls = "flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1";
const why = "text-muted-foreground min-w-0 text-xs";

/**
 * The settings under the divider: Thinking (only the levels on offer; ones the model can't use are
 * closed, with the reason), Fast where the model has it, Speed where the agent offers its own speeds
 * (under its names, what each does on hover), and Mode: the agent's own modes, with what
 * the chosen one does in the agent's words, and Codex's Plan switch beside it.
 */
export function PickerSettings({
  thinking,
  effort,
  fast,
  speed = null,
  modes,
  plan,
  onEffort,
  onFast,
  onSpeed = () => {},
  onMode,
  onPlan,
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
  onEffort(value: string): void;
  onFast(on: boolean): void;
  onSpeed?(value: string): void;
  onMode(value: string): void;
  onPlan(on: boolean): void;
  /** Below the settings: the question before a new chat. */
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 border-t px-3 pt-1.5 pb-2.5">
      <div className={section}>
        <span className={label}>Thinking</span>
        <div className={controls}>
          {thinking.levels ? (
            <SegmentedControl
              size="sm"
              label="Thinking"
              value={effort ?? ""}
              options={thinking.levels.map((l) => ({ value: l.value, label: l.label, disabled: !!l.reason, reason: l.reason ?? undefined }))}
              onChange={onEffort}
            />
          ) : null}
          {thinking.note && <span className={why}>{thinking.note}</span>}
          {fast != null && (
            <span className="text-muted-foreground ml-auto flex items-center gap-2 text-xs">
              <span aria-hidden>Fast</span>
              <Switch label="Fast" checked={fast} onChange={onFast} />
            </span>
          )}
        </div>
      </div>
      {speed && (
        <div className={section}>
          <span className={label}>Speed</span>
          <div className={controls}>
            <SegmentedControl
              size="sm"
              label="Speed"
              value={speed.current}
              options={speed.values.map((v) => ({ value: v.value, label: v.label, title: v.description ?? undefined }))}
              onChange={onSpeed}
            />
          </div>
        </div>
      )}
      {(modes || plan != null) && (
        <div className={section}>
          <span className={label}>Mode</span>
          <div className={controls}>
            {modes && <ModeChoice modes={modes} onMode={onMode} />}
            {plan != null && (
              <span className="text-muted-foreground ml-auto flex items-center gap-2 text-xs">
                <span aria-hidden>Plan</span>
                <Switch label="Plan" checked={plan} onChange={onPlan} />
              </span>
            )}
          </div>
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * The mode in effect, drawn like a chosen segment, and what it does in the agent's words; it opens the
 * agent's own modes, each with its description. The full-access one is in brand.
 */
function ModeChoice({ modes, onMode }: { modes: ModesOption; onMode(value: string): void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const shown = currentMode(modes);
  const full = isFullAccess(modes);
  const Icon = modeIcon(shown?.kind ?? null);
  return (
    <span className="relative flex min-w-0 flex-1 items-center gap-2.5">
      <span className="bg-secondary ring-border dark:ring-0 rounded-control inline-flex h-7 shrink-0 items-center p-0.5 ring-1 ring-inset">
        <button
          ref={anchor}
          type="button"
          aria-label={`Mode: ${shown?.label ?? modes.current}`}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn(
            "rounded-control inline-flex h-6 items-center gap-1.5 px-2.5 text-xs font-medium shadow-sm transition-colors duration-120 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            full ? "bg-brand-soft text-brand" : shown?.kind === MODE_KIND.plan ? "bg-plan-soft text-plan" : "bg-background text-foreground",
          )}
        >
          <Icon aria-hidden className="size-3.5 shrink-0" />
          {shown?.label ?? modes.current}
          <ChevronDown aria-hidden className="text-faint size-3 shrink-0" />
        </button>
      </span>
      {shown?.description && <span className={cn(why, "min-w-0 truncate", full && "text-brand")}>{shown.description}</span>}
      <Menu open={open} anchor={anchor} side="top" align="start" label="Mode" className="w-80 p-1.5" onClose={() => setOpen(false)}>
        {modes.values.map((v, i) => {
          const ItemIcon = modeIcon(v.kind);
          const risky = v.kind === MODE_KIND.fullAccess;
          const planning = v.kind === MODE_KIND.plan;
          const inUse = v.value === modes.current;
          // The agent's full-access modes stand apart, below a rule.
          const apart = risky && i > 0 && modes.values[i - 1]!.kind !== MODE_KIND.fullAccess;
          return (
            <Fragment key={v.value}>
              {apart && <div className="bg-border mx-1 my-1 h-px" role="separator" />}
              <MenuItem
                aria-label={v.label}
                aria-current={inUse || undefined}
                onSelect={() => !inUse && onMode(v.value)}
                className={cn("h-auto items-start gap-2.5 py-2", inUse && "bg-muted/60", risky && "hover:bg-brand-soft focus-visible:bg-brand-soft")}
              >
                <span
                  aria-hidden
                  className={cn(
                    "rounded-control grid size-6 shrink-0 place-items-center",
                    risky
                      ? "bg-brand-soft text-brand"
                      : planning
                        ? "bg-plan-soft text-plan"
                        : inUse
                          ? "bg-background text-foreground shadow-sm"
                          : "bg-secondary text-muted-foreground",
                  )}
                >
                  <ItemIcon className="size-3.5" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className={cn("font-medium", risky && "text-brand")}>{v.label}</span>
                  {v.description && <span className="text-muted-foreground text-xs leading-snug">{v.description}</span>}
                </span>
                {inUse && <Check aria-hidden className="text-brand mt-1 size-3.5 shrink-0" />}
              </MenuItem>
            </Fragment>
          );
        })}
      </Menu>
    </span>
  );
}
