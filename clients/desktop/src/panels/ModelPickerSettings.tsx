import type { ReactNode } from "react";
import type { SessionMode } from "@zwiim/sdk";
import { SegmentedControl } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { MODE_MEANING, type Thinking } from "./model-picker-state";
import { MODE_LABEL } from "./OptionsBar";

const MODES: SessionMode[] = ["normal", "plan", "unattended"];

const section = "flex min-h-[38px] flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-0.5";
const label = "text-muted-foreground w-[58px] shrink-0 text-xs";
const why = "text-muted-foreground text-xs whitespace-nowrap";

/**
 * The settings under the divider: Thinking (only the levels on offer; ones the model can't use are
 * closed, with the reason), Fast where the model has it, and Mode with what the chosen one means.
 */
export function PickerSettings({
  agentName,
  thinking,
  effort,
  fast,
  mode,
  onEffort,
  onFast,
  onMode,
  children,
}: {
  agentName: string;
  thinking: Thinking;
  /** The level in effect. */
  effort: string | null;
  /** Null where the model has no fast mode. */
  fast: boolean | null;
  /** The mode in effect and the ones the agent has; null where the agent has no modes. */
  mode: { current: SessionMode; available: SessionMode[] } | null;
  onEffort(value: string): void;
  onFast(on: boolean): void;
  onMode(mode: SessionMode): void;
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
      <div className={section}>
        <span className={label}>Mode</span>
        {mode ? (
          <>
            <SegmentedControl
              size="sm"
              label="Mode"
              value={mode.current}
              options={MODES.map((m) => ({
                value: m,
                label: MODE_LABEL[m],
                disabled: !mode.available.includes(m),
                reason: mode.available.includes(m) ? undefined : `${agentName} has no ${MODE_LABEL[m]} mode`,
              }))}
              onChange={onMode}
            />
            <span className={cn(why, mode.current === "unattended" && "text-brand")}>{MODE_MEANING[mode.current]}</span>
          </>
        ) : (
          <span className={why}>Set by {agentName}</span>
        )}
      </div>
      {children}
    </div>
  );
}
