import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "@/components/ui/dialog";
import { browserShortcut } from "@/lib/browser-input";
import {
  accelerator,
  commandEnabled,
  hint,
  matches,
  MENU_BAR,
  menuSpec,
  modalOpen,
  onCommandsChanged,
  runCommand,
  SHORTCUTS,
  shortcut,
  useShortcut,
  type ShortcutId,
} from "@/lib/shortcuts";
import { ShellDrawer } from "./ui";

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
  run: (e?: KeyboardEvent) => void;
  enabled?: boolean;
}) {
  useShortcut(id, run, enabled);
  return <input data-testid="field" />;
}

describe("the shortcut table", () => {
  it("lists each shortcut once, with unique combos per scope", () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    for (const scope of ["app", "composer", "review", "terminal"] as const) {
      const combos = SHORTCUTS.filter((s) => s.scope === scope).map(
        (s) => s.combo,
      );
      expect(combos.length).toBeGreaterThan(0);
      expect(new Set(combos).size).toBe(combos.length);
    }
    expect(shortcut("tab-9").combo).toBe("Mod+9");
    expect(shortcut("dictate").note).toBe("In the file viewer: edits");
  });

  it("holds the whole Mac map (spec 5.5)", () => {
    const map: Partial<Record<ShortcutId, string>> = {
      palette: "Mod+K",
      "open-file": "Mod+P",
      "shortcut-sheet": "Mod+/",
      "new-session": "Mod+N",
      "new-chat": "Mod+T",
      "new-chat-anywhere": "Mod+Alt+N",
      "show-workspaces": "Mod+Alt+1",
      "show-chats": "Mod+Alt+2",
      "close-tab": "Mod+W",
      "reopen-tab": "Mod+Shift+T",
      "tab-1": "Mod+1",
      "tab-9": "Mod+9",
      "next-tab": "Ctrl+Tab",
      "prev-tab": "Ctrl+Shift+Tab",
      "next-worktree": "Mod+Alt+ArrowDown",
      "prev-worktree": "Mod+Alt+ArrowUp",
      jump: "Mod+J",
      "toggle-sidebar": "Mod+B",
      "toggle-panel": "Mod+Alt+B",
      "show-files": "Mod+Shift+E",
      "show-review": "Mod+Shift+R",
      "show-git": "Mod+Shift+G",
      "show-browser": "Mod+Shift+B",
      "toggle-terminal": "Ctrl+`",
      agents: "Mod+Shift+A",
      "model-picker": "Mod+.",
      "cycle-mode": "Shift+Tab",
      "task-list": "Mod+Shift+L",
      "cycle-effort": "Mod+Shift+.",
      "stop-agent": "Escape",
      attach: "Mod+U",
      dictate: "Mod+E",
    };
    for (const [id, combo] of Object.entries(map)) expect([id, shortcut(id as ShortcutId).combo]).toEqual([id, combo]);
    // Effort left ⌘⇧/ (⌘?, the macOS Help search) and keeps no alias there.
    expect(SHORTCUTS.some((s) => s.combo === "Mod+Shift+/" || s.aliases?.includes("Mod+Shift+/"))).toBe(false);
    // Every entry can be listed: a label, a section, and the ones a focus changes say so.
    for (const s of SHORTCUTS) expect(s.label && s.group).toBeTruthy();
    expect(shortcut("terminal-clear").note).toBe("In the terminal");
    expect(shortcut("close-tab").note).toMatch(/^In the page/);
  });

  it("never gives an app combo to the composer as well", () => {
    const app = new Set(SHORTCUTS.filter((s) => s.scope === "app").map((s) => s.combo));
    for (const s of SHORTCUTS.filter((x) => x.scope === "composer")) expect([s.id, app.has(s.combo)]).toEqual([s.id, false]);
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
    // The terminal had it first; marked handled, so the menu bar does not run it instead.
    expect(fireEvent(area, key({ key: "Tab", ctrlKey: true }))).toBe(false);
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
    // Held back, and marked handled so the menu bar does not run it instead.
    expect(fireEvent(document.body, key({ key: "b", metaKey: true }))).toBe(
      false,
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
      <ShellDrawer open={false} side="left" />,
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(modalOpen()).toBe(false);
    view.rerender(
      <ShellDrawer open />,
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

describe("focus wins on clashes", () => {
  it("leaves ⌘K to a focused terminal, which clears it", () => {
    const palette = vi.fn();
    render(<Bind id="palette" run={palette} />);
    const term = document.createElement("div");
    term.className = "xterm";
    const area = document.createElement("textarea");
    term.append(area);
    document.body.append(term);
    fireEvent(area, key({ key: "k", metaKey: true }));
    expect(palette).not.toHaveBeenCalled();
    fireEvent(document.body, key({ key: "k", metaKey: true }));
    expect(palette).toHaveBeenCalledTimes(1);
  });

  it("leaves ⌘T, ⌘W and ⌘P to a browser page, which takes them before the app", () => {
    for (const k of ["t", "w", "p"]) {
      expect(browserShortcut({ key: k, code: "", keyCode: 0, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, "macos")).not.toBeNull();
    }
    expect(shortcut("new-chat").note).toBe("In the page: opens a tab");
    // ⌘T opens a tab; a chat with no worktree is ⌥⌘N.
    expect(shortcut("new-chat").label).toBe("New tab");
    expect(shortcut("new-chat-anywhere").label).toBe("New chat");
    expect(shortcut("open-file").note).toBe("In the page: prints it");
  });

  it("leaves ⌘E to whoever has focus: the file viewer edits, a text field dictates", () => {
    const run = vi.fn();
    render(<Bind id="dictate" run={run} />);
    expect(fireEvent(window, key({ key: "e", metaKey: true }))).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(shortcut("dictate").note).toBe("In the file viewer: edits");
  });

  it("opens the palette, ⌘P and the sheet over a dialog, the palette's own included", () => {
    const palette = vi.fn();
    const sheet = vi.fn();
    const files = vi.fn();
    render(
      <>
        <Bind id="palette" run={palette} />
        <Bind id="shortcut-sheet" run={sheet} />
        <Bind id="open-file" run={files} />
      </>,
    );
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    fireEvent(window, key({ key: "k", metaKey: true }));
    fireEvent(window, key({ key: "/", metaKey: true }));
    fireEvent(window, key({ key: "p", metaKey: true }));
    expect([palette, sheet, files].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  });
});

describe("runCommand", () => {
  it("runs the newest enabled handler, with no key event, and says when nothing runs it", () => {
    const older = vi.fn();
    const newer = vi.fn();
    render(<Bind id="toggle-sidebar" run={older} />);
    const second = render(<Bind id="toggle-sidebar" run={newer} />);
    expect(runCommand("toggle-sidebar")).toBe(true);
    expect(newer).toHaveBeenCalledWith();
    second.rerender(<Bind id="toggle-sidebar" run={newer} enabled={false} />);
    runCommand("toggle-sidebar");
    expect(older).toHaveBeenCalledTimes(1);
    expect(runCommand("jump")).toBe(false);
    expect(commandEnabled("jump")).toBe(false);
  });

  it("runs a composer command the keyboard never dispatches", () => {
    const run = vi.fn();
    render(<Bind id="model-picker" run={run} />);
    fireEvent(window, key({ key: ".", code: "Period", metaKey: true }));
    expect(run).not.toHaveBeenCalled();
    expect(runCommand("model-picker")).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("tells listeners once when a command turns on or off", async () => {
    const heard = vi.fn();
    const off = onCommandsChanged(heard);
    const view = render(<Bind id="jump" run={() => {}} />);
    await Promise.resolve();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(commandEnabled("jump")).toBe(true);
    view.rerender(<Bind id="jump" run={() => {}} enabled={false} />);
    await Promise.resolve();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(commandEnabled("jump")).toBe(false);
    off();
  });
});

describe("the menu bar", () => {
  it("carries each command's label and combo from the table", () => {
    const spec = menuSpec();
    expect(spec.menus.map((m) => m.title)).toEqual(["File", "View", "Go", "Agent", "Window", "Help"]);
    const items = [...spec.app, ...spec.menus.flatMap((m) => m.items).filter((i) => i !== null)];
    expect(items.length).toBe(MENU_BAR.flatMap((m) => m.items).filter((i) => i !== "-").length + 1);
    expect(spec.app.map((i) => i.id)).toEqual(["settings"]);
    for (const item of items) {
      const s = shortcut(item.id);
      expect(item.label).toBe(s.label);
      expect(item.accelerator).toBe(item.id === "stop-agent" ? null : s.combo.replace(/^Mod\+/, "CmdOrCtrl+"));
    }
    expect(items.find((i) => i.id === "show-files")?.accelerator).toBe("CmdOrCtrl+Shift+E");
    expect(items.find((i) => i.id === "next-tab")?.accelerator).toBe("Ctrl+Tab");
    // The chats commands are in the menu: a new chat under File, the two views under View.
    expect(items.find((i) => i.id === "new-chat-anywhere")?.accelerator).toBe("CmdOrCtrl+Alt+N");
    expect(items.find((i) => i.id === "show-chats")?.accelerator).toBe("CmdOrCtrl+Alt+2");
    expect(items.find((i) => i.id === "show-workspaces")?.accelerator).toBe("CmdOrCtrl+Alt+1");
  });

  it("gives a bare key no native accelerator, so the menu never takes it from the page", () => {
    expect(menuSpec().menus.flatMap((m) => m.items).find((i) => i?.id === "stop-agent")?.accelerator).toBeNull();
    expect(accelerator("Escape")).toBeNull();
    expect(accelerator("Shift+Tab")).toBeNull();
    expect(accelerator("J")).toBeNull();
    expect(accelerator("Ctrl+`")).toBe("Ctrl+`");
    expect(accelerator("Mod+Alt+ArrowDown")).toBe("CmdOrCtrl+Alt+ArrowDown");
  });
});
