/**
 * The Agent UI catalog's Chart (design §6.1): bar, line, area or pie over a
 * list of row objects, drawn as SVG in Zwiim's colors. No chart library.
 */

import { cn } from "@/lib/utils";

export interface ChartSpec {
  kind: "bar" | "line" | "area" | "pie";
  title?: string;
  x: string;
  series: { field: string; label?: string }[];
  format?: "number" | "currency" | "percent";
  currency?: string;
  stacked?: boolean;
}

/** Series colors, in order, from DESIGN.md's palette tokens. */
const COLORS = ["var(--brand)", "var(--done)", "var(--merged)", "var(--warn)", "var(--muted-foreground)"];
const W = 560;
const H = 220;
const PAD = { left: 64, right: 12, top: 10, bottom: 26 };

function formatter(spec: ChartSpec, locale: string, compact: boolean): (v: number) => string {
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
  return (v) => format.format(v);
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function Chart({ spec, data, locale }: { spec: ChartSpec; data: unknown; locale: string }) {
  if (!Array.isArray(data)) throw new Error("A chart's data is a list of rows.");
  if (!Array.isArray(spec.series) || spec.series.length === 0) throw new Error("A chart needs a series.");
  const rows = data as Record<string, unknown>[];
  const full = formatter(spec, locale, false);
  const short = formatter(spec, locale, true);
  const labelOf = (s: ChartSpec["series"][number]) => s.label ?? s.field;
  const xLabel = (row: Record<string, unknown>) => String(row?.[spec.x] ?? "");

  return (
    <figure className="flex flex-col gap-2">
      {spec.title && <figcaption className="text-ui font-medium">{spec.title}</figcaption>}
      {spec.kind === "pie" ? (
        <Pie rows={rows} spec={spec} full={full} xLabel={xLabel} />
      ) : (
        <Cartesian rows={rows} spec={spec} full={full} short={short} xLabel={xLabel} labelOf={labelOf} />
      )}
      <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {(spec.kind === "pie" ? rows.map(xLabel) : spec.series.map(labelOf)).map((label, i) => (
          <li key={`${label}-${i}`} className="flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ background: COLORS[i % COLORS.length] }} aria-hidden />
            {label}
          </li>
        ))}
      </ul>
    </figure>
  );
}

function Cartesian({
  rows,
  spec,
  full,
  short,
  xLabel,
  labelOf,
}: {
  rows: Record<string, unknown>[];
  spec: ChartSpec;
  full: (v: number) => string;
  short: (v: number) => string;
  xLabel: (row: Record<string, unknown>) => string;
  labelOf: (s: ChartSpec["series"][number]) => string;
}) {
  const stacked = !!spec.stacked && spec.kind !== "line";
  const n = rows.length;
  // Each series' top and bottom per row: stacked series sit on the ones before.
  const tops: number[][] = [];
  const bottoms: number[][] = [];
  spec.series.forEach((s, k) => {
    tops.push(rows.map((row, i) => (stacked && k > 0 ? tops[k - 1]![i]! : 0) + num(row?.[s.field])));
    bottoms.push(rows.map((_, i) => (stacked && k > 0 ? tops[k - 1]![i]! : 0)));
  });
  const all = tops.flat();
  const max = Math.max(0, ...all);
  const min = Math.min(0, ...all);
  const span = max - min || 1;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + plotH - ((v - min) / span) * plotH;
  const band = plotW / Math.max(n, 1);
  const xAt = (i: number) =>
    spec.kind === "bar" ? PAD.left + band * (i + 0.5) : PAD.left + (n <= 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const ticks = [0, 1, 2, 3, 4].map((t) => min + (span * t) / 4);
  const every = Math.max(1, Math.ceil(n / 8));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={spec.title ?? "Chart"}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth={1} />
          <text x={PAD.left - 6} y={y(t)} textAnchor="end" dominantBaseline="middle" className="fill-muted-foreground text-2xs">
            {short(t)}
          </text>
        </g>
      ))}
      {rows.map((row, i) =>
        i % every === 0 || i === n - 1 ? (
          <text key={i} x={xAt(i)} y={H - 8} textAnchor="middle" className="fill-muted-foreground text-2xs">
            {xLabel(row)}
          </text>
        ) : null,
      )}
      {spec.series.map((s, k) => {
        const color = COLORS[k % COLORS.length];
        const label = labelOf(s);
        const value = (i: number) => num(rows[i]?.[s.field]);
        if (spec.kind === "bar") {
          const width = stacked ? band * 0.6 : (band * 0.7) / spec.series.length;
          const left = (i: number) =>
            stacked ? xAt(i) - width / 2 : xAt(i) - (band * 0.7) / 2 + width * k;
          return (
            <g key={s.field}>
              {rows.map((row, i) => (
                <rect
                  key={i}
                  x={left(i)}
                  y={Math.min(y(tops[k]![i]!), y(bottoms[k]![i]!))}
                  width={Math.max(width, 1)}
                  height={Math.abs(y(bottoms[k]![i]!) - y(tops[k]![i]!))}
                  fill={color}
                  rx={2}
                >
                  <title>{`${xLabel(row)} · ${label}: ${full(value(i))}`}</title>
                </rect>
              ))}
            </g>
          );
        }
        const points = rows.map((_, i) => `${xAt(i)},${y(tops[k]![i]!)}`);
        const base = rows.map((_, i) => `${xAt(i)},${y(bottoms[k]![i]!)}`).reverse();
        return (
          <g key={s.field}>
            {spec.kind === "area" && (
              <path d={`M${[...points, ...base].join("L")}Z`} fill={color} fillOpacity={0.18} stroke="none" />
            )}
            <polyline points={points.join(" ")} fill="none" stroke={color} strokeWidth={2} />
            {rows.map((row, i) => (
              <circle key={i} cx={xAt(i)} cy={y(tops[k]![i]!)} r={n > 40 ? 0 : 2.5} fill={color}>
                <title>{`${xLabel(row)} · ${label}: ${full(value(i))}`}</title>
              </circle>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

function Pie({
  rows,
  spec,
  full,
  xLabel,
}: {
  rows: Record<string, unknown>[];
  spec: ChartSpec;
  full: (v: number) => string;
  xLabel: (row: Record<string, unknown>) => string;
}) {
  const field = spec.series[0]!.field;
  const values = rows.map((row) => Math.max(0, num(row?.[field])));
  const total = values.reduce((a, b) => a + b, 0) || 1;
  const r = 90;
  const c = { x: W / 2, y: H / 2 };
  let angle = -Math.PI / 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={cn("w-full")} role="img" aria-label={spec.title ?? "Chart"}>
      {values.map((v, i) => {
        const start = angle;
        const sweep = (v / total) * Math.PI * 2;
        angle += sweep;
        const end = start + Math.min(sweep, Math.PI * 2 - 1e-6);
        const p = (a: number) => `${c.x + r * Math.cos(a)},${c.y + r * Math.sin(a)}`;
        return (
          <path
            key={i}
            d={`M${c.x},${c.y}L${p(start)}A${r},${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${p(end)}Z`}
            fill={COLORS[i % COLORS.length]}
            stroke="var(--card)"
            strokeWidth={1}
          >
            <title>{`${xLabel(rows[i]!)}: ${full(v)}`}</title>
          </path>
        );
      })}
    </svg>
  );
}
