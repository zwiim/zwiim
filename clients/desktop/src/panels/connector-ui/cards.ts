import type { ConnectorUiCard, HistoryTurn } from "@zwiim/sdk";

/** Where a session's MCP Apps go among its history rows. */
export interface PlacedAppCards {
  /** Shown before the first row: apps older than every turn. */
  first: readonly ConnectorUiCard[];
  /** Shown after each row, by row. */
  after: ReadonlyMap<number, readonly ConnectorUiCard[]>;
}

/**
 * Each app goes after the row of the turn the Host says it came in
 * (`after_turn`), so an app shown mid-reply sits after the whole reply.
 * `turns` are the history rows' recorded turns and `rowOf` their rows (see
 * `joinReplies`). An app whose turn the rows lack belongs to the turn shown
 * live: it waits while that turn is on screen (`live`), and otherwise goes
 * last.
 */
export function placeAppCards(
  cards: readonly ConnectorUiCard[],
  turns: readonly HistoryTurn[],
  rowOf: readonly number[],
  live: boolean,
): PlacedAppCards {
  const first: ConnectorUiCard[] = [];
  const after = new Map<number, ConnectorUiCard[]>();
  const indexOf = new Map(turns.map((t, i) => [t.turn_id, i]));
  const lastRow = rowOf.length > 0 ? Math.max(...rowOf) : -1;
  for (const card of cards) {
    const at = card.after_turn === null ? undefined : indexOf.get(card.after_turn);
    let row: number;
    if (card.after_turn === null) row = -1;
    else if (at !== undefined) row = rowOf[at]!;
    else if (live) continue;
    else row = lastRow;
    if (row < 0) first.push(card);
    else after.set(row, [...(after.get(row) ?? []), card]);
  }
  return { first, after };
}
