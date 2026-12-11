/**
 * A Chart's spec and its rows as points, for any drawing. Data that isn't
 * rows makes no points: an empty chart, not an error.
 */

import { CHART_KINDS } from "./constants";
import { displayValue } from "./functions";
import { resolve } from "./store";
import type { A2uiComponent, Scope, SurfaceState } from "./types";

export interface ChartSpec {
  kind: (typeof CHART_KINDS)[number];
  title?: string;
  x: string;
  series: { field: string; label?: string }[];
  format?: "number" | "currency" | "percent";
  currency?: string;
  stacked?: boolean;
}

/** A Chart component's spec, its values worked out. An unknown kind draws as bars. */
export function chartSpec(c: A2uiComponent, state: SurfaceState, scope?: Scope): ChartSpec {
  // A prop the agent set reads as text, "" when it has no value; one it left out stays out.
  const text = (name: string) => {
    if (c[name] === undefined) return undefined;
    const v = resolve(c[name], state, scope);
    return v === undefined || v === null ? "" : displayValue(v);
  };
  return {
    kind: CHART_KINDS.includes(c.kind as ChartSpec["kind"]) ? (c.kind as ChartSpec["kind"]) : "bar",
    title: text("title"),
    x: String(c.x),
    series: c.series as ChartSpec["series"],
    format: c.format as ChartSpec["format"],
    currency: text("currency"),
    stacked: c.stacked === true,
  };
}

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

/** One row as a point: its x as text and as a number, and each series' value under its key. */
export type ChartPoint = { x: string; xValue: number | null } & Record<string, number | string | null>;

export interface ChartSeries {
  /** Ours (s0, s1…), never a field name an agent chose, so safe as a key anywhere. */
  key: string;
  label: string;
}

/** The series that name a field, and each row of `data` that is an object as a point. */
export function chartPoints(spec: ChartSpec, data: unknown): { series: ChartSeries[]; points: ChartPoint[] } {
  const rows = (Array.isArray(data) ? data : []).filter(
    (r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r),
  );
  const named = (Array.isArray(spec.series) ? spec.series : []).filter((s) => s && typeof s.field === "string");
  const series = named.map((s, i) => ({ key: `s${i}`, label: s.label ?? s.field }));
  const points: ChartPoint[] = rows.map((row) => ({
    x: row[spec.x] === undefined || row[spec.x] === null ? "" : String(row[spec.x]),
    xValue: num(row[spec.x]),
    ...Object.fromEntries(named.map((s, i) => [series[i]!.key, num(row[s.field])])),
  }));
  return { series, points };
}
