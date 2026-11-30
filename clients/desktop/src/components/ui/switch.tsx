import { cn } from "@/lib/utils";

/** An on/off setting. A native button, so Space and Enter arrive as clicks and toggle once. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
  testId,
}: {
  checked: boolean;
  onChange(on: boolean): void;
  label: string;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      data-testid={testId}
      onClick={() => onChange(!checked)}
      className={cn(
        "inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-120 ease-std disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-brand" : "bg-control-off",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-4 rounded-full shadow-sm transition-[translate,background-color] duration-150 ease-std",
          // On, the thumb takes the brand's own text color: white on the light themes' blue, ink on the dark
          // themes' pale blue, where white would be about 2.2:1.
          checked ? "bg-brand-foreground translate-x-4" : "translate-x-0 bg-white",
        )}
      />
    </button>
  );
}
