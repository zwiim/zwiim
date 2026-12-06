import type { AgentUiCard, ConnectorUiCard, HistoryTurn } from "@zwiim/sdk";

/** A card that goes after a turn: an MCP App or an Agent UI surface. */
export type ChatCard =
  | { kind: "app"; card: ConnectorUiCard; after_turn: string | null }
  | { kind: "ui"; card: AgentUiCard; after_turn: string | null };

/** Where a session's cards go among its history rows. */
export interface PlacedCards<T> {
  /** Shown before the first row: cards older than every turn. */
  first: readonly T[];
  /** Shown after each row, by row. */
  after: ReadonlyMap<number, readonly T[]>;
  /** Of the turn shown live, which the rows don't have yet. */
  pending: readonly T[];
}

/**
 * Each card goes after the row of the turn the Host says it came in
 * (`after_turn`), so a card shown mid-reply sits after the whole reply.
 * `turns` are the history rows' recorded turns and `rowOf` their rows (see
 * `joinReplies`). A card whose turn the rows lack belongs to the turn shown
 * live: while that turn is on screen (`live`) it is `pending`, and
 * otherwise goes last.
 */
export function placeCards<T extends { after_turn: string | null }>(
  cards: readonly T[],
  turns: readonly HistoryTurn[],
  rowOf: readonly number[],
  live: boolean,
): PlacedCards<T> {
  const first: T[] = [];
  const after = new Map<number, T[]>();
  const pending: T[] = [];
  const indexOf = new Map(turns.map((t, i) => [t.turn_id, i]));
  const lastRow = rowOf.length > 0 ? Math.max(...rowOf) : -1;
  for (const card of cards) {
    const at = card.after_turn === null ? undefined : indexOf.get(card.after_turn);
    let row: number;
    if (card.after_turn === null) row = -1;
    else if (at !== undefined) row = rowOf[at]!;
    else if (live) {
      pending.push(card);
      continue;
    } else row = lastRow;
    if (row < 0) first.push(card);
    else after.set(row, [...(after.get(row) ?? []), card]);
  }
  return { first, after, pending };
}

/**
 * A session's MCP Apps and Agent UI surfaces as one list, in the order they
 * were shown, so two after the same turn keep it. An app from a Host before
 * revision 64 has no time and stays where its own list put it.
 */
export function mergeCards(apps: readonly ConnectorUiCard[], uis: readonly AgentUiCard[]): ChatCard[] {
  const merged: ChatCard[] = [];
  let a = 0;
  let u = 0;
  while (a < apps.length || u < uis.length) {
    const app = apps[a];
    const ui = uis[u];
    if (app && (!ui || app.shown_at === undefined || Date.parse(app.shown_at) <= Date.parse(ui.shown_at))) {
      merged.push({ kind: "app", card: app, after_turn: app.after_turn });
      a++;
    } else {
      merged.push({ kind: "ui", card: ui!, after_turn: ui!.after_turn });
      u++;
    }
  }
  return merged;
}
