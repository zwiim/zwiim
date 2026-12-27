// The Editor: a worktree's other view (DESIGN.md "Editor"). The chat and the open files are the same mounted elements in
// both views; these tests hold on to the nodes to prove it.
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workbench } from "@/App";
import { platform } from "@/lib/platform";
import { rememberWelcomed } from "@/lib/prefs";
import { tick } from "./fakes";
import { bridge, mount, workbenchHost, ws } from "./workbench";

// jsdom cannot render xterm; only the terminal list matters here.
vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => rememberWelcomed());

const MOD = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
const composer = () => within(screen.getByTestId("composer")).getByRole("textbox", { hidden: true }) as HTMLTextAreaElement;
/** Press a key where focus is, as the shell hears it. */
async function press(init: KeyboardEventInit) {
  fireEvent.keyDown(document.activeElement ?? window, init);
  await tick();
}
const toggleEditor = () => press({ key: "´", code: "KeyE", altKey: true, ...MOD });
async function click(el: Element) {
  fireEvent.click(el);
  await tick();
}
const openEditor = () => click(button("Editor"));
const backToChat = () => click(button("Back to chat"));
const openFile = (name: string) => click(within(screen.getByTestId("file-tree")).getByText(name));

describe("switching a worktree between Chat and Editor", () => {
  it("opens from the panel's tab row and comes back from the same corner", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    expect(within(screen.getByRole("navigation", { name: "Views" })).getByRole("button", { name: "Editor" })).toBeTruthy();
    await openEditor();
    expect(button("Back to chat")).toBe(document.activeElement);
    expect(noButton("Editor")).toBeNull();
    await backToChat();
    expect(button("Editor")).toBe(document.activeElement);
    expect(noButton("Back to chat")).toBeNull();
    c.dispose();
  });

  it("keeps the button when the panel is closed, and works with ⌥⌘E", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await press({ key: "∫", code: "KeyB", altKey: true, ...MOD });
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: "Editor" })).toBeTruthy();
    await toggleEditor();
    expect(button("Back to chat")).toBeTruthy();
    await toggleEditor();
    expect(button("Editor")).toBeTruthy();
    c.dispose();
  });

  it("is remembered per worktree", async () => {
    let c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    await click(screen.getByTestId("workspace-w2").querySelector("button")!);
    expect(button("Editor")).toBeTruthy();
    await click(screen.getByTestId("workspace-w1").querySelector("button")!);
    expect(button("Back to chat")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("zwiim.desktop.in-editor.h1")!)).toEqual(["w1"]);
    c.dispose();
    cleanup();
    c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    expect(button("Back to chat")).toBeTruthy();
    c.dispose();
  });

  it("never remounts the chat or a file", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openFile("a.txt");
    const box = composer();
    const pane = screen.getByTestId("file-view");
    await openEditor();
    expect(composer()).toBe(box);
    expect(screen.getByTestId("file-view")).toBe(pane);
    await backToChat();
    expect(composer()).toBe(box);
    expect(screen.getByTestId("file-view")).toBe(pane);
    c.dispose();
  });

  it("keeps a file's unsaved typing across the switch, and still asks before closing it", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openFile("a.txt");
    await click(button("Edit"));
    const text = () => screen.getByLabelText("File text") as HTMLTextAreaElement;
    fireEvent.change(text(), { target: { value: "hello from me" } });
    await openEditor();
    expect(text().value).toBe("hello from me");
    await backToChat();
    expect(text().value).toBe("hello from me");
    await openEditor();
    await click(button("Close a.txt"));
    expect(screen.getByRole("dialog", { name: "Discard unsaved edits?" })).toBeTruthy();
    c.dispose();
  });

  it("shows the chat again on Back to chat, and the same file on the way in", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    expect(screen.getByText("No file open")).toBeTruthy();
    await backToChat();
    await openFile("a.txt");
    await openEditor();
    const files = () => screen.getByRole("navigation", { name: "Open files" });
    expect(within(files()).getByRole("button", { name: "a.txt" }).getAttribute("aria-current")).toBe("page");
    await backToChat();
    expect(composer().closest('[aria-hidden="true"]')).toBeNull();
    await openEditor();
    expect(within(files()).getByRole("button", { name: "a.txt" }).getAttribute("aria-current")).toBe("page");
    c.dispose();
  });

  it("goes back to Chat when the worktree is archived, with no Editor button", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await click(screen.getByTestId("workspace-w2").querySelector("button")!);
    await openEditor();
    await t.feedEvent("workspace.changed", { workspace: { ...ws("w2"), removed: true } });
    await tick();
    expect(noButton("Back to chat")).toBeNull();
    expect(noButton("Editor")).toBeNull();
    expect(composer().disabled).toBe(true);
    c.dispose();
  });
});
