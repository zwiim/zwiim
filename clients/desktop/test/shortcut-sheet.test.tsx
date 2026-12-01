import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SHORTCUTS } from "@/lib/shortcuts";
import { SHEET_COLUMNS, sheetRows, ShortcutSheet } from "@/panels/palette/ShortcutSheet";

vi.mock("@/lib/platform", async (original) => {
  const real = await original<typeof import("@/lib/platform")>();
  return {
    ...real,
    platform: () => "macos" as const,
    formatShortcut: (combo: string, p: "macos" = "macos") => real.formatShortcut(combo, p),
  };
});

afterEach(cleanup);

describe("the shortcut sheet", () => {
  it("lists every shortcut in the table once, the nine tab keys as one row", () => {
    const listed = SHEET_COLUMNS.flat().flatMap((g) => sheetRows(g, "").map((r) => r.key));
    const expected = SHORTCUTS.filter((s) => !/^tab-\d$/.test(s.id)).map((s) => s.id);
    expect(listed.filter((k) => k !== "tabs").sort()).toEqual([...expected].sort());
    expect(sheetRows("Sessions and worktrees", "").find((r) => r.key === "tabs")).toMatchObject({ label: "Go to tab 1–9", keys: ["⌘1–9"] });
  });

  it("finds by label, keys, note or section", () => {
    expect(sheetRows("Panels", "sidebar").map((r) => r.key)).toEqual(["toggle-sidebar"]);
    expect(sheetRows("Panels", "⌘⇧E").map((r) => r.key)).toEqual(["show-files"]);
    expect(sheetRows("Terminal", "in the terminal").map((r) => r.key)).toEqual(["terminal-find", "terminal-clear"]);
    expect(sheetRows("Diff", "diff")).toHaveLength(4);
  });

  it("shows three columns with focus notes, and says when nothing matches", () => {
    render(<ShortcutSheet onClose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    const terminal = within(dialog).getByRole("region", { name: "Terminal" });
    expect(terminal.textContent).toContain("ClearIn the terminal⌘K");
    expect(within(dialog).getByRole("region", { name: "Sessions and worktrees" }).textContent).toContain("Close tabIn the page: closes its tab⌘W");
    expect(dialog.textContent).toContain(
      "Shortcuts follow focus: in the terminal ⌘K clears it; in a browser page ⌘T, ⌘W and ⌘P act on the page.",
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Search shortcuts" }), { target: { value: "nothing like this" } });
    expect(within(dialog).getByText("No shortcut matches “nothing like this”.")).toBeTruthy();
  });
});
