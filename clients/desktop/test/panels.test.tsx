import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_CAPABILITIES, HostClient, HostController, ZwiimClientError, type WorkspaceInfo } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { DiffPanel, numberPatch } from "@/panels/DiffPanel";
import { fileIconId, folderIconId } from "@/lib/file-icons";
import { fileIcon, FilesPanel, FileView } from "@/panels/FilesPanel";
import { GitPanel, relativeTime, statusLabel } from "@/panels/GitPanel";
import { LaneBand, laneColor, MAX_LANES } from "@/panels/git/lanes";
import { decide } from "@/panels/editor/review/store";
import { FakeTransport, hostHello, tick } from "./fakes";

afterEach(cleanup);

async function mount(t: FakeTransport, ui: React.ReactNode) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(<HostProvider value={controller}>{ui}</HostProvider>);
  await tick();
  return controller;
}

const log = (entries: object[] = []) => ({ entries, has_upstream: false });

const W1: WorkspaceInfo = {
  workspace_id: "w1",
  name: "repo",
  alias: null,
  kind: "root",
  parent_workspace_id: null,
  is_git_repo: true,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  checkout_kept: false,
  display_path: null,
};
const PLAIN: WorkspaceInfo = { ...W1, workspace_id: "p1", name: "notes", is_git_repo: false, branch: null };

describe("git panel", () => {
  it("names status codes and dates readably", () => {
    expect(statusLabel("M").label).toBe("Modified");
    expect(statusLabel("MM").label).toBe("Modified");
    expect(statusLabel("??").label).toBe("Untracked");
    expect(statusLabel("UU").label).toBe("Conflict");
    expect(statusLabel("D").label).toBe("Deleted");
    const now = Date.parse("2026-09-24T12:00:00Z");
    expect(relativeTime("2026-09-24T11:59:30Z", now)).toBe("just now");
    expect(relativeTime("2026-09-24T11:55:00Z", now)).toBe("5 min ago");
    expect(relativeTime("2026-09-23T12:00:00Z", now)).toBe("yesterday");
    expect(relativeTime("not a date", now)).toBe("not a date");
  });

  it("commits the checked files from the uncommitted row's sheet, then refreshes", async () => {
    const t = new FakeTransport();
    let status = [
      { status: "M", file: "a.txt" },
      { status: "??", file: "b.txt" },
    ];
    t.handlers["git.status"] = () => status;
    t.handlers["git.log"] = () =>
      log([{ hash: "abc1234", full_hash: "abc".padEnd(40, "0"), author: "t", date: "2026-09-24T00:00:00Z", message: "init\n\nbody", files: [], pushed: false, parents: [], refs: [] }]);
    t.handlers["git.commit"] = (p) => {
      status = [{ status: "??", file: "b.txt" }];
      return { committed_files: p.files.length };
    };
    await mount(t, <GitPanel workspace={W1} />);
    expect(screen.getByText("init")).toBeTruthy();
    expect(screen.getByRole("option", { name: /^init, t, abc1234, not pushed/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Uncommitted changes, 2 files" }));
    const sheet = screen.getByRole("dialog", { name: "Commit changes" });
    expect(within(sheet).getByText("Modified")).toBeTruthy();
    expect(within(sheet).getByText("Untracked")).toBeTruthy();

    const commit = () => within(sheet).getByRole("button", { name: /^Commit/ });
    expect((commit() as HTMLButtonElement).disabled).toBe(true); // no message yet
    fireEvent.change(within(sheet).getByLabelText("Commit message"), { target: { value: "  fix a  " } });
    // Leave b.txt out.
    fireEvent.click(within(sheet).getAllByRole("checkbox")[2]!);
    expect(commit().textContent).toContain("Commit 1 file");
    fireEvent.click(commit());
    await tick();
    expect(t.calls.find((c) => c.op === "git.commit")!.params).toEqual({ workspace_id: "w1", message: "fix a", files: ["a.txt"] });
    expect(screen.getByTestId("git-notice").textContent).toBe("Committed 1 file.");
    expect(screen.getByRole("option", { name: "Uncommitted changes, 1 file" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Uncommitted changes, 1 file" }));
    expect((screen.getByLabelText("Commit message") as HTMLTextAreaElement).value).toBe("");
  });

  it("leaves out what is still to review for someone who reviews, until it is decided or ticked", async () => {
    const t = new FakeTransport();
    const change = { change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false, yours: false };
    let left = [{ path: "a.txt", changes: 2, ...change }, { path: "b.txt", changes: 1, ...change }];
    t.handlers["workspace.list"] = () => [W1];
    t.handlers["review.list"] = () => ({ list_id: String(left.length), files: left, truncated: false });
    t.handlers["review.keep"] = () => {
      left = left.slice(0, 1);
      return { put_back: "x" };
    };
    t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }, { status: "M", file: "b.txt" }];
    t.handlers["git.log"] = () => log();
    const c = await mount(t, <GitPanel workspace={W1} />);
    const open = () => fireEvent.click(screen.getByRole("option", { name: "Uncommitted changes, 2 files" }));
    const close = () => fireEvent.keyDown(screen.getByRole("dialog", { name: "Commit changes" }), { key: "Escape" });
    const boxes = () => within(screen.getByTestId("git-status")).getAllByRole("checkbox").slice(1) as HTMLInputElement[];
    const ticked = () => boxes().map((b) => b.checked);
    open();
    // Nothing kept or undone here yet: only said.
    expect(ticked()).toEqual([true, true]);
    expect(screen.getByTestId("git-status").textContent).toContain("2 changes to review");
    close();
    await act(async () => void (await decide(c, "w1", "keep", { file: "b.txt" }, "the file")));
    await tick();
    open();
    expect(ticked()).toEqual([false, true]);
    fireEvent.click(boxes()[0]!);
    close();
    open();
    expect(ticked()).toEqual([true, true]);
    fireEvent.click(boxes()[0]!);
    close();
    left = [];
    await act(async () => void (await decide(c, "w1", "keep", {}, "1 file")));
    await tick();
    open();
    expect(ticked()).toEqual([true, true]);
  });

  it("leaves out what is still to review in the Editor before anything was decided, and while the form is open", async () => {
    const t = new FakeTransport();
    const change = { change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false, yours: false };
    let left = [{ path: "a.txt", changes: 2, ...change }, { path: "b.txt", changes: 1, ...change }];
    t.handlers["workspace.list"] = () => [W1];
    t.handlers["review.list"] = () => ({ list_id: String(left.length), files: left, truncated: false });
    t.handlers["review.keep"] = () => {
      left = left.slice(0, 1);
      return { put_back: "x" };
    };
    t.handlers["git.status"] = () => ["a.txt", "b.txt", "c.txt"].map((file) => ({ status: "M", file }));
    t.handlers["git.log"] = () => log();
    const c = await mount(t, <GitPanel workspace={W1} editor />);
    fireEvent.click(screen.getByRole("option", { name: "Uncommitted changes, 3 files" }));
    const ticked = () => (within(screen.getByTestId("git-status")).getAllByRole("checkbox").slice(1) as HTMLInputElement[]).map((b) => b.checked);
    expect(ticked()).toEqual([false, false, true]);
    await act(async () => void (await decide(c, "w1", "keep", { file: "b.txt" }, "the file")));
    await tick();
    expect(ticked()).toEqual([false, true, true]);
    // The next commit leaves it out again.
    t.handlers["git.commit"] = () => {
      t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }];
      return { committed_files: 2 };
    };
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "some" } });
    fireEvent.click(screen.getByRole("button", { name: /^Commit/ }));
    await tick();
    expect(t.calls.find((x) => x.op === "git.commit")!.params).toMatchObject({ files: ["b.txt", "c.txt"] });
    fireEvent.click(screen.getByRole("option", { name: "Uncommitted changes, 1 file" }));
    expect(ticked()).toEqual([false]);
  });

  it("leaves out what is to review in a worktree switched to with the form open", async () => {
    const t = new FakeTransport();
    const w2 = { ...W1, workspace_id: "w2" };
    const change = { change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false, yours: false };
    t.handlers["workspace.list"] = () => [W1, w2];
    t.handlers["review.list"] = () => ({ list_id: "1", files: [{ path: "a.txt", changes: 2, ...change }], truncated: false });
    t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }];
    t.handlers["git.log"] = () => log();
    let go = (_: WorkspaceInfo) => {};
    function Panel() {
      const [workspace, setWorkspace] = useState<WorkspaceInfo>(w2);
      go = setWorkspace;
      return <GitPanel workspace={workspace} editor />;
    }
    await mount(t, <Panel />);
    const to = async (w: WorkspaceInfo) => {
      act(() => go(w));
      await tick();
    };
    await to(W1);
    const open = () => fireEvent.click(screen.getByRole("option", { name: "Uncommitted changes, 1 file" }));
    open();
    await to(w2);
    open();
    expect((within(screen.getByTestId("git-status")).getAllByRole("checkbox").at(-1) as HTMLInputElement).checked).toBe(false);
  });

  it("commits with ⌘↵ and keeps a draft when the sheet closes", async () => {
    const t = new FakeTransport();
    t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }];
    t.handlers["git.log"] = () => log();
    t.handlers["git.commit"] = (p) => ({ committed_files: p.files.length });
    await mount(t, <GitPanel workspace={W1} />);
    fireEvent.click(screen.getByRole("option", { name: "Uncommitted changes, 1 file" }));
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "draft" } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Commit changes" }), { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Commits" }));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect((screen.getByLabelText("Commit message") as HTMLTextAreaElement).value).toBe("draft");
    fireEvent.keyDown(screen.getByLabelText("Commit message"), { key: "Enter", metaKey: true });
    await tick();
    expect(t.calls.find((c) => c.op === "git.commit")!.params).toEqual({ workspace_id: "w1", message: "draft", files: ["a.txt"] });
  });

  it("does not retry a commit whose outcome is unknown, and shows the repo as it is", async () => {
    const t = new FakeTransport();
    t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }];
    t.handlers["git.log"] = () => log();
    t.handlers["git.commit"] = () => {
      throw new ZwiimClientError("unknown_outcome", "lost");
    };
    await mount(t, <GitPanel workspace={W1} />);
    fireEvent.click(screen.getByRole("option", { name: "Uncommitted changes, 1 file" }));
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "x" } });
    const statusCalls = t.calls.filter((c) => c.op === "git.status").length;
    fireEvent.click(screen.getByRole("button", { name: /^Commit/ }));
    await tick();
    expect(t.calls.filter((c) => c.op === "git.commit")).toHaveLength(1);
    expect(screen.getByTestId("git-commit-error").textContent).toBeTruthy();
    expect(t.calls.filter((c) => c.op === "git.status").length).toBe(statusCalls + 1);
  });

  it("refetches when the host says the diff changed", async () => {
    const t = new FakeTransport();
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = () => log();
    await mount(t, <GitPanel workspace={W1} />);
    expect(screen.getByText("No commits yet")).toBeTruthy();
    const before = t.calls.filter((c) => c.op === "git.status").length;
    await t.feedEvent("workspace.diff_changed", { workspace_id: "w1" });
    await tick();
    expect(t.calls.filter((c) => c.op === "git.status").length).toBe(before + 1);
  });

  it("draws the graph with lanes and refs, every branch or the current one", async () => {
    const t = new FakeTransport();
    const sha = (c: string) => c.repeat(40);
    const entry = (c: string, message: string, parents: string[], refs: object[] = [], pushed: boolean | null = true) => ({
      hash: c.repeat(7),
      full_hash: sha(c),
      author: "Ashish",
      date: "2026-09-24T00:00:00Z",
      message,
      files: [],
      pushed,
      parents: parents.map(sha),
      refs,
    });
    t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }];
    t.handlers["git.log"] = (p) =>
      log(
        p.all_branches
          ? [
              entry("a", "Merge pull request #101", ["b", "c"], [{ name: "main", kind: "head" }], false),
              entry("c", "Cover recovery", ["b"], [{ name: "pune", kind: "local" }]),
              entry("b", "Root", [], [{ name: "origin/main", kind: "remote" }, { name: "v1", kind: "tag" }]),
            ]
          : [entry("a", "Merge pull request #101", ["b", "c"], [{ name: "main", kind: "head" }], false)],
      );
    await mount(t, <GitPanel workspace={W1} />);
    expect(t.calls.find((c) => c.op === "git.log")!.params).toEqual({
      workspace_id: "w1",
      limit: 200,
      all_branches: true,
      with_files: false,
    });
    const list = screen.getByRole("listbox", { name: "Commits" });
    const rows = within(list).getAllByRole("option");
    expect(rows.map((r) => r.getAttribute("aria-label")!.split(",")[0])).toEqual([
      "Uncommitted changes",
      "Merge pull request #101",
      "Cover recovery",
      "Root",
    ]);
    // Each row draws its own band of lanes; the pills carry the names, not just the color.
    expect(rows[1]!.querySelector("svg")).toBeTruthy();
    expect(within(rows[1]!).getByText("main")).toBeTruthy();
    expect(within(rows[1]!).getByText("Checked out:")).toBeTruthy();
    expect(within(rows[3]!).getByText("Remote branch:")).toBeTruthy();
    expect(within(rows[3]!).getByText("Tag:")).toBeTruthy();
    expect(within(rows[1]!).getByText("↑")).toBeTruthy();
    expect(within(rows[2]!).queryByText("↑")).toBeNull();
    expect(screen.getByLabelText("1 not pushed")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "main" }));
    await tick();
    expect(t.calls.filter((c) => c.op === "git.log").at(-1)!.params).toMatchObject({ all_branches: false });
    expect(within(list).getAllByRole("option")).toHaveLength(2);
  });

  it("pages through a long history with no repeats and no gaps, and ends cleanly", async () => {
    const t = new FakeTransport();
    const TOTAL = 450;
    const sha = (n: number) => n.toString(16).padStart(40, "0");
    // Newest first, in a straight line: commit n's parent is n + 1.
    const history = Array.from({ length: TOTAL }, (_, n) => ({
      hash: sha(n).slice(-7),
      full_hash: sha(n),
      author: "Ashish",
      date: "2026-09-24T00:00:00Z",
      message: `Commit ${n}`,
      files: [],
      pushed: true,
      parents: n + 1 < TOTAL ? [sha(n + 1)] : [],
      refs: [],
    }));
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = (p) => {
      const skip = p.skip ?? 0;
      return log(history.slice(skip, skip + (p.limit ?? 100)));
    };
    await mount(t, <GitPanel workspace={W1} />);
    const list = screen.getByRole("listbox", { name: "Commits" });
    const shown = () => within(list).queryAllByRole("option").map((r) => r.getAttribute("aria-label")!.split(",")[0]!);
    // Scroll on from where the list is to its end, a screenful at a time, noting rows as they come into view.
    const seen: string[] = [];
    const scrollToEnd = () => {
      for (let top = list.scrollTop; top <= TOTAL * 28; top += 28 * 20) {
        list.scrollTop = top;
        fireEvent.scroll(list);
        for (const label of shown()) if (!seen.includes(label)) seen.push(label);
      }
      // Rest at the bottom, the last row in view.
      list.scrollTop = (seen.length - 1) * 28;
      fireEvent.scroll(list);
    };
    // "Show older commits", pressed as a person does: focus lands in the list first.
    const showOlder = async () => {
      const more = screen.getByRole("button", { name: "Show older commits" });
      const at = list.scrollTop;
      more.focus();
      fireEvent.keyDown(more, { key: "Enter" });
      fireEvent.click(more);
      await tick();
      // The view stays where the person was, and no commit opened.
      expect(list.scrollTop).toBe(at);
      expect(screen.queryByRole("dialog")).toBeNull();
      // The next row down is the next older commit.
      expect(shown().at(-1)).not.toBe(seen.at(-1));
    };
    scrollToEnd();
    expect(seen).toEqual(history.slice(0, 200).map((c) => c.message));
    await showOlder();
    scrollToEnd();
    expect(seen).toEqual(history.slice(0, 400).map((c) => c.message));
    await showOlder();
    scrollToEnd();
    expect(seen).toEqual(history.map((c) => c.message));
    // Every commit is there: nothing more to ask for.
    expect(screen.queryByRole("button", { name: "Show older commits" })).toBeNull();
    expect(t.calls.filter((c) => c.op === "git.log").map((c) => c.params.limit)).toEqual([200, 400, 600]);
  });

  it("moves through the rows with the arrows and opens one with Enter", async () => {
    const t = new FakeTransport();
    t.handlers["git.status"] = () => [{ status: "M", file: "a.txt" }];
    t.handlers["git.log"] = () => log();
    await mount(t, <GitPanel workspace={W1} />);
    const list = screen.getByRole("listbox", { name: "Commits" });
    list.focus();
    fireEvent.keyDown(list, { key: "End" });
    const active = list.getAttribute("aria-activedescendant")!;
    expect(document.getElementById(active)!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(list, { key: "Home" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Commit changes" })).toBeTruthy();
  });

  it("opens a commit's details, its parent, and its files in the review", async () => {
    const t = new FakeTransport();
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = () =>
      log([
        { hash: "aaaaaaa", full_hash: a, author: "Claude", date: "2026-09-24T00:00:00Z", message: "Add audit line\n\nWhy it matters.", files: [], pushed: false, parents: [b], refs: [{ name: "main", kind: "head" }] },
        { hash: "bbbbbbb", full_hash: b, author: "Ashish", date: "2026-09-23T00:00:00Z", message: "Root", files: [], pushed: true, parents: [], refs: [] },
      ]);
    t.handlers["git.diff"] = (p) => ({
      base_commit: null,
      truncated: false,
      commit: { sha: p.commit, subject: "x" },
      files:
        p.commit === a
          ? [{ path: "src/README.md", change: "modified", additions: 2, deletions: 1, binary: false, too_large: false, untracked: false }]
          : [{ path: "root.txt", change: "added", additions: 1, deletions: 0, binary: false, too_large: false, untracked: false }],
    });
    const onOpenDiff = vi.fn();
    await mount(t, <GitPanel workspace={W1} onOpenDiff={onOpenDiff} />);
    const list = screen.getByRole("listbox", { name: "Commits" });
    list.focus();
    await tick();
    // Focus moves without scrolling: the panel's clipped box would stay shifted toward the sheet.
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.keyDown(list, { key: "Enter" });
    await tick();
    const sheet = screen.getByRole("dialog", { name: "Commit details" });
    expect(focus.mock.contexts.at(-1)).toBe(sheet);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(within(sheet).getByText("Add audit line")).toBeTruthy();
    expect(within(sheet).getByText("Why it matters.")).toBeTruthy();
    expect(within(sheet).getByText("not pushed")).toBeTruthy();
    expect(t.calls.find((c) => c.op === "git.diff")!.params).toEqual({ workspace_id: "w1", scope: "commit", commit: a, renames: true });
    expect(within(sheet).getByText("1 file changed")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: /README\.md/ }));
    expect(onOpenDiff).toHaveBeenCalledWith("src/README.md", a);

    fireEvent.click(within(sheet).getByRole("button", { name: "Show parent bbbbbbb" }));
    await tick();
    expect(within(sheet).getByText("Root")).toBeTruthy();
    expect(within(sheet).getByText("root.txt")).toBeTruthy();
    expect(document.getElementById(list.getAttribute("aria-activedescendant")!)!.getAttribute("aria-label")).toMatch(/^Root/);

    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(document.activeElement).toBe(list);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    focus.mockRestore();
  });

  it("lets a long branch name give way in the history switch, and shows it in full on hover", async () => {
    const t = new FakeTransport();
    const branch = "feature/a-very-long-branch-name-that-runs-past-the-panel";
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = () => log([]);
    await mount(t, <GitPanel workspace={{ ...W1, branch }} />);
    const scope = within(screen.getByRole("radiogroup", { name: "Which history" }));
    const current = scope.getByRole("radio", { name: branch });
    expect(current.title).toBe(branch);
    expect(current.className).toContain("min-w-0");
    expect(current.querySelector(".truncate")!.textContent).toBe(branch);
    const all = scope.getByRole("radio", { name: "All branches" });
    expect(all.className).toContain("shrink-0");
    expect(all.title).toBe("");
  });

  it("lists commits without lanes from a Host without the graph", async () => {
    const t = new FakeTransport();
    t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "git.log_graph") });
    t.handlers["git.status"] = () => [];
    t.handlers["git.log"] = () =>
      log([{ hash: "abc1234", full_hash: "abc".padEnd(40, "0"), author: "t", date: "2026-09-24T00:00:00Z", message: "init", files: [], pushed: false }]);
    await mount(t, <GitPanel workspace={W1} />);
    expect(t.calls.find((c) => c.op === "git.log")!.params).toEqual({ workspace_id: "w1", limit: 50 });
    expect(screen.getByText("init")).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Which history" })).toBeNull();
    expect(screen.getByRole("listbox").querySelector("svg")).toBeNull();
    // A commit row opens nothing there: an older Host can't show one commit.
    const onOpenDiff = vi.fn();
    cleanup();
    await mount(t, <GitPanel workspace={W1} onOpenDiff={onOpenDiff} />);
    fireEvent.click(screen.getByRole("option", { name: /^init/ }));
    await tick();
    expect(screen.queryByRole("dialog", { name: "Commit details" })).toBeNull();
    expect(t.calls.some((c) => c.op === "git.diff")).toBe(false);
  });
});

describe("the graph's lanes", () => {
  it("marks the cut edge when a row has more lanes than fit", () => {
    const band = (lane: number, width: number) =>
      render(<LaneBand row={{ lane, incoming: [], outgoing: [], through: [], cut: 0, width }} width={width} merge={false} wip={false} />)
        .container;
    expect(band(2, 3).querySelector("[data-more-lanes]")).toBeNull();
    const clipped = band(MAX_LANES + 2, MAX_LANES + 3).querySelector("[data-more-lanes]")!;
    expect(clipped.getAttribute("stroke")).toBe(laneColor(MAX_LANES + 2));
    expect(band(0, MAX_LANES + 1).querySelector("[data-more-lanes]")!.getAttribute("stroke")).toBe("var(--faint)");
  });
});

describe("a plain folder (not a Git repository)", () => {
  it("says so in the Git and Diff panels, without asking Git", async () => {
    const t = new FakeTransport();
    await mount(
      t,
      <>
        <GitPanel workspace={PLAIN} />
        <DiffPanel workspace={PLAIN} />
      </>,
    );
    const notes = screen.getAllByTestId("not-git-repository");
    expect(notes).toHaveLength(2);
    expect(notes[0]!.textContent).toContain("Not a Git repository");
    expect(notes[0]!.textContent).toContain("notes is a plain folder");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(t.calls.filter((c) => c.op.startsWith("git."))).toEqual([]);
  });
});

describe("diff line numbers", () => {
  it("numbers old and new lines from the hunk header", () => {
    const lines = numberPatch(
      ["--- a/x", "+++ b/x", "@@ -3,3 +3,4 @@", " keep", "-old", "+new", "+more", " tail", "\\ No newline at end of file"].join("\n"),
    );
    expect(lines.map((l) => [l.kind, l.old, l.new])).toEqual([
      ["meta", null, null],
      ["meta", null, null],
      ["hunk", null, null],
      ["context", 3, 3],
      ["del", 4, null],
      ["add", null, 4],
      ["add", null, 5],
      ["context", 5, 6],
      ["meta", null, null],
    ]);
  });
});

describe("files panel", () => {
  it("shows loading, line numbers and a file's error", async () => {
    const t = new FakeTransport();
    let release!: () => void;
    t.handlers["workspace.tree"] = () => [
      { name: "a.txt", path: "a.txt", kind: "file" },
      { name: "big.bin", path: "big.bin", kind: "file" },
    ];
    t.handlers["files.read"] = (p) => {
      if (p.path === "big.bin") throw new ZwiimClientError("invalid_input", "File is too large to open in editor", 400);
      return new Promise((resolve) => {
        release = () =>
          resolve({ path: "a.txt", content: "one\ntwo\n", etag: "e", mtime_ms: null, readonly: false, line_ending: "lf" });
      });
    };
    const onOpen = vi.fn();
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={onOpen} />);
    fireEvent.click(screen.getByText("a.txt"));
    expect(onOpen).toHaveBeenCalledWith("a.txt");
    cleanup();

    await mount(t, <FileView workspaceId="w1" path="a.txt" />);
    expect(screen.getByText("Opening…")).toBeTruthy();
    release();
    await tick();
    const rows = screen.getByTestId("file-content").querySelectorAll("[data-line]");
    expect([...rows].map((r) => r.textContent)).toEqual(["one", "two"]);
    cleanup();

    // Too large to open whole: its start, read only, from a range.
    t.handlers["files.download"] = (p) => ({ name: "big.bin", mime_type: "text/plain", size: 60 * 1024 * 1024, offset: p.offset, data: btoa("head\nmore\n") });
    await mount(t, <FileView workspaceId="w1" path="big.bin" />);
    expect(screen.getByTestId("file-banner").textContent).toContain("Large file, 60.0 MB. Showing the first 2 lines, read only.");
    expect(screen.queryByRole("button", { name: "Load all" })).toBeNull();
    expect([...screen.getByTestId("file-content").querySelectorAll("[data-line]")].map((r) => r.textContent)).toEqual(["head", "more"]);
    expect(screen.getByTestId("file-status").textContent).toContain("Read only");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    cleanup();

    t.handlers["files.read"] = () => {
      throw new ZwiimClientError("permission_denied", "Permission denied", 403);
    };
    await mount(t, <FileView workspaceId="w1" path="big.bin" />);
    expect(screen.getByTestId("file-error").textContent).toBe("Permission denied");
    expect(screen.queryByTestId("file-content")).toBeNull();
  });

  it("previews a markdown file", async () => {
    const t = new FakeTransport();
    t.handlers["files.read"] = () => ({
      path: "README.md",
      content: "# Title\n\nBody\n",
      etag: "e",
      mtime_ms: null,
      readonly: false,
      line_ending: "lf",
    });
    await mount(t, <FileView workspaceId="w1" path="README.md" />);
    await tick();
    // Markdown opens as its page.
    expect(screen.getByTestId("file-markdown").querySelector("h1")?.textContent).toBe("Title");
    expect(screen.queryByTestId("file-content")).toBeNull();
    expect(screen.getByTestId("file-status").textContent).toContain("2 words");
    fireEvent.click(screen.getByRole("radio", { name: "Source" }));
    expect(screen.getByTestId("file-content")).toBeTruthy();
    expect(screen.queryByTestId("file-markdown")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Split" }));
    expect(screen.getByTestId("file-content")).toBeTruthy();
    expect(screen.getByTestId("file-markdown")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Preview" }));
    expect(screen.queryByTestId("file-content")).toBeNull();
  });

  it("shows an empty workspace and a folder that failed to list", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.tree"] = (p) => {
      if (!p.path) return [{ name: "src", path: "src", kind: "dir" }];
      throw new ZwiimClientError("permission_denied", "Permission denied", 403);
    };
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    fireEvent.click(screen.getByText("src"));
    await tick();
    expect(screen.getByRole("alert").textContent).toBe("Permission denied");
  });

  it("explains a workspace whose folder is gone instead of showing the host's error", async () => {
    const t = new FakeTransport();
    t.handlers["workspace.tree"] = () => {
      throw new ZwiimClientError("not_found", "Directory not found", 404);
    };
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain("This folder is no longer on the host");
    expect(screen.queryByText("Directory not found")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("re-lists the tree and rereads the open file when the workspace's files change", async () => {
    const t = new FakeTransport();
    let files = [{ name: "a.txt", path: "a.txt", kind: "file" }];
    let content = "one\n";
    t.handlers["workspace.tree"] = () => files;
    t.handlers["files.read"] = () => ({
      path: "a.txt",
      content,
      etag: "e",
      mtime_ms: null,
      readonly: false,
      line_ending: "lf",
    });
    await mount(
      t,
      <>
        <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />
        <FileView workspaceId="w1" path="a.txt" />
      </>,
    );
    expect(screen.queryByText("b.txt")).toBeNull();
    files = [...files, { name: "b.txt", path: "b.txt", kind: "file" }];
    content = "one\ntwo\n";
    await t.feedEvent("workspace.diff_changed", { workspace_id: "w1" });
    await tick();
    expect(screen.getByText("b.txt")).toBeTruthy();
    const rows = screen.getByTestId("file-content").querySelectorAll("[data-line]");
    expect([...rows].map((r) => r.textContent)).toEqual(["one", "two"]);
  });

  it("opens a folder holding only a folder straight through, on one row", async () => {
    const t = new FakeTransport();
    const dirs: Record<string, object[]> = {
      "": [{ name: "dist", path: "dist", kind: "dir" }],
      dist: [{ name: "0.1.0-rc.3", path: "dist/0.1.0-rc.3", kind: "dir" }],
      "dist/0.1.0-rc.3": [{ name: "app.dmg", path: "dist/0.1.0-rc.3/app.dmg", kind: "file" }],
    };
    t.handlers["workspace.tree"] = (p) => dirs[p.path ?? ""];
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    fireEvent.click(screen.getByText("dist"));
    await tick();
    await tick();
    expect(screen.getByText("dist / 0.1.0-rc.3")).toBeTruthy();
    expect(screen.getByText("app.dmg")).toBeTruthy();
    fireEvent.click(screen.getByText("dist / 0.1.0-rc.3"));
    expect(screen.queryByText("app.dmg")).toBeNull();
    expect(screen.getByText("dist")).toBeTruthy();
  });

  it("does not open through a linked folder", async () => {
    const t = new FakeTransport();
    // `a/up` links back to `a`: opening through it would never end.
    t.handlers["workspace.tree"] = (p) =>
      p.path ? [{ name: "up", path: `${p.path}/up`, kind: "dir", symlink: true }] : [{ name: "a", path: "a", kind: "dir" }];
    await mount(t, <FilesPanel workspaceId="w1" selected={null} onOpen={() => {}} />);
    fireEvent.click(screen.getByText("a"));
    await tick();
    await tick();
    expect(screen.getByText("up")).toBeTruthy();
    expect(t.calls.filter((c) => c.op === "workspace.tree").map((c) => c.params.path ?? "")).toEqual(["", "a"]);
  });

  it("marks files by type", () => {
    // Material Icon Theme's own tables: exact names, then the longest known extension.
    expect(fileIconId("main.tsx", false)).toBe("react_ts");
    expect(fileIconId("lib.RS", false)).toBe("rust");
    expect(fileIconId("index.html", false)).toBe("html");
    expect(fileIconId("src/Button.test.tsx", false)).toBe("test-jsx");
    expect(fileIconId("package.json", false)).toBe("nodejs");
    expect(fileIconId(".gitignore", false)).toBe("git");
    expect(fileIconId("Cargo.lock", false)).toBe("lock");
    expect(fileIconId("notes.zzzq", false)).toBe("file");
    expect(folderIconId("src", false, false)).toBe("folder-src");
    expect(folderIconId("src", true, false)).toBe("folder-src-open");
    expect(folderIconId("misc-stuff", false, false)).toBe("folder");
    // The icon is the pack's image, the same element for the same type.
    expect(fileIcon("a.rs").icon).toBe(fileIcon("b.rs").icon);
    expect(fileIcon("a.rs").icon).not.toBe(fileIcon("a.ts").icon);
  });
});
