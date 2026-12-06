// Where the floating tab bar sits and how much room a tab's content leaves
// under it. Pure, so the layout is tested without a phone.

import { space, tabBar } from "./tokens";

/** The tab bar's outer height. */
export const TAB_BAR_HEIGHT = tabBar.itemHeight + 2 * tabBar.pad;

/** The tab bar's distance from the screen's bottom: above the home indicator, or a margin without one. */
export function tabBarBottom(bottomInset: number): number {
  return Math.max(bottomInset, space.md);
}

/** The bottom padding a tab's content needs to scroll clear of the tab bar, plus `extra` (the review bar when it shows). */
export function floatingBarSpace(bottomInset: number, extra = 0): number {
  return tabBarBottom(bottomInset) + TAB_BAR_HEIGHT + space.md + extra;
}
