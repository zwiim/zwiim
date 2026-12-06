import { describe, expect, it } from "vitest";
import type { ConnectorUiCard, HistoryTurn } from "@zwiim/sdk";
import { placeAppCards } from "@/panels/connector-ui/cards";
import { joinReplies } from "@/panels/SessionPanel";

const turn = (turn_id: string, role: "user" | "assistant"): HistoryTurn =>
  ({ turn_id, role, blocks: [], timestamp: "2026-12-05T00:00:00Z" }) as unknown as HistoryTurn;

const card = (instance_id: string, after_turn: string | null): ConnectorUiCard => ({
  instance_id,
  connector_id: "c1",
  tool_name: "draw",
  title: null,
  after_turn,
});

// A prompt, a reply the agent recorded as two turns, then another prompt.
const history = [turn("turn-0", "user"), turn("turn-1", "assistant"), turn("turn-2", "assistant"), turn("turn-3", "user")];
const { rowOf } = joinReplies(history);
const ids = (cards: readonly ConnectorUiCard[] | undefined) => (cards ?? []).map((c) => c.instance_id);

describe("placeAppCards", () => {
  it("puts each app after the row of the turn it came in, a joined reply's included", () => {
    const placed = placeAppCards([card("a", "turn-1"), card("b", "turn-2"), card("c", "turn-3")], history, rowOf, false);
    // turn-1 and turn-2 are one reply: row 1.
    expect(ids(placed.after.get(1))).toEqual(["a", "b"]);
    expect(ids(placed.after.get(2))).toEqual(["c"]);
    expect(placed.first).toEqual([]);
  });

  it("puts an app older than every turn before the first row", () => {
    const placed = placeAppCards([card("a", null)], history, rowOf, false);
    expect(ids(placed.first)).toEqual(["a"]);
  });

  it("holds an app of the turn shown live until the history has that turn", () => {
    // turn-9 is the live turn: not in the history rows yet.
    expect(placeAppCards([card("a", "turn-9")], history, rowOf, true).after.size).toBe(0);
    // Once nothing runs, an app whose turn the history lacks goes last.
    expect(ids(placeAppCards([card("a", "turn-9")], history, rowOf, false).after.get(2))).toEqual(["a"]);
  });

  it("shows apps with no history at all first", () => {
    expect(ids(placeAppCards([card("a", "turn-9")], [], [], false).first)).toEqual(["a"]);
  });
});
