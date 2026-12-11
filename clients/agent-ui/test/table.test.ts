import { describe, expect, it } from "vitest";
import { nextSort, sortRows } from "../src/table";

const rows = [{ n: 10, t: "b" }, { n: "", t: "a" }, { n: 2, t: "c" }, { n: "x", t: "d" }, { t: "e" }];

describe("table sort", () => {
  it("sorts numbers by value, then text, empty cells last", () => {
    expect(sortRows(rows, "n", "asc", "en").map((r) => r.t)).toEqual(["c", "b", "d", "a", "e"]);
  });

  it("keeps empty cells last when descending", () => {
    expect(sortRows(rows, "n", "desc", "en").map((r) => r.t)).toEqual(["d", "b", "c", "a", "e"]);
  });

  it("leaves the rows it was given alone", () => {
    sortRows(rows, "n", "asc", "en");
    expect(rows[0]!.t).toBe("b");
  });

  it("cycles ascending, descending, then the agent's order", () => {
    const a = nextSort(null, "n");
    expect(a).toEqual({ field: "n", direction: "asc" });
    const d = nextSort(a, "n");
    expect(d).toEqual({ field: "n", direction: "desc" });
    expect(nextSort(d, "n")).toBeNull();
    expect(nextSort(d, "t")).toEqual({ field: "t", direction: "asc" });
  });
});
