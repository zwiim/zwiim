import { useLayoutEffect, useRef, useState } from "react";
import { usePresence } from "@/lib/presence";
import { cn } from "@/lib/utils";

/** The disclosure's length (DESIGN.md "Motion": 200ms each way), as the `collapsible` utility runs it. */
const DISCLOSURE_MS = 200;

/**
 * What a row or a fold opens to. Its height eases from nothing to what it
 * holds and back over 200ms (the `collapsible` grid track), inside the row the
 * transcript measures, so the list below moves with it; under Reduce motion
 * it only fades. Mounted while open and while it closes, nothing otherwise.
 */
export function Collapse({
  open,
  id,
  className,
  children,
}: {
  open: boolean;
  id?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const { mounted } = usePresence(open, DISCLOSURE_MS);
  // Mounted closed, its closed style read, then opened before the first paint: the opening eases
  // from nothing with no frame lost waiting.
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(open);
  useLayoutEffect(() => {
    if (!open) return setShown(false);
    box.current?.getBoundingClientRect();
    setShown(true);
  }, [open]);
  if (!mounted) return null;
  return (
    <div ref={box} id={id} className={cn("collapsible", className)} data-state={open && shown ? "open" : "closed"} inert={!open}>
      <div>{children}</div>
    </div>
  );
}
