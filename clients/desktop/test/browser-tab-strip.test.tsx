import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserTab } from "@zwiim/sdk";
import { BrowserTabStrip } from "@/panels/BrowserChrome";

afterEach(cleanup);

const tab: BrowserTab = {
  tab_id: "t1",
  owner: { kind: "personal" },
  url: "https://www.google.com/search?q=etawah",
  title: "etawah - Google Search and a title long enough to need cutting short",
  position: 0,
  loading: false,
  discarded: false,
  crashed: false,
};

describe("the browser tab strip", () => {
  it("lets a long title shrink so the close button keeps its place", () => {
    render(
      <BrowserTabStrip
        tabs={[tab]}
        selected="t1"
        asking={() => false}
        disabled={false}
        canOpen
        wide={false}
        onSelect={() => {}}
        onClose={() => {}}
        onNew={() => {}}
      />,
    );
    // Every box between the tab and its title must be allowed to shrink below its content, or the title
    // pushes the close button out of the tab (jsdom has no layout, so this checks the classes that allow it).
    const title = screen.getByText(tab.title);
    const box = title.closest('[role="presentation"]')!;
    for (let el = title.parentElement; el && el !== box; el = el.parentElement) expect(el.className).toContain("min-w-0");
    expect(screen.getByRole("button", { name: `Close ${tab.title}` }).className).toContain("shrink-0");
  });
});
