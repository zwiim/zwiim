import { cn } from "@/lib/utils";

const R = 4.6;
const C = 2 * Math.PI * R;

/** A small ring that fills with the share done: the Tasks button's and the chat tab's. */
export function ProgressRing({ done, total, className }: { done: number; total: number; className?: string }) {
  const share = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  return (
    <svg viewBox="0 0 12 12" className={cn("size-3.5 shrink-0", className)} aria-hidden data-testid="progress-ring">
      <circle cx="6" cy="6" r={R} fill="none" stroke="currentColor" strokeOpacity={0.2} strokeWidth={2.4} />
      <circle
        cx="6"
        cy="6"
        r={R}
        fill="none"
        className="stroke-brand ease-std transition-[stroke-dasharray] duration-300"
        strokeWidth={2.4}
        strokeLinecap="round"
        strokeDasharray={`${share * C} ${C}`}
        transform="rotate(-90 6 6)"
      />
    </svg>
  );
}
