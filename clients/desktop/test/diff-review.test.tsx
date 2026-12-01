import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, type DiffFile, type WorkspaceInfo } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { DiffPanel } from "@/panels/DiffPanel";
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
    expect(screen.getAllByTestId("diff-card").map((c) => c.dataset.path)).toEqual(["c.rs"]);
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

const thirty = (change?: [number, string]) =>
  Array.from({ length: 30 }, (_, i) => (change && i + 1 === change[0] ? change[1] : ` line ${i + 1}`)).join("\n");

/** A Host for the cards: each file's patch as given, or `-old\n+new`. */
function cardHost(files: DiffFile[], patches: Record<string, string | null> = {}, images?: Record<string, unknown>) {
  const t = host(files);
  const list = t.handlers["git.diff"]!;
  t.handlers["git.diff"] = (p) => {
    const base = list(p) as Record<string, unknown>;
    if (!p.file) return base;
    if (p.images) return { ...base, patch: null, images: images?.[p.file] };
    return p.file in patches ? { ...base, patch: patches[p.file] } : base;
  };
  return t;
}

const cardOf = (path: string) => screen.getAllByTestId("diff-card").find((c) => c.dataset.path === path)!;
const press = (key: string) => fireEvent.keyDown(screen.getByRole("region", { name: "Changes" }), { key });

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

describe("file cards", () => {
  it("shows every card's changes with no fold, and opens the file from the card's header", async () => {
    const t = cardHost([
      file("a.rs"),
      file("gone.rs", { change: "deleted", additions: 0, deletions: 2 }),
      file("big.json", { too_large: true, additions: null, deletions: null }),
    ], { "gone.rs": "@@ -1,2 +0,0 @@\n-x\n-y\n" });
    const onOpenFile = vi.fn();
    await mount(t, <DiffPanel workspace={worktree()} review onOpenFile={onOpenFile} />);
    expect(screen.getAllByTestId("diff-card").flatMap((c) => [...c.querySelectorAll("[aria-expanded]")])).toEqual([]);
    await tick();
    expect([...cardOf("gone.rs").querySelectorAll("tr[data-kind]")].map((r) => r.getAttribute("data-kind"))).toEqual(["del", "del"]);
    expect(cardOf("big.json").textContent).toContain("Too large to show here.");
    // A too-large file is never asked for.
    expect(diffCalls(t).filter((p) => p.file).map((p) => p.file).sort()).toEqual(["a.rs", "gone.rs"]);
    fireEvent.click(within(cardOf("a.rs")).getByRole("button", { name: "Open a.rs" }));
    expect(onOpenFile).toHaveBeenCalledWith("a.rs");
    // A deleted file has nothing to open.
    expect(within(cardOf("gone.rs")).queryByRole("button", { name: "Open gone.rs" })).toBeNull();
  });

  it("moves with J and K, and V marks the file viewed and goes on", async () => {
    const t = cardHost([file("a.rs"), file("b.rs"), file("c.rs")]);
    await mount(t, <DiffPanel workspace={worktree()} review />);
    const current = () => screen.getAllByTestId("diff-card").find((c) => c.getAttribute("aria-current"))?.dataset.path;
    press("j");
    expect(current()).toBe("a.rs");
    press("j");
    press("j");
    press("j");
    expect(current()).toBe("c.rs");
    press("k");
    expect(current()).toBe("b.rs");
    press("v");
    expect(current()).toBe("c.rs");
    const b = within(cardOf("b.rs"));
    expect(b.getByRole("button", { name: "Viewed b.rs" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("diff-review").textContent).toContain("1 of 3 viewed");
    // Unmarked from its header.
    fireEvent.click(b.getByRole("button", { name: "Viewed b.rs" }));
    expect(b.getByRole("button", { name: "Viewed b.rs" }).getAttribute("aria-pressed")).toBe("false");
    // Keys typed into a field are the field's.
    fireEvent.click(screen.getByRole("button", { name: /^3 files/ }));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "j" });
    expect(current()).toBe("c.rs");
  });

  it("shows Split side by side and remembers it, with the changed words marked", async () => {
    const t = cardHost([file("a.rs")], { "a.rs": "@@ -1 +1 @@\n-let total = 1;\n+let total = 2;\n" });
    await mount(t, <DiffPanel workspace={worktree()} review />);
    const marked = () => [...cardOf("a.rs").querySelectorAll("span.tok")].filter((s) => /bg-(done|destructive)\/25/.test(s.className)).map((s) => s.textContent);
    expect(marked()).toEqual(["1", "2"]);
    fireEvent.click(screen.getByRole("radio", { name: "Split" }));
    const row = [...cardOf("a.rs").querySelectorAll("tr")].find((r) => r.textContent?.includes("total = 1"));
    expect(row?.textContent).toContain("total = 2");
    expect(window.localStorage.getItem("zwiim.desktop.diff_layout")).toBe('"split"');
  });

  it("folds unchanged stretches that open on a click, or shows whole files", async () => {
    const t = cardHost([file("a.txt")], { "a.txt": `@@ -1,30 +1,30 @@\n${thirty([15, "-old 15\n+new 15"])}\n` });
    await mount(t, <DiffPanel workspace={worktree()} review />);
    const folds = () => within(cardOf("a.txt")).queryAllByTestId("fold");
    expect(folds().map((f) => f.textContent)).toEqual(["11 unmodified lines", "12 unmodified lines"]);
    fireEvent.click(folds()[0]!);
    expect(folds()).toHaveLength(1);
    expect(cardOf("a.txt").textContent).toContain("line 11");

    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Show whole files: off" }));
    expect(folds()).toHaveLength(0);
    expect(cardOf("a.txt").textContent).toContain("line 30");
  });

  it("names a renamed file old → new", async () => {
    const t = cardHost([file("src/new.rs", { change: "renamed", old_path: "src/old.rs" })], { "src/new.rs": "" });
    await mount(t, <DiffPanel workspace={worktree()} review />);
    expect(within(cardOf("src/new.rs")).getByTitle("src/old.rs → src/new.rs").textContent).toBe("old.rs → new.rs");
    expect(cardOf("src/new.rs").textContent).toContain("Moved, with no changes inside.");
  });

  it("shows an image before and after, a new one only after", async () => {
    const png = (f: string, change: DiffFile["change"] = "modified") => file(f, { change, binary: true, additions: null, deletions: null });
    const t = cardHost([png("changed.png"), png("added.png", "added"), png("gone.png", "deleted")], {}, {
      "changed.png": { before: "AAAA", after: "AAAAAAAA" },
      "added.png": { before: null, after: "AAAA" },
      "gone.png": { before: "AAAA", after: null },
    });
    await mount(t, <DiffPanel workspace={worktree()} review />);
    const imgs = (path: string) => [...cardOf(path).querySelectorAll("img")].map((i) => [i.alt, i.getAttribute("src")]);
    expect(imgs("changed.png")).toEqual([
      ["Before", "data:image/png;base64,AAAA"],
      ["After", "data:image/png;base64,AAAAAAAA"],
    ]);
    expect(cardOf("changed.png").textContent).toContain("Before · 3 B");
    expect(imgs("added.png")).toEqual([["After", "data:image/png;base64,AAAA"]]);
    expect(cardOf("added.png").textContent).toContain("New image");
    await tick();
    expect(imgs("gone.png")).toEqual([["Before", "data:image/png;base64,AAAA"]]);
    expect(diffCalls(t).filter((p) => p.file).every((p) => p.images === true && !p.whole_file)).toBe(true);
  });

  it("hides whitespace changes and wraps lines as the options say", async () => {
    const t = cardHost([file("a.rs")]);
    const ws = worktree();
    await mount(t, <DiffPanel workspace={ws} review />);
    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide whitespace changes: off" }));
    await tick();
    expect(diffCalls(t)).toContainEqual({ workspace_id: ws.workspace_id, scope: "base", renames: true, ignore_whitespace: true });
    expect(diffCalls(t)).toContainEqual(expect.objectContaining({ file: "a.rs", ignore_whitespace: true }));
    const text = () => cardOf("a.rs").querySelector("td:last-child")!.className;
    expect(text()).toContain("whitespace-pre-wrap");
    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Wrap long lines: on" }));
    expect(text()).not.toContain("whitespace-pre-wrap");
    expect(text()).toContain("whitespace-pre");
  });

  it("marks every file viewed from the options, which hold no expand or collapse", async () => {
    const t = cardHost([file("a.rs"), file("b.rs")]);
    await mount(t, <DiffPanel workspace={worktree()} review />);
    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    const items = screen.getAllByRole("menuitem").map((i) => i.getAttribute("aria-label") ?? i.textContent);
    expect(items).toEqual([
      "Split side by side: off",
      "Hide whitespace changes: off",
      "Wrap long lines: on",
      "Show whole files: off",
      "Mark all as viewed",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark all as viewed" }));
    expect(screen.getByTestId("diff-review").textContent).toContain("2 of 2 viewed");
  });

  it("switches to Split from the options where the header has no room for its own switch", async () => {
    const t = cardHost([file("a.rs")]);
    await mount(t, <DiffPanel workspace={worktree()} review />);
    fireEvent.click(screen.getByRole("button", { name: "View options" }));
    const item = screen.getByRole("menuitem", { name: "Split side by side: off" });
    expect(item.className).toContain("@xl:hidden");
    fireEvent.click(item);
    expect(window.localStorage.getItem("zwiim.desktop.diff_layout")).toBe('"split"');
    expect(screen.getByRole("radio", { name: "Split" }).getAttribute("aria-checked")).toBe("true");
  });

  it("drops what a narrow header has no room for, instead of drawing one label over another", async () => {
    const t = cardHost([file("a.rs")]);
    await mount(t, <DiffPanel workspace={worktree()} review />);
    const review = screen.getByTestId("diff-review");
    expect(review.className).toContain("@container");
    // The scope's label truncates inside its button rather than spilling onto "1 file".
    const scope = within(review).getByRole("button", { name: /^Compare:/ });
    expect(scope.className).toContain("overflow-hidden");
    expect((scope.firstElementChild as HTMLElement).className).toContain("truncate");
    expect(within(review).getByTitle("Files you marked viewed").className).toMatch(/\bhidden\b.*@2xl:flex/);
    expect(within(review).getByRole("radiogroup", { name: "Layout" }).parentElement!.className).toBe("hidden @xl:flex");
  });

  it("keeps the cards' sticky headers inside the list, under the header's menus", async () => {
    const t = cardHost([file("a.rs")]);
    await mount(t, <DiffPanel workspace={worktree()} review />);
    expect(screen.getByRole("region", { name: "Changes" }).className).toContain("isolate");
  });

  it("draws a big file a thousand lines at a time", async () => {
    const patch = `@@ -0,0 +1,2500 @@\n${Array.from({ length: 2500 }, (_, i) => `+l${i}`).join("\n")}\n`;
    const t = cardHost([file("big.txt", { change: "added", additions: 2500, deletions: 0 })], { "big.txt": patch });
    await mount(t, <DiffPanel workspace={worktree()} review />);
    const rows = () => cardOf("big.txt").querySelectorAll("tr[data-kind]").length;
    expect(rows()).toBe(1000);
    fireEvent.click(within(cardOf("big.txt")).getByRole("button", { name: /^Show 1,000 more lines/ }));
    expect(rows()).toBe(2000);
    fireEvent.click(within(cardOf("big.txt")).getByRole("button", { name: "Show 500 more lines" }));
    expect(rows()).toBe(2500);
  });

  it("draws a big file's first lines, and the rest when asked", async () => {
    const patch = `@@ -0,0 +1,1500 @@\n${Array.from({ length: 1500 }, (_, i) => `+l${i}`).join("\n")}\n`;
    const t = cardHost([file("big.txt", { change: "added", additions: 1500, deletions: 0 })], { "big.txt": patch });
    await mount(t, <DiffPanel workspace={worktree()} review />);
    expect(cardOf("big.txt").querySelectorAll("tr[data-kind]")).toHaveLength(1000);
    fireEvent.click(within(cardOf("big.txt")).getByRole("button", { name: "Show 500 more lines" }));
    expect(cardOf("big.txt").querySelectorAll("tr[data-kind]")).toHaveLength(1500);
  });
});

describe("asking about a line", () => {
  it("hands the line, its place and the question to the chat", async () => {
    const t = cardHost([file("src/a.rs")], { "src/a.rs": "@@ -1,2 +1,2 @@\n keep\n-let x = 1;\n+let x = 2;\n" });
    const onAsk = vi.fn();
    await mount(t, <DiffPanel workspace={worktree()} review onAsk={onAsk} />);
    const asks = within(cardOf("src/a.rs")).getAllByRole("button", { name: "Ask about this line" });
    expect(asks).toHaveLength(3);
    fireEvent.click(asks[2]!);
    const box = screen.getByRole("group", { name: "Ask about a.rs:2" });
    const question = within(box).getByRole("textbox", { name: "Question" });
    expect(document.activeElement).toBe(question);
    fireEvent.click(within(box).getByRole("button", { name: "Explain" }));
    fireEvent.keyDown(question, { key: "Enter" });
    expect(onAsk).toHaveBeenCalledWith("src/a.rs", { line: 2, snippet: "let x = 2;", removed: false, question: "Explain this change." });
    expect(screen.queryByRole("group", { name: /Ask about/ })).toBeNull();
    expect(cardOf("src/a.rs").textContent).toContain("Added to the chat with a.rs:2");

    // A removed line is named by its old number; Esc puts the box away.
    fireEvent.click(asks[1]!);
    const again = within(screen.getByRole("group", { name: "Ask about a.rs:2" })).getByRole("textbox");
    fireEvent.change(again, { target: { value: "Why?" } });
    fireEvent.keyDown(again, { key: "Escape" });
    expect(screen.queryByRole("group", { name: /Ask about/ })).toBeNull();
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it("reaches every line from the keyboard: one stop, arrows, Enter asks", async () => {
    const t = cardHost([file("src/a.rs")], { "src/a.rs": "@@ -1,2 +1,2 @@\n keep\n-let x = 1;\n+let x = 2;\n" });
    const onAsk = vi.fn();
    await mount(t, <DiffPanel workspace={worktree()} review onAsk={onAsk} />);
    const lines = within(cardOf("src/a.rs")).getByRole("table", { name: /src\/a\.rs lines/ });
    expect(lines.tabIndex).toBe(0);
    fireEvent.focus(lines);
    const on = () => lines.querySelector("[data-cursor]")?.textContent;
    expect(on()).toContain("keep");
    fireEvent.keyDown(lines, { key: "ArrowDown" });
    fireEvent.keyDown(lines, { key: "ArrowDown" });
    expect(on()).toContain("let x = 2;");
    expect(lines.getAttribute("aria-activedescendant")).toBe(lines.querySelector("[data-cursor]")!.id);
    fireEvent.keyDown(lines, { key: "ArrowUp" });
    expect(on()).toContain("let x = 1;");
    fireEvent.keyDown(lines, { key: "End" });
    fireEvent.keyDown(lines, { key: "Enter" });
    const box = screen.getByRole("group", { name: "Ask about a.rs:2" });
    fireEvent.change(within(box).getByRole("textbox", { name: "Question" }), { target: { value: "Why?" } });
    fireEvent.keyDown(within(box).getByRole("textbox", { name: "Question" }), { key: "Enter" });
    expect(onAsk).toHaveBeenCalledWith("src/a.rs", { line: 2, snippet: "let x = 2;", removed: false, question: "Why?" });
  });

  it("offers no + without a chat to ask", async () => {
    const t = cardHost([file("a.rs")]);
    await mount(t, <DiffPanel workspace={worktree()} review />);
    expect(within(cardOf("a.rs")).queryAllByRole("button", { name: "Ask about this line" })).toHaveLength(0);
  });
});
