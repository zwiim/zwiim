// The shell's keys and focus in windows too narrow to dock: the sidebar as a
// rail (1000) or behind ☰ (800), the panel as a drawer. test/setup.ts starts
// every other test at 1440, where both sides dock.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, type WorkspaceInfo } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge, VoiceBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { platform } from "@/lib/platform";
import { rememberWelcomed } from "@/lib/prefs";
import { FakeTransport, hostHello, tick } from "./fakes";

const MOD = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };

afterEach(cleanup);
beforeEach(() => rememberWelcomed());

function voice(): VoiceBridge {
  return {
    models: vi.fn(async () => []),
    download: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
    inputs: vi.fn(async () => []),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => ""),
    cancel: vi.fn(async () => {}),
    unloadAfter: vi.fn(async () => {}),
    listen: vi.fn(async () => () => {}),
  };
}

function bridge(v: VoiceBridge): NativeBridge {
  return {
    discover: vi.fn(async () => null),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: false, account: null })),
    signIn: vi.fn(async () => ({ user_id: "u1", email: null })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    voice: v,
  };
}

const ws = (id: string): WorkspaceInfo => ({
  workspace_id: id,
  name: `repo-${id}`,
  alias: null,
  kind: "root",
  parent_workspace_id: null,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  checkout_kept: false,
  is_git_repo: true,
  display_path: null,
});

function host() {
  const t = new FakeTransport();
  t.handlers["host.hello"] = () =>
    hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.publish") });
  t.handlers["workspace.list"] = () => [ws("w1")];
  t.handlers["workspace.tree"] = () => [{ name: "a.txt", path: "a.txt", kind: "file" }];
  t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }];
  t.handlers["git.log"] = () => ({ entries: [] });
  return t;
}

async function mount(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  const v = voice();
  const t = host();
  const client = new HostClient({ transport: t, random: () => 0.5 });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <Workbench bridge={bridge(v)} />
    </HostProvider>,
  );
  await tick();
  return { controller, voice: v };
}

const drawer = (name: string) => screen.queryByRole("dialog", { name });
const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? window, init);
/** Focus is somewhere a person can type or act from: never lost to the page. */
const focusKept = () => expect(document.activeElement).not.toBe(document.body);

describe.each([1000, 800])("a %ipx window", (width) => {
  it("⌘B opens the sidebar's drawer with focus inside, and closes it with focus kept", async () => {
    const { controller } = await mount(width);
    expect(drawer("Sidebar")).toBeNull();
    press({ key: "b", ...MOD });
    const open = drawer("Sidebar")!;
    expect(open.contains(document.activeElement)).toBe(true);
    press({ key: "b", ...MOD });
    expect(drawer("Sidebar")).toBeNull();
    focusKept();
    controller.dispose();
  });

  it("a worktree's + in the sidebar's drawer starts a session and closes the drawer, so the composer shows", async () => {
    const { controller } = await mount(width);
    // A 1000px window keeps the rail: New session, Search and Settings sit on it too (mockup v24 `.rail`).
    if (width === 1000) {
      const rail = within(screen.getByRole("button", { name: "Show sidebar" }).closest("aside")!);
      for (const name of ["New session", "Search", "Settings"]) expect(rail.getByRole("button", { name })).toBeTruthy();
    }
    press({ key: "b", ...MOD });
    const open = drawer("Sidebar")!;
    // A session starts from a worktree's +; the drawer is the sidebar, so it goes.
    const start = within(open).getAllByRole("button", { name: /^New session in / })[0] as HTMLButtonElement;
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    expect(drawer("Sidebar")).toBeNull();
    expect(screen.getByPlaceholderText(/^Describe the task/)).toBeTruthy();
    controller.dispose();
  });

  it("⌘⌥B opens the panel's drawer with focus inside, and closes it with focus kept", async () => {
    const { controller } = await mount(width);
    press({ key: "∫", altKey: true, code: "KeyB", ...MOD });
    const open = drawer("Workspace panel")!;
    expect(open.contains(document.activeElement)).toBe(true);
    press({ key: "∫", altKey: true, code: "KeyB", ...MOD });
    expect(drawer("Workspace panel")).toBeNull();
    focusKept();
    controller.dispose();
  });

  it("⌘⇧G opens the panel's drawer on Git; Esc in the commit sheet closes only the sheet, then Esc closes it", async () => {
    const { controller } = await mount(width);
    press({ key: "G", shiftKey: true, ...MOD });
    await tick();
    const open = drawer("Workspace panel")!;
    expect(within(open).getByRole("button", { name: "Git", current: "page" })).toBeTruthy();
    fireEvent.click(within(open).getByRole("option", { name: "Uncommitted changes, 1 file" }));
    const message = within(open).getByLabelText("Commit message");
    message.focus();
    fireEvent.keyDown(message, { key: "Escape" });
    expect(drawer("Workspace panel")).toBeTruthy();
    expect(within(open).queryByRole("dialog", { name: "Commit changes" })?.getAttribute("data-state") ?? "closed").toBe("closed");
    expect(document.activeElement).toBe(within(open).getByRole("listbox", { name: "Commits" }));
    open.focus();
    press({ key: "Escape" });
    expect(drawer("Workspace panel")).toBeNull();
    focusKept();
    controller.dispose();
  });

  it("⌘E dictates in the composer while the columns are closed drawers", async () => {
    const { controller, voice } = await mount(width);
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Dictate" }) as HTMLButtonElement).disabled).toBe(false),
    );
    screen.getByPlaceholderText(/^Describe the task/).focus();
    fireEvent.keyDown(window, { key: "e", ...MOD });
    fireEvent.keyUp(window, { key: "e" });
    await waitFor(() => expect(voice.start).toHaveBeenCalledTimes(1));
    await act(async () => {});
    controller.dispose();
  });
});
