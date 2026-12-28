import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Kbd } from "@/components/ui/kbd";
import { PanelToolbar } from "@/components/ui/panel-toolbar";

afterEach(cleanup);

// The platform is read once per module registry; pick the Mac before anything asks.
beforeAll(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
});

describe("EmptyState", () => {
  it("renders its title as a heading, with the body and actions", () => {
    render(
      <EmptyState
        icon={<svg data-testid="icon" />}
        title="No sessions yet"
        body="Start one to see it here."
        actions={<button type="button">New session</button>}
      />,
    );
    expect(screen.getByRole("heading", { name: "No sessions yet" })).toBeTruthy();
    expect(screen.getByText("Start one to see it here.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New session" })).toBeTruthy();
    expect(screen.getByTestId("icon").closest("[aria-hidden='true']")).toBeTruthy();
  });

  it("renders with only a title", () => {
    render(<EmptyState title="Nothing here" />);
    expect(screen.getByRole("heading", { name: "Nothing here" })).toBeTruthy();
  });
});

describe("PanelToolbar", () => {
  it("labels the toolbar and keeps it 36px", () => {
    render(
      <PanelToolbar label="Files">
        <button type="button">Refresh</button>
      </PanelToolbar>,
    );
    const bar = screen.getByRole("toolbar", { name: "Files" });
    expect(bar.className).toContain("h-(--toolbar,2.25rem)");
    expect(bar.className).toContain("border-b");
    expect(bar.contains(screen.getByRole("button", { name: "Refresh" }))).toBe(true);
  });
});

describe("Kbd", () => {
  it("shows a shortcut in the platform's keys", () => {
    const { container } = render(<Kbd keys="Mod+K" />);
    const kbd = container.querySelector("kbd");
    expect(kbd?.textContent).toBe("⌘K");
    expect(kbd?.className).toContain("text-2xs");
    expect(kbd?.className).toContain("rounded-chip");
  });
});

describe("DialogHeader", () => {
  it("puts the close button top-right with an accessible name and closes on click", () => {
    const onClose = vi.fn();
    render(
      <Dialog onClose={onClose}>
        <DialogHeader title="Settings" onClose={onClose} />
      </Dialog>,
    );
    const close = screen.getByRole("button", { name: "Close" });
    expect(close.parentElement?.className).toContain("justify-between");
    expect(close.parentElement?.lastElementChild).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes through the dialog's own onClose when given none", () => {
    const onClose = vi.fn();
    render(
      <Dialog onClose={onClose}>
        <DialogHeader title="Settings" />
      </Dialog>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("disables its close button while the dialog is not dismissible", () => {
    const onClose = vi.fn();
    render(
      <Dialog onClose={onClose} dismissible={false}>
        <DialogHeader title="Settings" />
      </Dialog>,
    );
    const close = screen.getByRole("button", { name: "Close" }) as HTMLButtonElement;
    expect(close.disabled).toBe(true);
    fireEvent.click(close);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("labels the dialog with its header title and describes it", () => {
    render(
      <Dialog onClose={() => {}}>
        <DialogHeader title="Settings" description="Change how Zwiim looks." onClose={() => {}} />
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    const title = screen.getByRole("heading", { name: "Settings" });
    expect(dialog.getAttribute("aria-labelledby")).toBe(title.id);
    expect(dialog.getAttribute("aria-describedby")).toBe(screen.getByText("Change how Zwiim looks.").id);
  });

  it("keeps an explicit aria-label working without a header", () => {
    render(
      <Dialog aria-label="Discard?" onClose={() => {}}>
        <p>Body</p>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Discard?" });
    expect(dialog.hasAttribute("aria-labelledby")).toBe(false);
  });

  it("keeps a press on its scrim from moving focus to the page, and lets presses inside through", () => {
    render(
      <Dialog onClose={() => {}}>
        <input aria-label="Name" />
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog");
    // fireEvent returns false once the default (focus moving) is prevented.
    expect(fireEvent.mouseDown(dialog.parentElement!)).toBe(false);
    expect(fireEvent.mouseDown(screen.getByRole("textbox", { name: "Name" }))).toBe(true);
  });

  it("uses the dialog enter animation on the panel and fades the scrim", () => {
    render(<Dialog onClose={() => {}}>x</Dialog>);
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("rounded-dialog");
    expect(dialog.className).toContain("animate-dialog-in");
    expect(dialog.className).toContain("data-[state=closed]:animate-dialog-out");
    expect(dialog.parentElement?.className).toContain("presence-fade");
  });
});
