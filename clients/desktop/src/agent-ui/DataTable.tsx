/**
 * The Agent UI catalog's Table: columns over a list of row objects, drawn
 * with TanStack Table and shadcn's table parts. A header click sorts by its
 * column (ascending, descending, then the agent's order). The chat scrolls
 * its rows: a scroll box of its own inside the card leaves stray scrollbars
 * and late paints in WebKit.
 */
import { useMemo, useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type Row,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { useSurface } from "./components";
import { formatAs } from "./display";
import { displayValue } from "./functions";
import { resolve } from "./store";
import type { A2uiComponent, Scope } from "./types";

type Column = { field: string; label?: string; format?: string };
type Cells = Record<string, unknown>;

/** An empty cell sorts as missing, so it stays last both ways. */
const sortable = (v: unknown) => (v === null || v === undefined || v === "" ? undefined : v);

/** Numbers by value, then text (in the person's locale), whichever way the column sorts. */
function byValue(locale: string) {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return (a: Row<Cells>, b: Row<Cells>, id: string) => {
    const x = a.getValue(id);
    const y = b.getValue(id);
    const xn = typeof x === "number";
    const yn = typeof y === "number";
    if (xn && yn) return (x as number) - (y as number);
    if (xn !== yn) return xn ? -1 : 1;
    return collator.compare(displayValue(x), displayValue(y));
  };
}

export function DataTable({ c, scope }: { c: A2uiComponent; scope?: Scope }) {
  const { state } = useSurface();
  const columns = (resolve(c.columns, state, scope) ?? []) as Column[];
  const rows = resolve(c.rows, state, scope);
  if (!Array.isArray(columns) || !Array.isArray(rows)) throw new Error("A table has columns and rows.");
  const currency = c.currency === undefined ? undefined : displayValue(resolve(c.currency, state, scope));
  const canSort = c.sortable !== false;
  const [sorting, setSorting] = useState<SortingState>([]);
  const locale = state.locale;

  const defs = useMemo<ColumnDef<Cells>[]>(
    () =>
      columns.map((col, i) => ({
        id: String(i),
        header: col.label ?? col.field,
        accessorFn: (row) => sortable(row?.[col.field]),
        cell: ({ row }) => {
          const value = row.original?.[col.field];
          return !col.format || col.format === "text" ? displayValue(value) : formatAs(value, col.format, currency, locale);
        },
        sortingFn: byValue(locale),
        sortUndefined: "last",
        sortDescFirst: false,
        enableSorting: canSort,
      })),
    [columns, currency, locale, canSort],
  );
  const table = useReactTable<Cells>({
    data: rows as Cells[],
    columns: defs,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    // No pages to reset to. Left on, each new rows array (a search's, every render) queues a reset
    // that renders the table again, with new rows again: a loop that froze the app on a key.
    autoResetAll: false,
  });

  return (
    <Table>
      <TableHeader className="bg-muted">
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id} className="hover:bg-transparent">
            {group.headers.map((header) => {
              const sorted = header.column.getIsSorted();
              const label = flexRender(header.column.columnDef.header, header.getContext());
              return (
                <TableHead
                  key={header.id}
                  aria-sort={!canSort ? undefined : sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none"}
                >
                  {canSort ? (
                    <button
                      type="button"
                      className="hover:text-foreground -mx-1 inline-flex items-center gap-1 rounded-control px-1 transition-colors duration-120"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      {label}
                      {sorted === "asc" ? (
                        <ArrowUp className="size-3" aria-hidden />
                      ) : sorted === "desc" ? (
                        <ArrowDown className="size-3" aria-hidden />
                      ) : (
                        <ArrowUpDown className="text-muted-foreground size-3" aria-hidden />
                      )}
                    </button>
                  ) : (
                    label
                  )}
                </TableHead>
              );
            })}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow key={row.id}>
            {row.getVisibleCells().map((cell) => (
              <TableCell key={cell.id} className={cn(typeof cell.getValue() === "number" && "text-right tabular-nums")}>
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
