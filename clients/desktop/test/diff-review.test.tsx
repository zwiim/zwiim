import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, type DiffFile, type WorkspaceInfo } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { DiffPanel } from "@/panels/DiffPanel";
import { RECHECK_EVERY_MS } from "@/panels/diff/viewed";
import { FakeTransport, hostHello, tick } from "./fakes";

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
  checkout_kept: false,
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
      ...(p.scope === "commit" ? { commit: { sha: p.commit, subject: "From the graph" } } : {}),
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

  it("shows a commit from the Git tab, and goes back to the chosen scope after", async () => {
    const sha = "9f8e7d6".padEnd(40, "c");
    const t = host((scope) => (scope === "commit" ? [file("c.rs")] : [file("a.rs")]));
    const ws = worktree();
    const onMissing = vi.fn();
    const { rerender } = await mount(t, <DiffPanel workspace={ws} review onMissing={onMissing} />);
    rerender(<DiffPanel workspace={ws} review onMissing={onMissing} focus={{ path: "c.rs", n: 1, commit: sha }} />);
    await tick();
    expect(diffCalls(t)).toContainEqual({ workspace_id: ws.workspace_id, scope: "commit", commit: sha, renames: true });
    expect(onMissing).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("review-row").map((c) => c.dataset.path)).toEqual(["c.rs"]);
    fireEvent.click(screen.getAllByRole("button", { name: "Compare: Commit 9f8e7d6" })[0]!);
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
    expect(items.at(-1)!.textContent).toBe("A commit from the Git tab9f8e7d6 · From the graph");
    expect(items.at(-1)!.getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    // A link from the chat shows the branch again.
    rerender(<DiffPanel workspace={ws} review onMissing={onMissing} focus={{ path: "a.rs", n: 2 }} />);
    await tick();
    expect(diffCalls(t).at(-1)).toMatchObject({ scope: "base" });
    expect(onMissing).not.toHaveBeenCalled();
  });

  it("never asks a Host without the Git graph for one commit", async () => {
    const t = host((scope) => (scope === "commit" ? [file("c.rs")] : [file("a.rs")]));
    t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "git.log_graph") });
    const ws = worktree();
    const { rerender } = await mount(t, <DiffPanel workspace={ws} review />);
    rerender(<DiffPanel workspace={ws} review focus={{ path: "a.rs", n: 1, commit: "9".repeat(40) }} />);
    await tick();
    expect(diffCalls(t).some((p) => p.scope === "commit" || "commit" in p)).toBe(false);
    expect(screen.getByRole("button", { name: /^Compare: Branch changes/ })).toBeTruthy();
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
  it("opens from Review all, every file a row, in the panel", async () => {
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
    expect(within(review).getAllByTestId("review-row").map((r) => r.dataset.path)).toEqual(["src/a.rs", "b.rs"]);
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
    // Focus lands on the chosen row, where Enter shows its changes.
    expect(document.activeElement).toBe(rowButton("src/b.rs"));
    const current = screen.getAllByTestId("review-row").filter((c) => c.getAttribute("aria-current"));
    expect(current.map((c) => c.dataset.path)).toEqual(["src/b.rs"]);
  });

  it("opens at a file asked for from outside, or hands it back when it has no changes", async () => {
    const t = host([file("a.rs"), file("b.rs")]);
    const onMissing = vi.fn();
    const ws = worktree();
    const { rerender } = await mount(t, <DiffPanel workspace={ws} review focus={{ path: "b.rs", n: 1 }} onMissing={onMissing} />);
    expect(screen.getAllByTestId("review-row").find((c) => c.getAttribute("aria-current"))?.dataset.path).toBe("b.rs");
    rerender(<DiffPanel workspace={ws} review focus={{ path: "notes.txt", n: 2 }} onMissing={onMissing} />);
    await tick();
    expect(onMissing).toHaveBeenCalledWith("notes.txt");
    expect(onMissing).toHaveBeenCalledTimes(1);
  });
});

describe("the list", () => {
  const listRow = (path: string) => screen.getByRole("list", { name: "Changed files" }).querySelector<HTMLElement>(`[data-path="${path}"]`)!;

  it("opens a file from its row, and a deleted one in the review, which has no file to open", async () => {
    const onOpenFile = vi.fn();
    const onReview = vi.fn();
    await mount(host([file("a.rs"), file("gone.rs", { change: "deleted" })]), <DiffPanel workspace={worktree()} onOpenFile={onOpenFile} onReview={onReview} />);
    fireEvent.click(screen.getByRole("button", { name: "a.rs, modified. Open" }));
    expect(onOpenFile).toHaveBeenCalledWith("a.rs", expect.objectContaining({ scope: "base" }));
    expect(onReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "gone.rs, deleted. Review" }));
    expect(onReview).toHaveBeenCalledWith(true);
    expect(onOpenFile).toHaveBeenCalledTimes(1);
    // No viewed toggle in the list: that is the review's.
    expect(screen.queryByRole("button", { name: "Viewed a.rs" })).toBeNull();
  });

  it("reviews only the files picked, with the round button or Space, and Review all brings every file back", async () => {
    const onReview = vi.fn();
    const ws = worktree();
    const { rerender } = await mount(host([file("a.rs"), file("b.rs"), file("c.rs")]), <DiffPanel workspace={ws} onReview={onReview} />);
    expect(screen.queryByRole("button", { name: /^Review selected/ })).toBeNull();
    fireEvent.click(within(listRow("a.rs")).getByRole("button", { name: "Select a.rs" }));
    const row = within(listRow("c.rs")).getByRole("button", { name: /^c\.rs/ });
    act(() => row.focus());
    fireEvent.keyDown(row, { key: " " });
    expect(within(listRow("c.rs")).getByRole("button", { name: "Select c.rs" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Review selected (2)" }));
    expect(onReview).toHaveBeenCalledWith(true);
    rerender(<DiffPanel workspace={ws} review onReview={onReview} />);
    await tick();
    expect(screen.getAllByTestId("review-row").map((r) => r.dataset.path)).toEqual(["a.rs", "c.rs"]);
    rerender(<DiffPanel workspace={ws} onReview={onReview} />);
    fireEvent.click(screen.getByRole("button", { name: "Review all" }));
    rerender(<DiffPanel workspace={ws} review onReview={onReview} />);
    expect(screen.getAllByTestId("review-row").map((r) => r.dataset.path)).toEqual(["a.rs", "b.rs", "c.rs"]);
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
    // Marked in the review, the list counts it too.
    rerender(<DiffPanel workspace={ws} review />);
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Viewed a.rs" }));
    expect(screen.getByTestId("diff-review").textContent).toContain("1 of 2 viewed");
    expect(summary()).toContain("1 of 2 viewed");

    // The agent edits it again: it is no longer viewed.
    edits = 2;
    await t.feedEvent("workspace.diff_changed", { workspace_id: ws.workspace_id });
    await tick();
    expect(summary()).toContain("0 of 2 viewed");
  });
});

const rowOf = (path: string) => screen.getAllByTestId("review-row").find((r) => r.dataset.path === path)!;
const rowButton = (path: string) => rowOf(path).querySelector<HTMLButtonElement>("[data-row]")!;
const currentRow = () => screen.getAllByTestId("review-row").find((r) => r.getAttribute("aria-current"))?.dataset.path;
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? screen.getByRole("list", { name: "Changes" }), { key });

describe("word highlights", () => {
  it("marks the words that changed, and nothing in a rewrite", async () => {
    const { wordRanges, wordHighlights } = await import("@/panels/diff/word-diff");
    expect(wordRanges("let total = 1;", "let total = 2;")).toEqual({ old: [[12, 13]], new: [[12, 13]] });
    expect(wordRanges("abc", "xyz")).toBeNull();
    const lines = [
      { kind: "del" as const, text: "a = vec![1]", old: 1, new: null },
      { kind: "add" as const, text: "a = [1]", old: null, new: 1 },
      { kind: "ctx" as const, text: "same", old: 2, new: 2 },
    ];
    const marks = wordHighlights(lines);
    expect(marks.get(lines[0]!)).toEqual([[4, 8]]);
    expect(marks.has(lines[1]!)).toBe(false);
    expect(marks.has(lines[2]!)).toBe(false);
  });
});

describe("review rows", () => {
  it("lists each file as one row; a click opens its changes under it and again closes them, Open opens the file", async () => {
    const t = host([
      file("src/a.rs", { additions: 3, deletions: 1 }),
      file("gone.rs", { change: "deleted", additions: 0, deletions: 2 }),
      file("big.json", { too_large: true, additions: null, deletions: null }),
    ]);
    const onOpenFile = vi.fn();
    await mount(t, <DiffPanel workspace={worktree()} review onOpenFile={onOpenFile} />);
    expect(rowOf("src/a.rs").textContent).toBe("Msrc/a.rs+3−1Viewed");
    expect(rowOf("big.json").textContent).toContain("too large");
    // Nothing open, no file's patch is asked for.
    expect(diffCalls(t).filter((p) => p.file)).toEqual([]);
    expect(screen.queryByTestId("row-changes")).toBeNull();
    fireEvent.click(rowButton("src/a.rs"));
    await tick();
    expect(rowButton("src/a.rs").getAttribute("aria-expanded")).toBe("true");
    expect(diffCalls(t).filter((p) => p.file)).toEqual([expect.objectContaining({ file: "src/a.rs", scope: "base" })]);
    const shown = screen.getByTestId("row-changes");
    expect(document.getElementById(rowButton("src/a.rs").getAttribute("aria-controls")!)!.contains(shown)).toBe(true);
    expect(shown.textContent).toContain("new src/a.rs");
    expect(currentRow()).toBe("src/a.rs");
    fireEvent.click(rowButton("src/a.rs"));
    expect(rowButton("src/a.rs").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("row-changes")).toBeNull();
    fireEvent.click(within(rowOf("src/a.rs")).getByRole("button", { name: "Open src/a.rs" }));
    expect(onOpenFile).toHaveBeenCalledWith("src/a.rs", expect.objectContaining({ scope: "base" }));
    // A deleted file has nothing to open, but its removed lines show.
    expect(within(rowOf("gone.rs")).queryByRole("button", { name: "Open gone.rs" })).toBeNull();
    fireEvent.click(rowButton("gone.rs"));
    await tick();
    expect(screen.getByTestId("row-changes").textContent).toContain("old gone.rs");
    // Too large to show: it says so, and asks for no patch.
    fireEvent.click(rowButton("big.json"));
    expect(screen.getAllByTestId("row-changes")[1]!.textContent).toContain("Too large to show here");
    expect(diffCalls(t).some((p) => p.file === "big.json")).toBe(false);
  });

  it("marks the unchanged lines between two hunks, which it does not show", async () => {
    const t = host([file("a.rs")]);
    const diff = t.handlers["git.diff"]!;
    t.handlers["git.diff"] = (p) => ({ ...(diff(p) as object), ...(p.file ? { patch: "@@ -10 +10 @@\n-x\n+y\n@@ -400 +400 @@\n-p\n+q\n" } : {}) });
    await mount(t, <DiffPanel workspace={worktree()} review />);
    fireEvent.click(rowButton("a.rs"));
    await tick();
    expect(screen.getByTestId("hunk-gap").textContent).toBe("389 unmodified lines");
  });

  it("keeps a Tab stop on a listed row when Review selected leaves the chosen one out", async () => {
    const ws = worktree();
    const { rerender } = await mount(host([file("a.rs"), file("b.rs"), file("c.rs")]), <DiffPanel workspace={ws} review />);
    fireEvent.click(rowButton("c.rs"));
    rerender(<DiffPanel workspace={ws} />);
    const list = screen.getByRole("list", { name: "Changed files" });
    fireEvent.click(list.querySelector<HTMLElement>('[data-path="b.rs"] [aria-label="Select b.rs"]')!);
    fireEvent.click(screen.getByRole("button", { name: "Review selected (1)" }));
    rerender(<DiffPanel workspace={ws} review />);
    expect(screen.getAllByTestId("review-row").map((r) => r.dataset.path)).toEqual(["b.rs"]);
    expect(rowButton("b.rs").getAttribute("tabindex")).toBe("0");
    expect(screen.getByTestId("diff-review").textContent).toContain("Choose a file to see its changes.");
  });

  it("moves with ↑ ↓ (and J K), opens with Enter, and V marks the file viewed and goes on", async () => {
    await mount(host([file("a.rs"), file("b.rs"), file("c.rs")]), <DiffPanel workspace={worktree()} review />);
    // One Tab stop: the first row until one is chosen.
    expect(screen.getAllByTestId("review-row").map((r) => r.querySelector("[data-row]")!.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    act(() => rowButton("a.rs").focus());
    press("ArrowDown");
    expect(currentRow()).toBe("b.rs");
    expect(document.activeElement).toBe(rowButton("b.rs"));
    press("ArrowDown");
    press("ArrowDown");
    expect(currentRow()).toBe("c.rs");
    press("ArrowUp");
    expect(currentRow()).toBe("b.rs");
    press("k");
    press("j");
    expect(currentRow()).toBe("b.rs");
    press("Enter");
    expect(rowButton("b.rs").getAttribute("aria-expanded")).toBe("true");
    press("v");
    expect(currentRow()).toBe("c.rs");
    expect(within(rowOf("b.rs")).getByRole("button", { name: "Viewed b.rs" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("diff-review").textContent).toContain("1 of 3 viewed");
    fireEvent.click(within(rowOf("b.rs")).getByRole("button", { name: "Viewed b.rs" }));
    expect(within(rowOf("b.rs")).getByRole("button", { name: "Viewed b.rs" }).getAttribute("aria-pressed")).toBe("false");
    // Keys typed into a field are the field's.
    fireEvent.click(screen.getByRole("button", { name: /^3 files/ }));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "j" });
    expect(currentRow()).toBe("c.rs");
  });

  it("opens a row's changes as the review compares them: a Git commit, or uncommitted with whitespace hidden", async () => {
    const sha = "9f8e7d6".padEnd(40, "c");
    const t = host((scope) => (scope === "commit" ? [file("c.rs")] : [file("a.rs")]));
    const ws = worktree();
    const { rerender } = await mount(t, <DiffPanel workspace={ws} review />);
    rerender(<DiffPanel workspace={ws} review focus={{ path: "c.rs", n: 1, commit: sha }} />);
    await tick();
    fireEvent.click(rowButton("c.rs"));
    await tick();
    expect(diffCalls(t).at(-1)).toEqual(expect.objectContaining({ file: "c.rs", scope: "commit", commit: sha }));
    // Back on the worktree: Uncommitted only, with whitespace changes hidden.
    window.localStorage.setItem("zwiim.desktop.diff_hide_whitespace", "true");
    rerender(<DiffPanel workspace={ws} review focus={{ path: "a.rs", n: 2 }} />);
    await tick();
    fireEvent.click(screen.getAllByRole("button", { name: /^Compare:/ })[0]!);
    fireEvent.click(within(screen.getByRole("menu", { name: "What to compare" })).getByRole("menuitem", { name: /^Uncommitted only/ }));
    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    const ws_ = screen.getByRole("menuitem", { name: /^Hide whitespace changes/ });
    if (ws_.getAttribute("aria-label")!.endsWith("off")) fireEvent.click(ws_);
    await tick();
    fireEvent.click(rowButton("a.rs"));
    await tick();
    expect(diffCalls(t).at(-1)).toEqual(expect.objectContaining({ file: "a.rs", scope: "uncommitted", ignore_whitespace: true }));
  });

  it("opens the current row's file with O, and a deleted one not at all", async () => {
    const onOpenFile = vi.fn();
    await mount(host([file("a.rs"), file("gone.rs", { change: "deleted" })]), <DiffPanel workspace={worktree()} review onOpenFile={onOpenFile} />);
    act(() => rowButton("a.rs").focus());
    press("o");
    expect(onOpenFile).toHaveBeenCalledWith("a.rs", expect.objectContaining({ scope: "base" }));
    press("ArrowDown");
    press("o");
    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(within(rowOf("a.rs")).getByRole("button", { name: "Open a.rs" }).getAttribute("aria-keyshortcuts")).toBe("O");
  });

  it("names a renamed file old → new", async () => {
    await mount(host([file("src/new.rs", { change: "renamed", old_path: "src/old.rs" })]), <DiffPanel workspace={worktree()} review />);
    expect(within(rowOf("src/new.rs")).getByTitle("src/old.rs → src/new.rs").textContent).toBe("old.rs → new.rs");
  });

  it("hides whitespace changes from the options", async () => {
    const t = host([file("a.rs")]);
    const ws = worktree();
    await mount(t, <DiffPanel workspace={ws} review />);
    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide whitespace changes: off" }));
    await tick();
    expect(diffCalls(t)).toContainEqual({ workspace_id: ws.workspace_id, scope: "base", renames: true, ignore_whitespace: true });
  });

  it("marks every file viewed from the options, which hold nothing for an inline diff", async () => {
    await mount(host([file("a.rs"), file("b.rs")]), <DiffPanel workspace={worktree()} review />);
    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    const items = screen.getAllByRole("menuitem").map((i) => i.getAttribute("aria-label") ?? i.textContent);
    expect(items).toEqual(["Split side by side: off", "Hide whitespace changes: off", "Mark all as viewed"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark all as viewed" }));
    expect(screen.getByTestId("diff-review").textContent).toContain("2 of 2 viewed");
  });

  it("switches to Split from the options where the header has no room for its own switch", async () => {
    await mount(host([file("a.rs")]), <DiffPanel workspace={worktree()} review />);
    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    const item = screen.getByRole("menuitem", { name: "Split side by side: off" });
    fireEvent.click(item);
    expect(window.localStorage.getItem("zwiim.desktop.diff_layout")).toBe('"split"');
    expect(screen.getByRole("radio", { name: "Split" }).getAttribute("aria-checked")).toBe("true");
  });

  it("keeps the ⋯ menu's keyboard on its items where the header is wide: no hidden Split item", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { width: this.dataset.testid === "diff-review" ? 800 : 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
    });
    try {
      await mount(host([file("a.rs")]), <DiffPanel workspace={worktree()} review />);
      const trigger = screen.getByRole("button", { name: "View options" });
      trigger.focus();
      // A keyboard click (detail 0): the menu focuses its first item.
      fireEvent.click(trigger, { detail: 0 });
      expect(screen.queryByRole("menuitem", { name: /^Split side by side/ })).toBeNull();
      const first = screen.getByRole("menuitem", { name: "Hide whitespace changes: off" });
      expect(document.activeElement).toBe(first);
      fireEvent.keyDown(first, { key: "ArrowUp" });
      expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Mark all as viewed" }));
    } finally {
      width.mockRestore();
    }
  });

  it("drops what a narrow header has no room for, instead of drawing one label over another", async () => {
    await mount(host([file("a.rs")]), <DiffPanel workspace={worktree()} review />);
    const review = screen.getByTestId("diff-review");
    expect(review.className).toContain("@container");
    // The scope's label truncates inside its button rather than spilling onto "1 file".
    const scope = within(review).getByRole("button", { name: /^Compare:/ });
    expect(scope.className).toContain("overflow-hidden");
    expect((scope.firstElementChild as HTMLElement).className).toContain("truncate");
    expect(within(review).getByTitle("Files you marked viewed").className).toMatch(/\bhidden\b.*@2xl:flex/);
    expect(within(review).getByRole("radiogroup", { name: "Layout" }).parentElement!.className).toBe("hidden @xl:flex");
  });

  it("keeps the list in its own stacking context, under the header's menus", async () => {
    await mount(host([file("a.rs")]), <DiffPanel workspace={worktree()} review />);
    expect(screen.getByRole("list", { name: "Changes" }).parentElement!.className).toContain("isolate");
  });

  it("is not viewed once its lines change, though as many did", async () => {
    let line = "seen";
    const t = host([file("a.rs"), file("b.rs")]);
    const diff = t.handlers["git.diff"]!;
    t.handlers["git.diff"] = (p) => ({
      ...(diff(p) as object),
      ...(p.file ? { patch: `@@ -1 +1 @@\n-old\n+${p.file === "a.rs" ? line : "same"}\n` } : {}),
    });
    const ws = worktree();
    await mount(t, <DiffPanel workspace={ws} place="editor" />);
    const mark = (path: string) => screen.getByRole("button", { name: `Viewed: ${path}` });
    for (const path of ["a.rs", "b.rs"]) fireEvent.click(mark(path));
    await tick();
    const changed = async () => {
      await t.feedEvent("workspace.diff_changed", { workspace_id: ws.workspace_id });
      await act(() => new Promise((done) => setTimeout(done, RECHECK_EVERY_MS + 20)));
      await tick();
    };
    // Something else in the worktree changed: both still read as they did.
    await changed();
    expect([mark("a.rs"), mark("b.rs")].map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "true"]);
    // One line for another: the counts are the same, the code is not.
    line = "rewritten";
    await changed();
    expect([mark("a.rs"), mark("b.rs")].map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  });

  it("drops a mark when the file changed while the mark was being read", async () => {
    const t = host([file("a.rs")]);
    const diff = t.handlers["git.diff"]!;
    let answer = () => {};
    t.handlers["git.diff"] = (p) => (p.file ? new Promise((done) => (answer = () => done(diff(p)))) : diff(p));
    const ws = worktree();
    await mount(t, <DiffPanel workspace={ws} place="editor" />);
    const mark = () => screen.getByRole("button", { name: "Viewed: a.rs" });
    fireEvent.click(mark());
    await t.feedEvent("workspace.diff_changed", { workspace_id: ws.workspace_id });
    await act(() => new Promise((done) => setTimeout(done, 20)));
    await act(async () => answer());
    await tick();
    expect(mark().getAttribute("aria-pressed")).toBe("false");
  });

  it("does not vouch for a file whose change cannot be read back", async () => {
    const t = host([file("logo.png", { binary: true, additions: null, deletions: null })]);
    const diff = t.handlers["git.diff"]!;
    t.handlers["git.diff"] = (p) => ({ ...(diff(p) as object), ...(p.file ? { patch: null } : {}) });
    const ws = worktree();
    await mount(t, <DiffPanel workspace={ws} place="editor" />);
    const mark = () => screen.getByRole("button", { name: "Viewed: logo.png" });
    fireEvent.click(mark());
    await tick();
    expect(mark().getAttribute("aria-pressed")).toBe("true");
    await t.feedEvent("workspace.diff_changed", { workspace_id: ws.workspace_id });
    await act(() => new Promise((done) => setTimeout(done, RECHECK_EVERY_MS + 20)));
    expect(mark().getAttribute("aria-pressed")).toBe("false");
  });
});
