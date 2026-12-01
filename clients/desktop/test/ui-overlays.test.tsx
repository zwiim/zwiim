import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useRef, useState } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Dialog } from "@/components/ui/dialog";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Popover } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";

function PopoverHarness({
  frequent = false,
  onClose = () => {},
}: {
  frequent?: boolean;
  onClose?(how: string): void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(true);
  return (
    <div className="relative">
      <button ref={anchor} onClick={() => setOpen((o) => !o)}>
        Anchor
      </button>
      <Popover
        open={open}
        anchor={anchor}
        label="Details"
        frequent={frequent}
        side="bottom"
        align="start"
        onClose={(how) => {
          onClose(how);
          setOpen(false);
        }}
      >
        <input aria-label="Inside" />
      </Popover>
      <button>Elsewhere</button>
    </div>
  );
}

function MenuHarness({
  onSelect = () => {},
  onClose = () => {},
}: {
  onSelect?(): void;
  onClose?(how: string): void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button ref={anchor} onClick={() => setOpen((o) => !o)}>
        Open
      </button>
      <Menu
        open={open}
        anchor={anchor}
        label="Actions"
        onClose={(how) => {
          onClose(how);
          setOpen(false);
        }}
      >
        <MenuItem disabled>Off</MenuItem>
        <MenuItem onSelect={onSelect} shortcut="Mod+K">
          First
        </MenuItem>
        <MenuItem>Middle</MenuItem>
        <MenuItem>Last</MenuItem>
      </Menu>
    </div>
  );
}

// The platform is read once per module registry; pick the Mac before anything asks.
beforeAll(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Popover", () => {
  it("closes on Escape and returns focus to its anchor", () => {
    const onClose = vi.fn();
    render(<PopoverHarness onClose={onClose} />);
    screen.getByLabelText("Inside").focus();
    fireEvent.keyDown(screen.getByLabelText("Inside"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith("escape");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Anchor" }),
    );
  });

  it("closes on an outside click without taking focus from what was clicked", () => {
    const onClose = vi.fn();
    render(<PopoverHarness onClose={onClose} />);
    const other = screen.getByRole("button", { name: "Elsewhere" });
    other.focus();
    fireEvent.pointerDown(other);
    expect(onClose).toHaveBeenCalledWith("outside");
    expect(document.activeElement).toBe(other);
  });

  it("ignores pointer presses inside it and on its anchor", () => {
    const onClose = vi.fn();
    render(<PopoverHarness onClose={onClose} />);
    fireEvent.pointerDown(screen.getByLabelText("Inside"));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Anchor" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps a closing popover mounted until its exit has played", () => {
    vi.useFakeTimers();
    render(<PopoverHarness />);
    const popover = screen.getByRole("dialog", { name: "Details" });
    expect(popover.getAttribute("data-state")).toBe("open");
    fireEvent.click(screen.getByRole("button", { name: "Anchor" }));
    expect(
      screen.getByRole("dialog", { hidden: true }).getAttribute("data-state"),
    ).toBe("closed");
    act(() => void vi.advanceTimersByTime(129));
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
  });

  it("sets its transform origin from side and align", () => {
    render(<PopoverHarness />);
    expect(screen.getByRole("dialog").style.getPropertyValue("--origin")).toBe(
      "top left",
    );
  });

  it("animates in as an occasional popover and out as a frequent menu when frequent", () => {
    const { unmount } = render(<PopoverHarness />);
    expect(screen.getByRole("dialog").className).toContain(
      "animate-popover-in",
    );
    unmount();
    render(<PopoverHarness frequent />);
    const popover = screen.getByRole("dialog");
    expect(popover.className).not.toContain("animate-popover-in");
    fireEvent.click(screen.getByRole("button", { name: "Anchor" }));
    expect(screen.getByRole("dialog", { hidden: true }).className).toContain(
      "animate-menu-out",
    );
  });
});

describe("Popover focus", () => {
  function Clicked() {
    const anchor = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    return (
      <div className="relative">
        <button ref={anchor} onClick={() => setOpen(true)}>
          Open
        </button>
        <Popover
          open={open}
          anchor={anchor}
          label="Panel"
          onClose={() => setOpen(false)}
        >
          <button>Inside</button>
        </Popover>
      </div>
    );
  }

  it("takes focus when opened by a click, so Escape closes it and returns to the anchor", () => {
    render(<Clicked />);
    // WebKit does not focus a button on click: focus stays on body.
    fireEvent.click(screen.getByRole("button", { name: "Open" }), {
      detail: 1,
    });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Inside" }),
    );
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(
      screen.getByRole("dialog", { hidden: true }).getAttribute("data-state"),
    ).toBe("closed");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Open" }),
    );
  });

  it("takes focus itself when it has nothing focusable inside", () => {
    function Empty() {
      const anchor = useRef<HTMLButtonElement>(null);
      return (
        <div className="relative">
          <button ref={anchor}>Open</button>
          <Popover open anchor={anchor} label="Note" onClose={() => {}}>
            Just text
          </Popover>
        </div>
      );
    }
    render(<Empty />);
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
  });
});

describe("Dialog exit", () => {
  it("plays its exit from a copy, also under reduced motion, where the swapped tokens make it a fade", async () => {
    for (const reduce of [false, true]) {
      vi.stubGlobal("matchMedia", (q: string) => ({ matches: reduce && q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
      const { rerender } = render(
        <Dialog aria-label="Going" onClose={() => {}}>
          <p data-testid="inside">Body</p>
        </Dialog>,
      );
      rerender(<></>);
      await act(async () => {});
      const ghost = document.querySelector<HTMLElement>("[data-dialog-ghost]")!;
      expect(ghost, `reduce ${reduce}`).toBeTruthy();
      expect(ghost.getAttribute("data-state")).toBe("closed");
      expect(ghost.getAttribute("aria-hidden")).toBe("true");
      // A copy to look at only: it names nothing the page names.
      expect(ghost.querySelector("[data-testid], [id]")).toBeNull();
      ghost.remove();
      vi.unstubAllGlobals();
      cleanup();
    }
  });
});

describe("Escape scoping", () => {
  it("closes only the top one of stacked dialogs (the palette over Settings)", () => {
    const under = vi.fn();
    const over = vi.fn();
    const view = render(
      <>
        <Dialog aria-label="Under" onClose={under}>
          <button>In the one under</button>
        </Dialog>
        <Dialog aria-label="Over" onClose={over}>
          <button>In the one on top</button>
        </Dialog>
      </>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "In the one on top" }), { key: "Escape" });
    expect([under.mock.calls.length, over.mock.calls.length]).toEqual([0, 1]);
    // Once the top one is gone, the one under it closes on Escape again.
    view.rerender(
      <Dialog aria-label="Under" onClose={under}>
        <button>In the one under</button>
      </Dialog>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(under).toHaveBeenCalledTimes(1);
  });

  function Nested() {
    const anchor = useRef<HTMLButtonElement>(null);
    const menuAnchor = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(true);
    const [menuOpen, setMenuOpen] = useState(false);
    return (
      <div className="relative">
        <button ref={anchor}>Outer anchor</button>
        <input aria-label="Unrelated" />
        <Popover
          open={open}
          anchor={anchor}
          label="Outer"
          onClose={() => setOpen(false)}
        >
          <div className="relative">
            <button ref={menuAnchor} onClick={() => setMenuOpen(true)}>
              More
            </button>
            <Menu
              open={menuOpen}
              anchor={menuAnchor}
              label="More actions"
              onClose={() => setMenuOpen(false)}
            >
              <MenuItem>Item</MenuItem>
            </Menu>
            <Tooltip content="Tip">
              <button>Hint</button>
            </Tooltip>
          </div>
        </Popover>
      </div>
    );
  }

  it("closes only the nested menu on one Escape", () => {
    render(<Nested />);
    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    fireEvent.click(more, { detail: 0 });
    expect(document.activeElement).toBe(screen.getByRole("menuitem"));
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(
      screen.getByRole("menu", { hidden: true }).getAttribute("data-state"),
    ).toBe("closed");
    expect(
      screen.getByRole("dialog", { name: "Outer" }).getAttribute("data-state"),
    ).toBe("open");
    expect(document.activeElement).toBe(more);
  });

  it("leaves an open popover and an unrelated focused input alone", () => {
    render(<Nested />);
    const input = screen.getByLabelText("Unrelated");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      screen.getByRole("dialog", { name: "Outer" }).getAttribute("data-state"),
    ).toBe("open");
    expect(document.activeElement).toBe(input);
  });

  const showHint = () => {
    vi.useFakeTimers();
    render(<Nested />);
    fireEvent.pointerEnter(
      screen.getByRole("button", { name: "Hint" }).parentElement as HTMLElement,
    );
    act(() => void vi.advanceTimersByTime(500));
  };
  const tooltipState = () =>
    screen.getByRole("tooltip", { hidden: true }).getAttribute("data-state");
  const outerState = () =>
    screen.getByRole("dialog", { hidden: true }).getAttribute("data-state");

  it("hides a tooltip on Escape with focus on its trigger, without closing the popover around it", () => {
    showHint();
    const hint = screen.getByRole("button", { name: "Hint" });
    hint.focus();
    fireEvent.keyDown(hint, { key: "Escape" });
    expect(tooltipState()).toBe("closed");
    expect(outerState()).toBe("open");
    fireEvent.keyDown(hint, { key: "Escape" });
    expect(outerState()).toBe("closed");
  });

  it("hides a tooltip on Escape but lets the key reach whatever else has focus", () => {
    showHint();
    const input = screen.getByLabelText("Unrelated");
    const seen = vi.fn();
    input.addEventListener("keydown", seen);
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(tooltipState()).toBe("closed");
    expect(seen).toHaveBeenCalledTimes(1);
    expect(outerState()).toBe("open");
  });
});

describe("Menu", () => {
  const openByKeyboard = () => {
    const trigger = screen.getByRole("button", { name: "Open" });
    trigger.focus();
    fireEvent.click(trigger, { detail: 0 });
  };

  it("moves through menu items with arrows, Home and End, skipping disabled ones", () => {
    render(<MenuHarness />);
    openByKeyboard();
    const menu = screen.getByRole("menu", { name: "Actions" });
    const [first, middle, last] = ["First", "Middle", "Last"].map((n) =>
      screen.getByRole("menuitem", { name: new RegExp(n) }),
    );
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(middle);
    fireEvent.keyDown(menu, { key: "End" });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(menu, { key: "Home" });
    expect(document.activeElement).toBe(first);
  });

  it('selects on the click that Enter produces, then closes with "select"', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<MenuHarness onSelect={onSelect} onClose={onClose} />);
    openByKeyboard();
    const first = screen.getByRole("menuitem", { name: /First/ });
    fireEvent.keyDown(first, { key: "Enter" });
    // A real browser turns Enter on a button into a click; jsdom does not.
    fireEvent.click(first, { detail: 0 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("select");
    expect(
      screen.getByRole("menu", { hidden: true }).getAttribute("data-state"),
    ).toBe("closed");
  });

  it("hands focus back to the trigger when an item is chosen, before the menu goes inert", () => {
    render(<MenuHarness />);
    openByKeyboard();
    fireEvent.click(screen.getByRole("menuitem", { name: /First/ }), {
      detail: 0,
    });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Open" }),
    );
  });

  it("lets a dialog opened from an item return focus to the menu trigger", async () => {
    vi.useFakeTimers();
    function WithDialog() {
      const anchor = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      const [dialog, setDialog] = useState(false);
      return (
        <div className="relative">
          <button ref={anchor} onClick={() => setOpen(true)}>
            Open
          </button>
          <Menu
            open={open}
            anchor={anchor}
            label="Actions"
            onClose={() => setOpen(false)}
          >
            <MenuItem onSelect={() => setDialog(true)}>Rename</MenuItem>
          </Menu>
          {dialog && (
            <Dialog aria-label="Rename" onClose={() => setDialog(false)}>
              <button>Done</button>
            </Dialog>
          )}
        </div>
      );
    }
    render(<WithDialog />);
    openByKeyboard();
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }), {
      detail: 0,
    });
    // The menu's exit plays out and it unmounts while the dialog is up.
    act(() => void vi.advanceTimersByTime(200));
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Open" }),
    );
  });

  it("keeps its items out of the Tab order, so arrows move between them", () => {
    render(<MenuHarness />);
    openByKeyboard();
    for (const item of screen.getAllByRole("menuitem"))
      expect(item.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Middle" }),
    );
  });

  it('closes with "tab" on Tab or Shift+Tab and lets focus move on', () => {
    for (const shiftKey of [false, true]) {
      const onClose = vi.fn();
      const { unmount } = render(<MenuHarness onClose={onClose} />);
      openByKeyboard();
      const notCancelled = fireEvent.keyDown(
        document.activeElement as Element,
        { key: "Tab", shiftKey },
      );
      expect(onClose).toHaveBeenCalledWith("tab");
      expect(notCancelled).toBe(true);
      expect(
        screen.getByRole("menu", { hidden: true }).getAttribute("data-state"),
      ).toBe("closed");
      unmount();
    }
  });

  it("does not select a disabled item", () => {
    const onClose = vi.fn();
    render(<MenuHarness onClose={onClose} />);
    openByKeyboard();
    fireEvent.click(screen.getByRole("menuitem", { name: "Off" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("focuses the first item when the menu opens from the keyboard", () => {
    render(<MenuHarness />);
    openByKeyboard();
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: /First/ }),
    );
  });

  it("focuses the menu itself when it opens from a pointer", () => {
    render(<MenuHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }), {
      detail: 1,
    });
    expect(document.activeElement).toBe(screen.getByRole("menu"));
  });

  it("renders a shortcut combo in a kbd, in the platform's keys", () => {
    render(<MenuHarness />);
    openByKeyboard();
    expect(
      screen.getByRole("menuitem", { name: /First/ }).querySelector("kbd")
        ?.textContent,
    ).toBe("⌘K");
  });

  it("closes on Escape with focus back on the trigger", () => {
    const onClose = vi.fn();
    render(<MenuHarness onClose={onClose} />);
    openByKeyboard();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith("escape");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Open" }),
    );
  });

  it("opens frequent menus with no enter animation", () => {
    render(<MenuHarness />);
    openByKeyboard();
    expect(screen.getByRole("menu").className).not.toContain(
      "animate-popover-in",
    );
  });
});

describe("Tooltip", () => {
  beforeEach(() => vi.useFakeTimers());

  const hovered = () => screen.getByRole("button").parentElement as HTMLElement;

  it("shows after the delay on hover, at once on focus, and hides on Escape", () => {
    render(
      <Tooltip content="Save everything">
        <button>Save</button>
      </Tooltip>,
    );
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(499));
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.getByRole("tooltip").textContent).toBe("Save everything");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.getByRole("tooltip", { hidden: true }).getAttribute("data-state"),
    ).toBe("closed");
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();

    fireEvent.pointerLeave(hovered());
    fireEvent.keyDown(document, { key: "Tab" });
    act(() => screen.getByRole("button").focus());
    expect(screen.getByRole("tooltip").textContent).toBe("Save everything");
    fireEvent.blur(screen.getByRole("button"));
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
  });

  it("does not show when the pointer leaves before the delay", () => {
    render(
      <Tooltip content="Tip" delay={300}>
        <button>Go</button>
      </Tooltip>,
    );
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(200));
    fireEvent.pointerLeave(hovered());
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("hides when the trigger is pressed", () => {
    render(
      <Tooltip content="Tip">
        <button>Go</button>
      </Tooltip>,
    );
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(500));
    fireEvent.pointerDown(screen.getByRole("button"));
    expect(
      screen.getByRole("tooltip", { hidden: true }).getAttribute("data-state"),
    ).toBe("closed");
  });

  it("describes its trigger, even a disabled button", () => {
    render(
      <Tooltip content="Nothing to save">
        <button disabled>Save</button>
      </Tooltip>,
    );
    const button = screen.getByRole("button", { name: "Save" });
    expect(button.getAttribute("aria-describedby")).toBeNull();
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(500));
    const tip = screen.getByRole("tooltip");
    expect(tip.id).not.toBe("");
    expect(button.getAttribute("aria-describedby")).toBe(tip.id);
  });

  it("renders into body with fixed positioning, out of reach of a clipping panel", () => {
    render(
      <div style={{ overflow: "hidden" }}>
        <Tooltip content="Tip">
          <button>Go</button>
        </Tooltip>
      </div>,
    );
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(500));
    const tip = screen.getByRole("tooltip");
    expect(tip.parentElement).toBe(document.body);
    expect(hovered().contains(tip)).toBe(false);
    expect(tip.style.position).toBe("fixed");
    expect(tip.className).toContain("pointer-events-none");
    expect(tip.className).toContain("animate-tooltip-in");
  });

  const rect = (top: number, left: number, width: number, height: number) =>
    ({
      top,
      left,
      width,
      height,
      bottom: top + height,
      right: left + width,
      x: left,
      y: top,
      toJSON() {},
    }) as DOMRect;

  it("places itself above the trigger and flips below when there is no room on top", () => {
    const { unmount } = render(
      <Tooltip content="Tip">
        <button>Go</button>
      </Tooltip>,
    );
    vi.spyOn(hovered(), "getBoundingClientRect").mockReturnValue(
      rect(300, 100, 40, 20),
    );
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(500));
    let tip = screen.getByRole("tooltip");
    expect(tip.getAttribute("data-side")).toBe("top");
    expect(tip.style.getPropertyValue("--origin")).toBe("bottom center");
    expect(parseFloat(tip.style.top)).toBeLessThan(300);
    unmount();

    render(
      <Tooltip content="Tip">
        <button>Go</button>
      </Tooltip>,
    );
    vi.spyOn(hovered(), "getBoundingClientRect").mockReturnValue(
      rect(2, 100, 40, 20),
    );
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(500));
    tip = screen.getByRole("tooltip");
    expect(tip.getAttribute("data-side")).toBe("bottom");
    expect(tip.style.getPropertyValue("--origin")).toBe("top center");
    expect(parseFloat(tip.style.top)).toBeGreaterThanOrEqual(22);
  });

  it("keeps itself 8px inside the viewport horizontally", () => {
    render(
      <Tooltip content="Tip">
        <button>Go</button>
      </Tooltip>,
    );
    vi.spyOn(hovered(), "getBoundingClientRect").mockReturnValue(
      rect(300, 0, 10, 20),
    );
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(500));
    expect(parseFloat(screen.getByRole("tooltip").style.left)).toBe(8);
  });

  it("passes a className to its wrapper", () => {
    render(
      <Tooltip content="Tip" className="w-full">
        <button>Go</button>
      </Tooltip>,
    );
    expect(hovered().className).toContain("w-full");
  });

  it("makes its wrapper the hit target over a disabled button, so hovering it still shows", () => {
    // WebKit sends no pointer events to a disabled control or its ancestors; the span must take them.
    render(
      <Tooltip content="Nothing to save">
        <button disabled>Save</button>
      </Tooltip>,
    );
    expect(hovered().className).toContain("[&>:disabled]:pointer-events-none");
    expect(hovered().className).toContain("has-[:disabled]:cursor-not-allowed");
    fireEvent.pointerEnter(hovered());
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.getByRole("tooltip").textContent).toBe("Nothing to save");
  });

  it("keeps the child's own handlers and description", () => {
    const onFocus = vi.fn();
    render(
      <Tooltip content="Tip">
        <button aria-describedby="hint" onFocus={onFocus}>
          Go
        </button>
      </Tooltip>,
    );
    fireEvent.keyDown(document, { key: "Tab" });
    act(() => screen.getByRole("button").focus());
    expect(onFocus).toHaveBeenCalled();
    expect(screen.getByRole("button").getAttribute("aria-describedby")).toBe(
      `hint ${screen.getByRole("tooltip").id}`,
    );
  });
});
