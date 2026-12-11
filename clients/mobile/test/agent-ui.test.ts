import { initialSessionView, reduceSession, type AgentUiCard, type HistoryTurn, type SessionFrame, type SessionView } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import { SurfaceCopies } from "../src/agent-ui/copies";
import { dateText, parseDateText } from "../src/agent-ui/dates";
import { niceTicks, valueRange } from "../src/agent-ui/scale";
import { transcriptRows } from "../src/sessions/transcript";

const turn = (id: string, role: string, text: string): HistoryTurn =>
  ({
    turn_id: id,
    role,
    blocks: [{ type: "text", text }],
    timestamp: "2026-12-11T10:00:00Z",
    completed_at: "2026-12-11T10:00:05Z",
    duration_ms: null,
    model: null,
    usage: null,
  }) as unknown as HistoryTurn;

const card = (surface_id: string, after_turn: string | null): AgentUiCard => ({
  surface_id,
  title: surface_id.toUpperCase(),
  version: 1,
  after_turn,
  shown_at: "2026-12-11T10:00:03Z",
});

function view(turns: HistoryTurn[], agentUi: AgentUiCard[], ...frames: SessionFrame[]): SessionView {
  const snapshot: SessionFrame = {
    type: "snapshot",
    epoch: "e1",
    seq: 1,
    snapshot: {
      status: "connected",
      live_message: null,
      tool_calls: [],
      pending_request: null,
      pending_user_message: null,
      last_error: null,
      usage: null,
      options: null,
      commands: [],
    },
  } as SessionFrame;
  const history = { type: "history", turns, agentUi } as SessionFrame;
  return [snapshot, history, ...frames].reduce(reduceSession, initialSessionView("s1"));
}

const keys = (v: SessionView) => transcriptRows(v).map((r) => (r.type === "ui" ? `ui:${r.card.surface_id}` : r.type));

describe("Agent UI cards in the transcript", () => {
  const turns = [turn("t1", "user", "SIP?"), turn("t2", "assistant", "Here it is"), turn("t3", "assistant", "Done"), turn("t4", "user", "thanks"), turn("t5", "assistant", "ok")];

  it("goes after the whole reply its turn is in, footer included", () => {
    expect(keys(view(turns, [card("sip", "t2")]))).toEqual(["user", "agent", "agent", "footer", "ui:sip", "user", "agent", "footer"]);
  });

  it("goes before every turn when it has none", () => {
    expect(keys(view(turns, [card("sip", null)]))[0]).toBe("ui:sip");
  });

  it("goes last when the history doesn't have its turn yet", () => {
    expect(keys(view(turns, [card("sip", "t9")])).at(-1)).toBe("ui:sip");
  });

  it("keeps two cards after one reply in the order they were shown", () => {
    const rows = keys(view(turns, [card("a", "t5"), card("b", "t5")]));
    expect(rows.slice(-2)).toEqual(["ui:a", "ui:b"]);
  });
});

describe("the person's copy of a surface", () => {
  const opened = (version: number, amount = 5000) => ({
    surface_id: "sip",
    title: "SIP",
    version,
    components: [{ id: "root", component: "Text", text: { "@path": "/amount" } }],
    data_model: { amount },
  });

  it("starts from the Host's copy, and keeps the person's values when the Host's is no newer", () => {
    const copies = new SurfaceCopies();
    expect(copies.open("k", opened(1), "en-IN")?.data).toEqual({ amount: 5000 });
    copies.setValue("k", "/amount", 9000);
    expect(copies.open("k", opened(1), "en-IN")).toBeNull();
    expect(copies.get("k")?.data).toEqual({ amount: 9000 });
  });

  it("starts again from the Host's copy when the agent changed it since", () => {
    const copies = new SurfaceCopies();
    copies.open("k", opened(1), "en-IN");
    copies.setValue("k", "/amount", 9000);
    expect(copies.open("k", opened(2, 7000), "en-IN")?.data).toEqual({ amount: 7000 });
  });

  it("applies the agent's next update on top, so values it didn't touch stay", () => {
    const copies = new SurfaceCopies();
    copies.open("k", { ...opened(1), data_model: { amount: 5000, years: 10 } }, "en-IN");
    copies.setValue("k", "/years", 20);
    const step = copies.event("k", { version: 2, change: "updated", messages: [{ version: "1.0", updateDataModel: { surfaceId: "sip", path: "/amount", value: 6000 } }] });
    expect(step).toBe("applied");
    expect(copies.get("k")?.data).toEqual({ amount: 6000, years: 20 });
    expect(copies.get("k")?.version).toBe(2);
  });

  it("asks to read the surface again when it missed a version", () => {
    const copies = new SurfaceCopies();
    copies.open("k", opened(1), "en-IN");
    expect(copies.event("k", { version: 3, change: "updated", messages: [] })).toBe("reread");
    expect(copies.event("k", { version: 1, change: "updated", messages: [] })).toBe("ignored");
  });

  it("tells whoever draws it when it changes", () => {
    const copies = new SurfaceCopies();
    copies.open("k", opened(1), "en-IN");
    let calls = 0;
    const stop = copies.subscribe("k", () => calls++);
    copies.setValue("k", "/amount", 1);
    stop();
    copies.setValue("k", "/amount", 2);
    expect(calls).toBe(1);
  });

  it("keeps at most so many, forgetting the least recently used", () => {
    const copies = new SurfaceCopies(2);
    copies.open("a", opened(1), "en");
    copies.open("b", opened(1), "en");
    copies.get("a");
    copies.open("c", opened(1), "en");
    expect(copies.get("b")).toBeUndefined();
    expect(copies.get("a")).toBeDefined();
  });
});

describe("date input values", () => {
  it("reads and writes a date as YYYY-MM-DD, a time as HH:MM, both with a T", () => {
    const d = new Date(2026, 11, 11, 9, 5);
    expect(dateText(d, "date")).toBe("2026-12-11");
    expect(dateText(d, "time")).toBe("09:05");
    expect(dateText(d, "datetime")).toBe("2026-12-11T09:05");
    expect(parseDateText("2026-12-11T09:05", "datetime")?.getTime()).toBe(d.getTime());
    expect(parseDateText("09:05", "time")?.getHours()).toBe(9);
  });

  it("reads nothing from a value that isn't one", () => {
    expect(parseDateText("", "date")).toBeNull();
    expect(parseDateText("tomorrow", "date")).toBeNull();
    expect(parseDateText("2026-02-31", "date")).toBeNull();
  });
});

describe("chart scales", () => {
  it("rounds the axis out to nice steps that hold every value, from zero", () => {
    expect(niceTicks(0, 87, 4)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(-12, 40, 4)).toEqual([-20, 0, 20, 40]);
  });

  it("leaves zero out of an axis that doesn't need it, as a scatter's x", () => {
    expect(niceTicks(2001, 2019, 4, false)).toEqual([2000, 2005, 2010, 2015, 2020]);
  });

  it("has an axis even when every value is the same", () => {
    expect(niceTicks(0, 0, 4)).toEqual([0, 1]);
  });

  it("spans the stacked totals when series stack", () => {
    const points = [{ x: "a", xValue: null, s0: 10, s1: 5 }, { x: "b", xValue: null, s0: 2, s1: null }];
    expect(valueRange(points, ["s0", "s1"], false)).toEqual([0, 10]);
    expect(valueRange(points, ["s0", "s1"], true)).toEqual([0, 15]);
  });
});
