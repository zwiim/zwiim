// Each Agent UI part draws what the catalog promises, from the props an agent sends.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Surface } from "@/agent-ui/Surface";
import { createSurfaceState } from "@/agent-ui/store";
import type { A2uiComponent } from "@/agent-ui/types";

afterEach(cleanup);

const PLACEHOLDER = "This part couldn't be shown.";

/** A surface whose root Column holds `parts` (the first is the one under test). */
function draw(parts: A2uiComponent[], data: unknown = {}, onOpenUrl = vi.fn()) {
  const root = { id: "root", component: "Column", children: [parts[0]!.id] } as A2uiComponent;
  const state = createSurfaceState("t", [root, ...parts], data, 1, "en-IN");
  const view = render(<Surface initial={state} onAction={() => {}} onOpenUrl={onOpenUrl} />);
  return { ...view, onOpenUrl };
}

describe("display parts", () => {
  it("draws a badge in its tone", () => {
    draw([{ id: "b", component: "Badge", text: "5G", tone: "success" }]);
    expect(screen.getByText("5G").getAttribute("data-tone")).toBe("success");
  });

  it("lists key-value rows, working out each value", () => {
    draw([
      {
        id: "kv",
        component: "KeyValue",
        items: [{ label: "RAM", value: { "@call": "formatNumber", args: { value: 8 } } }],
      },
    ]);
    expect(screen.getByText("RAM")).toBeTruthy();
    expect(screen.getByText("8")).toBeTruthy();
  });

  it("draws a timeline in order and marks the current step", () => {
    draw([
      {
        id: "t",
        component: "Timeline",
        items: [
          { title: "Shortlist", status: "done" },
          { title: "Compare", status: "current", time: "Tue" },
          { title: "Buy", status: "upcoming" },
        ],
      },
    ]);
    const steps = screen.getAllByRole("listitem");
    expect(steps.map((s) => s.textContent)).toEqual(["Shortlist", "CompareTue", "Buy"]);
    expect(steps[1]!.getAttribute("aria-current")).toBe("step");
  });

  it("shows an avatar's initials and never loads an image", () => {
    const { container } = draw([{ id: "a", component: "Avatar", name: "Asha Rao" }]);
    expect(screen.getByText("AR")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });

  it("repeats a grid's template per item, and draws nothing for none", () => {
    const parts: A2uiComponent[] = [
      { id: "g", component: "Grid", children: { componentId: "cell", path: "/phones" } },
      { id: "cell", component: "Text", text: { "@path": "name" } },
    ];
    draw(parts, { phones: [{ name: "Pixel" }, { name: "Galaxy" }] });
    expect(screen.getByText("Pixel")).toBeTruthy();
    expect(screen.getByText("Galaxy")).toBeTruthy();
    cleanup();
    draw(parts, { phones: [] });
    expect(screen.queryByText(PLACEHOLDER)).toBeNull();
  });

  it("draws a gauge as a meter", () => {
    draw([{ id: "g", component: "Gauge", label: "Battery", value: 0.75, max: 1, format: "percent" }]);
    const meter = screen.getByRole("meter", { name: "Battery" });
    expect(meter.getAttribute("aria-valuenow")).toBe("0.75");
    expect(meter.textContent).toContain("75%");
  });

  it("asks to open a web link, and shows any other link as plain text", () => {
    const { onOpenUrl } = draw([{ id: "l", component: "Link", text: "Review", url: "https://example.com" }]);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(onOpenUrl).toHaveBeenCalledWith("https://example.com");
    cleanup();
    draw([{ id: "l", component: "Link", text: "Run me", url: "javascript:alert(1)" }]);
    expect(screen.queryByRole("button", { name: "Run me" })).toBeNull();
    expect(screen.getByText("Run me")).toBeTruthy();
  });

  it("draws a stat's trend data as a sparkline", () => {
    const { container } = draw([{ id: "s", component: "Stat", label: "Price", value: 3, trendData: [1, 3, 2] }]);
    const spark = container.querySelector("[data-testid=stat-s] svg");
    expect(spark?.getAttribute("aria-hidden")).toBe("true");
    expect(spark?.querySelector("polyline")).toBeTruthy();
  });
});
