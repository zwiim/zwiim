import { ChevronDown, ListChecks, ShieldAlert, ShieldCheck, ShieldEllipsis } from "lucide-react";
import { askFirstMode, currentMode, isFullAccess, MODE_KIND, type ModesOption, type OptionsRequest } from "@zwiim/sdk";
import { cn } from "@/lib/utils";

/** A mode's icon, by the agent's own kind: plan, auto review, full access, or anything else (untagged too). */
export function modeIcon(kind: string | null): typeof ShieldCheck {
  if (kind === MODE_KIND.plan) return ListChecks;
  if (kind === MODE_KIND.autoReview) return ShieldEllipsis;
  if (kind === MODE_KIND.fullAccess) return ShieldAlert;
  return ShieldCheck;
}

export function ControlSelect({
  label,
  value,
  disabled,
  onChange,
  options,
  className,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
  options: { value: string; label: string; title?: string; disabled?: boolean }[];
  className?: string;
}) {
  // The select itself is invisible over its label, so the control is as wide
  // as the current choice (a native select is as wide as its longest option).
  const shown = options.find((o) => o.value === value)?.label ?? value;
  return (
    <span
      className={cn(
        "text-muted-foreground has-[select:enabled]:hover:text-foreground has-[select:enabled]:hover:bg-muted has-[:focus-visible]:ring-ring/50 relative inline-flex h-7 min-w-0 items-center gap-1 rounded-md px-2 text-xs has-[select:disabled]:opacity-50 has-[:focus-visible]:ring-2",
        className,
      )}
    >
      <span className="truncate">{shown}</span>
      <ChevronDown className="size-3 shrink-0" />
      <select
        className="absolute inset-0 cursor-pointer appearance-none opacity-0 outline-none disabled:cursor-default"
        aria-label={label}
        title={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} title={o.title} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

/** Whether the agent plans before it changes anything: its plan mode, or Codex's Plan switch. */
export function isPlanning(modes: ModesOption | null, plan: boolean | null | undefined): boolean {
  return currentMode(modes)?.kind === MODE_KIND.plan || plan === true;
}

const Quiet = ({ testId, children }: { testId: string; children: string }) => (
  <p className="sr-only" role="status" data-testid={testId}>
    {children}
  </p>
);

/**
 * While the agent plans, the composer says so and offers the way out: the agent's ask-first mode, or
 * Codex's Plan switch off. The full-access note takes its place when both are on.
 */
export function PlanBanner({
  modes,
  plan,
  disabled,
  quiet = false,
  onChange,
}: {
  modes: ModesOption | null;
  plan: boolean | null | undefined;
  disabled: boolean;
  /** Only said to a screen reader: a docked composer says it with its ring and its model chip, which leads out of it too. */
  quiet?: boolean;
  onChange(request: OptionsRequest): void;
}) {
  if (!isPlanning(modes, plan) || isFullAccess(modes)) return null;
  const byMode = currentMode(modes)?.kind === MODE_KIND.plan;
  const leave: OptionsRequest | null = byMode ? (askFirstMode(modes) ? { mode_id: askFirstMode(modes)!.value } : null) : { plan: false };
  const label = byMode ? currentMode(modes)!.label : "Plan";
  const says = `${label} — the agent writes a plan for you to approve before it changes anything.`;
  if (quiet) return <Quiet testId="plan-banner">{says}</Quiet>;
  return (
    <div
      className="border-plan/25 bg-plan-soft text-plan flex items-center gap-2 rounded-t-[inherit] border-b px-3 py-1.5 text-xs"
      role="status"
      data-testid="plan-banner"
    >
      <ListChecks className="size-3.5 shrink-0" />
      <span className="flex-1">{says}</span>
      {leave && (
        <button
          type="button"
          className="rounded-sm font-medium underline-offset-2 hover:underline disabled:opacity-50"
          disabled={disabled}
          onClick={() => onChange(leave)}
        >
          Leave plan
        </button>
      )}
    </div>
  );
}

/** While the agent's full-access mode is on, the composer says so and offers the way back. */
export function FullAccessBanner({
  modes,
  disabled,
  quiet = false,
  onChange,
}: {
  modes: ModesOption | null;
  disabled: boolean;
  /** Only said to a screen reader: a docked composer says it with its ring and its model chip, which leads out of it too. */
  quiet?: boolean;
  onChange(request: OptionsRequest): void;
}) {
  if (!isFullAccess(modes)) return null;
  const label = currentMode(modes)?.label ?? "";
  const ask = askFirstMode(modes);
  const says = `${label} — the agent runs commands and edits files without asking.`;
  if (quiet) return <Quiet testId="full-access-banner">{says}</Quiet>;
  return (
    <div
      className="border-brand/30 bg-brand-soft text-brand flex items-center gap-2 rounded-t-[inherit] border-b px-3 py-1.5 text-xs"
      role="status"
      data-testid="full-access-banner"
    >
      <ShieldAlert className="size-3.5 shrink-0" />
      <span className="flex-1">{says}</span>
      {ask && (
        <button
          type="button"
          className="rounded-sm font-medium underline-offset-2 hover:underline disabled:opacity-50"
          disabled={disabled}
          onClick={() => onChange({ mode_id: ask.value })}
        >
          Ask first again
        </button>
      )}
    </div>
  );
}
