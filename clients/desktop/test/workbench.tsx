// The mounted workbench the shell's and the Editor's tests share. Each test file mocks xterm itself (`vi.mock` is per file).
import { render } from "@testing-library/react";
import { vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, type WorkspaceInfo } from "@zwiim/sdk";
import type { DiscoveredHost, NativeBridge } from "@/lib/bridge";
import { HostProvider } from "@/lib/host-context";
import { FakeTransport, hostHello, tick } from "./fakes";

export const host: DiscoveredHost = { host_id: "h1", url: "http://127.0.0.1:1", token: "t", pid: 7, running: true };

export function bridge(overrides: Partial<NativeBridge> = {}): NativeBridge {
  return {
    discover: vi.fn(async () => host),
    startHost: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => null),
    accountStatus: vi.fn(async () => ({ available: false, account: null })),
    signIn: vi.fn(async () => ({ user_id: "u1", email: "me@example.com" })),
    cancelSignIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    ...overrides,
  };
}

export const ws = (id: string): WorkspaceInfo => ({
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

export async function mount(t: FakeTransport, ui: React.ReactNode) {
  const client = new HostClient({ transport: t, random: () => 0.5 });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(<HostProvider value={controller}>{ui}</HostProvider>);
  await tick();
  return controller;
}

/** Root workspaces a click selects: a Host from before publishing (a root's click opens a worktree since, in publish.test). */
export function workbenchHost() {
  const t = new FakeTransport();
  t.handlers["host.hello"] = () =>
    hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.publish" && c !== "workspace.review") });
  t.handlers["workspace.list"] = () => [ws("w1"), ws("w2")];
  t.handlers["session.list"] = (p) =>
    p.workspace_id === "w2"
      ? [
          {
            session_id: "s9",
            workspace_id: null,
            title: "old task",
            agent: "claude_code",
            status: "pending_review",
            live: false,
            created_at: "",
            updated_at: "",
          },
        ]
      : [];
  t.handlers["workspace.tree"] = () => [{ name: "a.txt", path: "a.txt", kind: "file" }];
  t.handlers["files.read"] = (p) => ({
    path: p.path,
    content: "hello from a",
    etag: "e",
    truncated: false,
    binary: false,
    size: 12,
  });
  return t;
}
