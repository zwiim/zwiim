import { describe, expect, it } from "vitest";
import {
  avatarOf,
  buttonClick,
  gaugeOf,
  gridColumnWidth,
  isWebUrl,
  pickChoice,
  ratingOf,
  sliderStep,
  sparklinePoints,
} from "../src/parts";
import { createSurfaceState } from "../src/store";

const state = createSurfaceState("s", [], { amount: 5000, name: "Asha" }, 1, "en-IN");

describe("button clicks", () => {
  it("sends its event with the values now and what the person sees sent", () => {
    const c = {
      id: "b",
      component: "Button",
      action: { event: { name: "explain", context: { amount: { "@path": "/amount" } }, userMessage: "Explain" } },
    };
    expect(buttonClick(c, state)).toEqual({ action: { name: "explain", context: { amount: 5000 }, userMessage: "Explain" } });
  });

  it("asks to open a link from openUrl, never opening it itself", () => {
    const c = { id: "b", component: "Button", action: { functionCall: { "@call": "openUrl", args: { url: "https://zwiim.dev" } } } };
    expect(buttonClick(c, state)).toEqual({ openUrl: "https://zwiim.dev" });
  });

  it("does nothing without an action", () => {
    expect(buttonClick({ id: "b", component: "Button" }, state)).toBeNull();
  });
});

describe("part rules", () => {
  it("steps a slider by its divisions, else whole numbers over a range of 10 or more", () => {
    expect(sliderStep(0, 100, 4)).toBe(25);
    expect(sliderStep(0, 100, NaN)).toBe(1);
    expect(sliderStep(0, 1, NaN)).toBe(0.01);
  });

  it("picks one choice, or toggles one of many", () => {
    expect(pickChoice(new Set(["a"]), "b", true)).toEqual(["b"]);
    expect(pickChoice(new Set(["a"]), "b", false)).toEqual(["a", "b"]);
    expect(pickChoice(new Set(["a", "b"]), "a", false)).toEqual(["b"]);
  });

  it("fills a gauge to the value's share, clamped", () => {
    expect(gaugeOf(150, 0, 100)).toEqual({ min: 0, max: 100, value: 100, share: 100 });
    expect(gaugeOf(25, undefined, undefined)).toMatchObject({ share: 25 });
  });

  it("clamps a rating to 1–10 stars", () => {
    expect(ratingOf(7, 20)).toEqual({ max: 10, value: 7 });
    expect(ratingOf("x", undefined)).toEqual({ max: 5, value: 0 });
  });

  it("gives a name the same initials and tone each time", () => {
    expect(avatarOf("asha kumar", 4)).toEqual(avatarOf("asha kumar", 4));
    expect(avatarOf("asha kumar", 4).initials).toBe("AK");
  });

  it("keeps a grid's column width within 120–480, default 200", () => {
    expect(gridColumnWidth(undefined)).toBe(200);
    expect(gridColumnWidth(50)).toBe(120);
    expect(gridColumnWidth(900)).toBe(480);
  });

  it("opens only web links", () => {
    expect(isWebUrl("https://a.b")).toBe(true);
    expect(isWebUrl("javascript:alert(1)")).toBe(false);
    expect(isWebUrl("not a url")).toBe(false);
    expect(isWebUrl("tel:123")).toBe(false);
    expect(isWebUrl(" https://x.com/a b ")).toBe(true);
  });

  it("draws a sparkline over two or more numbers only", () => {
    expect(sparklinePoints([1])).toBeNull();
    expect(sparklinePoints([0, 10])).toEqual([
      [0, 28],
      [100, 4],
    ]);
  });
});
