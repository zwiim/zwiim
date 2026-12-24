import type { ReactNode } from "react";
import { currentMode, isFullAccess, type ModesOption } from "@zwiim/sdk";
import { SegmentedControl } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { type Thinking } from "./model-picker-state";
import { ControlSelect } from "./OptionsBar";

const section = "flex min-h-[38px] flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-0.5";
const label = "text-muted-foreground w-[58px] shrink-0 text-xs";
const why = "text-muted-foreground text-xs whitespace-nowrap";

/**
 * The settings under the divider: Thinking (only the levels on offer; ones the model can't use are
 * closed, with the reason), Fast where the model has it, and Mode: the agent's own modes, with what
 * the chosen one does in the agent's words, and Codex's Plan switch beside it.
 */
export function PickerSettings({
  thinking,
  effort,
  fast,
  modes,
  plan,
  onEffort,
  onFast,
  onMode,
  onPlan,
  children,
}: {
  thinking: Thinking;
  /** The level in effect. */
  effort: string | null;
  /** Null where the model has no fast mode. */
  fast: boolean | null;
  /** The agent's own modes, the one in effect current; null where the agent has none. */
  modes: ModesOption | null;
  /** Codex's plan switch; null without one. */
  plan: boolean | null;
  onEffort(value: string): void;
  onFast(on: boolean): void;
  onMode(value: string): void;
  onPlan(on: boolean): void;
  /** Below the settings: the question before a new chat. */
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 border-t px-3 pt-1.5 pb-2.5">
      <div className={section}>
        <span className={label}>Thinking</span>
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
      {(modes || plan != null) && (
        <div className={section}>
          <span className={label}>Mode</span>
          {modes && (
            <>
              <ControlSelect
                label="Mode"
                value={modes.current}
                options={modes.values.map((v) => ({ value: v.value, label: v.label, title: v.description ?? undefined }))}
                onChange={onMode}
                className={cn("-ml-2", isFullAccess(modes) && "text-brand has-[select:enabled]:hover:text-brand")}
              />
              {currentMode(modes)?.description && (
                <span className={cn(why, "min-w-0 truncate", isFullAccess(modes) && "text-brand")}>{currentMode(modes)!.description}</span>
              )}
            </>
          )}
          {plan != null && (
            <span className="text-muted-foreground ml-auto flex items-center gap-2 text-xs">
              <span aria-hidden>Plan</span>
              <Switch label="Plan" checked={plan} onChange={onPlan} />
            </span>
          )}
        </div>
      )}
      {children}
    </div>
  );
}
