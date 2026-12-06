import { describe, expect, it } from "vitest";
import { CalcError, evalCalc, parseCalc } from "@/agent-ui/calc";
import { A2uiEvalError, callFunction } from "@/agent-ui/functions";

// Reads with node fs, as design-lint.test.ts does; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));

// Shared with the Host's parser (runtime/host/src/agent_ui/calc.rs), so both
// sides accept and refuse the same expressions.
const vectors = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "../../runtime/host/src/agent_ui/fixtures/calc_vectors.json"), "utf8"),
) as {
  values: { expr: string; args: Record<string, unknown>; value: number | string | boolean; approx?: boolean }[];
  refuses: { expr: string; why: string }[];
};

describe("calc", () => {
  for (const v of vectors.values) {
    it(`${v.expr} → ${String(v.value)}`, () => {
      const got = evalCalc(parseCalc(v.expr), v.args);
      if (v.approx) expect(got as number).toBeCloseTo(v.value as number, 2);
      else expect(got).toBe(v.value);
    });
  }

  for (const r of vectors.refuses) {
    it(`refuses ${r.why}`, () => {
      expect(() => evalCalc(parseCalc(r.expr), {})).toThrow(CalcError);
    });
  }

  it("never reads a name from outside its args", () => {
    expect(() => evalCalc(parseCalc("toString"), {})).toThrow(CalcError);
    expect(() => evalCalc(parseCalc("__proto__"), {})).toThrow(CalcError);
  });

  it("gives NaN for a result that is not a finite number", () => {
    expect(evalCalc(parseCalc("1 / 0"), {})).toBeNaN();
  });

  it("takes an empty or blank value as missing, not as text to join", () => {
    expect(() => evalCalc(parseCalc("p + 1"), { p: "" })).toThrow(CalcError);
    expect(() => evalCalc(parseCalc("p + 1"), { p: "  " })).toThrow(CalcError);
  });

  it("joins no number that isn't finite into text", () => {
    expect(() => evalCalc(parseCalc("'₹' + a / b"), { a: 1, b: 0 })).toThrow(CalcError);
  });
});

// Shared with the Host, which checks each one is a valid call.
const filterVectors = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "../../runtime/host/src/agent_ui/fixtures/filter_vectors.json"), "utf8"),
) as { why: string; args: Record<string, unknown>; out: unknown[] }[];

describe("filter", () => {
  const ctx = { locale: "en-IN", read: () => undefined };
  for (const v of filterVectors) {
    it(v.why, () => expect(callFunction("filter", v.args, ctx)).toEqual(v.out));
  }

  it("refuses more rows than a series makes", () => {
    const rows = Array.from({ length: 1001 }, (_, i) => ({ n: i }));
    expect(() => callFunction("filter", { rows, query: "1" }, ctx)).toThrow(A2uiEvalError);
  });
});
