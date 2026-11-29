import { describe, expect, it } from "vitest";
import { panelLayout, rememberPanel, rememberSidebar, sidebarLayout } from "@/lib/prefs";
import { CENTER_MIN, CHAT_KEEP, PANEL, panelRoom, SIDEBAR, shellMode } from "@/lib/shell";

describe("shell mode", () => {
  it.each([
    [1500, 240, 360, "docked", "docked", 360],
    [1200, 240, 360, "docked", "docked", 360], // 1200-600 = 600 ≥ 560
    [1150, 240, 400, "docked", "docked", 350], // 400 would leave 510: it docks at 350, keeping 560
    [1200, 360, 360, "docked", "drawer", 360], // 280 of room is under the panel's 300
    [1000, 240, 360, "rail", "drawer", 360],
    [800, 240, 360, "overlay", "overlay", 360],
  ] as const)("window %i, sidebar %i, panel %i → %s / %s at %i", (window, sidebar, panel, side, right, width) => {
    expect(shellMode({ window, sidebar, panel })).toEqual({ sidebar: side, panel: right, panelWidth: width });
  });

  it("takes the table's edges as their own rows", () => {
    expect(shellMode({ window: 1440, sidebar: 240, panel: 360 })).toEqual({ sidebar: "docked", panel: "docked", panelWidth: 360 });
    // At 1439 the chat keeps 560: 1439 − 240 − 560 = 639.
    expect(shellMode({ window: 1439, sidebar: 240, panel: 720 })).toEqual({ sidebar: "docked", panel: "docked", panelWidth: 639 });
    expect(shellMode({ window: 1100, sidebar: 240, panel: 340 })).toEqual({ sidebar: "docked", panel: "docked", panelWidth: 300 });
    expect(shellMode({ window: 1100, sidebar: 241, panel: 340 })).toEqual({ sidebar: "docked", panel: "drawer", panelWidth: 340 });
    expect(shellMode({ window: 1099, sidebar: 200, panel: 300 })).toEqual({ sidebar: "rail", panel: "drawer", panelWidth: 300 });
    expect(shellMode({ window: 860, sidebar: 200, panel: 300 })).toEqual({ sidebar: "rail", panel: "drawer", panelWidth: 300 });
    expect(shellMode({ window: 859, sidebar: 200, panel: 300 })).toEqual({ sidebar: "overlay", panel: "overlay", panelWidth: 300 });
  });

  it("docks a stored width too wide for the room at the room, never below the panel's minimum", () => {
    expect(shellMode({ window: 1280, sidebar: 240, panel: 700 })).toEqual({ sidebar: "docked", panel: "docked", panelWidth: 480 });
    expect(shellMode({ window: 1220, sidebar: 360, panel: 700 }).panelWidth).toBe(300);
    expect(shellMode({ window: 1219, sidebar: 360, panel: 700 })).toEqual({ sidebar: "docked", panel: "drawer", panelWidth: 700 });
  });

  it("never leaves the center under 480 with a docked panel", () => {
    expect(shellMode({ window: 1440, sidebar: 360, panel: 720 })).toEqual({ sidebar: "docked", panel: "docked", panelWidth: 600 });
    expect(shellMode({ window: 1560, sidebar: 360, panel: 720 }).panelWidth).toBe(720);
    expect(CENTER_MIN).toBe(480);
    expect(CHAT_KEEP).toBe(560);
  });

  it("says how wide the panel can grow and still dock", () => {
    expect(panelRoom(1200, 240)).toBe(400);
    expect(panelRoom(1500, 240)).toBe(780);
    expect(panelRoom(1000, 240)).toBe(0);
  });

  it("names the frame's sizes", () => {
    expect(SIDEBAR).toEqual({ initial: 240, min: 200, max: 360 });
    expect(PANEL).toEqual({ initial: 360, min: 300, max: 720 });
  });
});

describe("stored widths", () => {
  it("start at the frame's sizes", () => {
    expect(sidebarLayout().width).toBe(240);
    expect(panelLayout().width).toBe(360);
  });

  it("clamps stored widths into the new ranges", () => {
    rememberSidebar({ width: 480, collapsed: false });
    rememberPanel({ width: 100, collapsed: false, terminal: 0.4, terminalCollapsed: false });
    expect(sidebarLayout().width).toBe(360);
    expect(panelLayout().width).toBe(300);
    rememberPanel({ width: 900, collapsed: false, terminal: 0.4, terminalCollapsed: false });
    expect(panelLayout().width).toBe(720);
  });
});
