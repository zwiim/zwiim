import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Plus } from "lucide-react";
import type { AgentSummary } from "@zwiim/sdk";
import { AgentIcon } from "@/components/AgentIcon";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** The fade on whichever side of the chip row has more (28px). */
const FADE = {
  left: "linear-gradient(to right, transparent, #000 28px)",
  right: "linear-gradient(to left, transparent, #000 28px)",
  both: "linear-gradient(to right, transparent, #000 28px, #000 calc(100% - 28px), transparent)",
};

export function reasonText(reason: string | null): string {
  return reason ? reason.replace(/_/g, " ") : "unavailable";
}

const ring = "focus-visible:ring-ring/50 outline-none focus-visible:ring-2";
const chip = cn(
  ring,
  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control text-xs transition-[background-color,color,scale] duration-150 ease-out active:scale-[.96]",
);

/**
 * The agents as one row of chips (icon + name), the browsed one brand-soft. More than fit scroll
 * sideways (a mouse wheel scrolls it too) with no scrollbar and a fade on the side with more; the
 * picked chip scrolls into view. "+" stays pinned at the end.
 */
export function AgentChips({
  agents,
  view,
  inUse,
  chipEls,
  onSelect,
  onManage,
}: {
  agents: AgentSummary[];
  view: string;
  inUse: string;
  chipEls: RefObject<Record<string, HTMLButtonElement | null>>;
  onSelect(agent: string): void;
  /** Opens where agents are added and managed; no "+" without it. */
  onManage?: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState<keyof typeof FADE | null>(null);
  const measure = () => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setFade(left && right ? "both" : left ? "left" : right ? "right" : null);
  };
  useLayoutEffect(measure);
  // A wheel that scrolls up and down moves the row sideways; React's wheel listener is passive.
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  useEffect(() => {
    chipEls.current[view]?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [view, chipEls]);

  return (
    <div className="flex items-center gap-1 px-0.5 pb-2">
      <div
        ref={row}
        role="group"
        aria-label="Agents"
        onScroll={measure}
        className="flex min-w-0 flex-1 gap-1 overflow-x-auto overscroll-x-contain scroll-px-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-fade={fade ?? undefined}
        style={fade ? { maskImage: FADE[fade], WebkitMaskImage: FADE[fade] } : undefined}
      >
        {agents.map((a) => {
          const on = a.agent === view;
          const button = (
            <button
              key={a.agent}
              ref={(el) => {
                chipEls.current[a.agent] = el;
              }}
              type="button"
              aria-pressed={on}
              aria-label={`${a.name}${a.available ? "" : `, ${reasonText(a.reason)}`}${a.agent === inUse ? ", in use" : ""}`}
              onClick={() => onSelect(a.agent)}
              className={cn(
                chip,
                "pr-2.5 pl-1.5",
                on ? "bg-brand-soft text-brand font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {/* An unavailable agent dims its icon only: its name stays readable (4.5:1), its reason on hover. */}
              <span className={cn("inline-flex", !a.available && "opacity-40 grayscale")}>
                <AgentIcon agent={a.agent} name={a.name} size={18} />
              </span>
              {a.name}
            </button>
          );
          return a.available ? (
            button
          ) : (
            <Tooltip key={a.agent} content={`${a.name} · ${reasonText(a.reason)}`}>
              {button}
            </Tooltip>
          );
        })}
      </div>
      {onManage && (
        <Tooltip content="Add or manage agents">
          <button
            type="button"
            aria-label="Add or manage agents"
            onClick={onManage}
            className={cn(chip, "text-muted-foreground hover:bg-muted hover:text-foreground w-7 justify-center")}
          >
            <Plus aria-hidden className="size-3.5" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}
