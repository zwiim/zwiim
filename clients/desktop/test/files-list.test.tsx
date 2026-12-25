import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, ZwiimClientError } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { fileBlock } from "@/lib/page-handoff";
import { FilesPanel } from "@/panels/FilesPanel";
import { changedFolders, changedRows, changeLetters, movedPath, treeRows } from "@/panels/files/tree";
import { QUERY_SETTLE_MS } from "@/panels/files/queries";
import { FakeTransport, tick } from "./fakes";

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

async function mount(t: FakeTransport, ui: React.ReactNode) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(<HostProvider value={controller}>{ui}</HostProvider>);
  await tick();
  return controller;
}

/** Past the pause typing waits for, and the answer. */
async function settle() {
  await act(() => new Promise((r) => setTimeout(r, QUERY_SETTLE_MS + 20)));
  await tick();
}

const file = (path: string, extra: object = {}) => ({ kind: "file", name: path.slice(path.lastIndexOf("/") + 1), path, ...extra });
const dir = (path: string, extra: object = {}) => ({ kind: "dir", name: path.slice(path.lastIndexOf("/") + 1), path, children: [], ...extra });

function workspace(t: FakeTransport, dirs: Record<string, object[]>) {
  t.handlers["workspace.tree"] = (p) => dirs[p.path ?? ""] ?? [];
  t.handlers["git.diff"] = () => ({
    base_commit: "abc",
    truncated: false,
    files: [
      { path: "src/main.rs", change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false },
      { path: "new.txt", change: "added", additions: 1, deletions: 0, binary: false, too_large: false, untracked: true },
    ],
  });
}

const tree = () => screen.getByRole("tree", { name: "Workspace files" });
const row = (name: string) => within(tree()).getByText(name).closest<HTMLElement>("[role=treeitem]")!;

describe("files list rows", () => {
  it("folds a folder holding only a folder and lists open folders under their row", () => {
    const listings = {
      "": { nodes: [dir("a"), file("z.txt")] as never[] },
      a: { nodes: [dir("a/b")] as never[] },
      "a/b": { nodes: [file("a/b/c.rs")] as never[] },
    };
    const rows = treeRows(listings, new Set(["a", "a/b"]));
    expect(rows.map((r) => (r.kind === "dir" ? `${r.label}/` : r.kind === "file" ? r.path : r.note))).toEqual([
      "a / b/",
      "a/b/c.rs",
      "z.txt",
    ]);
    const folded = rows[0]!;
    expect(folded.kind === "dir" && [folded.top, folded.path]).toEqual(["a", "a/b"]);
    expect(treeRows({}, new Set()).map((r) => r.kind)).toEqual(["note"]);
  });

  it("groups changed files by folder and marks folders that hold changes", () => {
    const files = [
      { path: "src/lib/a.ts", change: "modified" },
      { path: "README.md", change: "added" },
      { path: "src/b.ts", change: "deleted" },
    ] as never[];
    const rows = changedRows(files).map((r) => (r.kind === "dir" ? `${r.label}/` : r.kind === "file" ? r.path : ""));
    expect(rows).toEqual(["README.md", "src/", "src/b.ts", "src / lib/", "src/lib/a.ts"]);
    const letters = changeLetters(files);
    expect([...letters.values()]).toEqual(["M", "A", "D"]);
    expect([...changedFolders(letters)].sort()).toEqual(["src", "src/lib"]);
  });

  it("follows a rename to what it held", () => {
    expect(movedPath("a/b.txt", "a/b.txt", "a/c.txt")).toBe("a/c.txt");
    expect(movedPath("src/x/y.ts", "src", "lib")).toBe("lib/x/y.ts");
    expect(movedPath("srcs/y.ts", "src", "lib")).toBeNull();
  });

  it("hands a file to a chat", () => {
    expect(fileBlock("src/a.ts")).toEqual({ kind: "file", label: "@src/a.ts", text: "Workspace file: `src/a.ts`" });
  });
});

describe("files list", () => {
  it("leaves ignored and hidden files to the Host, and asks for them from the menu", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [file("a.txt")] });
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    const tree = () => t.calls.filter((c) => c.op === "workspace.tree").map((c) => c.params);
    expect(tree()).toEqual([{ workspace_id: "w1", max_depth: 1, include_ignored: false, include_hidden: false }]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Show ignored files: off" }));
    await tick();
    expect(tree().at(-1)).toMatchObject({ include_ignored: true, include_hidden: false });
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: "Show ignored files: on" })).toBeTruthy();
  });

  it("dims an ignored file the Host marks", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [file("out.log", { ignored: true }), file("a.txt")] });
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    expect(row("out.log").className).toContain("text-muted-foreground");
    expect(row("a.txt").className).not.toContain("text-muted-foreground");
  });

  it("marks changed files with their letter, and shows only them when Changed is on", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [dir("src"), file("new.txt"), file("same.txt")], src: [file("src/main.rs")] });
    await mount(t, <FilesPanel workspaceId="w1" isGitRepo selected={null} onOpen={() => {}} />);
    expect(row("new.txt").getAttribute("aria-label")).toBe("new.txt, added");
    expect(within(row("new.txt")).getByText("A")).toBeTruthy();
    // A closed folder that holds a change says so.
    expect(within(row("src")).getByTitle("Holds changes")).toBeTruthy();
    const changed = screen.getByRole("button", { name: /Changed/ });
    expect(changed.textContent).toContain("2");
    fireEvent.click(changed);
    expect(changed.getAttribute("aria-pressed")).toBe("true");
    expect(within(tree()).queryByText("same.txt")).toBeNull();
    expect(within(row("main.rs")).getByText("M")).toBeTruthy();
    expect(within(tree()).getByText("new.txt")).toBeTruthy();
  });

  it("filters by name through the Host, keeping only the latest answer", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [file("a.txt")] });
    t.handlers["files.find"] = (p) => ({
      files: p.query === "mai" ? [{ name: "main.rs", path: "src/main.rs" }] : [],
      truncated: false,
    });
    const onOpen = vi.fn();
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={onOpen} />);
    const box = screen.getByRole("textbox", { name: "Filter files" });
    fireEvent.change(box, { target: { value: "m" } });
    fireEvent.change(box, { target: { value: "mai" } });
    await settle();
    // Typing within the pause asks once, for what was typed last.
    const finds = t.calls.filter((c) => c.op === "files.find");
    expect(finds.map((c) => c.params.query)).toEqual(["mai"]);
    expect(finds[0]!.params.query_id).toEqual(expect.any(String));
    expect(screen.getByRole("status").textContent).toBe("1 file");
    expect(row("mai").textContent).toContain("src");
    expect(within(tree()).getByText("mai").tagName).toBe("MARK");
    fireEvent.click(row("mai"));
    expect(onOpen).toHaveBeenCalledWith("src/main.rs");

    fireEvent.change(box, { target: { value: "zzz" } });
    await settle();
    expect(within(tree()).getByText("No file names match “zzz”.")).toBeTruthy();
    expect(t.calls.filter((c) => c.op === "files.find").map((c) => c.params.query_id)).toEqual([
      finds[0]!.params.query_id,
      finds[0]!.params.query_id,
    ]);
    fireEvent.keyDown(box, { key: "Escape" });
    expect(row("a.txt")).toBeTruthy();
  });

  it("searches inside files when asked", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [] });
    t.handlers["files.find"] = () => ({ files: [], truncated: false });
    t.handlers["files.search"] = () => ({
      matches: [{ path: "src/a.rs", line: 4, text: "let needle = 1;", start: 4, end: 10 }],
      truncated: false,
    });
    const onOpen = vi.fn();
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={onOpen} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Filter files" }), { target: { value: "needle" } });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Search inside files for “needle”" }));
    await settle();
    expect(t.calls.find((c) => c.op === "files.search")!.params).toMatchObject({ query: "needle", include_hidden: false });
    const hit = screen.getByRole("treeitem", { name: "src/a.rs line 4: let needle = 1;" });
    expect(within(hit).getByText("needle").tagName).toBe("MARK");
    fireEvent.click(hit);
    expect(onOpen).toHaveBeenCalledWith("src/a.rs");
  });

  it("moves through the tree with the arrows and opens with Enter", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [dir("src"), file("z.txt")], src: [file("src/a.rs"), file("src/b.rs")] });
    const onOpen = vi.fn();
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={onOpen} />);
    const src = row("src");
    expect(src.tabIndex).toBe(0);
    expect(row("z.txt").tabIndex).toBe(-1);
    src.focus();
    fireEvent.keyDown(src, { key: "ArrowRight" });
    await tick();
    expect(src.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(row("src"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(row("a.rs"));
    fireEvent.keyDown(row("a.rs"), { key: "ArrowDown" });
    fireEvent.keyDown(row("b.rs"), { key: "End" });
    expect(document.activeElement).toBe(row("z.txt"));
    fireEvent.keyDown(row("z.txt"), { key: "ArrowUp" });
    fireEvent.keyDown(row("b.rs"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(row("src"));
    fireEvent.keyDown(row("src"), { key: "ArrowLeft" });
    expect(row("src").getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(row("src"), { key: "ArrowDown" });
    fireEvent.keyDown(row("z.txt"), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("z.txt");
  });

  it("opens a row's menu from the keyboard and gives focus back when it closes", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [file("a.txt")] });
    const onAddToChat = vi.fn();
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} onAddToChat={onAddToChat} />);
    row("a.txt").focus();
    fireEvent.keyDown(row("a.txt"), { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu", { name: "a.txt" });
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "Open",
      "Add to chat",
      "Copy path",
      "Rename…",
      "Delete…",
    ]);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(document.activeElement).toBe(row("a.txt"));
    fireEvent.keyDown(row("a.txt"), { key: "ContextMenu" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to chat" }));
    expect(onAddToChat).toHaveBeenCalledWith("a.txt");
    expect(document.activeElement).toBe(row("a.txt"));
  });

  it("opens a row's menu toward the roomier side of a short tree", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [file("a.txt")] });
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    const tree = screen.getByRole("tree");
    const at = (top: number) =>
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        return (this === tree ? new DOMRect(0, 0, 300, 200) : new DOMRect(0, top, 300, 24)) as DOMRect;
      });
    // Near the top of a 200px tree: too tight below for the menu, but tighter still above.
    let rects = at(20);
    fireEvent.keyDown(row("a.txt"), { key: "ContextMenu" });
    expect(screen.getByRole("menu", { name: "a.txt" }).className).toContain("top-full");
    fireEvent.keyDown(screen.getByRole("menu", { name: "a.txt" }), { key: "Escape" });
    rects.mockRestore();
    rects = at(150);
    fireEvent.keyDown(row("a.txt"), { key: "ContextMenu" });
    expect(screen.getByRole("menu", { name: "a.txt" }).className).toContain("bottom-full");
    rects.mockRestore();
  });

  it("adds a file to the chat from its row", async () => {
    const t = new FakeTransport();
    workspace(t, { "": [file("a.txt")] });
    const onAddToChat = vi.fn();
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} onAddToChat={onAddToChat} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a.txt to chat" }));
    expect(onAddToChat).toHaveBeenCalledWith("a.txt");
    cleanup();
    // No chat in the worktree: nothing to add to.
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    expect(screen.queryByRole("button", { name: "Add a.txt to chat" })).toBeNull();
  });

  it("renames from the menu and says what moved", async () => {
    const t = new FakeTransport();
    let names = [file("a.txt")];
    workspace(t, { "": names });
    t.handlers["workspace.tree"] = () => names;
    t.handlers["files.rename"] = (p) => {
      if (p.new_name === "taken.txt") throw new ZwiimClientError("already_exists", "A file with this name already exists", 409);
      names = [file(p.new_name)];
      return { path: p.new_name };
    };
    const onMoved = vi.fn();
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} onMoved={onMoved} />);
    fireEvent.contextMenu(row("a.txt"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
    const field = screen.getByRole("textbox", { name: "New name" });
    fireEvent.change(field, { target: { value: "taken.txt" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await tick();
    expect(screen.getByRole("alert").textContent).toBe("A file with this name already exists");
    fireEvent.change(field, { target: { value: "b.txt" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "files.rename").at(-1)!.params).toEqual({ workspace_id: "w1", path: "a.txt", new_name: "b.txt" });
    expect(onMoved).toHaveBeenCalledWith("a.txt", "b.txt");
    expect(screen.queryByRole("textbox", { name: "New name" })).toBeNull();
    expect(row("b.txt")).toBeTruthy();
  });

  it("asks before deleting, and deletes nothing when cancelled", async () => {
    const t = new FakeTransport();
    let names = [dir("old"), file("keep.txt")];
    t.handlers["workspace.tree"] = () => names;
    t.handlers["files.delete"] = (p) => {
      names = names.filter((n) => n.path !== p.path);
      return {};
    };
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    row("old").focus();
    fireEvent.keyDown(row("old"), { key: "Delete" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.contextMenu(row("old"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(screen.getByRole("dialog").textContent).toContain("The folder and everything in it are deleted");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(t.calls.some((c) => c.op === "files.delete")).toBe(false);
    fireEvent.contextMenu(row("old"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await tick();
    expect(t.calls.find((c) => c.op === "files.delete")!.params).toEqual({ workspace_id: "w1", path: "old" });
    expect(within(tree()).queryByText("old")).toBeNull();
  });

  it("makes a file in a folder and a folder at the top", async () => {
    const t = new FakeTransport();
    const dirs: Record<string, object[]> = { "": [dir("src"), file("a.txt")], src: [] };
    workspace(t, dirs);
    t.handlers["files.create"] = (p) => {
      const path = p.path ? `${p.path}/${p.name}` : p.name;
      dirs[p.path] = [...dirs[p.path]!, p.kind === "dir" ? dir(path) : file(path)];
      return { path };
    };
    const onOpen = vi.fn();
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={onOpen} />);
    // A file's menu makes nothing; a folder's makes inside it.
    fireEvent.contextMenu(row("a.txt"));
    expect(screen.queryByRole("menuitem", { name: "New file…" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.contextMenu(row("src"));
    fireEvent.click(screen.getByRole("menuitem", { name: "New file…" }));
    expect(screen.getByRole("dialog").textContent).toContain("New file in src");
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "main.ts" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await tick();
    expect(t.calls.find((c) => c.op === "files.create")!.params).toEqual({ workspace_id: "w1", path: "src", name: "main.ts", kind: "file" });
    expect(onOpen).toHaveBeenCalledWith("src/main.ts");
    expect(row("main.ts")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New folder…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "docs" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "files.create").at(-1)!.params).toEqual({ workspace_id: "w1", path: "", name: "docs", kind: "dir" });
    expect(row("docs")).toBeTruthy();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("offers neither filter nor rename on a Host without them", async () => {
    const t = new FakeTransport();
    const hello = t.handlers["host.hello"]!;
    t.handlers["host.hello"] = () => {
      const h = hello({}) as { capabilities: string[] };
      return { ...h, capabilities: h.capabilities.filter((c) => !c.startsWith("files.") && c !== "workspace.tree_filter") };
    };
    workspace(t, { "": [file("a.txt")] });
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    expect(screen.queryByRole("textbox", { name: "Filter files" })).toBeNull();
    expect(t.calls.find((c) => c.op === "workspace.tree")!.params).toEqual({ workspace_id: "w1", max_depth: 1 });
    fireEvent.contextMenu(row("a.txt"));
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Open", "Copy path"]);
  });
});
