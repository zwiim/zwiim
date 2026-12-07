// Adapted from shadcn/ui (MIT); see NOTICE.
import * as React from "react";
import * as RechartsPrimitive from "recharts";
import { cn } from "@/lib/utils";

/**
 * Each series' name and color, by its key. Colors are Zwiim tokens (`var(--brand)`), set as
 * `--color-<key>` on the chart's box, so a series draws with `var(--color-<key>)`. Keys are plain
 * identifiers (`s0`, `s1`), never a name an agent chose.
 */
export type ChartConfig = Record<string, { label?: React.ReactNode; color?: string }>;

const ChartContext = React.createContext<{ config: ChartConfig } | null>(null);

function useChart() {
  const context = React.useContext(ChartContext);
  if (!context) throw new Error("useChart must be used within a <ChartContainer />");
  return context;
}

const INITIAL_DIMENSION = { width: 320, height: 200 } as const;

/** The chart's box: recharts sized to it, its axis and grid lines in Zwiim's muted colors. */
function ChartContainer({
  className,
  children,
  config,
  style,
  initialDimension = INITIAL_DIMENSION,
  ...props
}: React.ComponentProps<"div"> & {
  config: ChartConfig;
  children: React.ComponentProps<typeof RechartsPrimitive.ResponsiveContainer>["children"];
  initialDimension?: { width: number; height: number };
}) {
  const colors = Object.fromEntries(
    Object.entries(config).flatMap(([key, item]) => (item.color ? [[`--color-${key}`, item.color]] : [])),
  ) as React.CSSProperties;
  return (
    <ChartContext.Provider value={{ config }}>
      <div
        data-slot="chart"
        className={cn(
          "text-2xs flex justify-center [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line]:stroke-border [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-layer]:outline-hidden [&_.recharts-polar-grid_line]:stroke-border [&_.recharts-polar-grid_polygon]:stroke-border [&_.recharts-polar-angle-axis-tick_text]:fill-muted-foreground [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-sector]:outline-hidden [&_.recharts-surface]:outline-hidden",
          className,
        )}
        style={{ ...colors, ...style }}
        {...props}
      >
        <RechartsPrimitive.ResponsiveContainer initialDimension={initialDimension}>{children}</RechartsPrimitive.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
}

const ChartTooltip = RechartsPrimitive.Tooltip;

type TooltipItem = { name?: unknown; dataKey?: unknown; value?: unknown; color?: string; payload?: { fill?: string } };

/** The hover card: the x label, then each series' color, name and value (written by `format`). */
function ChartTooltipContent({
  active,
  payload,
  label,
  format = (v) => (typeof v === "number" ? v.toLocaleString() : String(v)),
  hideLabel = false,
}: {
  active?: boolean;
  payload?: readonly TooltipItem[];
  label?: unknown;
  format?: (value: unknown) => string;
  hideLabel?: boolean;
}) {
  const { config } = useChart();
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-card text-2xs shadow-pop grid min-w-32 items-start gap-1.5 rounded-control border px-2.5 py-1.5">
      {!hideLabel && label !== undefined && label !== null && <div className="font-medium">{String(label)}</div>}
      <div className="grid gap-1">
        {payload.map((item, index) => {
          const key = String(item.dataKey ?? item.name ?? "value");
          return (
            <div key={index} className="flex w-full items-center gap-2">
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.payload?.fill ?? item.color }} />
              <span className="text-muted-foreground flex-1">{config[key]?.label ?? String(item.name ?? "")}</span>
              {item.value !== undefined && item.value !== null && (
                <span className="text-foreground font-medium tabular-nums">{format(item.value)}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const ChartLegend = RechartsPrimitive.Legend;

/** The series' names under the chart, each with its color. */
function ChartLegendContent({ payload }: { payload?: readonly { dataKey?: unknown; value?: unknown; color?: string }[] }) {
  const { config } = useChart();
  if (!payload?.length) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-2">
      {payload.map((item, index) => {
        const key = String(item.dataKey ?? "value");
        return (
          <div key={index} className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
            {config[key]?.label ?? String(item.value ?? "")}
          </div>
        );
      })}
    </div>
  );
}

export { ChartContainer, ChartTooltip, ChartTooltipContent, ChartLegend, ChartLegendContent };
