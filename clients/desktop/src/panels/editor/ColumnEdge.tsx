import { DRAG_TO_RESIZE } from "@/constants";
import { useRef } from "react";
import { cn } from "@/lib/utils";

const STEP = 16;

/** The edge that sizes one of the Editor's columns: dragged, or moved with the arrow keys. */
export function ColumnEdge({
  label,
  value,
  min,
  max,
  grows,
  className,
  style,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  /** The way the edge moves to widen its column. */
  grows: "right" | "left";
  className?: string;
  style?: React.CSSProperties;
  onChange(width: number): void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const way = grows === "right" ? 1 : -1;
  const set = (width: number) => onChange(Math.min(max, Math.max(min, width)));
  return (
    <div
      className={cn("hover:bg-sidebar-border focus-visible:bg-sidebar-border w-2 cursor-col-resize transition-colors", className)}
      style={style}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={DRAG_TO_RESIZE}
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" ? STEP : e.key === "ArrowLeft" ? -STEP : 0;
        if (!step) return;
        e.preventDefault();
        set(value + step * way);
      }}
      onPointerDown={(e) => {
        drag.current = { x: e.clientX, width: value };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => drag.current && set(drag.current.width + (e.clientX - drag.current.x) * way)}
      onPointerUp={() => {
        drag.current = null;
      }}
    />
  );
}
