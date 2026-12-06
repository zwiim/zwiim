import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Surface } from "@/agent-ui/Surface";
import { createSurfaceState } from "@/agent-ui/store";
import type { A2uiComponent } from "@/agent-ui/types";

// Reads with node fs, as design-lint.test.ts does; the package has no Node types.
declare const process: { cwd(): string };
const node = (m: string): Promise<any> => import(/* @vite-ignore */ m);
const [fs, path] = await Promise.all(["node:fs", "node:path"].map(node));
const sip = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "../../runtime/host/src/agent_ui/fixtures/sip.json"), "utf8"),
);
const created = sip.messages[0].createSurface;
const sipState = () => createSurfaceState("sip", created.components, created.dataModel, 1, "en-IN");
const tiny = (components: A2uiComponent[], data: unknown = {}) => createSurfaceState("t", components, data, 1, "en-IN");

afterEach(cleanup);

describe("Agent UI surface", () => {
  it("draws the SIP calculator with its totals", () => {
    render(<Surface initial={sipState()} onAction={() => {}} onOpenUrl={() => {}} />);
    expect(screen.getAllByRole("slider")).toHaveLength(3);
    expect(screen.getByTestId("stat-total").textContent).toContain("₹23,23,391");
  });

  it("recomputes the totals and chart when a slider moves, with no call out", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const onAction = vi.fn();
    const { container } = render(<Surface initial={sipState()} onAction={onAction} onOpenUrl={() => {}} />);
    const lastPoint = () => [...container.querySelectorAll("svg title")].at(-1)?.textContent;
    const before = lastPoint();
    fireEvent.change(screen.getByRole("slider", { name: /Monthly investment/ }), { target: { value: "20000" } });
    expect(screen.getByTestId("stat-total").textContent).toContain("₹46,46,782");
    expect(lastPoint()).not.toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("sends a button's event with the person's current values", () => {
    const onAction = vi.fn();
    render(<Surface initial={sipState()} onAction={onAction} onOpenUrl={() => {}} />);
    fireEvent.change(screen.getByRole("slider", { name: /Monthly investment/ }), { target: { value: "20000" } });
    fireEvent.click(screen.getByRole("button", { name: "Explain these numbers" }));
    expect(onAction).toHaveBeenCalledWith({
      name: "explain",
      userMessage: "Explain these numbers",
      context: { monthly: 20000, rate: 12, years: 10 },
    });
  });

  it("shows an image as its description, never loading it", () => {
    const { container } = render(
      <Surface
        initial={tiny([{ id: "root", component: "Image", url: "http://x/y.png", description: "A chart of rates" }])}
        onAction={() => {}}
        onOpenUrl={() => {}}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("A chart of rates")).toBeTruthy();
  });

  it("keeps drawing the rest when one part fails", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <Surface
        initial={tiny([
          { id: "root", component: "Column", children: ["bad", "ok"] },
          { id: "bad", component: "Chart", kind: "bar", data: 5, x: "a", series: [{ field: "b" }] },
          { id: "ok", component: "Text", text: "Still here" },
        ])}
        onAction={() => {}}
        onOpenUrl={() => {}}
      />,
    );
    expect(screen.getByText("This part couldn't be shown.")).toBeTruthy();
    expect(screen.getByText("Still here")).toBeTruthy();
    vi.mocked(console.error).mockRestore();
  });

  it("asks to open a link only when its button is clicked", () => {
    const onOpenUrl = vi.fn();
    render(
      <Surface
        initial={tiny([
          {
            id: "root",
            component: "Button",
            child: "label",
            action: { functionCall: { "@call": "openUrl", args: { url: "https://example.com" } } },
          },
          { id: "label", component: "Text", text: "Open docs" },
        ])}
        onAction={() => {}}
        onOpenUrl={onOpenUrl}
      />,
    );
    expect(onOpenUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open docs" }));
    expect(onOpenUrl).toHaveBeenCalledWith("https://example.com");
  });

  it("writes a text field back to its data and repeats a template per item", () => {
    render(
      <Surface
        initial={tiny(
          [
            { id: "root", component: "Column", children: ["name", "list"] },
            { id: "name", component: "TextField", label: "Name", value: { "@path": "/name" } },
            { id: "list", component: "List", children: { componentId: "row", path: "/items" } },
            { id: "row", component: "Text", text: { "@call": "formatString", args: { value: "${/name}: ${label}" } } },
          ],
          { name: "", items: [{ label: "a" }, { label: "b" }] },
        )}
        onAction={() => {}}
        onOpenUrl={() => {}}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Ann" } });
    expect(screen.getByText("Ann: a")).toBeTruthy();
    expect(screen.getByText("Ann: b")).toBeTruthy();
  });
});
