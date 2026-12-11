import { describe, expect, it } from "vitest";
import { displayValue, A2uiEvalError } from "../src/functions";
import { applyMessages, createSurfaceState, getPointer, resolve, setPointer } from "../src/store";
import type { A2uiComponent, SurfaceState } from "../src/types";

// Reads with node fs, as design-lint.test.ts does; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
// The SIP surface the Host's validator also checks.
const sip = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "../../runtime/host/src/agent_ui/fixtures/sip.json"), "utf8"),
);
const created = sip.messages[0].createSurface;
const fresh = (): SurfaceState => createSurfaceState("sip", created.components, created.dataModel, 1, "en-IN");
const prop = (state: SurfaceState, id: string, name: string) => (state.components.get(id) as A2uiComponent)[name];

describe("surface store", () => {
  it("works out the SIP total from the sliders' values", () => {
    const state = fresh();
    expect(resolve(prop(state, "total", "value"), state)).toBe("₹23,23,391");
  });

  it("follows a slider the person moves", () => {
    const state = fresh();
    const moved = { ...state, data: setPointer(state.data, "/monthly", 20000) };
    expect(resolve(prop(moved, "total", "value"), moved)).toBe("₹46,46,782");
    expect(getPointer(state.data, "/monthly")).toBe(10000);
  });

  it("makes one chart row per year", () => {
    const state = fresh();
    const rows = resolve(prop(state, "growth", "data"), state) as { year: number; value: number }[];
    expect(rows).toHaveLength(10);
    expect(rows[9]!.year).toBe(10);
    expect(rows[9]!.value).toBeCloseTo(2323390.76, 2);
  });

  it("refuses a series longer than 1,000 rows", () => {
    const state = fresh();
    const call = { "@call": "series", args: { count: 1001, item: { n: "${i}" } } };
    expect(() => resolve(call, state)).toThrow(A2uiEvalError);
  });

  it("shows a dash when a calc is missing a value", () => {
    const state = fresh();
    const call = { "@call": "calc", args: { expression: "p * y", p: { "@path": "/monthly" } } };
    const value = resolve(call, state);
    expect(value).toBeNull();
    expect(displayValue(value)).toBe("—");
    expect(displayValue(Number.NaN)).toBe("—");
  });

  it("stops at calls nested more than 8 deep", () => {
    const state = fresh();
    let call: unknown = 1;
    for (let i = 0; i < 9; i++) call = { "@call": "not", args: { value: call } };
    expect(() => resolve(call, state)).toThrow(A2uiEvalError);
  });

  it("keeps the person's values when the agent updates another path", () => {
    const state = fresh();
    const moved = { ...state, data: setPointer(state.data, "/monthly", 20000) };
    const next = applyMessages(
      moved,
      [{ version: "1.0", updateDataModel: { surfaceId: "sip", path: "/rate", value: 15 } }],
      2,
    );
    expect(getPointer(next.data, "/rate")).toBe(15);
    expect(getPointer(next.data, "/monthly")).toBe(20000);
    expect(next.version).toBe(2);
  });

  it("replaces only the components an update names", () => {
    const state = fresh();
    const next = applyMessages(
      state,
      [{ version: "1.0", updateComponents: { surfaceId: "sip", components: [{ id: "intro", component: "Text", text: "Hi" }] } }],
      2,
    );
    expect(prop(next, "intro", "text")).toBe("Hi");
    expect(next.components.get("total")).toBe(state.components.get("total"));
  });

  it("never opens a link while resolving", () => {
    const state = fresh();
    expect(resolve({ "@call": "openUrl", args: { url: "https://example.com" } }, state)).toEqual({
      openUrl: "https://example.com",
    });
  });

  it("reads a template item's fields relative to it, with its index", () => {
    const state = { ...fresh(), data: { items: [{ name: "a" }, { name: "b" }] } };
    const scope = { path: "/items/1", index: 1 };
    expect(resolve({ "@path": "name" }, state, scope)).toBe("b");
    expect(resolve({ "@call": "@index" }, state, scope)).toBe(1);
    expect(() => resolve({ "@call": "@index" }, state)).toThrow(A2uiEvalError);
  });

  it("fills a formatString from the data", () => {
    const state = fresh();
    expect(resolve({ "@call": "formatString", args: { value: "For ${/years} years" } }, state)).toBe("For 10 years");
  });

  it("reads an agent's long unclosed template or address quickly", () => {
    const state = fresh();
    const started = Date.now();
    const template = "${{".repeat(1) + "${{|".repeat(20_000);
    expect(resolve({ "@call": "formatString", args: { value: template } }, state)).toBe(template);
    const address = "!@!" + ".!".repeat(20_000) + "@";
    expect(resolve({ "@call": "email", args: { value: address } }, state)).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("checks an email address", () => {
    const state = fresh();
    const email = (value: string) => resolve({ "@call": "email", args: { value } }, state);
    expect(email("ana@example.com")).toBe(true);
    expect(email("ana@mail.example.co.in")).toBe(true);
    expect(email("ana@example")).toBe(false);
    expect(email("ana example@x.com")).toBe(false);
    expect(email("a@b@c.com")).toBe(false);
  });

  it("shows a dash for a cleared field, not a wrong total", () => {
    const state = { ...fresh(), data: { p: "" } };
    const call = { "@call": "calc", args: { expression: "p + 1", p: { "@path": "/p" } } };
    expect(displayValue(resolve(call, state))).toBe("—");
  });

  it("never runs a regex that could hang the window", () => {
    const state = fresh();
    const start = Date.now();
    const call = { "@call": "regex", args: { value: "a".repeat(30) + "b", pattern: "^(a+)+$" } };
    expect(resolve(call, state)).toBe(false);
    expect(Date.now() - start).toBeLessThan(200);
  });
});
