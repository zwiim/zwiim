import { describe, expect, it } from "vitest";
import { chartPoints, formatValue } from "../src/chart";

describe("chart points", () => {
  const spec = { kind: "bar" as const, x: "year", series: [{ field: "total", label: "Total" }, { field: "gain" }] };

  it("makes a point per row object, series under our own keys", () => {
    const { series, points } = chartPoints(spec, [{ year: 1, total: "100", gain: null }, "not a row", { year: 2, total: 150 }]);
    expect(series).toEqual([{ key: "s0", label: "Total" }, { key: "s1", label: "gain" }]);
    expect(points).toEqual([
      { x: "1", xValue: 1, s0: 100, s1: null },
      { x: "2", xValue: 2, s0: 150, s1: null },
    ]);
  });

  it("makes nothing from data that isn't rows", () => {
    expect(chartPoints(spec, { year: 1 }).points).toEqual([]);
  });

  it("writes a missing value as a dash", () => {
    expect(formatValue({}, "en")(null)).toBe("—");
  });
});
