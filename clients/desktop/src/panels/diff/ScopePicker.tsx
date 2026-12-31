import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { DiffScope } from "@zwiim/sdk";
import { Menu, MenuItem } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import type { ScopeChoice } from "./scope";

/** What the Diff tab compares: a button with the choice and what it is against, and a menu of the others. */
export function ScopePicker({
  scope,
  label,
  detail,
  choices,
  tight = false,
  onChange,
}: {
  scope: DiffScope;
  label: string;
  detail: string;
  choices: ScopeChoice[];
  /** In a narrow column: what it compares with is in its title and its menu, not cut off beside the name. */
  tight?: boolean;
  onChange(scope: DiffScope): void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <div className="relative min-w-0">
      <button
        ref={anchor}
        type="button"
        className={cn(
          "hover:bg-muted focus-visible:ring-ring/50 flex h-7 max-w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-control px-2 text-ui whitespace-nowrap transition-colors outline-none focus-visible:ring-2",
          open && "bg-muted",
        )}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Compare: ${label} ${detail}`.trim()}
        title={tight ? `${label} ${detail}`.trim() : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="min-w-8 truncate">{label}</span>
        {detail && !tight && <span className="text-faint min-w-0 truncate font-mono text-xs">{detail}</span>}
        <ChevronDown className="text-faint size-3 shrink-0" />
      </button>
      <Menu
        open={open}
        anchor={anchor}
        side="bottom"
        align="start"
        label="What to compare"
        className="w-72"
        onClose={() => setOpen(false)}
      >
        {choices.map((c) => (
          <MenuItem
            key={c.value}
            className="h-auto items-start py-1.5"
            aria-current={c.value === scope || undefined}
            onSelect={() => c.value !== scope && onChange(c.value)}
          >
            <span
              aria-hidden
              className={cn(
                "mt-0.5 size-3.5 shrink-0 rounded-full border",
                c.value === scope ? "border-brand border-4" : "border-border",
              )}
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span>{c.title}</span>
              <span className="text-muted-foreground truncate text-xs">{c.detail}</span>
            </span>
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}
