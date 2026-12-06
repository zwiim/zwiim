/**
 * The Agent UI catalog's Chart (design §6.1): bar, line, area, pie, donut,
 * scatter or radar over a list of row objects, drawn with recharts through
 * shadcn's chart parts in Zwiim's colors. Its numbers are also a table for
 * screen readers. Data that isn't rows draws an empty chart, not an error.
 */
import { useId } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  Radar,
  RadarChart,
  Scatter,
  ScatterChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";

export interface ChartSpec {
  kind: "bar" | "line" | "area" | "pie" | "donut" | "scatter" | "radar";
  title?: string;
  x: string;
  series: { field: string; label?: string }[];
  format?: "number" | "currency" | "percent";
  currency?: string;
  stacked?: boolean;
}

export const CHART_KINDS: readonly ChartSpec["kind"][] = ["bar", "line", "area", "pie", "donut", "scatter", "radar"];

/** Series colors, in order, from DESIGN.md's palette tokens. */
const COLORS = ["var(--brand)", "var(--done)", "var(--merged)", "var(--warn)", "var(--muted-foreground)"];

/** A number in the chart's format; `compact` for axis ticks (₹1.2L, 80K). */
export function formatValue(spec: Pick<ChartSpec, "format" | "currency">, locale: string, compact = false): (v: unknown) => string {
  const options: Intl.NumberFormatOptions = compact ? { notation: "compact", maximumFractionDigits: 1 } : {};
  if (spec.format === "percent") Object.assign(options, { style: "percent" });
  else if (spec.format === "currency" && spec.currency) {
    Object.assign(options, { style: "currency", currency: spec.currency, maximumFractionDigits: compact ? 1 : 0 });
  } else if (!compact) Object.assign(options, { maximumFractionDigits: 2 });
  let format: Intl.NumberFormat;
  try {
    format = new Intl.NumberFormat(locale, options);
  } catch {
    format = new Intl.NumberFormat(locale);
  }
  return (v) => (typeof v === "number" && Number.isFinite(v) ? format.format(v) : "—");
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

type Point = { x: string; xValue: number | null } & Record<string, number | string | null>;

export function Chart({ spec, data, locale }: { spec: ChartSpec; data: unknown; locale: string }) {
  const titleId = useId();
  const rows = (Array.isArray(data) ? data : []).filter(
    (r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r),
  );
  const series = (Array.isArray(spec.series) ? spec.series : []).filter((s) => s && typeof s.field === "string");
  // Keys are ours (s0, s1…), never a field name an agent chose, so they are safe in CSS and in recharts.
  const keys = series.map((_, i) => `s${i}`);
  const config: ChartConfig = Object.fromEntries(
    series.map((s, i) => [keys[i]!, { label: s.label ?? s.field, color: COLORS[i % COLORS.length] }]),
  );
  const points: Point[] = rows.map((row) => ({
    x: row[spec.x] === undefined || row[spec.x] === null ? "" : String(row[spec.x]),
    xValue: num(row[spec.x]),
    ...Object.fromEntries(series.map((s, i) => [keys[i]!, num(row[s.field])])),
  }));
  const full = formatValue(spec, locale);
  const short = formatValue(spec, locale, true);
  const empty = points.length === 0 || series.length === 0;

  return (
    <figure className="flex flex-col gap-2" aria-labelledby={spec.title ? titleId : undefined} aria-label={spec.title ? undefined : "Chart"}>
      {spec.title && (
        <figcaption id={titleId} className="text-ui font-medium">
          {spec.title}
        </figcaption>
      )}
      {empty ? (
        <p className="text-muted-foreground rounded-control border border-dashed px-3 py-6 text-center text-xs">No data to chart.</p>
      ) : (
        <ChartContainer config={config} className="h-56 w-full" aria-hidden>
          {draw(spec, points, keys, config, full, short)}
        </ChartContainer>
      )}
      {!empty && <DataTable spec={spec} points={points} keys={keys} config={config} full={full} />}
    </figure>
  );
}

const TOOLTIP_CURSOR = { strokeWidth: 1 };

// recharts' keyboard layer would make the picture a tab stop, but the picture is hidden from screen
// readers (its table speaks for it), so it stays off: no focus on something no one can hear.

function draw(
  spec: ChartSpec,
  points: Point[],
  keys: string[],
  config: ChartConfig,
  full: (v: unknown) => string,
  short: (v: unknown) => string,
) {
  const tooltip = <ChartTooltip cursor={TOOLTIP_CURSOR} content={<ChartTooltipContent format={full} />} />;
  const legend = keys.length > 1 ? <ChartLegend content={<ChartLegendContent />} /> : null;
  const axes = (
    <>
      <CartesianGrid vertical={false} />
      <XAxis dataKey="x" tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} />
      <YAxis tickLine={false} axisLine={false} width={56} tickFormatter={short} />
    </>
  );
  const stack = spec.stacked ? "stack" : undefined;
  switch (spec.kind) {
    case "line":
      return (
        <LineChart data={points} accessibilityLayer={false}>
          {axes}
          {tooltip}
          {legend}
          {keys.map((k) => (
            <Line key={k} dataKey={k} type="monotone" stroke={`var(--color-${k})`} strokeWidth={2} dot={false} isAnimationActive={false} />
          ))}
        </LineChart>
      );
    case "area":
      return (
        <AreaChart data={points} accessibilityLayer={false}>
          {axes}
          {tooltip}
          {legend}
          {keys.map((k) => (
            <Area
              key={k}
              dataKey={k}
              type="monotone"
              stackId={stack}
              stroke={`var(--color-${k})`}
              fill={`var(--color-${k})`}
              fillOpacity={0.2}
              strokeWidth={2}
              isAnimationActive={false}
            />
          ))}
        </AreaChart>
      );
    case "pie":
    case "donut": {
      // One series: its values are the slices, named by x.
      const slices = points.map((p) => ({ name: p.x, value: typeof p[keys[0]!] === "number" ? p[keys[0]!] : 0 }));
      return (
        <PieChart accessibilityLayer={false}>
          <ChartTooltip content={<ChartTooltipContent format={full} hideLabel />} />
          <Pie
            data={slices}
            dataKey="value"
            nameKey="name"
            innerRadius={spec.kind === "donut" ? "60%" : 0}
            outerRadius="85%"
            strokeWidth={2}
            stroke="var(--card)"
            isAnimationActive={false}
          >
            {slices.map((_, i) => (
              <Cell key={i} fill={COLORS[i % COLORS.length]} />
            ))}
          </Pie>
          <ChartLegend content={<SliceLegend names={slices.map((s) => s.name)} />} />
        </PieChart>
      );
    }
    case "scatter":
      return (
        <ScatterChart accessibilityLayer={false}>
          <CartesianGrid />
          <XAxis dataKey="xValue" type="number" name={spec.x} tickLine={false} axisLine={false} tickMargin={8} tickFormatter={(v) => short(v)} />
          <YAxis dataKey="y" type="number" name={keys.length === 1 ? String(config[keys[0]!]?.label ?? "") : "value"} tickLine={false} axisLine={false} width={56} tickFormatter={short} />
          {tooltip}
          {legend}
          {keys.map((k) => (
            <Scatter
              key={k}
              name={String(config[k]?.label ?? k)}
              data={points.filter((p) => p.xValue !== null && p[k] !== null).map((p) => ({ xValue: p.xValue, y: p[k] }))}
              fill={`var(--color-${k})`}
              isAnimationActive={false}
            />
          ))}
        </ScatterChart>
      );
    case "radar":
      return (
        <RadarChart data={points} accessibilityLayer={false}>
          <PolarGrid />
          <PolarAngleAxis dataKey="x" />
          {tooltip}
          {legend}
          {keys.map((k) => (
            <Radar key={k} dataKey={k} stroke={`var(--color-${k})`} fill={`var(--color-${k})`} fillOpacity={0.25} isAnimationActive={false} />
          ))}
        </RadarChart>
      );
    default:
      return (
        <BarChart data={points} accessibilityLayer={false}>
          {axes}
          {tooltip}
          {legend}
          {keys.map((k, i) => (
            <Bar
              key={k}
              dataKey={k}
              stackId={stack}
              fill={`var(--color-${k})`}
              radius={spec.stacked && i < keys.length - 1 ? 0 : [4, 4, 0, 0]}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      );
  }
}

/** A pie's legend: each slice's name in its color. */
function SliceLegend({ names }: { names: string[] }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-2">
      {names.map((name, i) => (
        <div key={`${name}-${i}`} className="flex items-center gap-1.5">
          <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: COLORS[i % COLORS.length] }} />
          {name}
        </div>
      ))}
    </div>
  );
}

/** The chart's numbers as a table, read by screen readers instead of the picture. */
function DataTable({
  spec,
  points,
  keys,
  config,
  full,
}: {
  spec: ChartSpec;
  points: Point[];
  keys: string[];
  config: ChartConfig;
  full: (v: unknown) => string;
}) {
  return (
    <table className="sr-only" aria-label={spec.title || "Chart data"} data-chart-data>
      <thead>
        <tr>
          <th>{spec.x}</th>
          {keys.map((k) => (
            <th key={k}>{config[k]?.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {points.map((p, i) => (
          <tr key={i}>
            <th>{p.x}</th>
            {keys.map((k) => (
              <td key={k}>{full(p[k])}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
