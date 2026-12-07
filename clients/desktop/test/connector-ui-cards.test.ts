import { describe, expect, it } from "vitest";
import type { AgentUiCard, ConnectorUiCard, HistoryTurn } from "@zwiim/sdk";
import { mergeCards, placeCards } from "@/panels/connector-ui/cards";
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

describe("placeCards", () => {
  it("puts each app after the row of the turn it came in, a joined reply's included", () => {
    const placed = placeCards([card("a", "turn-1"), card("b", "turn-2"), card("c", "turn-3")], history, rowOf, false);
    // turn-1 and turn-2 are one reply: row 1.
    expect(ids(placed.after.get(1))).toEqual(["a", "b"]);
    expect(ids(placed.after.get(2))).toEqual(["c"]);
    expect(placed.first).toEqual([]);
  });

  it("puts an app older than every turn before the first row", () => {
    const placed = placeCards([card("a", null)], history, rowOf, false);
    expect(ids(placed.first)).toEqual(["a"]);
  });

  it("holds an app of the turn shown live until the history has that turn", () => {
    // turn-9 is the live turn: not in the history rows yet.
    expect(placeCards([card("a", "turn-9")], history, rowOf, true).after.size).toBe(0);
    // Once nothing runs, an app whose turn the history lacks goes last.
    expect(ids(placeCards([card("a", "turn-9")], history, rowOf, false).after.get(2))).toEqual(["a"]);
  });

  it("shows apps with no history at all first", () => {
    expect(ids(placeCards([card("a", "turn-9")], [], [], false).first)).toEqual(["a"]);
  });
});

describe("placeCards, with the live turn", () => {
  it("hands back a card of the turn shown live, for the live turn to show", () => {
    const placed = placeCards([card("a", "turn-9")], history, rowOf, true);
    expect(ids(placed.pending)).toEqual(["a"]);
    expect(placed.after.size).toBe(0);
    expect(placeCards([card("a", "turn-9")], history, rowOf, false).pending).toEqual([]);
  });
});

describe("mergeCards", () => {
  const app = (instance_id: string, shown_at?: string): ConnectorUiCard => ({ ...card(instance_id, "turn-1"), shown_at });
  const ui = (surface_id: string, shown_at: string): AgentUiCard => ({
    surface_id,
    title: "SIP calculator",
    version: 1,
    after_turn: "turn-1",
    shown_at,
  });
  const order = (merged: ReturnType<typeof mergeCards>) =>
    merged.map((c) => (c.kind === "app" ? c.card.instance_id : c.card.surface_id));

  it("keeps an MCP App and an Agent UI after the same turn in the order they were shown", () => {
    expect(order(mergeCards([app("app", "2026-12-06T10:00:00Z")], [ui("sip", "2026-12-06T10:01:00Z")]))).toEqual(["app", "sip"]);
    expect(order(mergeCards([app("app", "2026-12-06T10:02:00Z")], [ui("sip", "2026-12-06T10:01:00Z")]))).toEqual(["sip", "app"]);
  });

  it("keeps each kind's own order, and an app from an older Host first", () => {
    const merged = mergeCards([app("old"), app("a", "2026-12-06T10:03:00Z")], [ui("x", "2026-12-06T10:01:00Z"), ui("y", "2026-12-06T10:02:00Z")]);
    expect(order(merged)).toEqual(["old", "x", "y", "a"]);
    expect(merged.every((c) => c.after_turn === "turn-1")).toBe(true);
  });

  it("compares times, not their text", () => {
    // Fractions of a second are written with as many digits as they need.
    expect(order(mergeCards([app("app", "2026-12-06T10:00:05.5Z")], [ui("sip", "2026-12-06T10:00:05Z")]))).toEqual(["sip", "app"]);
  });
});
