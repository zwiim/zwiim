import { describe, expect, it } from "vitest";
import {
  contrast,
  hexToHsv,
  hsvToHex,
  inkOn,
  needTokens,
  nativeScheme,
  normalizeHex,
  paletteFor,
  resolveScheme,
  swatchRow,
} from "../src/appearance/color";
import { AppearanceStore } from "../src/appearance/store";
import type { AppearanceChoice } from "../src/platform/capabilities";
import { HIGHLIGHT_PRESETS } from "../src/ui/tokens";

const DARK_SURFACE = "#191715";
const LIGHT_SURFACE = "#fefdfb";

describe("normalizeHex", () => {
  it("accepts six hex digits with or without #, any case, trimmed", () => {
    expect(normalizeHex("#39B5EF")).toBe("#39b5ef");
    expect(normalizeHex("39b5ef")).toBe("#39b5ef");
    expect(normalizeHex(" #39b5ef ")).toBe("#39b5ef");
  });

  it("rejects short, invalid and empty input", () => {
    expect(normalizeHex("#39b")).toBeNull();
    expect(normalizeHex("#GGGGGG")).toBeNull();
    expect(normalizeHex("")).toBeNull();
  });
});

describe("inkOn", () => {
  it("picks black or white, whichever contrasts more", () => {
    expect(inkOn("#39b5ef")).toBe("#000000");
    expect(inkOn("#1a68b3")).toBe("#FFFFFF");
    expect(inkOn("#ffffff")).toBe("#000000");
    expect(inkOn("#000000")).toBe("#FFFFFF");
  });

  it("reaches 4.5:1 on mid-luminance picks", () => {
    for (const hex of ["#c00cff", "#777777", "#8a8a8a", "#ff3f7f"]) expect(contrast(inkOn(hex), hex)).toBeGreaterThanOrEqual(4.5);
  });

  it("reaches 4.5:1 on every preset", () => {
    for (const p of HIGHLIGHT_PRESETS) expect(contrast(inkOn(p.hex), p.hex)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("HSV", () => {
  it("round-trips hex exactly", () => {
    for (const hex of ["#39b5ef", "#ff7a1f", "#2ec4b6", "#000000", "#ffffff", "#a6cbf2"]) {
      const { h, s, v } = hexToHsv(hex);
      expect(hsvToHex(h, s, v)).toBe(hex);
    }
  });

  it("clamps out-of-range input to a valid color", () => {
    expect(hsvToHex(400, 2, -1)).toBe(hsvToHex(360, 1, 0));
    expect(hsvToHex(400, 2, -1)).toMatch(/^#[0-9a-f]{6}$/);
    expect(hsvToHex(Number.NaN, 0.5, 0.5)).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("needTokens", () => {
  it("derives the dark needs-you colors from the highlight", () => {
    const t = needTokens("#39b5ef", "dark");
    expect(t.need).toBe("#39b5ef");
    expect(t.needSoft).toBe("#39b5ef1a");
    expect(t.needLine).toBe("#39b5ef66");
    expect(t.needInk).toBe("#000000");
    expect(contrast(t.needText, DARK_SURFACE)).toBeGreaterThanOrEqual(4.5);
  });

  it("derives the light needs-you colors from the highlight", () => {
    const t = needTokens("#39b5ef", "light");
    expect(t.needLine).toBe("#39b5ef73");
    expect(contrast(t.needText, LIGHT_SURFACE)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps needs-you text readable for extreme picks", () => {
    for (const h of ["#ffffff", "#000000", "#f8f8a0", "#202040"]) {
      expect(contrast(needTokens(h, "dark").needText, DARK_SURFACE)).toBeGreaterThanOrEqual(3);
      expect(contrast(needTokens(h, "light").needText, LIGHT_SURFACE)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("swatchRow", () => {
  it("selects the matching preset", () => {
    const row = swatchRow("#39b5ef");
    expect(row).toHaveLength(7);
    expect(row[0]).toEqual({ name: "Blue", hex: "#39b5ef", selected: true });
    expect(row.filter((s) => s.selected)).toHaveLength(1);
  });

  it("puts a custom color first as Yours and drops the last preset", () => {
    const row = swatchRow("#123456");
    expect(row).toHaveLength(7);
    expect(row[0]).toEqual({ name: "Yours", hex: "#123456", selected: true });
    expect(row[6]!.name).toBe("Coral");
    expect(row.filter((s) => s.selected)).toHaveLength(1);
  });
});

describe("AppearanceStore", () => {
  function fakePrefs(initial: AppearanceChoice = { theme: "system", highlight: "#39b5ef" }) {
    const writes: AppearanceChoice[] = [];
    return {
      writes,
      prefs: {
        appearance: async () => initial,
        setAppearance: async (a: AppearanceChoice) => void writes.push(a),
      },
    };
  }

  it("loads the stored choice", async () => {
    const { prefs } = fakePrefs({ theme: "dark", highlight: "#2ec4b6" });
    const store = new AppearanceStore(prefs);
    await store.load();
    expect(store.state).toEqual({ theme: "dark", highlight: "#2ec4b6" });
  });

  it("sets a highlight: notifies once, stores it lowercased", () => {
    const { prefs, writes } = fakePrefs();
    const store = new AppearanceStore(prefs);
    let calls = 0;
    store.subscribe(() => calls++);
    store.setHighlight("#2EC4B6");
    expect(calls).toBe(1);
    expect(store.state.highlight).toBe("#2ec4b6");
    expect(writes).toEqual([{ theme: "system", highlight: "#2ec4b6" }]);
  });

  it("ignores an invalid highlight", () => {
    const { prefs, writes } = fakePrefs();
    const store = new AppearanceStore(prefs);
    let calls = 0;
    store.subscribe(() => calls++);
    store.setHighlight("nope");
    expect(calls).toBe(0);
    expect(writes).toEqual([]);
  });

  it("previews a highlight while dragging without keeping it", () => {
    const { prefs, writes } = fakePrefs();
    const store = new AppearanceStore(prefs);
    let calls = 0;
    store.subscribe(() => calls++);
    store.previewHighlight("#FF7A1F");
    expect(calls).toBe(1);
    expect(store.state.highlight).toBe("#ff7a1f");
    expect(writes).toEqual([]);
    store.previewHighlight("nope");
    expect(calls).toBe(1);
  });

  it("sets the theme", () => {
    const { prefs, writes } = fakePrefs();
    const store = new AppearanceStore(prefs);
    let calls = 0;
    store.subscribe(() => calls++);
    store.setTheme("dark");
    expect(calls).toBe(1);
    expect(store.state.theme).toBe("dark");
    expect(writes).toEqual([{ theme: "dark", highlight: "#39b5ef" }]);
  });
});

describe("resolveScheme", () => {
  it("follows the phone only when the choice is System", () => {
    expect(resolveScheme("system", "light")).toBe("light");
    expect(resolveScheme("system", "dark")).toBe("dark");
    expect(resolveScheme("system", null)).toBe("dark");
    expect(resolveScheme("dark", "light")).toBe("dark");
    expect(resolveScheme("light", "dark")).toBe("light");
  });
});

describe("nativeScheme", () => {
  it("pins native UI to Dark or Light, and lets System follow the phone", () => {
    expect(nativeScheme("dark")).toBe("dark");
    expect(nativeScheme("light")).toBe("light");
    expect(nativeScheme("system")).toBe("unspecified");
  });
});

describe("paletteFor", () => {
  it("draws dark in warm graphite with ink actions", () => {
    const p = paletteFor("dark", "#39b5ef");
    expect(p).toMatchObject({
      bg: "#0F0E0C",
      surface: "#191715",
      accent: "#F2F0EC",
      accentInk: "#0F0E0C",
      need: "#39b5ef",
      needInk: "#000000",
      done: "#6AC48C",
      err: "#F0646F",
    });
  });

  it("draws light on warm paper with ink actions", () => {
    const p = paletteFor("light", "#39b5ef");
    expect(p).toMatchObject({
      bg: "#F5F3F0",
      surface: "#FEFDFB",
      accent: "#191512",
      accentInk: "#FEFDFB",
      done: "#187C49",
      doneInk: "#FFFFFF",
      err: "#C92F33",
    });
  });

  it("keeps secondary text and action ink readable in both themes", () => {
    for (const scheme of ["dark", "light"] as const) {
      const p = paletteFor(scheme, "#39b5ef");
      expect(contrast(p.mut, p.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.accentInk, p.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.doneInk, p.done)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
