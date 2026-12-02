import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { usePresence } from "@/lib/presence";
import { cn } from "@/lib/utils";

/** How long the sheet takes to leave (`animate-sheet-out`). */
const EXIT_MS = 200;

/**
 * A sheet that slides up over the bottom of the Git tab: the commit form, or
 * a commit's details. Esc or × closes it, and `onClosed` gets focus back to
 * the row that opened it. Focus moves into it on open.
 */
export function GitSheet({
  open,
  label,
  onClose,
  children,
}: {
  open: boolean;
  label: string;
  onClose(): void;
  children: ReactNode;
}) {
  const { mounted, state } = usePresence(open, EXIT_MS);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Without preventScroll the browser scrolls the panel to the sheet, still below its foot as it
    // slides in, and the panel's clipped box stays shifted up.
    if (open) box.current?.focus({ preventScroll: true });
  }, [open]);
  if (!mounted) return null;
  return (
    <div
      ref={box}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-state={state}
      inert={!open}
      className={cn(
        "bg-background shadow-pop absolute inset-x-0 bottom-0 z-10 flex max-h-[75%] flex-col border-t outline-none",
        state === "open" ? "animate-sheet-in" : "animate-sheet-out",
      )}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <Tooltip content="Close (Esc)">
        <Button className="absolute top-2 right-2" size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </Tooltip>
      <div className="min-h-0 flex-1 overflow-auto px-4 pt-3 pb-4">{children}</div>
    </div>
  );
}
