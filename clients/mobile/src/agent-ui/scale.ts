/** A chart's value axis on the phone: the range its values span, and round ticks over it. */

import type { ChartPoint } from "@zwiim/agent-ui";

const value = (p: ChartPoint, key: string) => (typeof p[key] === "number" ? (p[key] as number) : 0);

/** The lowest and highest value drawn, from zero: stacked series add up per point. */
export function valueRange(points: readonly ChartPoint[], keys: readonly string[], stacked: boolean): [number, number] {
  let lo = 0;
  let hi = 0;
  for (const p of points) {
    if (stacked) {
      lo = Math.min(lo, keys.reduce((sum, k) => sum + Math.min(0, value(p, k)), 0));
      hi = Math.max(hi, keys.reduce((sum, k) => sum + Math.max(0, value(p, k)), 0));
    } else {
      for (const k of keys) {
        lo = Math.min(lo, value(p, k));
        hi = Math.max(hi, value(p, k));
      }
    }
  }
  return [lo, hi];
}

const NICE = [1, 2, 2.5, 5, 10];

/**
 * About `count` steps of a round size (1, 2, 2.5 or 5 × 10ⁿ) from below `lo`
 * to above `hi`, through zero unless `fromZero` is off (a scatter's x).
 */
export function niceTicks(lo: number, hi: number, count: number, fromZero = true): number[] {
  const from = fromZero ? Math.min(0, lo) : lo;
  const to = fromZero ? Math.max(0, hi) : hi;
  if (to === from) return fromZero ? [0, 1] : [from - 1, from, from + 1];
  const raw = (to - from) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = NICE.find((n) => n * mag >= raw)! * mag;
  const first = Math.floor(from / step);
  const last = Math.ceil(to / step);
  return Array.from({ length: last - first + 1 }, (_, i) => Math.round((first + i) * step * 1e9) / 1e9);
}
