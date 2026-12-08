import { describe, expect, it } from "vitest";
import { floatingBarSpace, tabBarBottom, TAB_BAR_HEIGHT } from "../src/ui/floating";
import { space, tabBar } from "../src/ui/tokens";

describe("floating bars", () => {
  it("sits the tab bar above the home indicator, or a margin without one", () => {
    expect(tabBarBottom(34)).toBe(34);
    expect(tabBarBottom(0)).toBe(space.md);
  });

  it("clears the tab bar, and the review bar when it shows", () => {
    expect(TAB_BAR_HEIGHT).toBe(tabBar.itemHeight + 2 * tabBar.pad);
    expect(floatingBarSpace(34)).toBe(34 + TAB_BAR_HEIGHT + space.md);
    expect(floatingBarSpace(34, 60)).toBe(floatingBarSpace(34) + 60);
  });
});
