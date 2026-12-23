import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, type SessionSummary, type WorkspaceInfo } from "@zwiim/sdk";
import { Workbench } from "@/App";
import type { NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { sidebarView } from "@/lib/prefs";
import { FakeTransport, hostHello, tick } from "./fakes";

// jsdom cannot render xterm; only the terminal list matters here.
vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
// The shortcut map is Mac-only; jsdom is not a Mac, so these tests are.
vi.mock("@/lib/platform", async (original) => {
  const real = await original<typeof import("@/lib/platform")>();
  return { ...real, platform: () => "macos" as const };
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const bridge = (): NativeBridge =>
  ({
    discover: vi.fn(),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: false, account: null })),
    signIn: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
  }) as unknown as NativeBridge;

const repo: WorkspaceInfo = {
  workspace_id: "w1",
  name: "repo",
  alias: null,
  kind: "root",
  parent_workspace_id: null,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  is_git_repo: true,
  display_path: null,
};

const chat = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: id,
  workspace_id: null,
  title: `chat ${id}`,
  agent: "claude_code",
  status: "pending_review",
  live: false,
  created_at: "2026-12-24T08:00:00Z",
  updated_at: "2026-12-24T08:00:00Z",
  ...extra,
});

/** A Host with one workspace; `free` is whether it starts sessions with no workspace. */
async function mount(options: { free?: boolean } = {}) {
  const t = new FakeTransport();
  const capabilities = CLIENT_CAPABILITIES.filter((c) => options.free !== false || c !== "session.free");
  t.handlers["host.hello"] = () => hostHello({ capabilities });
  t.handlers["workspace.list"] = () => [repo];
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <Workbench bridge={bridge()} />
    </HostProvider>,
  );
  await tick();
  return { t, controller };
}

const radio = (name: RegExp | string) => screen.getByRole("radio", { name });
const MOD_ALT = { metaKey: true, altKey: true };

describe("the sidebar's Workspaces | Chats switch", () => {
  it("is a radiogroup under the header, on Workspaces first, with the workspace tree shown", async () => {
    const { controller } = await mount();
    expect(screen.getByRole("radiogroup", { name: "Show" })).toBeTruthy();
    expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true");
    expect(radio("Chats").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("workspace-tree")).toBeTruthy();
    controller.dispose();
  });

  it("is not there when the Host cannot start a session with no workspace", async () => {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const { controller } = await mount({ free: false });
    expect(screen.queryByRole("radiogroup", { name: "Show" })).toBeNull();
    expect(screen.getByTestId("workspace-tree")).toBeTruthy();
    // And its keys do nothing there.
    fireEvent.keyDown(window, { key: "™", code: "Digit2", ...MOD_ALT });
    expect(screen.getByTestId("workspace-tree")).toBeTruthy();
    controller.dispose();
  });

  it("shows Chats, remembers it on this computer, and says so politely", async () => {
    const { controller } = await mount();
    fireEvent.click(radio("Chats"));
    expect(radio("Chats").getAttribute("aria-checked")).toBe("true");
    expect(sidebarView()).toBe("chats");
    // The tree stays mounted behind the chats, out of reach.
    expect(screen.getByTestId("workspace-tree").closest(".hidden")).not.toBeNull();
    expect(screen.getByTestId("view-announcement").textContent).toBe("Showing Chats");
    fireEvent.click(radio("Workspaces"));
    expect(sidebarView()).toBe("workspaces");
    expect(screen.getByTestId("workspace-tree").closest(".hidden")).toBeNull();
    expect(screen.getByTestId("view-announcement").textContent).toBe("Showing Workspaces");
    controller.dispose();
  });

  it("opens on the view it was left on", async () => {
    window.localStorage.setItem("zwiim.desktop.sidebar-view", JSON.stringify("chats"));
    const { controller } = await mount();
    expect(radio("Chats").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("view-announcement").textContent).toBe("");
    controller.dispose();
  });

  it("switches with ⌥⌘1 and ⌥⌘2", async () => {
    const { controller } = await mount();
    fireEvent.keyDown(window, { key: "™", code: "Digit2", ...MOD_ALT });
    expect(radio("Chats").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(window, { key: "¡", code: "Digit1", ...MOD_ALT });
    expect(radio("Workspaces").getAttribute("aria-checked")).toBe("true");
    controller.dispose();
  });

  it("counts the chats that wait on you on Chats, and reads the count", async () => {
    const { t, controller } = await mount();
    expect(radio(/^Chats/).textContent).toBe("Chats");
    await t.feedEvent("session.changed", { session: chat("c1", { attention: "needs_you" }) });
    await t.feedEvent("session.changed", { session: chat("c2", { attention: "needs_you" }) });
    await t.feedEvent("session.changed", { session: chat("c3") });
    expect(screen.getByRole("radio", { name: "Chats, 2 waiting on you" })).toBeTruthy();
    await act(async () => {});
    controller.dispose();
  });
});
