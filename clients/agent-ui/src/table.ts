/** How a Table sorts: the same rule in every drawing. */

import { displayValue } from "./functions";

/** An empty cell sorts as missing, so it stays last both ways. */
export const sortable = (v: unknown) => (v === null || v === undefined || v === "" ? undefined : v);

/** Numbers by value, then text (in the person's locale): numbers before text, whichever way the column sorts. */
export function compareCells(locale: string): (x: unknown, y: unknown) => number {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return (x, y) => {
    const xn = typeof x === "number";
    const yn = typeof y === "number";
    if (xn && yn) return (x as number) - (y as number);
    if (xn !== yn) return xn ? -1 : 1;
    return collator.compare(displayValue(x), displayValue(y));
  };
}

export type SortDirection = "asc" | "desc";

/**
 * `rows` sorted by `field`, ascending or descending; empty cells last both
 * ways, ties in the agent's order. A new array; `rows` is untouched.
 */
export function sortRows<T extends Record<string, unknown>>(
  rows: readonly T[],
  field: string,
  direction: SortDirection,
  locale: string,
): T[] {
  const compare = compareCells(locale);
  const sign = direction === "asc" ? 1 : -1;
  return rows
    .map((row, i) => ({ row, i, v: sortable(row?.[field]) }))
    .sort((a, b) => {
      if (a.v === undefined || b.v === undefined) {
        if (a.v === b.v) return a.i - b.i;
        return a.v === undefined ? 1 : -1;
      }
      return sign * compare(a.v, b.v) || a.i - b.i;
    })
    .map((x) => x.row);
}

/** The next sort after a header tap: ascending, descending, then the agent's order. */
export function nextSort(
  current: { field: string; direction: SortDirection } | null,
  field: string,
): { field: string; direction: SortDirection } | null {
  if (current?.field !== field) return { field, direction: "asc" };
  return current.direction === "asc" ? { field, direction: "desc" } : null;
}
