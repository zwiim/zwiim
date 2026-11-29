import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "@/components/ui/dialog";
import { Drawer } from "@/components/ui/drawer";
import {
  hint,
  matches,
  modalOpen,
  SHORTCUTS,
  shortcut,
  useShortcut,
  type ShortcutId,
} from "@/lib/shortcuts";

// The shortcut map is Mac-only; jsdom is not a Mac, so these tests are.
vi.mock("@/lib/platform", async (original) => {
  const real = await original<typeof import("@/lib/platform")>();
  return {
    ...real,
    platform: () => "macos" as const,
    isModKey: (
      e: { metaKey: boolean; ctrlKey: boolean },
      p: "macos" = "macos",
    ) => real.isModKey(e, p),
    formatShortcut: (combo: string, p: "macos" = "macos") =>
      real.formatShortcut(combo, p),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function key(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
}

function Bind({
  id,
  run,
  enabled,
}: {
  id: ShortcutId;
  run: (e: KeyboardEvent) => void;
  enabled?: boolean;
}) {
  useShortcut(id, run, enabled);
  return <input data-testid="field" />;
}

describe("the shortcut table", () => {
  it("lists each shortcut once, with unique combos per scope", () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    for (const scope of ["app", "composer"] as const) {
      const combos = SHORTCUTS.filter((s) => s.scope === scope).map(
        (s) => s.combo,
      );
      expect(combos.length).toBeGreaterThan(0);
      expect(new Set(combos).size).toBe(combos.length);
    }
    expect(shortcut("tab-9").combo).toBe("Mod+9");
    expect(shortcut("dictate").note).toBe("In the file viewer: edits");
  });

  it("formats a hint in Mac keys", () => {
    expect(hint("show-files")).toBe("⌘⇧E");
    expect(hint("next-tab")).toBe("⌃Tab");
    expect(hint("settings")).toBe("⌘,");
  });
});

describe("matches", () => {
  it("matches exact modifiers only", () => {
    expect(matches(key({ key: "b", metaKey: true }), "Mod+B")).toBe(true);
    expect(matches(key({ key: "B", metaKey: true }), "Mod+B")).toBe(true);
    expect(
      matches(key({ key: "b", metaKey: true, shiftKey: true }), "Mod+B"),
    ).toBe(false);
    expect(
      matches(key({ key: "b", metaKey: true, altKey: true }), "Mod+B"),
    ).toBe(false);
    expect(matches(key({ key: "b" }), "Mod+B")).toBe(false);
    expect(matches(key({ key: "b", ctrlKey: true }), "Mod+B")).toBe(false);
  });

  it("takes Ctrl as Control, never as the Command key", () => {
    expect(
      matches(key({ key: "`", code: "Backquote", ctrlKey: true }), "Ctrl+`"),
    ).toBe(true);
    expect(
      matches(
        key({ key: "`", code: "Backquote", ctrlKey: true, metaKey: true }),
        "Ctrl+`",
      ),
    ).toBe(false);
    expect(matches(key({ key: "Tab", ctrlKey: true }), "Ctrl+Tab")).toBe(true);
    expect(
      matches(key({ key: "Tab", ctrlKey: true, shiftKey: true }), "Ctrl+Tab"),
    ).toBe(false);
    expect(
      matches(
        key({ key: "Tab", ctrlKey: true, shiftKey: true }),
        "Ctrl+Shift+Tab",
      ),
    ).toBe(true);
  });

  it("falls back to the physical key where Shift or Option change what it types", () => {
    expect(
      matches(key({ key: "1", code: "Digit1", metaKey: true }), "Mod+1"),
    ).toBe(true);
    expect(
      matches(
        key({ key: "!", code: "Digit1", metaKey: true, shiftKey: true }),
        "Mod+Shift+1",
      ),
    ).toBe(true);
    expect(
      matches(
        key({ key: ">", code: "Period", metaKey: true, shiftKey: true }),
        "Mod+Shift+.",
      ),
    ).toBe(true);
    expect(
      matches(
        key({ key: "∫", code: "KeyB", metaKey: true, altKey: true }),
        "Mod+Alt+B",
      ),
    ).toBe(true);
    expect(
      matches(
        key({ key: "ArrowDown", metaKey: true, altKey: true }),
        "Mod+Alt+ArrowDown",
      ),
    ).toBe(true);
    // A letter alone follows what the layout types, not where the key sits.
    expect(
      matches(key({ key: "x", code: "KeyB", metaKey: true }), "Mod+B"),
    ).toBe(false);
  });
});

describe("the dispatcher", () => {
  it("runs an app shortcut from anywhere, a text field included", () => {
    const run = vi.fn();
    const { getByTestId } = render(<Bind id="toggle-sidebar" run={run} />);
    const notPrevented = fireEvent(
      getByTestId("field"),
      key({ key: "b", metaKey: true }),
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(notPrevented).toBe(false);
  });

  it("leaves a key to a focused terminal unless it carries Mod, and always lets the terminal toggle through", () => {
    const next = vi.fn();
    const sidebar = vi.fn();
    const toggle = vi.fn();
    render(
      <>
        <Bind id="next-tab" run={next} />
        <Bind id="toggle-sidebar" run={sidebar} />
        <Bind id="toggle-terminal" run={toggle} />
      </>,
    );
    const term = document.createElement("div");
    term.className = "xterm";
    const area = document.createElement("textarea");
    term.append(area);
    document.body.append(term);
    expect(fireEvent(area, key({ key: "Tab", ctrlKey: true }))).toBe(true);
    expect(next).not.toHaveBeenCalled();
    fireEvent(area, key({ key: "b", metaKey: true }));
    expect(sidebar).toHaveBeenCalledTimes(1);
    fireEvent(area, key({ key: "`", code: "Backquote", ctrlKey: true }));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("does nothing while a modal dialog is open, also from inside it", () => {
    const run = vi.fn();
    render(<Bind id="toggle-sidebar" run={run} />);
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const inner = document.createElement("button");
    modal.append(inner);
    document.body.append(modal);
    expect(fireEvent(document.body, key({ key: "b", metaKey: true }))).toBe(
      true,
    );
    expect(run).not.toHaveBeenCalled();
    fireEvent(inner, key({ key: "b", metaKey: true }));
    expect(run).not.toHaveBeenCalled();
    modal.remove();
    fireEvent(document.body, key({ key: "b", metaKey: true }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs app shortcuts over a drawer, which marks itself data-app-shortcuts", () => {
    const run = vi.fn();
    render(<Bind id="toggle-sidebar" run={run} />);
    const drawer = document.createElement("div");
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-modal", "true");
    drawer.setAttribute("data-app-shortcuts", "");
    const inner = document.createElement("button");
    drawer.append(inner);
    document.body.append(drawer);
    fireEvent(inner, key({ key: "b", metaKey: true }));
    expect(run).toHaveBeenCalledTimes(1);
    // A real dialog over the drawer still holds the shell.
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    fireEvent(inner, key({ key: "b", metaKey: true }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("is not blocked by a closing dialog's exit copy", () => {
    const run = vi.fn();
    render(<Bind id="toggle-sidebar" run={run} />);
    // What Dialog leaves behind: the hidden wrapper, with the box inside it still marked modal.
    const ghost = document.createElement("div");
    ghost.setAttribute("aria-hidden", "true");
    ghost.innerHTML = '<div role="dialog" aria-modal="true"></div>';
    document.body.append(ghost);
    fireEvent(document.body, key({ key: "b", metaKey: true }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs shortcuts while a real Dialog plays its exit, and not before", async () => {
    // A window that can tell motion is allowed makes Dialog leave an exit copy.
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const run = vi.fn();
    const view = render(
      <>
        <Bind id="toggle-sidebar" run={run} />
        <Dialog onClose={() => {}}>
          <button>Inside</button>
        </Dialog>
      </>,
    );
    fireEvent(document.body, key({ key: "b", metaKey: true }));
    expect(run).not.toHaveBeenCalled();
    view.rerender(<Bind id="toggle-sidebar" run={run} />);
    await Promise.resolve();
    const ghost = document.querySelector(
      '[data-state="closed"] [role="dialog"][aria-modal="true"]',
    );
    expect(ghost?.closest('[aria-hidden="true"]')).toBeTruthy();
    fireEvent(document.body, key({ key: "b", metaKey: true }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("tells others whether a modal is open, by the dispatcher's own rule", () => {
    expect(modalOpen()).toBe(false);
    // A closed drawer is no dialog at all, and an open one lets the shell's keys through.
    const view = render(
      <Drawer open={false} side="left" width={240} aria-label="Sidebar" onClose={() => {}}>
        <button>Inside</button>
      </Drawer>,
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(modalOpen()).toBe(false);
    view.rerender(
      <Drawer open side="left" width={240} aria-label="Sidebar" onClose={() => {}}>
        <button>Inside</button>
      </Drawer>,
    );
    expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-modal")).toBe("true");
    expect(modalOpen()).toBe(false);
    // An exit copy does not count; a real modal does, unless the key comes from inside it.
    const ghost = document.createElement("div");
    ghost.setAttribute("aria-hidden", "true");
    ghost.innerHTML = '<div role="dialog" aria-modal="true"></div>';
    document.body.append(ghost);
    expect(modalOpen()).toBe(false);
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const inner = document.createElement("button");
    modal.append(inner);
    document.body.append(modal);
    expect(modalOpen()).toBe(true);
    expect(modalOpen(inner)).toBe(false);
    expect(modalOpen(document.body)).toBe(true);
  });

  it("still opens settings and zooms with a dialog open", () => {
    const settings = vi.fn();
    const zoomIn = vi.fn();
    const zoomOut = vi.fn();
    const reset = vi.fn();
    render(
      <>
        <Bind id="settings" run={settings} />
        <Bind id="zoom-in" run={zoomIn} />
        <Bind id="zoom-out" run={zoomOut} />
        <Bind id="zoom-reset" run={reset} />
      </>,
    );
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    fireEvent(window, key({ key: ",", metaKey: true }));
    fireEvent(window, key({ key: "=", metaKey: true }));
    fireEvent(window, key({ key: "-", metaKey: true }));
    fireEvent(window, key({ key: "0", metaKey: true }));
    expect(
      [settings, zoomIn, zoomOut, reset].map((f) => f.mock.calls.length),
    ).toEqual([1, 1, 1, 1]);
  });

  it("zooms in on the keys the old handler took, and not on others", () => {
    const zoomIn = vi.fn();
    render(<Bind id="zoom-in" run={zoomIn} />);
    fireEvent(window, key({ key: "=", metaKey: true }));
    fireEvent(
      window,
      key({ key: "+", code: "Equal", metaKey: true, shiftKey: true }),
    );
    fireEvent(window, key({ key: "+", metaKey: true }));
    expect(zoomIn).toHaveBeenCalledTimes(3);
    fireEvent(window, key({ key: "=", metaKey: true, altKey: true }));
    fireEvent(window, key({ key: "=" }));
    expect(zoomIn).toHaveBeenCalledTimes(3);
  });

  it("ignores a key event something else already handled", () => {
    const run = vi.fn();
    const { getByTestId } = render(<Bind id="toggle-sidebar" run={run} />);
    const field = getByTestId("field");
    field.addEventListener("keydown", (e) => e.preventDefault());
    fireEvent(field, key({ key: "b", metaKey: true }));
    expect(run).not.toHaveBeenCalled();
  });

  it("never runs a composer shortcut; the composer reads those itself", () => {
    const run = vi.fn();
    render(<Bind id="stop-agent" run={run} />);
    expect(fireEvent(window, key({ key: "Escape" }))).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it("leaves the key alone while its handler is off", () => {
    const run = vi.fn();
    render(<Bind id="toggle-sidebar" run={run} enabled={false} />);
    expect(fireEvent(window, key({ key: "b", metaKey: true }))).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs only the newest enabled handler, and the latest closure", () => {
    const older = vi.fn();
    const newer = vi.fn();
    const first = render(<Bind id="toggle-sidebar" run={older} />);
    const second = render(<Bind id="toggle-sidebar" run={newer} />);
    fireEvent(window, key({ key: "b", metaKey: true }));
    expect([older.mock.calls.length, newer.mock.calls.length]).toEqual([0, 1]);
    second.rerender(<Bind id="toggle-sidebar" run={newer} enabled={false} />);
    fireEvent(window, key({ key: "b", metaKey: true }));
    expect([older.mock.calls.length, newer.mock.calls.length]).toEqual([1, 1]);
    const swapped = vi.fn();
    first.rerender(<Bind id="toggle-sidebar" run={swapped} />);
    fireEvent(window, key({ key: "b", metaKey: true }));
    expect(swapped).toHaveBeenCalledTimes(1);
  });

  it("holds one window listener while anything subscribes, and none after", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const count = (spy: typeof add) =>
      spy.mock.calls.filter(([type]) => type === "keydown").length;
    const a = render(<Bind id="toggle-sidebar" run={() => {}} />);
    const b = render(<Bind id="toggle-panel" run={() => {}} />);
    expect(count(add)).toBe(1);
    a.unmount();
    expect(count(remove)).toBe(0);
    b.unmount();
    expect(count(remove)).toBe(1);
    add.mockRestore();
    remove.mockRestore();
  });
});
