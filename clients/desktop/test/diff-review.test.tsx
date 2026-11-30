import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, type DiffFile, type WorkspaceInfo } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { DiffPanel } from "@/panels/DiffPanel";
import { FakeTransport, tick } from "./fakes";

const BASE = "3f9e1a2".padEnd(40, "b");
let ids = 0;
/** A worktree no other test has used, so marks and scopes start fresh. */
const worktree = (): WorkspaceInfo => ({
  workspace_id: `w${++ids}`,
  name: "repo-w",
  alias: null,
  kind: "worktree",
  parent_workspace_id: "root",
  branch: "zwiim/w",
  base_branch: "main",
  base_commit: BASE,
  removed: false,
  is_git_repo: true,
  display_path: null,
});

const file = (path: string, extra: Partial<DiffFile> = {}): DiffFile => ({
  path,
  change: "modified",
  additions: 1,
  deletions: 1,
  binary: false,
  too_large: false,
  untracked: false,
  ...extra,
});

/** A Host whose diff is `files` (per scope, if a function), each file's patch `-old\n+new`. */
function host(files: DiffFile[] | ((scope: string) => DiffFile[])) {
  const t = new FakeTransport();
  t.handlers["git.status"] = () => [];
  t.handlers["git.diff"] = (p) => {
    const all = typeof files === "function" ? files(p.scope) : files;
    const one = p.file ? all.filter((f) => f.path === p.file) : all;
    return {
      base_commit: BASE,
      truncated: false,
      files: one,
      ...(p.scope === "last_commit" ? { commit: { sha: "1a2b3c4d".padEnd(40, "0"), subject: "Fix it" } } : {}),
      ...(p.file ? { patch: `@@ -1 +1 @@\n-old ${p.file}\n+new ${p.file}\n`, whole_file: true } : {}),
    };
  };
  return t;
}

async function mount(t: FakeTransport, ui: React.ReactNode) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  const view = render(<HostProvider value={controller}>{ui}</HostProvider>);
  await tick();
  return { controller, rerender: (next: React.ReactNode) => view.rerender(<HostProvider value={controller}>{next}</HostProvider>) };
}

const diffCalls = (t: FakeTransport) => t.calls.filter((c) => c.op === "git.diff").map((c) => c.params);

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe("the Diff tab's scope", () => {
  it("compares the branch by default, and the uncommitted work or the last commit when picked", async () => {
    const t = host((scope) => (scope === "last_commit" ? [file("c.rs")] : [file("a.rs"), file("b.rs")]));
    const ws = worktree();
    await mount(t, <DiffPanel workspace={ws} />);
    const picker = screen.getByRole("button", { name: "Compare: Branch changes vs main@3f9e1a2" });
    fireEvent.click(picker);
    const menu = screen.getByRole("menu", { name: "What to compare" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([
      "All changes on this branchCommitted and not committed, vs main@3f9e1a2",
      "Uncommitted onlyWhat is not in a commit yet, vs HEAD",
      "Last commitThe newest commit, against the one before",
    ]);
    expect(items[0]!.getAttribute("aria-current")).toBe("true");
    fireEvent.click(items[2]!);
    await tick();
    expect(diffCalls(t).at(-1)).toEqual({ workspace_id: ws.workspace_id, scope: "last_commit", renames: true });
    expect(screen.getByRole("button", { name: "Compare: Last commit 1a2b3c4" })).toBeTruthy();
    expect(screen.getByTestId("diff-files").textContent).toContain("c.rs");
    expect(screen.getByTestId("diff-files").textContent).not.toContain("a.rs");
    // Committed work has nothing to discard.
    expect(t.calls.filter((c) => c.op === "git.status")).toHaveLength(1);
  });

  it("offers a repository's own folder no branch scope", async () => {
    const t = host([]);
    const root: WorkspaceInfo = { ...worktree(), kind: "root", parent_workspace_id: null, base_branch: null, base_commit: null };
    await mount(t, <DiffPanel workspace={root} />);
    fireEvent.click(screen.getByRole("button", { name: "Compare: Uncommitted vs HEAD" }));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent?.split("What")[0])).toEqual([
      "Uncommitted only",
      "Last commitThe newest commit, against the one before",
    ]);
  });
});

describe("the review", () => {
  it("opens from Review all, every file a card, in the panel", async () => {
    const t = host([file("src/a.rs"), file("b.rs")]);
    const onReview = vi.fn();
    const ws = worktree();
    const { rerender } = await mount(t, <DiffPanel workspace={ws} onReview={onReview} />);
    expect(screen.queryByTestId("diff-review")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review all" }));
    expect(onReview).toHaveBeenCalledWith(true);
    rerender(<DiffPanel workspace={ws} review onReview={onReview} />);
    await tick();
    const review = screen.getByTestId("diff-review");
    expect(within(review).getAllByTestId("diff-card").map((c) => c.textContent)).toEqual([
      expect.stringContaining("new src/a.rs"),
      expect.stringContaining("new b.rs"),
    ]);
    // No left file list: the header holds the jump menu.
    expect(within(review).queryByRole("list")).toBeNull();
    fireEvent.click(within(review).getByRole("button", { name: "Back to the list" }));
    expect(onReview).toHaveBeenLastCalledWith(false);
  });

  it("jumps to a file from the header's menu, filtered as you type", async () => {
    const t = host([file("src/a.rs"), file("src/b.rs", { additions: 3, deletions: 0 }), file("README.md")]);
    await mount(t, <DiffPanel workspace={worktree()} review />);
    const jump = screen.getByRole("button", { name: /^3 files/ });
    expect(jump.textContent).toBe("3 files+5−2");
    fireEvent.click(jump);
    const input = screen.getByRole("combobox", { name: "Jump to file" });
    fireEvent.change(input, { target: { value: "src/" } });
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Ma.rssrc+1−1", "Mb.rssrc+3−0"]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(jump);
    const current = screen.getAllByTestId("diff-card").filter((c) => c.getAttribute("aria-current"));
    expect(current.map((c) => c.dataset.path)).toEqual(["src/b.rs"]);
  });

  it("opens at a file asked for from outside, or hands it back when it has no changes", async () => {
    const t = host([file("a.rs"), file("b.rs")]);
    const onMissing = vi.fn();
    const ws = worktree();
    const { rerender } = await mount(t, <DiffPanel workspace={ws} review focus={{ path: "b.rs", n: 1 }} onMissing={onMissing} />);
    expect(screen.getAllByTestId("diff-card").find((c) => c.getAttribute("aria-current"))?.dataset.path).toBe("b.rs");
    rerender(<DiffPanel workspace={ws} review focus={{ path: "notes.txt", n: 2 }} onMissing={onMissing} />);
    await tick();
    expect(onMissing).toHaveBeenCalledWith("notes.txt");
    expect(onMissing).toHaveBeenCalledTimes(1);
  });
});

describe("viewed marks", () => {
  it("counts what is marked viewed, until that file changes again", async () => {
    let edits = 1;
    const t = host(() => [file("a.rs", { additions: edits }), file("b.rs")]);
    const ws = worktree();
    const { rerender } = await mount(t, <DiffPanel workspace={ws} />);
    const summary = () => screen.getByTestId("diff-summary").textContent;
    expect(summary()).toContain("0 of 2 viewed");
    fireEvent.click(screen.getByRole("button", { name: "Viewed a.rs" }));
    expect(summary()).toContain("1 of 2 viewed");
    expect(screen.getByRole("button", { name: "Viewed a.rs" }).getAttribute("aria-pressed")).toBe("true");
    rerender(<DiffPanel workspace={ws} review />);
    await tick();
    expect(screen.getByTestId("diff-review").textContent).toContain("1 of 2 viewed");

    // The agent edits it again: it is no longer viewed.
    edits = 2;
    await t.feedEvent("workspace.diff_changed", { workspace_id: ws.workspace_id });
    await tick();
    expect(summary()).toContain("0 of 2 viewed");
  });
});
