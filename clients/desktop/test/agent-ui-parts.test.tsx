// Each Agent UI part draws what the catalog promises, from the props an agent sends.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Surface } from "@/agent-ui/Surface";
import { createSurfaceState } from "@/agent-ui/store";
import type { A2uiComponent } from "@/agent-ui/types";
import { setSlider } from "./agent-ui-helpers";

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

describe("interactive parts", () => {
  it("toggles a switch's value", () => {
    draw(
      [
        { id: "box", component: "Column", children: ["sw", "out"] },
        { id: "sw", component: "Switch", label: "Include 5G", value: { "@path": "/on" } },
        { id: "out", component: "Text", text: { "@call": "formatString", args: { value: "on=${/on}" } } },
      ],
      { on: false },
    );
    expect(screen.getByText("on=false")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Include 5G" }));
    expect(screen.getByText("on=true")).toBeTruthy();
  });

  it("picks one option from a dropdown", () => {
    draw(
      [
        { id: "box", component: "Column", children: ["dd", "out"] },
        {
          id: "dd",
          component: "ChoicePicker",
          label: "Storage",
          displayStyle: "dropdown",
          variant: "mutuallyExclusive",
          options: [
            { label: "128 GB", value: "a" },
            { label: "256 GB", value: "b" },
          ],
          value: { "@path": "/pick" },
        },
        { id: "out", component: "Text", text: { "@call": "formatString", args: { value: "pick=${/pick}" } } },
      ],
      { pick: ["a"] },
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Storage" }), { target: { value: "b" } });
    expect(screen.getByText('pick=["b"]')).toBeTruthy();
  });

  it("narrows a table to what the search box holds, and clears it", () => {
    draw(
      [
        { id: "box", component: "Column", children: ["q", "table"] },
        { id: "q", component: "TextField", label: "Search phones", variant: "search", value: { "@path": "/q" } },
        {
          id: "table",
          component: "Table",
          columns: [{ field: "name", label: "Phone" }],
          rows: { "@call": "filter", args: { rows: { "@path": "/phones" }, query: { "@path": "/q" } } },
        },
      ],
      { q: "", phones: [{ name: "Pixel 9" }, { name: "Galaxy S25" }] },
    );
    const rows = () => screen.getAllByRole("row").length - 1;
    expect(rows()).toBe(2);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search phones" }), { target: { value: "gal" } });
    expect(rows()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(rows()).toBe(2);
  });

  // Each height change makes the chat measure and redraw its rows, which lags typing in a long chat.
  it("keeps its height while the person types in it, and lets go after", () => {
    const { container } = draw(
      [
        { id: "box", component: "Column", children: ["q", "table"] },
        { id: "q", component: "TextField", label: "Search phones", variant: "search", value: { "@path": "/q" } },
        {
          id: "table",
          component: "Table",
          columns: [{ field: "name", label: "Phone" }],
          rows: { "@call": "filter", args: { rows: { "@path": "/phones" }, query: { "@path": "/q" } } },
        },
      ],
      { q: "", phones: [{ name: "Pixel 9" }, { name: "Galaxy S25" }] },
    );
    const surface = container.querySelector<HTMLElement>("[data-a2ui-surface]")!;
    // jsdom has no layout: the surface is as tall as its rows.
    Object.defineProperty(surface, "offsetHeight", { get: () => 100 + 40 * surface.querySelectorAll("tr").length });
    const box = screen.getByRole("searchbox", { name: "Search phones" });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "gal" } });
    expect(surface.style.minHeight).toBe("220px");
    fireEvent.blur(box);
    expect(surface.style.minHeight).toBe("");
  });

  it("sets an editable rating by its stars, and only reads one that isn't", () => {
    draw(
      [
        { id: "box", component: "Column", children: ["r", "out"] },
        { id: "r", component: "Rating", label: "Your rating", value: { "@path": "/r" }, editable: true },
        { id: "out", component: "Text", text: { "@call": "formatString", args: { value: "r=${/r}" } } },
      ],
      { r: 2 },
    );
    fireEvent.click(screen.getByRole("radio", { name: "4 of 5" }));
    expect(screen.getByText("r=4")).toBeTruthy();
    cleanup();
    draw([{ id: "r", component: "Rating", label: "Score", value: { "@path": "/r" }, max: 5 }], { r: 9 });
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.getByRole("img", { name: "Score: 5 of 5" })).toBeTruthy();
  });

  it("opens an accordion item to its child", () => {
    draw([
      { id: "acc", component: "Accordion", items: [{ title: "Which is fastest?", child: "a" }] },
      { id: "a", component: "Text", text: "The Galaxy." },
    ]);
    const body = () => screen.getByText("The Galaxy.").closest("[data-slot=accordion-content]")!;
    expect(body().getAttribute("data-state")).toBe("closed");
    fireEvent.click(screen.getByRole("button", { name: "Which is fastest?" }));
    expect(body().getAttribute("data-state")).toBe("open");
  });

  it("puts each carousel child on a slide, and draws nothing for none", () => {
    const parts: A2uiComponent[] = [
      { id: "car", component: "Carousel", children: { componentId: "slide", path: "/phones" } },
      { id: "slide", component: "Text", text: { "@path": "name" } },
    ];
    draw(parts, { phones: [{ name: "Pixel" }, { name: "Galaxy" }, { name: "iPhone" }] });
    expect(screen.getAllByRole("group")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Next slide" })).toBeTruthy();
    cleanup();
    const { container } = draw(parts, { phones: [] });
    expect(container.querySelector("[data-slot=carousel]")).toBeNull();
    expect(screen.queryByText(PLACEHOLDER)).toBeNull();
  });

  it("shows a tooltip's text on hover", () => {
    vi.useFakeTimers();
    try {
      draw([
        { id: "tip", component: "Tooltip", child: "i", text: "What each part looks like" },
        { id: "i", component: "Text", text: "Help" },
      ]);
      fireEvent.pointerEnter(screen.getByText("Help").closest("[data-a2ui-tooltip]")!);
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByRole("tooltip").textContent).toBe("What each part looks like");
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves a slider by keys and writes its value", () => {
    draw(
      [
        { id: "box", component: "Column", children: ["s", "out"] },
        { id: "s", component: "Slider", label: "Years", min: 1, max: 40, value: { "@path": "/y" } },
        { id: "out", component: "Text", text: { "@call": "formatString", args: { value: "y=${/y}" } } },
      ],
      { y: 10 },
    );
    setSlider(/Years/, 12);
    expect(screen.getByText("y=12")).toBeTruthy();
  });

  it("switches tabs", () => {
    draw([
      { id: "tabs", component: "Tabs", tabs: [{ title: "One", child: "a" }, { title: "Two", child: "b" }] },
      { id: "a", component: "Text", text: "First" },
      { id: "b", component: "Text", text: "Second" },
    ]);
    expect(screen.getByText("First")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByText("Second")).toBeTruthy();
  });
});

describe("charts", () => {
  // jsdom lays nothing out; recharts draws only into a box with a size, which it reads as client size.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(224);
  });
  afterEach(() => vi.restoreAllMocks());
  const phones = [
    { name: "Pixel", price: 79999, score: 4.5 },
    { name: "Galaxy", price: 80999, score: 4.4 },
  ];
  for (const kind of ["bar", "line", "area", "pie", "donut", "scatter", "radar"]) {
    it(`draws a ${kind} chart`, () => {
      const { container } = draw(
        [{ id: "c", component: "Chart", kind, title: "Prices", data: { "@path": "/phones" }, x: "name", series: [{ field: "price" }] }],
        { phones },
      );
      expect(screen.getByRole("figure", { name: "Prices" })).toBeTruthy();
      expect(container.querySelector(".recharts-surface")).toBeTruthy();
      expect(screen.queryByText(PLACEHOLDER)).toBeNull();
    });
  }

  it("names a scatter's series by their labels, not internal keys", () => {
    const { container } = draw(
      [
        {
          id: "c",
          component: "Chart",
          kind: "scatter",
          title: "Price vs score",
          data: { "@path": "/phones" },
          x: "price",
          series: [
            { field: "score", label: "Score" },
            { field: "price", label: "Price again" },
          ],
        },
      ],
      { phones },
    );
    expect(container.querySelectorAll(".recharts-scatter-symbol").length).toBeGreaterThan(0);
    const legend = container.querySelector("[data-slot=chart]")!.textContent ?? "";
    expect(legend).toContain("Score");
    expect(legend).not.toMatch(/\bs[01]\b/);
  });

  it("adds no tab stop a screen reader can't see", () => {
    const { container } = draw(
      [{ id: "c", component: "Chart", kind: "bar", title: "Prices", data: { "@path": "/phones" }, x: "name", series: [{ field: "price" }] }],
      { phones },
    );
    expect(container.querySelector('[aria-hidden="true"] [tabindex="0"]')).toBeNull();
  });

  it("draws an empty chart, not a broken part, for data that isn't rows", () => {
    for (const data of [[], "x", [{ name: "Pixel" }]]) {
      draw([{ id: "c", component: "Chart", kind: "bar", title: "Prices", data, x: "name", series: [{ field: "price" }] }]);
      expect(screen.getByRole("figure", { name: "Prices" })).toBeTruthy();
      expect(screen.queryByText(PLACEHOLDER)).toBeNull();
      cleanup();
    }
  });

  it("keeps its numbers as a table for screen readers, written in the chart's format", () => {
    draw(
      [
        {
          id: "c",
          component: "Chart",
          kind: "bar",
          title: "Prices",
          data: { "@path": "/phones" },
          x: "name",
          series: [{ field: "price", label: "Price" }],
          format: "currency",
          currency: "INR",
        },
      ],
      { phones },
    );
    const table = screen.getByRole("table", { name: "Prices" });
    expect(table.textContent).toContain("Galaxy");
    expect(table.textContent).toContain("₹80,999");
  });
});

describe("tables", () => {
  const priceTable = (extra: Partial<A2uiComponent> = {}): A2uiComponent => ({
    id: "t",
    component: "Table",
    columns: [
      { field: "name", label: "Phone" },
      { field: "p", label: "Price", format: "number" },
    ],
    rows: { "@path": "/rows" },
    ...extra,
  });
  const rows = [
    { name: "A", p: 10 },
    { name: "B", p: 9 },
    { name: "C", p: null },
    { name: "D", p: "n/a" },
    { name: "E", p: 100 },
  ];
  const order = () => screen.getAllByRole("row").slice(1).map((r) => r.querySelector("td")!.textContent);
  const header = () => screen.getByRole("columnheader", { name: /Price/ });

  // WebKit leaves a scroll box's scrollbars over the chat when it is nested in the card's rounded clip
  // with a pinned header, and paints its rows late. The chat scrolls a table; the table only slides sideways.
  it("scrolls only sideways inside the card, with nothing pinned", () => {
    const { container } = draw([priceTable()], { rows });
    const box = container.querySelector("[data-slot=table-container]")!;
    expect(box.className).toContain("overflow-x-auto");
    expect(box.className).not.toMatch(/(^|\s)(overflow-auto|overflow-y-auto|max-h-)/);
    expect(container.querySelector(".sticky")).toBeNull();
  });

  it("sorts by a column: ascending, descending, then the agent's order", () => {
    draw([priceTable()], { rows });
    expect(order()).toEqual(["A", "B", "C", "D", "E"]);
    fireEvent.click(screen.getByRole("button", { name: /Price/ }));
    expect(header().getAttribute("aria-sort")).toBe("ascending");
    // Numbers by value (9 before 10 before 100), then text, then empty cells last.
    expect(order()).toEqual(["B", "A", "E", "D", "C"]);
    fireEvent.click(screen.getByRole("button", { name: /Price/ }));
    expect(header().getAttribute("aria-sort")).toBe("descending");
    // Descending still keeps empty cells last.
    expect(order()).toEqual(["D", "E", "A", "B", "C"]);
    fireEvent.click(screen.getByRole("button", { name: /Price/ }));
    expect(header().getAttribute("aria-sort")).toBe("none");
    expect(order()).toEqual(["A", "B", "C", "D", "E"]);
  });

  it("doesn't sort when the agent says not to", () => {
    draw([priceTable({ sortable: false })], { rows });
    expect(screen.queryByRole("button", { name: /Price/ })).toBeNull();
  });

  it("writes money and percents in the person's locale", () => {
    draw(
      [
        {
          id: "t",
          component: "Table",
          currency: "INR",
          columns: [
            { field: "p", label: "Price", format: "currency" },
            { field: "s", label: "Share", format: "percent" },
          ],
          rows: [{ p: 100000, s: 0.25 }],
        },
      ],
      {},
    );
    expect(screen.getByText("₹1,00,000.00")).toBeTruthy();
    expect(screen.getByText("25%")).toBeTruthy();
  });
});

describe("the shared gallery", () => {
  // Reads with node fs, as design-lint.test.ts does; the package has no Node types.
  const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);

  it("draws every component in the catalog, with no broken part", async () => {
    const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
    const gallery = JSON.parse(fs.readFileSync(path.join(cwd, "../../runtime/host/src/agent_ui/fixtures/gallery.json"), "utf8"));
    const created = gallery.messages[0].createSurface;
    const state = createSurfaceState("gallery", created.components, created.dataModel, 1, "en-IN");
    render(<Surface initial={state} onAction={() => {}} onOpenUrl={() => {}} />);
    // Every tab, and the modal, so each component draws at least once.
    for (const tab of ["Inputs", "Data", "Content"]) {
      fireEvent.mouseDown(screen.getByRole("tab", { name: tab }));
      expect(screen.queryByText(PLACEHOLDER), tab).toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByText("Prices include GST.")).toBeTruthy();
    expect(screen.queryByText(PLACEHOLDER)).toBeNull();
  });
});
