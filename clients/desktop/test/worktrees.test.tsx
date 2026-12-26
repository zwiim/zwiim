import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_CAPABILITIES,
  HostClient,
  HostController,
  ZwiimClientError,
  type SessionSummary,
  type WorkspaceInfo,
  type WorkspaceInspection,
} from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { DiffPanel, uncommittedPaths } from "@/panels/DiffPanel";
import { SessionPanel } from "@/panels/SessionPanel";
import { removalNote, Sidebar, type SidebarProps } from "@/panels/Sidebar";
import { busyMessage } from "@/panels/removal-copy";
import { orderedBranches } from "@/panels/BasePicker";
import { fetchLine } from "@/panels/NewWorktree";
import { OpenSettingsContext } from "@/settings/open";
import { FakeTransport, hostHello, tick } from "./fakes";
import { openProject } from "./ui";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const BASE = "3f9e1a2".padEnd(40, "b");
const root: WorkspaceInfo = {
  workspace_id: "root",
  name: "repo",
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
};
const worktree = (id: string, extra: Partial<WorkspaceInfo> = {}): WorkspaceInfo => ({
  workspace_id: id,
  name: `repo-${id}`,
  alias: null,
  kind: "worktree",
  parent_workspace_id: "root",
  branch: `zwiim/${id}`,
  base_branch: "main",
  base_commit: BASE,
  removed: false,
  checkout_kept: false,
  is_git_repo: true,
  display_path: null,
  ...extra,
});
const session = (id: string, agent: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  session_id: id,
  workspace_id: null,
  title: `task ${id}`,
  agent,
  status: "pending_review",
  live: false,
  created_at: "",
  updated_at: "",
  ...extra,
});

async function mount(t: FakeTransport, ui: (c: HostController) => React.ReactNode) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(<HostProvider value={controller}>{ui(controller)}</HostProvider>);
  await tick();
  return controller;
}

function sidebarProps(overrides: Partial<SidebarProps> = {}): SidebarProps {
  return {
    workspaceId: null,
    onSelectWorkspace: vi.fn(),
    onSessionStarted: vi.fn(),
    pickFolder: vi.fn(async () => null),
    remote: false,
    ...overrides,
  };
}

/** A Host from before publishing: + adds the picked folder as it is (the publish flow is in publish.test). */
function beforePublishing(t: FakeTransport) {
  t.handlers["host.hello"] = () =>
    hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.publish") });
  return t;
}

/** A host with a root, a working worktree, and a removed worktree that kept a session. */
function treeHost() {
  const t = new FakeTransport();
  const sessions: Record<string, SessionSummary[]> = {
    root: [session("s0", "claude_code")],
    a1b2c3d4: [
      session("s1", "claude_code", { live: true, status: "in_progress" }),
      session("s2", "codex", { live: true }),
    ],
    gone0000: [session("s3", "claude_code")],
  };
  t.handlers["workspace.list"] = () => [
    root,
    worktree("a1b2c3d4"),
    worktree("gone0000", { removed: true, branch: null }),
  ];
  t.handlers["session.list"] = (p) => sessions[p.workspace_id] ?? [];
  // The archive setting unset: it deletes.
  t.handlers["settings.get"] = () => ({ values: {} });
  return { t, sessions };
}

describe("workspace tree", () => {
  it("starts a session from a worktree's +, which a repository, an archived worktree and a Sidebar without the handler have not", async () => {
    const { t } = treeHost();
    const onNewSession = vi.fn();
    await mount(t, () => <Sidebar {...sidebarProps({ onNewSession })} />);
    expect(screen.getAllByRole("button", { name: /^New session in / })).toHaveLength(1);
    const plus = screen.getByRole("button", { name: "New session in zwiim/a1b2c3d4" });
    expect(plus.closest("[data-testid=workspace-a1b2c3d4]")).not.toBeNull();
    fireEvent.click(plus);
    expect(onNewSession).toHaveBeenCalledWith("a1b2c3d4");
    cleanup();
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    expect(screen.queryByRole("button", { name: /^New session in / })).toBeNull();
  });

  it("shows root → worktrees with branch, base, and working counts, but not sessions", async () => {
    const { t } = treeHost();
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    const tree = screen.getByTestId("workspace-tree").textContent!;
    expect(tree).toContain("repo");
    expect(tree).toContain("main");
    // A repository's title carries its branch, which the row cuts first.
    expect(screen.getByTitle("repo · main")).toBeTruthy();
    const wt = screen.getByTestId("workspace-a1b2c3d4").textContent!;
    expect(wt).toContain("zwiim/a1b2c3d4");
    // The title carries the whole name, which the row may cut off, its base, and the count the actions cover.
    const row = screen.getByTitle("zwiim/a1b2c3d4 · base main@3f9e1a2 · 2 sessions, 1 working");
    // Names first: the row shows no count; it is in the tooltip and the row's name.
    expect(row.textContent).toBe("zwiim/a1b2c3d4");
    // The count is in the row's button, so tabbing to the row says it.
    expect(within(row).getByRole("img").getAttribute("aria-label")).toBe("2 sessions, 1 working");
    // Sessions are tabs beside the conversation, not sidebar rows.
    expect(wt).not.toContain("task s1");
    expect(screen.queryByText("New session")).toBeNull();
    // Nested under the root, not beside it.
    expect(screen.getByTestId("workspace-root").contains(screen.getByTestId("workspace-a1b2c3d4"))).toBe(true);
    // Removed worktrees fold under one row until asked for.
    expect(screen.queryByTestId("workspace-gone0000")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1 archived" }));
    const gone = screen.getByTestId("workspace-gone0000");
    expect(gone.textContent).toContain("repo-gone0000");
    expect(gone.querySelector('[title="Archive worktree"]')).toBeNull();
    expect(screen.getAllByTitle("Archive worktree")).toHaveLength(1);
  });

  it("offers no worktrees for a plain folder, and leaves it out of the repository list", async () => {
    const { t } = treeHost();
    // Its click selects it as it always did (a root's click opens a worktree since, in publish.test).
    beforePublishing(t);
    const plain: WorkspaceInfo = { ...root, workspace_id: "plain", name: "notes", is_git_repo: false, branch: null };
    t.handlers["workspace.list"] = () => [root, worktree("a1b2c3d4"), plain];
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    const row = screen.getByTestId("workspace-plain");
    expect(row.textContent).toContain("notes");
    expect(row.querySelector('[title="New worktree"]')).toBeNull();
    expect(screen.getAllByTitle("New worktree")).toHaveLength(1);
    fireEvent.click(screen.getByText("notes"));
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("plain");

    fireEvent.click(screen.getByTitle("New worktree"));
    await tick();
    const repos = within(screen.getByRole("dialog", { name: "New worktree" })).getByLabelText("Repository") as HTMLSelectElement;
    expect([...repos.options].map((o) => o.value)).toEqual(["root"]);
  });

  it("selects a worktree", async () => {
    const { t } = treeHost();
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    fireEvent.click(screen.getByText("zwiim/a1b2c3d4"));
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("a1b2c3d4");
  });

  it("marks a worktree whose branch conflicts with its base", async () => {
    const { t } = treeHost();
    const snapshot = t.snapshot.bind(t);
    const check = { base: "origin/main", base_sha: "b".repeat(40), head_sha: "h".repeat(40) };
    t.snapshot = () => ({ ...snapshot(), conflicts: { a1b2c3d4: { ...check, state: "conflicts" as const, files: ["a", "b"] } } });
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    const row = screen.getByTestId("workspace-a1b2c3d4");
    expect(within(row).getByLabelText("2 files conflict with main")).toBeTruthy();
    await t.feedEvent("workspace.conflicts_changed", { workspace_id: "a1b2c3d4", conflicts: { ...check, state: "clean" } });
    expect(within(row).queryByLabelText("2 files conflict with main")).toBeNull();
  });

  it("marks no conflicts on a Host that doesn't check them", async () => {
    const { t } = treeHost();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.conflicts") });
    const snapshot = t.snapshot.bind(t);
    const check = { base: "origin/main", base_sha: "b".repeat(40), head_sha: "h".repeat(40) };
    t.snapshot = () => ({ ...snapshot(), conflicts: { a1b2c3d4: { ...check, state: "conflicts" as const, files: ["a"] } } });
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    expect(screen.queryByLabelText("1 file conflicts with main")).toBeNull();
  });

  it("creates a worktree from the dialog without a task, and selects it", async () => {
    const { t } = treeHost();
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    fireEvent.click(screen.getByTitle("New worktree"));
    await tick();
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    expect((within(dialog).getByLabelText("Repository") as HTMLSelectElement).value).toBe("root");
    // Nothing is created until asked.
    expect(t.calls.some((c) => c.op === "workspace.create_worktree")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
    await tick();
    expect(t.calls.find((c) => c.op === "workspace.create_worktree")?.params).toEqual({ workspace_id: "root" });
    expect(t.calls.some((c) => c.op === "session.start")).toBe(false);
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("9f8e7d6c");
    // The steps name what the Host made before the dialog goes.
    expect(within(dialog).getByTestId("worktree-steps").textContent).toContain(
      "Created repo-9f8e7d6c · branch zwiim/9f8e7d6c",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("workspace-9f8e7d6c").textContent).toContain("zwiim/9f8e7d6c");
    expect(t.calls.some((c) => c.op === "session.start")).toBe(false);
  });
});

describe("folding", () => {
  it("folds every workspace under the header, and adds one with +", async () => {
    const { t } = treeHost();
    beforePublishing(t);
    t.handlers["workspace.add"] = () => ({ ...root, workspace_id: "new", name: "new" });
    const props = sidebarProps({ pickFolder: vi.fn(async () => "/tmp/new") });
    await mount(t, () => <Sidebar {...props} />);
    const header = screen.getByRole("button", { name: "Workspaces" });
    expect(header.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(header);
    expect(screen.queryByTestId("workspace-tree")).toBeNull();
    expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.folds")!).workspaces).toBe(true);
    expect(screen.queryByText("Add workspace")).toBeNull();
    // Adding unfolds, so the new workspace shows.
    openProject();
    await tick();
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("new");
    expect(screen.getByTestId("workspace-tree")).toBeTruthy();
  });

  it("asks before adding a large plain folder, and adds it anyway when confirmed", async () => {
    const { t } = treeHost();
    beforePublishing(t);
    t.handlers["workspace.add"] = (p: { allow_large?: boolean }) => {
      if (!p.allow_large) throw new ZwiimClientError("large_folder", "big", 409, { files: 5001, bytes: 10, at_least: true });
      return { ...root, workspace_id: "big", name: "big" };
    };
    const props = sidebarProps({ pickFolder: vi.fn(async () => "/tmp/big") });
    await mount(t, () => <Sidebar {...props} />);

    openProject();
    await tick();
    const card = screen.getByRole("alertdialog");
    expect(card.textContent).toContain("Large folder");
    expect(card.textContent).toContain("more than 5,000 files");
    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(props.onSelectWorkspace).not.toHaveBeenCalled();

    openProject();
    await tick();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Add anyway" }));
    await tick();
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("big");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(t.calls.filter((c) => c.op === "workspace.add").map((c) => c.params)).toEqual([
      { path: "/tmp/big" },
      { path: "/tmp/big" },
      { path: "/tmp/big", allow_large: true },
    ]);
  });

  it("announces a failed add as an alert", async () => {
    const { t } = treeHost();
    beforePublishing(t);
    t.handlers["workspace.add"] = () => {
      throw new ZwiimClientError("add_failed", "Could not add the folder", 500);
    };
    const props = sidebarProps({ pickFolder: vi.fn(async () => "/tmp/nope") });
    await mount(t, () => <Sidebar {...props} />);
    openProject();
    await tick();
    expect(screen.getByRole("alert").textContent).toContain("Could not add the folder");
  });

  it("keeps the large-folder card while Add anyway is under way", async () => {
    const { t } = treeHost();
    beforePublishing(t);
    let finish!: () => void;
    t.handlers["workspace.add"] = (p: { allow_large?: boolean }) => {
      if (!p.allow_large) throw new ZwiimClientError("large_folder", "big", 409, { files: 5001, bytes: 10, at_least: true });
      return new Promise((resolve) => {
        finish = () => resolve({ ...root, workspace_id: "big", name: "big" });
      });
    };
    const props = sidebarProps({ pickFolder: vi.fn(async () => "/tmp/big") });
    await mount(t, () => <Sidebar {...props} />);

    openProject();
    await tick();
    const card = screen.getByRole("alertdialog");
    fireEvent.click(within(card).getByRole("button", { name: "Add anyway" }));
    await tick();
    const cancel = within(card).getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    fireEvent.click(cancel);
    expect(screen.getByRole("alertdialog")).toBeTruthy();

    finish();
    await tick();
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("big");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("folds a repository's worktrees, keeping their work and selection on its row", async () => {
    const { t } = treeHost();
    await mount(t, () => <Sidebar {...sidebarProps({ workspaceId: "a1b2c3d4" })} />);
    fireEvent.click(screen.getByTitle("Hide worktrees"));
    expect(screen.queryByTestId("workspace-a1b2c3d4")).toBeNull();
    const row = screen.getByTestId("workspace-root");
    expect(row.textContent).toContain("1 working");
    expect(row.firstElementChild!.className).toContain("bg-sidebar-accent");
    expect(JSON.parse(window.localStorage.getItem("zwiim.desktop.folds")!).repositories).toEqual(["root"]);
    cleanup();

    // Remembered across launches.
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    expect(screen.queryByTestId("workspace-a1b2c3d4")).toBeNull();
    fireEvent.click(screen.getByTitle("Show worktrees"));
    expect(screen.getByTestId("workspace-a1b2c3d4")).toBeTruthy();
  });

  it("opens the removed worktrees when one of them is selected", async () => {
    const { t } = treeHost();
    await mount(t, () => <Sidebar {...sidebarProps({ workspaceId: "gone0000" })} />);
    expect(screen.getByTestId("workspace-gone0000")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 archived" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("hidden worktrees", () => {
  /** A host with a live worktree, a hidden one (folder kept) and a deleted one. */
  function hiddenHost() {
    const t = new FakeTransport();
    const hidden = worktree("kept0000", { removed: true, checkout_kept: true });
    let list: WorkspaceInfo[] = [root, worktree("a1b2c3d4"), hidden, worktree("gone0000", { removed: true, branch: null })];
    t.handlers["workspace.list"] = () => list;
    t.handlers["session.list"] = (p) => (p.workspace_id === "kept0000" ? [session("s4", "claude_code")] : []);
    const restores: unknown[] = [];
    t.handlers["workspace.restore_worktree"] = (p) => {
      restores.push(p);
      const live = { ...hidden, removed: false, checkout_kept: false };
      list = list.map((w) => (w.workspace_id === live.workspace_id ? live : w));
      return live;
    };
    const removes: unknown[] = [];
    t.handlers["workspace.remove_worktree"] = (p) => {
      removes.push(p);
      return { workspace_id: p.workspace_id, parent_workspace_id: "root", kept_sessions: 1 };
    };
    /** What the Host lists once a hidden worktree's folder is deleted. */
    const deleteFolder = (id: string) =>
      (list = list.map((w) => (w.workspace_id === id ? { ...w, checkout_kept: false } : w)));
    return { t, restores, removes, deleteFolder };
  }

  const openArchived = () => fireEvent.click(screen.getByRole("button", { name: "2 archived" }));

  it("offers Restore and Delete for good only on a hidden worktree's row", async () => {
    const { t } = hiddenHost();
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openArchived();
    expect(screen.queryByRole("button", { name: "zwiim/gone0000 actions" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    const menu = within(screen.getByRole("menu", { name: "zwiim/kept0000 actions" }));
    expect(menu.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Restore", "Delete for good"]);
  });

  it("restores a hidden worktree, which comes back live", async () => {
    const { t, restores } = hiddenHost();
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openArchived();
    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore" }));
    await tick();
    expect(restores).toEqual([{ workspace_id: "kept0000" }]);
    expect(screen.getByRole("button", { name: "1 archived" })).toBeTruthy();
    // Live again: archivable, beside the other live worktree.
    expect(screen.getAllByTitle("Archive worktree")).toHaveLength(2);
  });

  it("shows a refused restore as the list's alert", async () => {
    const { t } = hiddenHost();
    t.handlers["workspace.restore_worktree"] = () => {
      throw new ZwiimClientError("conflict", "The branch is checked out elsewhere", 409);
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openArchived();
    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restore" }));
    await tick();
    expect(screen.getByRole("alert").textContent).toBe("The branch is checked out elsewhere");
  });

  it("offers only Delete for good on a host that can't restore", async () => {
    const { t } = hiddenHost();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.restore_worktree") });
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openArchived();
    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    const menu = within(screen.getByRole("menu", { name: "zwiim/kept0000 actions" }));
    expect(menu.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Delete for good"]);
  });

  it("asks before deleting a hidden worktree for good, focused on Cancel", async () => {
    const { t, removes, deleteFolder } = hiddenHost();
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openArchived();
    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete for good" }));
    const dialog = screen.getByRole("alertdialog", { name: "Delete zwiim/kept0000 for good?" });
    expect(dialog.textContent).toContain(
      "Its folder and every file in it are deleted from this Mac. Its sessions stay readable.",
    );
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await tick();
    expect(removes).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete for good" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await tick();
    expect(removes).toEqual([{ workspace_id: "kept0000", keep_checkout: false }]);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    // The feed then shows it deleted: an archived row with nothing left to do.
    deleteFolder("kept0000");
    await act(async () => t.frame({ type: "host.snapshot", ...t.snapshot() } as never));
    await tick();
    expect(screen.getByTestId("workspace-kept0000")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "zwiim/kept0000 actions" })).toBeNull();
  });

  it("holds Delete while offline", async () => {
    const { t } = hiddenHost();
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openArchived();
    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete for good" }));
    await act(async () => t.handlersForEvents!.onClose({ code: 1006, reason: "" }));
    await tick();
    const dialog = within(screen.getByRole("alertdialog"));
    expect((dialog.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("names the uncommitted changes the Host found, then discards them to delete", async () => {
    const { t } = hiddenHost();
    const removes: unknown[] = [];
    t.handlers["workspace.remove_worktree"] = (p) => {
      removes.push(p);
      if (!p.force) throw new ZwiimClientError("workspace_dirty", "dirty", 409, { changes: 2 });
      return { workspace_id: p.workspace_id, parent_workspace_id: "root", kept_sessions: 1 };
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openArchived();
    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete for good" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await tick();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("2 changes are not committed and will be lost.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard 2 changes and delete" }));
    await tick();
    expect(removes).toEqual([
      { workspace_id: "kept0000", keep_checkout: false },
      { workspace_id: "kept0000", force: true, keep_checkout: false },
    ]);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("keeps the dialog open with the Host's refusal to delete", async () => {
    const { t } = hiddenHost();
    t.handlers["workspace.remove_worktree"] = () => {
      throw new ZwiimClientError("internal", "Couldn't delete the folder", 500);
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openArchived();
    fireEvent.click(screen.getByRole("button", { name: "zwiim/kept0000 actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete for good" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await tick();
    expect(within(screen.getByRole("alertdialog")).getByRole("alert").textContent).toContain("Couldn't delete the folder");
  });
});

describe("earlier sessions in the repository folder", () => {
  const earlier = (n: string) => screen.queryByRole("button", { name: n });

  it("folds a root's own sessions under one row beneath its worktrees, which selects the root", async () => {
    const { t, sessions } = treeHost();
    sessions.root = [session("s0", "claude_code"), session("s9", "codex")];
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    const row = earlier("2 earlier sessions")!;
    // Nested under the repository, after its worktrees, styled as the removed row.
    expect(screen.getByTestId("workspace-root").contains(row)).toBe(true);
    expect(screen.getByTestId("workspace-a1b2c3d4").compareDocumentPosition(row)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(row.className).toBe(screen.getByRole("button", { name: "1 archived" }).className);
    expect(row.querySelector("svg.lucide-history")).toBeTruthy();
    fireEvent.click(row);
    expect(props.onSelectWorkspace).toHaveBeenCalledTimes(1);
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("root");
    // Selecting it reads nothing and makes no worktree.
    expect(t.calls.some((c) => c.op === "workspace.inspect" || c.op === "workspace.create_worktree")).toBe(false);
  });

  it("marks the row, not the repository, as the selection", async () => {
    const { t } = treeHost();
    await mount(t, () => <Sidebar {...sidebarProps({ workspaceId: "root" })} />);
    expect(earlier("1 earlier session")!.getAttribute("aria-current")).toBe("true");
    expect(screen.getAllByRole("button", { current: true })).toHaveLength(1);
  });

  it("shows the row for a root with sessions and no worktree", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root];
    t.handlers["session.list"] = (p) => (p.workspace_id === "root" ? [session("s0", "claude_code")] : []);
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    expect(screen.getByTestId("workspace-root").contains(earlier("1 earlier session"))).toBe(true);
  });

  it("shows no row for a root without sessions of its own", async () => {
    const { t, sessions } = treeHost();
    sessions.root = [];
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    expect(screen.getByTestId("workspace-tree").textContent).not.toContain("earlier session");
  });

  it("shows no row on a Host from before publishing", async () => {
    const { t } = treeHost();
    beforePublishing(t);
    await mount(t, () => <Sidebar {...sidebarProps({ workspaceId: "root" })} />);
    expect(screen.getByTestId("workspace-tree").textContent).not.toContain("earlier session");
  });

  it("replaces a root session's composer with Continue in a new worktree", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root];
    t.handlers["session.list"] = (p) => (p.workspace_id === "root" ? [session("s0", "claude_code")] : []);
    const onContinue = vi.fn();
    await mount(t, () => (
      <SessionPanel workspaceId="root" sessionId="s0" onSessionStarted={() => {}} onContinue={onContinue} />
    ));
    expect(screen.getByText("This session ran in the repository folder.")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Send a message")).toBeNull();
    expect(screen.queryByLabelText("Send")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue in a new worktree" }));
    expect(onContinue).toHaveBeenCalledTimes(1);
    cleanup();

    // With no session open, nothing can be drafted there either.
    await mount(t, () => (
      <SessionPanel workspaceId="root" sessionId={null} onSessionStarted={() => {}} onContinue={onContinue} />
    ));
    expect(screen.queryByPlaceholderText(/^Describe the task/)).toBeNull();
    expect(screen.getByRole("button", { name: "Continue in a new worktree" })).toBeTruthy();
  });

  it("keeps a root session's composer on a Host from before publishing", async () => {
    const t = beforePublishing(new FakeTransport());
    t.handlers["workspace.list"] = () => [root];
    t.handlers["session.list"] = (p) => (p.workspace_id === "root" ? [session("s0", "claude_code")] : []);
    await mount(t, () => <SessionPanel workspaceId="root" sessionId="s0" onSessionStarted={() => {}} />);
    expect(screen.getByPlaceholderText("Send a message")).toBeTruthy();
    expect(screen.queryByText("This session ran in the repository folder.")).toBeNull();
  });
});

describe("worktree removal", () => {
  /** A worktree with `files` uncommitted and `unpushed` commits not on origin. */
  function archiveHost(files: { status: string; file: string }[], unpushed: number) {
    const { t } = treeHost();
    t.handlers["git.status"] = () => files;
    t.handlers["git.log"] = () => ({
      entries: Array.from({ length: unpushed + 1 }, (_, i) => ({
        hash: `h${i}`,
        full_hash: `h${i}`.padEnd(40, "0"),
        author: "a",
        date: "",
        message: "m",
        files: [],
        pushed: i >= unpushed,
      })),
      has_upstream: true,
    });
    const removes: unknown[] = [];
    t.handlers["workspace.remove_worktree"] = (p) => {
      removes.push(p);
      return { workspace_id: p.workspace_id, parent_workspace_id: "root", kept_sessions: 2 };
    };
    return { t, removes };
  }

  it("names every uncommitted file, unpushed commit and the pull request before discarding", async () => {
    const { t, removes } = archiveHost(
      [
        { status: " M", file: "src/a.rs" },
        { status: "??", file: "notes.txt" },
        { status: "A ", file: "b.rs" },
      ],
      2,
    );
    let pushed = false;
    t.handlers["git.push"] = () => {
      pushed = true;
      return { remote: "origin", branch: "zwiim/a1b2c3d4" };
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    await t.feedEvent("workspace.pr_changed", {
      workspace_id: "a1b2c3d4",
      pr: { number: 7, url: "", title: "t", state: "open", base: "main", head: "zwiim/a1b2c3d4", head_sha: "x", merged_at: null, checks: { passed: 0, failed: 0, pending: 0, skipped: 0, items: [] }, merge: { allowed: true, status: "clean", reason: null, method: "squash", methods: ["squash"] } },
      error: null,
    });
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const dialog = screen.getByRole("alertdialog", { name: "Archive zwiim/a1b2c3d4?" });
    // Focus starts on the safe choice.
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(dialog.textContent).toContain("3 changes are not committed and will be lost.");
    expect(within(dialog).getByRole("list", { name: "Uncommitted files" }).textContent).toBe("Msrc/a.rsUnotes.txtAb.rs");
    expect(dialog.textContent).toContain("2 commits are not pushed. Push first to keep them on origin.");
    expect(dialog.textContent).toContain("Pull request #7 stays open on GitHub.");
    // The branch stays unless asked; only this Mac's copy goes.
    const del = within(dialog).getByRole("switch", { name: "Also delete the branch" });
    expect(del.getAttribute("aria-checked")).toBe("false");
    expect(dialog.textContent).toContain("Only on this Mac; origin and GitHub keep it.");

    fireEvent.click(within(dialog).getByRole("button", { name: "Push" }));
    await tick();
    expect(pushed).toBe(true);
    expect(removes).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Discard 3 changes and archive" }));
    await tick();
    // Only the files shown are discarded: the Host refuses any others.
    expect(removes).toEqual([
      {
        workspace_id: "a1b2c3d4",
        force: true,
        discard: ["src/a.rs", "notes.txt", "b.rs"],
        delete_branch: false,
        keep_checkout: false,
      },
    ]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps the folder when its switch is off: nothing is discarded and the branch stays", async () => {
    const { t, removes } = archiveHost([{ status: " M", file: "src/a.rs" }], 0);
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const dialog = screen.getByRole("alertdialog");
    const folder = within(dialog).getByRole("switch", { name: "Delete the folder" });
    // Unset, the setting deletes.
    expect(folder.getAttribute("aria-checked")).toBe("true");
    expect(dialog.textContent).toContain("1 change is not committed and will be lost.");

    fireEvent.click(folder);
    expect(dialog.textContent).toContain("It's hidden and stays on this Mac. Its sessions stay readable.");
    expect(dialog.textContent).not.toContain("will be lost");
    expect(within(dialog).queryByRole("switch", { name: "Also delete the branch" })).toBeNull();
    expect(dialog.textContent).toContain("stays with the folder.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    await tick();
    expect(removes).toEqual([{ workspace_id: "a1b2c3d4", keep_checkout: true }]);
  });

  it("waits for the setting before archiving, and keeps the folder when it can't be read", async () => {
    const { t, removes } = archiveHost([], 0);
    let answer: (v: unknown) => void = () => {};
    t.handlers["settings.get"] = () => new Promise((resolve) => (answer = resolve));
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const dialog = screen.getByRole("alertdialog");
    const button = () => within(dialog).getByRole("button", { name: "Archive" }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    answer({ values: {} });
    await tick();
    expect(button().disabled).toBe(false);
    cleanup();

    const failing = archiveHost([], 0);
    failing.t.handlers["settings.get"] = () => {
      throw new ZwiimClientError("internal", "boom", 500);
    };
    await mount(failing.t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const again = screen.getByRole("alertdialog");
    expect(within(again).getByRole("switch", { name: "Delete the folder" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(within(again).getByRole("button", { name: "Archive" }));
    await tick();
    expect(failing.removes).toEqual([{ workspace_id: "a1b2c3d4", keep_checkout: true }]);
    expect(removes).toEqual([]);
  });

  it("starts the folder switch from the setting", async () => {
    const { t, removes } = archiveHost([], 0);
    t.handlers["settings.get"] = () => ({ values: { "git.archive_deletes_checkout": false } });
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const dialog = screen.getByRole("alertdialog");
    const folder = within(dialog).getByRole("switch", { name: "Delete the folder" });
    expect(folder.getAttribute("aria-checked")).toBe("false");
    // Turned back on for this one: said so to the Host, over its setting.
    fireEvent.click(folder);
    fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    await tick();
    expect(removes).toEqual([{ workspace_id: "a1b2c3d4", delete_branch: false, keep_checkout: false }]);
  });

  it("archives a clean worktree without forcing, deleting the branch when asked, and lists late changes", async () => {
    const { t, removes } = archiveHost([], 0);
    t.handlers["workspace.remove_worktree"] = (p) => {
      removes.push(p);
      if (!p.force) throw new ZwiimClientError("workspace_dirty", "dirty", 409, { changes: 1 });
      return { workspace_id: p.workspace_id, parent_workspace_id: "root", kept_sessions: 0, branch: "zwiim/a1b2c3d4", branch_deleted: true };
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).not.toContain("not committed");
    fireEvent.click(within(dialog).getByRole("switch", { name: "Also delete the branch" }));
    // A change made since the list was read: refused, then listed before it can go.
    t.handlers["git.status"] = () => [{ status: " M", file: "late.rs" }];
    fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    await tick();
    expect(dialog.textContent).toContain("1 change is not committed and will be lost.");
    expect(dialog.textContent).toContain("late.rs");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard 1 change and archive" }));
    await tick();
    expect(removes).toEqual([
      { workspace_id: "a1b2c3d4", delete_branch: true, keep_checkout: false },
      { workspace_id: "a1b2c3d4", force: true, discard: ["late.rs"], delete_branch: true, keep_checkout: false },
    ]);
    expect(screen.getByRole("status").textContent).toBe("Deleted branch zwiim/a1b2c3d4.");
  });

  it("never forces while the list is being read, nor changes it could not list", async () => {
    const { t, removes } = archiveHost([], 0);
    let read = 0;
    let answer: () => void = () => {};
    t.handlers["git.status"] = () => {
      read++;
      if (read === 1) return [];
      // The second read hangs, then fails.
      return new Promise((_, reject) => (answer = () => reject(new ZwiimClientError("internal", "boom", 500))));
    };
    t.handlers["workspace.remove_worktree"] = (p) => {
      removes.push(p);
      throw new ZwiimClientError("workspace_dirty", "dirty", 409, { changes: 2 });
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    await tick();
    // Re-reading: nothing is known, so nothing can be confirmed.
    const button = () => within(dialog).getByRole("button", { name: /archive/i }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    answer();
    await tick();
    expect(within(dialog).getByRole("alert").textContent).toContain("Couldn’t list the uncommitted changes");
    expect(button().disabled).toBe(true);
    expect(removes).toEqual([{ workspace_id: "a1b2c3d4", delete_branch: false, keep_checkout: false }]);
  });

  it("says 100+ when the unpushed commits fill the log it read", async () => {
    const { t } = archiveHost([], 100);
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    expect(screen.getByRole("alertdialog").textContent).toContain("100+ commits are not pushed.");
  });

  it("turns delete-branch on once when a merged pull request arrives, unless already chosen", async () => {
    const merged = {
      workspace_id: "a1b2c3d4",
      pr: { number: 7, url: "", title: "t", state: "merged" as const, base: "main", head: "zwiim/a1b2c3d4", head_sha: "x", merged_at: "2026-11-30T10:00:00Z", checks: { passed: 0, failed: 0, pending: 0, skipped: 0, items: [] }, merge: { allowed: false, status: "unknown" as const, reason: null, method: "squash" as const, methods: ["squash" as const] } },
      error: null,
    };
    const { t } = archiveHost([], 0);
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const toggle = () => within(screen.getByRole("alertdialog")).getByRole("switch", { name: "Also delete the branch" });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await t.feedEvent("workspace.pr_changed", merged);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    // Turned off by hand, it stays off.
    fireEvent.click(toggle());
    await t.feedEvent("workspace.pr_changed", { ...merged, pr: { ...merged.pr, title: "renamed" } });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("turns delete-branch on for a merged pull request", async () => {
    const { t } = archiveHost([], 0);
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    await t.feedEvent("workspace.pr_changed", {
      workspace_id: "a1b2c3d4",
      pr: { number: 7, url: "", title: "t", state: "merged", base: "main", head: "zwiim/a1b2c3d4", head_sha: "x", merged_at: "2026-11-30T10:00:00Z", checks: { passed: 0, failed: 0, pending: 0, skipped: 0, items: [] }, merge: { allowed: false, status: "unknown", reason: null, method: "squash", methods: ["squash"] } },
      error: null,
    });
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Pull request #7 is merged.");
    expect(within(dialog).getByRole("switch", { name: "Also delete the branch" }).getAttribute("aria-checked")).toBe("true");
  });

  it("says the branch goes when an older host's setting deletes it, and what became of it", async () => {
    const { t } = archiveHost([], 0);
    t.handlers["host.hello"] = () =>
      hostHello({ revision: 71, capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.worktree_options") });
    t.handlers["settings.get"] = () => ({ values: { "git.delete_branch_on_remove": true } });
    t.handlers["workspace.remove_worktree"] = (p) => ({
      workspace_id: p.workspace_id,
      parent_workspace_id: "root",
      kept_sessions: 0,
      branch: "zwiim/a1b2c3d4",
      branch_deleted: false,
      branch_kept_reason: "zwiim/a1b2c3d4 has commits that aren't pushed",
    });
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).queryByRole("switch")).toBeNull();
    expect(dialog.textContent).toContain(
      "Branch zwiim/a1b2c3d4 is deleted if its pull request merged or every commit is pushed, and kept otherwise.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    await tick();
    expect(t.calls.find((c) => c.op === "workspace.remove_worktree")?.params).toEqual({ workspace_id: "a1b2c3d4" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Kept the branch: zwiim/a1b2c3d4 has commits that aren't pushed.",
    );
    fireEvent.click(screen.getByLabelText("Dismiss"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names a deleted branch, and keeps quiet for a host without Git settings", async () => {
    expect(
      removalNote({
        workspace_id: "w",
        parent_workspace_id: "root",
        kept_sessions: 0,
        branch: "ashish/pune",
        branch_deleted: true,
        branch_kept_reason: null,
      }),
    ).toBe("Deleted branch ashish/pune.");
    expect(removalNote({ workspace_id: "w", parent_workspace_id: "root", kept_sessions: 0 })).toBeNull();
  });

  it("says how an archive script failed, before what became of the branch", () => {
    const removed = { workspace_id: "w", parent_workspace_id: "root", kept_sessions: 0 };
    const run = (exit_code: number | null, timed_out = false) => ({ exit_code, timed_out, output: "boom" });
    expect(removalNote({ ...removed, archive_script: run(0) })).toBeNull();
    expect(removalNote({ ...removed, archive_script: run(3), branch: "pune", branch_deleted: true })).toBe(
      "The archive script failed with exit code 3. Deleted branch pune.",
    );
    expect(removalNote({ ...removed, archive_script: run(null, true) })).toBe(
      "The archive script was stopped after 5 minutes.",
    );
    expect(removalNote({ ...removed, archive_script: run(null) })).toBe("The archive script did not finish.");
  });

  it("reports a busy worktree and never forces past it", async () => {
    const { t } = archiveHost([], 0);
    const params: unknown[] = [];
    t.handlers["workspace.remove_worktree"] = (p) => {
      params.push(p);
      throw new ZwiimClientError("workspace_busy", "busy", 409, { live_sessions: 2, terminals: 1 });
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    fireEvent.click(screen.getByTitle("Archive worktree"));
    await tick();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    await tick();
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "2 agents running, 1 terminal open — stop them to archive.",
    );
    fireEvent.click(screen.getByText("Try again"));
    await tick();
    expect(params).toEqual([
      { workspace_id: "a1b2c3d4", delete_branch: false, keep_checkout: false },
      { workspace_id: "a1b2c3d4", delete_branch: false, keep_checkout: false },
    ]);
  });

  it("phrases busy counts", () => {
    expect(busyMessage({ live_sessions: 1, terminals: 0, session_ids: ["s1"] })).toBe("1 agent running — stop it to archive.");
    expect(busyMessage({ live_sessions: 0, terminals: 2, session_ids: [] })).toBe("2 terminals open — stop them to archive.");
  });
});

describe("repository menu", () => {
  const menuItems = () =>
    within(screen.getByRole("menu", { name: "repo actions" }))
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
  const openActions = (name = "repo") => fireEvent.click(screen.getByRole("button", { name: `${name} actions` }));

  it("makes a new worktree, opens one from a picked branch, and opens the repository's settings", async () => {
    const { t } = treeHost();
    const origin: WorkspaceInspection = { git: "origin", branch: "main", suggested_name: "repo", first_commit: null, github: null };
    t.handlers["workspace.inspect"] = () => origin;
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    const opened = vi.fn();
    const props = sidebarProps();
    await mount(t, () => (
      <OpenSettingsContext.Provider value={opened}>
        <Sidebar {...props} />
      </OpenSettingsContext.Provider>
    ));
    openActions();
    expect(menuItems()).toEqual(["New worktree", "New worktree from…", "Configuration", "Remove"]);
    expect(document.activeElement?.textContent).toBe("New worktree");

    fireEvent.click(screen.getByRole("menuitem", { name: "Configuration" }));
    expect(opened).toHaveBeenCalledWith({ tab: "repository", workspaceId: "root" });
    expect(screen.queryByRole("menu")).toBeNull();

    // One click, from the root's current branch, as a root without a worktree opens.
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "New worktree" }));
    await tick();
    expect(t.calls.find((c) => c.op === "workspace.create_worktree")?.params).toEqual({ workspace_id: "root" });
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("9f8e7d6c");
    expect(screen.queryByRole("dialog")).toBeNull();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "New worktree from…" }));
    await tick();
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    expect((within(dialog).getByLabelText("Repository") as HTMLSelectElement).value).toBe("root");
  });

  it("closes on Escape, back on its button", async () => {
    const { t } = treeHost();
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openActions();
    expect(screen.getByRole("menu", { name: "repo actions" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "repo actions" }));
  });

  it("offers a plain folder only its removal, and nothing on a Host from before removal", async () => {
    const { t } = treeHost();
    const plain: WorkspaceInfo = { ...root, workspace_id: "plain", name: "notes", is_git_repo: false, branch: null };
    t.handlers["workspace.list"] = () => [root, plain];
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    // No settings dialog here: Configuration needs one.
    openActions("notes");
    expect(
      within(screen.getByRole("menu", { name: "notes actions" }))
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Remove"]);
    cleanup();

    const old = treeHost().t;
    old.handlers["workspace.list"] = () => [root, plain];
    old.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.remove") });
    await mount(old, () => <Sidebar {...sidebarProps()} />);
    expect(screen.queryByRole("button", { name: "notes actions" })).toBeNull();
    openActions();
    expect(menuItems()).toEqual(["New worktree", "New worktree from…"]);
  });

  it("confirms removal, deleting the folders, then the loss of dirty changes before forcing", async () => {
    const { t } = treeHost();
    t.handlers["workspace.list"] = () => [
      { ...root, display_path: "~/Projects/repo" },
      worktree("a1b2c3d4"),
      worktree("gone0000", { removed: true, branch: null }),
      worktree("kept0000", { removed: true, checkout_kept: true }),
    ];
    const params: unknown[] = [];
    t.handlers["workspace.remove"] = (p) => {
      params.push(p);
      if (!p.force) throw new ZwiimClientError("workspace_dirty", "dirty", 409, { changes: 3 });
      return { workspace_id: "root", archived_worktrees: ["a1b2c3d4"], deleted_worktrees: ["kept0000"] };
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await tick();
    const dialog = screen.getByRole("alertdialog", { name: "Remove repo?" });
    expect(dialog.textContent).toContain(
      "~/Projects/repo stays as it is. Its sessions stay readable; add the folder again to bring them back.",
    );
    // The live and the hidden worktree; the deleted one is not counted.
    const folders = within(dialog).getByRole("switch", { name: "Delete the folders" });
    expect(folders.getAttribute("aria-checked")).toBe("true");
    expect(dialog.textContent).toContain("Deletes its 2 worktree folders, the archived one too, from this Mac.");
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(params).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await tick();
    expect(dialog.textContent).toContain("3 uncommitted changes in its worktrees will be lost.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard 3 changes and remove" }));
    await tick();
    expect(params).toEqual([
      { workspace_id: "root", keep_checkout: false },
      { workspace_id: "root", force: true, keep_checkout: false },
    ]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("starts the folders switch from the setting, and keeps them when it is off", async () => {
    const { t } = treeHost();
    t.handlers["settings.get"] = () => ({ values: { "git.archive_deletes_checkout": false } });
    const params: unknown[] = [];
    t.handlers["workspace.remove"] = (p) => {
      params.push(p);
      return { workspace_id: "root", archived_worktrees: ["a1b2c3d4"] };
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await tick();
    const dialog = screen.getByRole("alertdialog", { name: "Remove repo?" });
    const folders = within(dialog).getByRole("switch", { name: "Delete the folders" });
    expect(folders.getAttribute("aria-checked")).toBe("false");
    expect(dialog.textContent).toContain("Hides its worktree, with every file kept, so you can restore it.");
    // On for this one: said so to the Host, over its setting.
    fireEvent.click(folders);
    // None archived here: none is named.
    expect(dialog.textContent).toContain("Deletes its worktree folder from this Mac.");
    fireEvent.click(folders);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await tick();
    expect(params).toEqual([{ workspace_id: "root", keep_checkout: true }]);
  });

  it("offers no folders switch on a Host from before it", async () => {
    const { t } = treeHost();
    t.handlers["host.hello"] = () => hostHello({ revision: 73 });
    const params: unknown[] = [];
    t.handlers["workspace.remove"] = (p) => {
      params.push(p);
      return { workspace_id: "root", archived_worktrees: ["a1b2c3d4"] };
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await tick();
    const dialog = screen.getByRole("alertdialog", { name: "Remove repo?" });
    expect(within(dialog).queryByRole("switch")).toBeNull();
    expect(dialog.textContent).toContain("Its worktree is archived.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await tick();
    expect(params).toEqual([{ workspace_id: "root" }]);
  });

  it("says when only archived worktrees go, and never forces past running work with the switch on", async () => {
    const { t } = treeHost();
    t.handlers["workspace.list"] = () => [root, worktree("kept0000", { removed: true, checkout_kept: true })];
    const params: unknown[] = [];
    t.handlers["workspace.remove"] = (p) => {
      params.push(p);
      throw new ZwiimClientError("workspace_busy", "busy", 409, { live_sessions: 1, terminals: 0 });
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await tick();
    const dialog = screen.getByRole("alertdialog", { name: "Remove repo?" });
    expect(dialog.textContent).toContain("Deletes its archived worktree folder from this Mac.");
    fireEvent.click(within(dialog).getByRole("switch", { name: "Delete the folders" }));
    expect(dialog.textContent).toContain("Its archived worktree stays hidden, with every file kept.");
    fireEvent.click(within(dialog).getByRole("switch", { name: "Delete the folders" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await tick();
    expect(dialog.textContent).toContain("1 agent running — stop it to remove.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await tick();
    expect(params).toEqual([
      { workspace_id: "root", keep_checkout: false },
      { workspace_id: "root", keep_checkout: false },
    ]);
  });

  it("drops the discard once the folders are kept after a dirty refusal", async () => {
    const { t } = treeHost();
    const params: unknown[] = [];
    t.handlers["workspace.remove"] = (p) => {
      params.push(p);
      if (!p.force && !p.keep_checkout) throw new ZwiimClientError("workspace_dirty", "dirty", 409, { changes: 2 });
      return { workspace_id: "root", archived_worktrees: ["a1b2c3d4"] };
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await tick();
    const dialog = screen.getByRole("alertdialog", { name: "Remove repo?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await tick();
    expect(within(dialog).getByRole("button", { name: "Discard 2 changes and remove" })).toBeTruthy();
    // Kept instead: nothing is lost, so nothing is forced.
    fireEvent.click(within(dialog).getByRole("switch", { name: "Delete the folders" }));
    expect(dialog.textContent).not.toContain("will be lost");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await tick();
    expect(params).toEqual([
      { workspace_id: "root", keep_checkout: false },
      { workspace_id: "root", keep_checkout: true },
    ]);
  });

  it("waits for the setting before removing, and keeps the folders when it can't be read", async () => {
    const { t } = treeHost();
    let answer: (v: unknown) => void = () => {};
    t.handlers["settings.get"] = () => new Promise((resolve) => (answer = resolve));
    const params: unknown[] = [];
    t.handlers["workspace.remove"] = (p) => {
      params.push(p);
      return { workspace_id: "root", archived_worktrees: ["a1b2c3d4"] };
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await tick();
    const dialog = screen.getByRole("alertdialog", { name: "Remove repo?" });
    const button = () => within(dialog).getByRole("button", { name: "Remove" }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    answer({ values: { "git.archive_deletes_checkout": true } });
    await tick();
    expect(button().disabled).toBe(false);
    cleanup();

    const failing = treeHost().t;
    failing.handlers["settings.get"] = () => {
      throw new ZwiimClientError("internal", "boom", 500);
    };
    failing.handlers["workspace.remove"] = (p) => {
      params.push(p);
      return { workspace_id: "root", archived_worktrees: ["a1b2c3d4"] };
    };
    await mount(failing, () => <Sidebar {...sidebarProps()} />);
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await tick();
    const again = screen.getByRole("alertdialog", { name: "Remove repo?" });
    expect(within(again).getByRole("switch", { name: "Delete the folders" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(within(again).getByRole("button", { name: "Remove" }));
    await tick();
    expect(params).toEqual([{ workspace_id: "root", keep_checkout: true }]);
  });

  it("says a repository without worktrees keeps its folder, and never forces past running work", async () => {
    const { t } = treeHost();
    t.handlers["workspace.list"] = () => [root];
    const params: unknown[] = [];
    t.handlers["workspace.remove"] = (p) => {
      params.push(p);
      throw new ZwiimClientError("workspace_busy", "busy", 409, { live_sessions: 2, terminals: 1 });
    };
    await mount(t, () => <Sidebar {...sidebarProps()} />);
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await tick();
    const dialog = screen.getByRole("alertdialog", { name: "Remove repo?" });
    expect(dialog.textContent).toContain(
      "Its folder stays as it is. Its sessions stay readable; add the folder again to bring them back.",
    );
    // Nothing to delete or keep.
    expect(within(dialog).queryByRole("switch")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await tick();
    expect(dialog.textContent).toContain("2 agents running, 1 terminal open — stop them to remove.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await tick();
    // Said anyway, in case the Host knows of one: kept, never deleted unasked.
    expect(params).toEqual([
      { workspace_id: "root", keep_checkout: true },
      { workspace_id: "root", keep_checkout: true },
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("diff", () => {
  it("lists changed files with counts and indicators, and reviews them as rows", async () => {
    const t = new FakeTransport();
    t.handlers["git.diff"] = (p) => ({
      base_commit: BASE,
      truncated: false,
      files: [
        {
          path: "src/a.rs",
          change: "modified",
          additions: 2,
          deletions: 1,
          binary: false,
          too_large: false,
          untracked: false,
        },
        {
          path: "new.txt",
          change: "added",
          additions: 1,
          deletions: 0,
          binary: false,
          too_large: false,
          untracked: true,
        },
        {
          path: "logo.png",
          change: "added",
          additions: null,
          deletions: null,
          binary: true,
          too_large: false,
          untracked: true,
        },
      ],
      ...(p.file === "src/a.rs" ? { patch: "@@ -1 +1,2 @@\n-old\n+new\n+more" } : {}),
      ...(p.file === "logo.png" ? { patch: null } : {}),
    });
    const onReview = vi.fn();
    const ui = (review: boolean) => () => <DiffPanel workspace={worktree("a1b2c3d4")} review={review} onReview={onReview} />;
    await mount(t, ui(false));
    expect(screen.getByRole("button", { name: "Compare: Branch changes vs main@3f9e1a2" })).toBeTruthy();
    const files = screen.getByTestId("diff-files").textContent!;
    expect(files).toContain("a.rs");
    expect(files).toContain("+2");
    expect(files).toContain("−1");
    expect(files).toContain("binary");
    expect(screen.getByTestId("diff-summary").textContent).toBe("3 files+3−10 of 3 viewed");
    // Review all opens the review, in the panel.
    fireEvent.click(screen.getByRole("button", { name: "Review all" }));
    expect(onReview).toHaveBeenCalledWith(true);
    expect(screen.queryByTestId("diff-review")).toBeNull();
    cleanup();

    await mount(t, ui(true));
    const rows = screen.getAllByTestId("review-row");
    expect(rows.map((c) => c.dataset.path)).toEqual(["src/a.rs", "new.txt", "logo.png"]);
    expect(rows[0]!.textContent).toContain("+2−1");
    expect(rows[2]!.textContent).toContain("binary");
    // The rows need no file's patch.
    const asked = { scope: "base", renames: true };
    expect(t.calls.filter((c) => c.op === "git.diff").map((c) => c.params)).toEqual([
      { workspace_id: "a1b2c3d4", ...asked },
      { workspace_id: "a1b2c3d4", ...asked },
    ]);
  });

  it("labels the root's diff as uncommitted changes", async () => {
    const t = new FakeTransport();
    t.handlers["git.diff"] = () => ({ base_commit: BASE, truncated: false, files: [] });
    await mount(t, () => <DiffPanel workspace={root} />);
    expect(screen.getByRole("button", { name: "Compare: Uncommitted vs HEAD" })).toBeTruthy();
    expect(screen.getByText("No changes yet")).toBeTruthy();
    expect(t.calls.find((c) => c.op === "git.diff")!.params).toEqual({ workspace_id: "root", scope: "uncommitted", renames: true });
  });

  it("labels the diff as before on a Host without scopes, and asks it nothing new", async () => {
    const t = new FakeTransport();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: hostHello().capabilities!.filter((c) => c !== "git.diff_scopes") });
    t.handlers["git.diff"] = () => ({ base_commit: BASE, truncated: false, files: [] });
    await mount(t, () => <DiffPanel workspace={worktree("a1b2c3d4")} />);
    expect(screen.getByText("Against main@3f9e1a2")).toBeTruthy();
    expect(t.calls.find((c) => c.op === "git.diff")!.params).toEqual({ workspace_id: "a1b2c3d4" });
  });
});

describe("discarding a file's changes", () => {
  const file = (path: string, change: "added" | "modified") => ({
    path,
    change,
    additions: 1,
    deletions: 0,
    binary: false,
    too_large: false,
    untracked: change === "added",
  });
  function diffWith(t: FakeTransport) {
    t.handlers["git.diff"] = () => ({
      base_commit: BASE,
      truncated: false,
      files: [file("committed.rs", "modified"), file("src/a.rs", "modified"), file("new.txt", "added")],
    });
    // committed.rs differs from the base only by commits: nothing to discard.
    t.handlers["git.status"] = () => [
      { status: "M", file: "src/a.rs" },
      { status: "??", file: "new.txt" },
    ];
    t.handlers["git.discard"] = () => ({ discarded: true });
  }
  const discards = (t: FakeTransport) => t.calls.filter((c) => c.op === "git.discard").map((c) => c.params);

  it("offers Discard only on files with uncommitted changes, and asks first", async () => {
    const t = new FakeTransport();
    diffWith(t);
    await mount(t, () => <DiffPanel workspace={worktree("a1b2c3d4")} />);
    expect(screen.queryByRole("button", { name: "Discard changes to committed.rs" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Discard changes to src/a.rs" }));
    let dialog = screen.getByRole("dialog", { name: "Discard changes?" });
    expect(dialog.textContent).toContain("goes back to its last commit");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(discards(t)).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Discard changes to new.txt" }));
    dialog = screen.getByRole("dialog", { name: "Discard changes?" });
    expect(dialog.textContent).toContain("will be deleted");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await tick();
    expect(discards(t)).toEqual([{ workspace_id: "a1b2c3d4", file: "new.txt" }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("undoes a rename at both ends", async () => {
    const t = new FakeTransport();
    t.handlers["git.diff"] = () => ({
      base_commit: BASE,
      truncated: false,
      files: [{ ...file("src/new.rs", "modified"), change: "renamed", old_path: "src/old.rs" }],
    });
    t.handlers["git.status"] = () => [{ status: "R ", file: "src/old.rs -> src/new.rs" }];
    t.handlers["git.discard"] = () => ({ discarded: true });
    await mount(t, () => <DiffPanel workspace={worktree("a1b2c3d4")} />);
    fireEvent.click(screen.getByRole("button", { name: "Discard changes to src/new.rs" }));
    const dialog = screen.getByRole("dialog", { name: "Discard changes?" });
    expect(dialog.textContent).toContain("new.rs goes back to old.rs");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await tick();
    expect(discards(t)).toEqual([
      { workspace_id: "a1b2c3d4", file: "src/new.rs" },
      { workspace_id: "a1b2c3d4", file: "src/old.rs" },
    ]);
  });

  it("keeps the dialog open with the Host's refusal", async () => {
    const t = new FakeTransport();
    diffWith(t);
    t.handlers["git.discard"] = () => {
      throw new ZwiimClientError("invalid_input", "Only a file can be discarded", 400);
    };
    await mount(t, () => <DiffPanel workspace={worktree("a1b2c3d4")} />);
    fireEvent.click(screen.getByRole("button", { name: "Discard changes to src/a.rs" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await tick();
    expect(screen.getByRole("alert").textContent).toBe("Only a file can be discarded");
    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeTruthy();
  });

  it("offers no Discard on a Host without it", async () => {
    const t = new FakeTransport();
    diffWith(t);
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: hostHello().capabilities!.filter((c) => c !== "git.discard") });
    await mount(t, () => <DiffPanel workspace={worktree("a1b2c3d4")} />);
    expect(screen.getByRole("button", { name: "src/a.rs, modified. Open" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Discard changes/ })).toBeNull();
    expect(t.calls.some((c) => c.op === "git.status")).toBe(false);
  });

  it("reads each side of a staged rename as its own path", () => {
    expect([...uncommittedPaths([{ status: "R", file: "old.rs -> new.rs" }, { status: "A", file: "b" }])]).toEqual([
      ["old.rs", "changed"],
      ["new.rs", "new"],
      ["b", "new"],
    ]);
  });
});

describe("sessions and removed worktrees", () => {
  it("a new worktree with a task creates it, then starts the session there", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root];
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    t.handlers["session.start"] = () => ({ session_id: "s9" });
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    fireEvent.click(screen.getByTitle("New worktree"));
    await tick();
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    fireEvent.change(within(dialog).getByLabelText("What should the agent do here?"), { target: { value: "go" } });
    expect(within(dialog).getByRole("button", { name: /^Claude Code/ })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create and start" }));
    await tick();
    expect(
      t.calls.map((c) => c.op).filter((op) => op.startsWith("workspace.create") || op === "session.start"),
    ).toEqual(["workspace.create_worktree", "session.start"]);
    expect(t.calls.find((c) => c.op === "session.start")?.params).toMatchObject({
      workspace_id: "9f8e7d6c",
      agent: "claude_code",
      blocks: [{ type: "text", text: "go" }],
    });
    expect(props.onSelectWorkspace).toHaveBeenCalledWith("9f8e7d6c");
    expect(props.onSessionStarted).toHaveBeenCalledWith("9f8e7d6c", "s9");
    expect(within(dialog).getByTestId("worktree-steps").textContent).toContain("Started the session");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("starts from a chosen base branch, in plan mode, with files uploaded into the new worktree", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root];
    t.handlers["git.branches"] = () => ({
      local: ["main", "feature"],
      remote: ["origin/main"],
      default: "origin/main",
    });
    t.handlers["agent.list"] = () => [
      {
        agent: "claude_code",
        name: "Claude Code",
        available: true,
        reason: null,
        support: "supported",
        options: {
          model: { current: "sonnet", values: [{ value: "sonnet", label: "Sonnet", description: null }] },
          effort: null,
          modes: {
            current: "default",
            values: [
              { value: "default", label: "Manual", description: null, kind: "standard" },
              { value: "plan", label: "Plan", description: null, kind: "plan" },
              { value: "bypassPermissions", label: "Bypass permissions", description: null, kind: "full_access" },
            ],
          },
        },
      },
    ];
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    t.handlers["attachments.upload"] = (p) => ({
      attachment_id: p.name === "shot.png" ? "img00001" : "pdf00001",
      name: p.name,
      size: 4,
      mime_type: "application/octet-stream",
    });
    t.handlers["session.start"] = () => ({ session_id: "s9" });
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    fireEvent.click(screen.getByTitle("New worktree"));
    await tick();
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    // The remote's default branch is preselected; the picker shows the mode the session starts in.
    expect(within(dialog).getByLabelText("Start from: origin/main")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /^Manual mode, Claude Code, / })).toBeTruthy();
    fireEvent.click(within(dialog).getByLabelText("Start from: origin/main"));
    // Remote first, then local, each newest first: undated ones by name.
    expect(
      within(within(dialog).getByRole("listbox"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["origin/maindefault", "feature", "main"]);
    fireEvent.change(within(dialog).getByLabelText("Search branches"), { target: { value: "feat" } });
    fireEvent.keyDown(within(dialog).getByLabelText("Search branches"), { key: "Enter" });
    expect(within(dialog).getByLabelText("Start from: feature")).toBeTruthy();
    // Focus goes back to the chip.
    expect(document.activeElement).toBe(within(dialog).getByLabelText("Start from: feature"));

    fireEvent.keyDown(within(dialog).getByLabelText("What should the agent do here?"), { key: "Tab", shiftKey: true });
    expect(within(dialog).getByTestId("plan-mode").textContent).toContain("Plan mode");
    const png = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    const pdf = new File([new Uint8Array([37, 80, 68, 70])], "spec.pdf", { type: "application/pdf" });
    fireEvent.change(within(dialog).getByTestId("attachment-input"), { target: { files: [png, pdf] } });
    await within(dialog).findByLabelText("Remove spec.pdf");
    // Nothing uploads before there is a worktree to hold it.
    expect(t.calls.some((c) => c.op === "attachments.upload")).toBe(false);

    fireEvent.change(within(dialog).getByLabelText("What should the agent do here?"), { target: { value: "plan it" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create and start" }));
    await waitFor(() => expect(t.calls.some((c) => c.op === "session.start")).toBe(true));
    expect(t.calls.find((c) => c.op === "workspace.create_worktree")?.params).toEqual({
      workspace_id: "root",
      base: "feature",
    });
    expect(t.calls.filter((c) => c.op === "attachments.upload").map((c) => c.params)).toEqual([
      { workspace_id: "9f8e7d6c", name: "shot.png", data: "iVBORw==" },
      { workspace_id: "9f8e7d6c", name: "spec.pdf", data: "JVBERg==" },
    ]);
    expect(t.calls.find((c) => c.op === "session.start")?.params).toMatchObject({
      workspace_id: "9f8e7d6c",
      blocks: [
        { type: "text", text: "plan it" },
        { type: "attachment", attachment_id: "img00001" },
        { type: "attachment", attachment_id: "pdf00001" },
      ],
      options: { model: "sonnet", mode_id: "plan" },
    });
  });

  /** New worktree with one agent whose options are `options`; Shift+Tab in the task box, then create. */
  async function planWith(options: object) {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root];
    t.handlers["git.branches"] = () => ({ local: ["main"], remote: [], default: "main" });
    t.handlers["agent.list"] = () => [
      { agent: "codex", name: "Codex", available: true, reason: null, support: "supported", options },
    ];
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    t.handlers["session.start"] = () => ({ session_id: "s9" });
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    fireEvent.click(screen.getByTitle("New worktree"));
    await tick();
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    const box = within(dialog).getByLabelText("What should the agent do here?");
    fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    const planning = within(dialog).queryByTestId("plan-mode") !== null;
    fireEvent.change(box, { target: { value: "plan it" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create and start" }));
    await waitFor(() => expect(t.calls.some((c) => c.op === "session.start")).toBe(true));
    return { planning, options: t.calls.find((c) => c.op === "session.start")?.params.options };
  }

  const model = { current: "m", values: [{ value: "m", label: "M", description: null }] };

  it("plans with Codex's own plan switch", async () => {
    const codexModes = {
      current: "workspace-write",
      values: [
        { value: "workspace-write", label: "Workspace access", description: null, kind: "standard" },
        { value: "agent-full-access", label: "Full access", description: null, kind: "full_access" },
      ],
    };
    const got = await planWith({ model, effort: null, modes: codexModes, plan: false });
    expect(got.planning).toBe(true);
    expect(got.options).toEqual({ model: "m", plan: true });
  });

  it("leaves plan for the mode that asks first, even when plan is the start mode", async () => {
    // A Host default of Plan (moved from the old Host-wide default) makes plan the start.
    const startsInPlan = {
      current: "plan",
      ask_first: "default",
      values: [
        { value: "plan", label: "Plan", description: null, kind: "plan" },
        { value: "default", label: "Manual", description: null, kind: "standard" },
      ],
    };
    const got = await planWith({ model, effort: null, modes: startsInPlan });
    expect(got.planning).toBe(false);
    expect(got.options).toEqual({ model: "m", mode_id: "default" });
  });

  it("offers no plan mode for an agent without one", async () => {
    const geminiModes = {
      current: "default",
      values: ["default", "autoEdit", "yolo"].map((v) => ({ value: v, label: v, description: null, kind: null })),
    };
    const got = await planWith({ model, effort: null, modes: geminiModes, plan: null });
    expect(got.planning).toBe(false);
    expect(got.options).toEqual({ model: "m" });
  });

  it("offers the agent's slash commands in the task box; Escape closes the menu, not the dialog", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root];
    t.handlers["git.branches"] = () => ({ local: ["main"], remote: [], default: "main" });
    t.handlers["agent.list"] = () => [
      {
        agent: "claude_code",
        name: "Claude Code",
        available: true,
        reason: null,
        support: "supported",
        options: null,
        commands: [{ name: "review", description: "Review a pull request", hint: null }],
      },
    ];
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    fireEvent.click(screen.getByTitle("New worktree"));
    await tick();
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    const box = within(dialog).getByLabelText("What should the agent do here?") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "/re" } });
    expect(within(dialog).getByRole("listbox", { name: "Commands" }).textContent).toContain("/review");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(within(dialog).queryByRole("listbox", { name: "Commands" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "New worktree" })).toBeTruthy();
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.change(box, { target: { value: "/" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("/review ");
    expect(t.calls.some((c) => c.op === "workspace.create_worktree")).toBe(false);
  });

  it("keeps a created worktree when its session fails to start, and retries only the start", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root];
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    let fail = true;
    t.handlers["session.start"] = () => {
      if (fail) throw new ZwiimClientError("agent_not_installed", "missing", 400);
      return { session_id: "s9" };
    };
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    fireEvent.click(screen.getByTitle("New worktree"));
    await tick();
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    fireEvent.change(within(dialog).getByLabelText("What should the agent do here?"), { target: { value: "go" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create and start" }));
    await tick();
    const steps = within(dialog).getByTestId("worktree-steps");
    expect(steps.textContent).toContain("Created repo-9f8e7d6c");
    expect(within(steps).getByRole("alert").textContent).toContain("The session didn’t start: That agent");
    expect((within(dialog).getByLabelText("Repository") as HTMLSelectElement).disabled).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Close; I’ll start it later" })).toBeTruthy();
    fail = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "workspace.create_worktree")).toHaveLength(1);
    expect(t.calls.filter((c) => c.op === "session.start")).toHaveLength(2);
    expect(props.onSessionStarted).toHaveBeenCalledWith("9f8e7d6c", "s9");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps a removed worktree's session readable but never sendable", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root, worktree("gone0000", { removed: true, branch: null })];
    t.handlers["session.history"] = (p) => ({
      session_id: p.session_id,
      turns: [
        {
          turn_id: "t1",
          role: "user",
          blocks: [{ type: "text", text: "old question" }],
          timestamp: "",
          completed_at: null,
          duration_ms: null,
          model: null,
          usage: null,
        },
      ],
    });
    await mount(t, () => <SessionPanel workspaceId="gone0000" sessionId="s3" onSessionStarted={() => {}} />);
    expect(screen.getByTestId("transcript").textContent).toContain("old question");
    const composer = screen.getByPlaceholderText(
      "This worktree was archived — the session is read-only",
    ) as HTMLTextAreaElement;
    expect(composer.disabled).toBe(true);
    expect((screen.getByLabelText("Send") as HTMLButtonElement).disabled).toBe(true);
    expect(t.calls.some((c) => c.op === "session.follow_up")).toBe(false);
    cleanup();

    await mount(t, () => <SessionPanel workspaceId="gone0000" sessionId={null} onSessionStarted={() => {}} />);
    expect(screen.getByText(/no new work can start here/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/^Describe the task/)).toBeNull();
  });

  it("shows a send rejected with workspace_removed", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root, worktree("a1b2c3d4")];
    t.handlers["session.follow_up"] = () => {
      throw new ZwiimClientError("workspace_removed", "The workspace was removed", 410);
    };
    await mount(t, () => <SessionPanel workspaceId="a1b2c3d4" sessionId="s1" onSessionStarted={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/^Send a message/), { target: { value: "more" } });
    fireEvent.click(screen.getByLabelText("Send"));
    await tick();
    expect(screen.getByRole("alert").textContent).toBe("The workspace was removed");
  });
});

describe("new worktree dialog", () => {
  async function open(t: FakeTransport) {
    const props = sidebarProps();
    await mount(t, () => <Sidebar {...props} />);
    fireEvent.click(screen.getByTitle("New worktree"));
    await tick();
    return { props, dialog: screen.getByRole("dialog", { name: "New worktree" }) };
  }

  function setupHost() {
    const t = new FakeTransport();
    t.handlers["workspace.list"] = () => [root];
    t.handlers["git.branches"] = () => ({ local: ["main"], remote: ["origin/main"], default: "origin/main" });
    t.handlers["repository.settings.get"] = () => ({ values: { "scripts.setup": "npm ci" } });
    return t;
  }

  it("says plainly when the base couldn't be fetched, and can skip setup", async () => {
    const t = setupHost();
    t.handlers["workspace.create_worktree"] = () => ({
      ...worktree("9f8e7d6c", { base_branch: "origin/main" }),
      fetch: { status: "failed", branch: "origin/main", message: "Couldn't fetch origin/main from origin" },
    });
    const { dialog } = await open(t);
    const setup = within(dialog).getByRole("switch", { name: "Run setup" });
    expect(setup.getAttribute("aria-checked")).toBe("true");
    expect(dialog.textContent).toContain("npm ci");
    fireEvent.click(setup);
    fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
    await tick();
    expect(t.calls.find((c) => c.op === "workspace.create_worktree")?.params).toEqual({
      workspace_id: "root",
      base: "origin/main",
      run_setup: false,
    });
    const steps = within(dialog).getByTestId("worktree-steps");
    expect(within(steps).getByRole("alert").textContent).toBe(
      "Couldn't fetch origin/main from origin. Using the copy of origin/main on this Mac.",
    );
    expect(steps.textContent).toContain("Created repo-9f8e7d6c");
  });

  it("shows the create failure in its step and leaves nothing to retry but create", async () => {
    const t = setupHost();
    t.handlers["workspace.create_worktree"] = () => {
      throw new ZwiimClientError("invalid_input", "Couldn't fetch origin/gone from origin", 400);
    };
    const { props, dialog } = await open(t);
    fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
    await tick();
    expect(within(within(dialog).getByTestId("worktree-steps")).getByRole("alert").textContent).toContain(
      "The worktree wasn’t created: Couldn't fetch origin/gone from origin",
    );
    expect(props.onSelectWorkspace).not.toHaveBeenCalled();
    expect((within(dialog).getByRole("button", { name: "Create worktree" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("starts from an open pull request, never from a fork's", async () => {
    const t = setupHost();
    t.handlers["git.prs"] = () => ({
      pull_requests: [
        { number: 12, title: "Fix the PTY test", head: "fix-pty", author: "octo", draft: false, fork: false, updated_at: "" },
        { number: 9, title: "From a fork", head: "patch-1", author: "x", draft: false, fork: true, updated_at: "" },
      ],
    });
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    const { dialog } = await open(t);
    fireEvent.click(within(dialog).getByLabelText("Start from: origin/main"));
    fireEvent.click(within(dialog).getByRole("radio", { name: "Pull requests" }));
    await tick();
    const list = within(dialog).getByRole("listbox", { name: "Pull requests" });
    const [open12, fork] = within(list).getAllByRole("option");
    expect(fork!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(fork!);
    expect(within(dialog).getByRole("listbox", { name: "Pull requests" })).toBeTruthy();
    fireEvent.click(open12!);
    expect(within(dialog).getByLabelText("Start from: #12 fix-pty")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
    await tick();
    expect(t.calls.find((c) => c.op === "workspace.create_worktree")?.params).toEqual({
      workspace_id: "root",
      from_pr: 12,
    });
  });

  it("notes when no agent is ready, takes no task, and still creates the worktree", async () => {
    const t = setupHost();
    t.handlers["agent.list"] = () => [];
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    const { dialog } = await open(t);
    await tick();
    expect(within(dialog).getByRole("note").textContent).toContain("No agent is set up yet.");
    const box = within(dialog).getByLabelText("What should the agent do here?") as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    expect(box.placeholder).toBe("Set up an agent to give it a task");
    expect((within(dialog).queryByRole("button", { name: "Attach files" }) as HTMLButtonElement | null)).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
    await tick();
    expect(t.calls.some((c) => c.op === "workspace.create_worktree")).toBe(true);
    expect(t.calls.some((c) => c.op === "session.start")).toBe(false);
  });

  it("keeps a task typed before the agents turned out to be none, with the worktree", async () => {
    const t = setupHost();
    let list: (agents: unknown[]) => void = () => {};
    t.handlers["agent.list"] = () => new Promise((resolve) => (list = resolve));
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    const { dialog } = await open(t);
    const box = within(dialog).getByLabelText("What should the agent do here?") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "fix the test" } });
    list([]);
    await tick();
    expect(box.value).toBe("fix the test");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
    await tick();
    const steps = within(dialog).getByTestId("worktree-steps");
    expect(steps.textContent).toContain("Created repo-9f8e7d6c");
    expect(within(steps).getByRole("alert").textContent).toContain("No agent is ready yet.");
    // Not closed: the task is still there, to start once an agent is.
    await new Promise((r) => setTimeout(r, 800));
    expect(screen.getByRole("dialog", { name: "New worktree" })).toBe(dialog);
    expect(box.value).toBe("fix the test");
    expect(within(dialog).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(t.calls.some((c) => c.op === "session.start")).toBe(false);
  });

  it("waits for the agents before a task can start", async () => {
    const t = setupHost();
    t.handlers["agent.list"] = () => new Promise(() => {});
    t.handlers["workspace.create_worktree"] = () => worktree("9f8e7d6c");
    const { dialog } = await open(t);
    // No task: the worktree alone needs no agent.
    expect((within(dialog).getByRole("button", { name: "Create worktree" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(within(dialog).getByLabelText("What should the agent do here?"), { target: { value: "go" } });
    const start = within(dialog).getByRole("button", { name: "Create and start" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.click(start);
    await tick();
    expect(t.calls.some((c) => c.op === "workspace.create_worktree")).toBe(false);
  });

  it("offers neither setup nor pull requests on a Host from before them", async () => {
    const t = setupHost();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "workspace.worktree_options") });
    const { dialog } = await open(t);
    expect(within(dialog).queryByRole("switch", { name: "Run setup" })).toBeNull();
    fireEvent.click(within(dialog).getByLabelText("Start from: origin/main"));
    expect(within(dialog).queryByRole("radio", { name: "Pull requests" })).toBeNull();
    expect(t.calls.some((c) => c.op === "repository.settings.get")).toBe(false);
  });

  it("orders branches newest first and words the fetch step", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const { remote, local } = orderedBranches(
      {
        local: ["a", "b", "c"],
        remote: ["origin/main"],
        default: "origin/main",
        committed_at: { a: "2026-11-28T12:00:00Z", b: "2026-11-30T11:48:00Z", "origin/main": "2026-11-30T10:00:00Z" },
      },
      now,
    );
    expect(local.map((r) => [r.name, r.when])).toEqual([
      ["b", "12 min ago"],
      ["a", "2 days ago"],
      ["c", null],
    ]);
    expect(remote).toEqual([{ name: "origin/main", when: "2 h ago", isDefault: true }]);
    expect(fetchLine({ status: "fetched", branch: "origin/main" }, "x")).toBe("Fetched origin/main");
    expect(fetchLine({ status: "skipped" }, "main")).toBe("Starting from main");
    expect(fetchLine(undefined, "main")).toBe("Starting from main");
  });
});
