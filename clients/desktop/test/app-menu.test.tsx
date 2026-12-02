import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY_ECHO_MS, menuClickRuns, useAppMenu } from "@/lib/app-menu";
import type { MenuBar } from "@/lib/bridge";
import { menuSpec, ranFromKeyAt, useShortcut, type ShortcutId } from "@/lib/shortcuts";

vi.mock("@/lib/platform", async (original) => {
  const real = await original<typeof import("@/lib/platform")>();
  return { ...real, platform: () => "macos" as const };
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const flush = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});

function fakeMenu() {
  let click: ((id: string) => void) | null = null;
  const menu = {
    set: vi.fn(async (_spec: unknown, onClick: (id: string) => void) => {
      click = onClick;
    }),
    enable: vi.fn(async (_enabled: Record<string, boolean>) => {}),
  } satisfies MenuBar;
  return { menu, click: (id: string) => click!(id) };
}

function Bind({ id, run, enabled = true }: { id: ShortcutId; run: () => void; enabled?: boolean }) {
  useShortcut(id, run, enabled);
  return null;
}

function Menu({ menu }: { menu?: MenuBar }) {
  useAppMenu(menu);
  return null;
}


describe("the menu bar", () => {
  it("is built from the registry, with items on while something runs them", async () => {
    const { menu } = fakeMenu();
    const view = render(
      <>
        <Menu menu={menu} />
        <Bind id="toggle-sidebar" run={() => {}} />
      </>,
    );
    await flush();
    expect(menu.set.mock.calls[0]![0]).toEqual(menuSpec());
    const last = () => menu.enable.mock.calls.at(-1)![0];
    expect(last()["toggle-sidebar"]).toBe(true);
    expect(last()["show-files"]).toBe(false);
    view.rerender(
      <>
        <Menu menu={menu} />
        <Bind id="toggle-sidebar" run={() => {}} enabled={false} />
      </>,
    );
    await flush();
    expect(last()["toggle-sidebar"]).toBe(false);
  });

  it("runs a click through the command's handler, once", async () => {
    const { menu, click } = fakeMenu();
    const run = vi.fn();
    render(
      <>
        <Menu menu={menu} />
        <Bind id="show-files" run={run} />
      </>,
    );
    await flush();
    click("show-files");
    expect(run).toHaveBeenCalledTimes(1);
    click("not-a-command");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("drops the echo of a key the page already had, whether or not it ran", async () => {
    const { menu, click } = fakeMenu();
    const run = vi.fn();
    render(
      <>
        <Menu menu={menu} />
        <Bind id="show-files" run={run} />
      </>,
    );
    await flush();
    fireEvent.keyDown(window, { key: "E", code: "KeyE", metaKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    // The accelerator's menu event that follows the same key does not run it again.
    click("show-files");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("drops a click only as the echo of its own key, and follows the key's dialog rule", () => {
    const run = vi.fn();
    render(<Bind id="toggle-panel" run={run} />);
    fireEvent.keyDown(window, { key: "∫", code: "KeyB", metaKey: true, altKey: true });
    const ran = ranFromKeyAt("toggle-panel")!;
    expect(run).toHaveBeenCalledTimes(1);
    expect(menuClickRuns("toggle-panel", ran + KEY_ECHO_MS - 1)).toBe(false);
    expect(menuClickRuns("toggle-panel", ran + KEY_ECHO_MS + 1)).toBe(true);
    // Another command's key does not hold this one back.
    expect(menuClickRuns("toggle-terminal", ran + 1)).toBe(true);
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    expect(menuClickRuns("toggle-terminal", ran + 1)).toBe(false);
    expect(menuClickRuns("settings", ran + 1)).toBe(true);
    expect(menuClickRuns("palette", ran + 1)).toBe(true);
  });

  it("never hears a key the dispatcher held back: it is marked handled", () => {
    const run = vi.fn();
    render(<Bind id="toggle-terminal" run={run} />);
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    // Not run, yet handled: the web view does not pass it on to the menu bar.
    expect(fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true })).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("does nothing where there is no menu bar", async () => {
    render(<Menu />);
    await flush();
  });
});
