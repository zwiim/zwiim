import { describe, expect, it } from "vitest";
import { layoutGraph, type GraphCommit, type GraphLayout } from "@/lib/git-graph";

const c = (id: string, ...parents: string[]): GraphCommit => ({ id, parents });

/**
 * Every line leaving a row's bottom edge enters the next row's top edge at
 * the same lane, and nothing enters from nowhere: lines never jump lanes
 * between rows, so they never cross wrongly.
 */
function expectContinuous(layout: GraphLayout) {
  layout.rows.forEach((row, i) => {
    expect(row.incoming.every((l) => l.to === row.lane)).toBe(true);
    expect(row.outgoing.every((l) => l.from === row.lane)).toBe(true);
    expect(row.through).not.toContain(row.lane);
    const next = layout.rows[i + 1];
    if (!next) return;
    const bottom = new Set([...row.outgoing.map((l) => l.to), ...row.through]);
    const top = new Set([...next.incoming.map((l) => l.from), ...next.through]);
    expect([...top].sort()).toEqual([...bottom].sort());
  });
}

describe("layoutGraph", () => {
  it("keeps a straight history in one lane", () => {
    const layout = layoutGraph([c("c", "b"), c("b", "a"), c("a")]);
    expect(layout.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(layout.width).toBe(1);
    expect(layout.rows[2]!.outgoing).toEqual([]);
    expectContinuous(layout);
  });

  it("opens a lane for a merge's second parent and closes it where the lines meet", () => {
    const layout = layoutGraph([c("m", "a", "b"), c("a", "r"), c("b", "r"), c("r")]);
    expect(layout.rows.map((r) => r.lane)).toEqual([0, 0, 1, 0]);
    expect(layout.rows[0]!.outgoing).toEqual([
      { from: 0, to: 0 },
      { from: 0, to: 1 },
    ]);
    expect(layout.rows[3]!.incoming).toEqual([
      { from: 0, to: 0 },
      { from: 1, to: 0 },
    ]);
    expect(layout.width).toBe(2);
    expectContinuous(layout);
  });

  it("draws an octopus merge with a lane per parent", () => {
    const layout = layoutGraph([c("o", "a", "b", "d"), c("a", "r"), c("b", "r"), c("d", "r"), c("r")]);
    expect(layout.rows[0]!.outgoing.map((l) => l.to)).toEqual([0, 1, 2]);
    expect(layout.rows.map((r) => r.lane)).toEqual([0, 0, 1, 2, 0]);
    expect(layout.rows[4]!.incoming.map((l) => l.from)).toEqual([0, 1, 2]);
    expect(layout.width).toBe(3);
    expectContinuous(layout);
  });

  it("joins lines in a criss-cross history instead of opening duplicates", () => {
    // m1 and m2 each merge a and b, in the other order.
    const layout = layoutGraph([c("m1", "a", "b"), c("m2", "b", "a"), c("a", "r"), c("b", "r"), c("r")]);
    expect(layout.rows[1]!.outgoing).toEqual([
      { from: 2, to: 2 },
      { from: 2, to: 0 },
    ]);
    // b's two lines meet at b.
    expect(layout.rows[3]!.incoming.map((l) => l.from)).toEqual([1, 2]);
    expect(layout.width).toBe(3);
    expectContinuous(layout);
  });

  it("gives an unrelated history (no merge base in the window) its own lane", () => {
    const layout = layoutGraph([c("x2", "x1"), c("y2", "y1"), c("x1"), c("y1", "outside")]);
    expect(layout.rows.map((r) => r.lane)).toEqual([0, 1, 0, 1]);
    expect(layout.rows[3]!.cut).toBe(1);
    expect(layout.width).toBe(2);
    expectContinuous(layout);
  });

  it("holds no lane for a parent past the end of the window", () => {
    // Each merge's second parent is older than the window.
    const rows = Array.from({ length: 6 }, (_, i) => c(`m${i}`, `m${i + 1}`, `old${i}`));
    const layout = layoutGraph(rows);
    expect(layout.width).toBe(1);
    expect(layout.rows.every((r) => r.cut >= 1)).toBe(true);
    expect(layout.rows[5]!.outgoing).toEqual([]);
    expectContinuous(layout);
  });

  it("does not reach back up to a parent listed above its child", () => {
    const layout = layoutGraph([c("p"), c("child", "p")]);
    expect(layout.rows[1]!.cut).toBe(1);
    expect(layout.rows[1]!.outgoing).toEqual([]);
    expectContinuous(layout);
  });

  it("reuses freed lanes, so 600 commits of merged branches stay narrow", () => {
    // main with a two-commit feature branch merged every few commits, and a
    // long-lived side branch that branches off and merges back later.
    const rows: GraphCommit[] = [];
    let n = 0;
    const id = () => `c${n++}`;
    let next = id();
    while (rows.length < 600) {
      const merge = next;
      const mainParent = id();
      const f1 = id();
      const f2 = id();
      rows.push(c(merge, mainParent, f1));
      rows.push(c(f1, f2));
      rows.push(c(f2, mainParent));
      next = mainParent;
    }
    rows.push(c(next));
    const started = performance.now();
    const layout = layoutGraph(rows);
    expect(performance.now() - started).toBeLessThan(200);
    expect(layout.rows).toHaveLength(rows.length);
    expect(layout.width).toBe(2);
    expectContinuous(layout);
  });

  it("stays as wide as the branches open at once with every branch listed", () => {
    // Five branches off one root, each two commits long, tips interleaved by date.
    const rows: GraphCommit[] = [];
    for (let b = 0; b < 5; b++) rows.push(c(`t${b}`, `u${b}`));
    for (let b = 0; b < 5; b++) rows.push(c(`u${b}`, "root"));
    rows.push(c("root"));
    const layout = layoutGraph(rows);
    expect(layout.rows.slice(0, 5).map((r) => r.lane)).toEqual([0, 1, 2, 3, 4]);
    expect(layout.rows[10]!.incoming.map((l) => l.from)).toEqual([0, 1, 2, 3, 4]);
    expect(layout.width).toBe(5);
    expectContinuous(layout);
  });
});
