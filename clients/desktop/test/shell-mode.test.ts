import { describe, expect, it } from "vitest";
import { panelLayout, rememberPanel, rememberSidebar, sidebarLayout } from "@/lib/prefs";
import { CENTER_MIN, CHAT_KEEP, PANEL, panelRoom, SIDEBAR, shellMode } from "@/lib/shell";

describe("shell mode", () => {
  it.each([
    [1500, 240, 360, "docked", "docked"],
    [1200, 240, 360, "docked", "docked"], // 1200-600 = 600 ≥ 560
    [1150, 240, 400, "docked", "drawer"], // 510 < 560
    [1000, 240, 360, "rail", "drawer"],
    [800, 240, 360, "overlay", "overlay"],
  ] as const)("window %i → %s / %s", (window, sidebar, panel, side, right) => {
    expect(shellMode({ window, sidebar, panel })).toEqual({ sidebar: side, panel: right });
  });

  it("takes the table's edges as their own rows", () => {
    expect(shellMode({ window: 1440, sidebar: 240, panel: 360 })).toEqual({ sidebar: "docked", panel: "docked" });
    expect(shellMode({ window: 1439, sidebar: 240, panel: 640 })).toEqual({ sidebar: "docked", panel: "drawer" });
    expect(shellMode({ window: 1100, sidebar: 200, panel: 340 })).toEqual({ sidebar: "docked", panel: "docked" });
    expect(shellMode({ window: 1099, sidebar: 200, panel: 300 })).toEqual({ sidebar: "rail", panel: "drawer" });
    expect(shellMode({ window: 860, sidebar: 200, panel: 300 })).toEqual({ sidebar: "rail", panel: "drawer" });
    expect(shellMode({ window: 859, sidebar: 200, panel: 300 })).toEqual({ sidebar: "overlay", panel: "overlay" });
  });

  it("never leaves the center under 480 with a docked panel", () => {
    expect(shellMode({ window: 1440, sidebar: 360, panel: 720 }).panel).toBe("drawer");
    expect(shellMode({ window: 1560, sidebar: 360, panel: 720 }).panel).toBe("docked");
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
