// Agent UI's Table on the phone: columns over a list of row objects. It
// scrolls sideways when wider than the card; a tap on a header sorts by that
// column (ascending, descending, then the agent's order), by the same rule
// as the desktop's table.

import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { displayValue, formatAs, nextSort, resolve, sortRows, type SortDirection } from "@zwiim/agent-ui";
import { T } from "../ui/components";
import { ArrowUp, ChevronsUpDown, Icon } from "../ui/icons";
import { fonts, radius, space, TAP } from "../ui/tokens";
import { useTheme } from "../ui/theme";
import { useProps, type PartProps } from "./surface";

type Column = { field: string; label?: string; format?: string };
type Cells = Record<string, unknown>;

/** A column's width from its longest text, within these bounds. */
const COLUMN = { min: 80, max: 220, perChar: 8, pad: 2 * space.md } as const;

export function AgentTable({ c, scope }: PartProps) {
  const theme = useTheme();
  const { state } = useProps(c, scope);
  const [sort, setSort] = useState<{ field: string; direction: SortDirection } | null>(null);
  const columns = (resolve(c.columns, state, scope) ?? []) as Column[];
  const rows = resolve(c.rows, state, scope);
  if (!Array.isArray(columns) || !Array.isArray(rows)) throw new Error("A table has columns and rows.");
  const currency = c.currency === undefined ? undefined : displayValue(resolve(c.currency, state, scope));
  const canSort = c.sortable !== false;
  const locale = state.locale;
  const cellText = (col: Column, row: Cells | undefined) => {
    const value = row?.[col.field];
    return !col.format || col.format === "text" ? displayValue(value) : formatAs(value, col.format, currency, locale);
  };
  const shown = sort ? sortRows(rows as Cells[], sort.field, sort.direction, locale) : (rows as Cells[]);
  const widths = columns.map((col) => {
    const longest = Math.max((col.label ?? col.field).length, ...shown.map((r) => cellText(col, r).length));
    return Math.min(COLUMN.max, Math.max(COLUMN.min, longest * COLUMN.perChar + COLUMN.pad));
  });

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.box, { borderColor: theme.lineStrong }]}>
      <View>
        <View style={[styles.row, { backgroundColor: theme.raised }]}>
          {columns.map((col, i) => {
            const label = col.label ?? col.field;
            const on = sort?.field === col.field ? sort.direction : null;
            return (
              <Pressable
                key={i}
                accessibilityRole={canSort ? "button" : "header"}
                accessibilityLabel={on ? `${label}, sorted ${on === "asc" ? "ascending" : "descending"}` : label}
                disabled={!canSort}
                onPress={() => setSort((s) => nextSort(s, col.field))}
                style={[styles.cell, styles.head, { width: widths[i] }]}
              >
                <T variant="callout" color={theme.mut} style={styles.flex} numberOfLines={2}>
                  {label}
                </T>
                {canSort && (
                  <View style={on === "desc" && styles.flip}>
                    <Icon icon={on ? ArrowUp : ChevronsUpDown} color={on ? theme.fg : theme.faint} size={14} />
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>
        {shown.map((row, r) => (
          <View key={r} style={[styles.row, { borderTopColor: theme.line, borderTopWidth: StyleSheet.hairlineWidth }]}>
            {columns.map((col, i) => {
              const number = typeof row?.[col.field] === "number";
              return (
                <View key={i} style={[styles.cell, { width: widths[i] }]}>
                  <T variant="callout" style={[styles.value, number && styles.number]}>
                    {cellText(col, row)}
                  </T>
                </View>
              );
            })}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md },
  row: { flexDirection: "row" },
  cell: { paddingHorizontal: space.md, paddingVertical: space.sm, justifyContent: "center" },
  head: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: space.xs },
  flip: { transform: [{ rotate: "180deg" }] },
  value: { fontFamily: fonts.sans },
  number: { textAlign: "right", fontVariant: ["tabular-nums"] },
});
