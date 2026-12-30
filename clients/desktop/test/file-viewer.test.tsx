import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient, HostController, ZwiimClientError, type WorkspaceInfo } from "@zwiim/sdk";
import { HostProvider } from "@/lib/host-context";
import { FileView } from "@/panels/FilesPanel";
import { LARGE_TEXT_CHARS, LARGE_TEXT_LINES, LOAD_ALL_LINES } from "@/panels/files/FileViewer";
import { countLines, head } from "@/panels/files/use-file-load";
import { changedLines, lineDiff } from "@/panels/files/line-diff";
import { FakeTransport, tick } from "./fakes";

afterEach(cleanup);

const W: WorkspaceInfo = {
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

async function mount(t: FakeTransport, ui: React.ReactNode) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(<HostProvider value={controller}>{ui}</HostProvider>);
  await tick();
  await tick();
  return controller;
}

/** A Host holding one text file whose content and etag the test moves. */
function textHost(path: string, initial: string, opts: { git?: boolean } = {}) {
  const t = new FakeTransport();
  const file = { content: initial, etag: 1 };
  t.handlers["workspace.list"] = () => [{ ...W, is_git_repo: !!opts.git }];
  t.handlers["files.read"] = () => ({ path, content: file.content, etag: `e${file.etag}`, mtime_ms: null, readonly: false, line_ending: "lf" });
  t.handlers["files.write"] = (p) => {
    if (p.etag !== `e${file.etag}`) {
      throw new ZwiimClientError("file_changed", "File has changed on disk.", 409);
    }
    file.content = p.content;
    file.etag++;
    return { path, etag: `e${file.etag}`, mtime_ms: null, readonly: false, line_ending: "lf" };
  };
  /** What the agent writes. */
  const agent = async (content: string) => {
    file.content = content;
    file.etag++;
    await t.feedEvent("workspace.diff_changed", { workspace_id: "w1" });
    await tick();
    await tick();
  };
  return { t, file, agent };
}

const lines = () => [...screen.getByTestId("file-content").querySelectorAll("[data-line]")];
/** How many lines the text has, those away from the screen included: they are one text, not a row each. */
const lineCount = () => screen.getByTestId("file-content").querySelector("[aria-hidden]")!.lastChild!.textContent!.split("\n").at(-1);
const box = () => screen.getByRole("textbox", { name: "File text" }) as HTMLTextAreaElement;

describe("line diff", () => {
  it("keeps the longest run of shared lines and marks the rest", () => {
    const d = lineDiff("a\nb\nc\nd\n", "a\nx\nc\nd\ny\n");
    expect(d.map((l) => `${l.kind}:${l.text}`)).toEqual(["ctx:a", "del:b", "add:x", "ctx:c", "ctx:d", "add:y"]);
    expect([...changedLines("a\nb\nc\n", "a\nB\nc\nnew\n")]).toEqual([1, 3]);
    expect(lineDiff("", "a\n").map((l) => l.kind)).toEqual(["add"]);
  });
});

describe("file viewer", () => {
  it("reads until Edit, says it is editing, and goes back with Done", async () => {
    const { t } = textHost("src/a.ts", "one\ntwo\n");
    await mount(t, <FileView workspaceId="w1" path="src/a.ts" />);
    expect(screen.queryByRole("textbox", { name: "File text" })).toBeNull();
    expect(screen.getByTestId("file-status").textContent).toContain("2 lines");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByTestId("editing-pill").textContent).toBe("Editing");
    fireEvent.change(box(), { target: { value: "one\ntwo!\n" } });
    expect(screen.getByRole("button", { name: "Revert" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revert" }));
    expect(screen.queryByTestId("editing-pill")).toBeNull();
    expect(lines().map((l) => l.textContent)).toEqual(["one", "two"]);
    expect(t.calls.some((c) => c.op === "files.write")).toBe(false);
  });

  it("shows each folder of the path, which reveals it in Files", async () => {
    const { t } = textHost("src/lib/a.ts", "x\n");
    const onReveal = vi.fn();
    await mount(t, <FileView workspaceId="w1" path="src/lib/a.ts" onReveal={onReveal} />);
    const crumbs = within(screen.getByRole("navigation", { name: "Path" })).getAllByRole("button");
    expect(crumbs.map((c) => c.textContent)).toEqual(["src", "lib", "a.ts"]);
    expect(crumbs[2]!.getAttribute("aria-current")).toBe("page");
    fireEvent.click(crumbs[1]!);
    expect(onReveal).toHaveBeenCalledWith("src/lib");
  });

  it("lights up the lines an update changed while you read", async () => {
    const { t, agent } = textHost("a.txt", "one\ntwo\nthree\n");
    await mount(t, <FileView workspaceId="w1" path="a.txt" />);
    await agent("one\nTWO\nthree\nfour\n");
    expect(lines().map((l) => l.textContent)).toEqual(["one", "TWO", "three", "four"]);
    const lit = lines().filter((l) => l.className.includes("animate-line-flash")).map((l) => l.textContent);
    expect(lit).toEqual(["TWO", "four"]);
    // Only where motion is welcome.
    expect(lines()[1]!.className).toContain("motion-safe:animate-line-flash");
    expect(screen.getByTestId("file-saved").textContent).toBe("Updated · lines 2–4");
  });

  it("asks what to keep when the agent changes a file with unsaved edits", async () => {
    const { t, agent, file } = textHost("a.txt", "one\ntwo\n");
    await mount(t, <FileView workspaceId="w1" path="a.txt" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(box(), { target: { value: "one\nmine\n" } });
    await agent("one\ntwo\nagent\n");
    const banner = screen.getByTestId("agent-edit-banner");
    expect(banner.textContent).toContain("The agent changed this file while you were editing.");
    // Nothing was replaced under the typing.
    expect(box().value).toBe("one\nmine\n");

    fireEvent.click(within(banner).getByRole("button", { name: "Compare" }));
    const compare = screen.getByTestId("file-compare");
    expect(compare.textContent).toContain("mine");
    expect(compare.textContent).toContain("agent");
    fireEvent.click(within(banner).getByRole("button", { name: "Compare" }));
    expect(screen.queryByTestId("file-compare")).toBeNull();

    // Keep mine: Save writes it over the agent's, on purpose.
    fireEvent.click(within(banner).getByRole("button", { name: "Keep mine" }));
    expect(screen.queryByTestId("agent-edit-banner")).toBeNull();
    expect(box().value).toBe("one\nmine\n");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await tick();
    expect(file.content).toBe("one\nmine\n");
  });

  it("takes the agent's version when asked", async () => {
    const { t, agent } = textHost("a.txt", "one\n");
    await mount(t, <FileView workspaceId="w1" path="a.txt" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(box(), { target: { value: "mine\n" } });
    await agent("agent\n");
    fireEvent.click(screen.getByRole("button", { name: "Use agent's version" }));
    expect(screen.queryByTestId("agent-edit-banner")).toBeNull();
    expect(box().value).toBe("agent\n");
    expect(screen.getByTestId("file-saved").textContent).toBe("Editing · no changes yet");
  });

  it("asks too when a save finds the file changed", async () => {
    const { t, file } = textHost("a.txt", "one\n");
    await mount(t, <FileView workspaceId="w1" path="a.txt" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(box(), { target: { value: "mine\n" } });
    // Written behind the viewer's back, with no word from the Host yet.
    file.content = "agent\n";
    file.etag++;
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await tick();
    expect(screen.getByTestId("agent-edit-banner")).toBeTruthy();
    expect(file.content).toBe("agent\n");
    expect(box().value).toBe("mine\n");
  });

  it("marks this branch's changes beside the lines, and shows them as Changes", async () => {
    const { t } = textHost("a.txt", "a\nB\nc\n", { git: true });
    t.handlers["git.diff"] = () => ({
      base_commit: "abc",
      truncated: false,
      files: [{ path: "a.txt", change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false }],
      patch: "@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n",
    });
    await mount(t, <FileView workspaceId="w1" path="a.txt" />);
    expect(screen.getByTestId("change-chip").textContent).toBe("M+1−1");
    const bars = [...screen.getByTestId("file-content").querySelectorAll("[data-changed]")].map((n) => n.textContent);
    expect(bars).toEqual(["2"]);
    fireEvent.click(screen.getByRole("radio", { name: "Changes" }));
    expect(screen.getByTestId("file-changes-view")).toBeTruthy();
    expect(screen.queryByTestId("file-content")).toBeNull();
    // Editing goes back to the file.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByTestId("file-content")).toBeTruthy();
  });

  it("loads its Changes as the Diff list compared them, and shows a commit's change as its hunks alone", async () => {
    const { t } = textHost("a.txt", "a\nB\nc\nd\n", { git: true });
    // On the branch the file has no change; in the commit it does.
    t.handlers["git.diff"] = (p) =>
      p.scope === "commit"
        ? {
            base_commit: "abc",
            truncated: false,
            files: [{ path: "a.txt", change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false }],
            patch: "@@ -2 +2 @@\n-b\n+B\n",
          }
        : { base_commit: "abc", truncated: false, files: [], patch: null };
    const sha = "9".repeat(40);
    await mount(t, <FileView workspaceId="w1" path="a.txt" changesFrom={{ scope: "commit", commit: sha, renames: true }} />);
    await tick();
    fireEvent.click(screen.getByRole("radio", { name: "Changes" }));
    const asked = t.calls.filter((c) => c.op === "git.diff").map((c) => c.params);
    expect(asked).toContainEqual(expect.objectContaining({ workspace_id: "w1", file: "a.txt", scope: "commit", commit: sha }));
    expect(screen.getByTestId("change-chip").textContent).toBe("M+1−1");
    const changes = screen.getByTestId("file-changes-view");
    // Only the commit's hunk, not the working copy around it.
    expect(changes.textContent).toContain("B");
    expect(changes.textContent).not.toContain("d");
  });

  it("asks for uncommitted changes with whitespace hidden when the Diff list did", async () => {
    const { t } = textHost("a.txt", "a\n", { git: true });
    t.handlers["git.diff"] = () => ({ base_commit: "abc", truncated: false, files: [], patch: null });
    await mount(t, <FileView workspaceId="w1" path="a.txt" changesFrom={{ scope: "uncommitted", renames: true, ignore_whitespace: true }} />);
    await tick();
    expect(t.calls.filter((c) => c.op === "git.diff").map((c) => c.params)).toContainEqual(
      expect.objectContaining({ file: "a.txt", scope: "uncommitted", ignore_whitespace: true }),
    );
  });

  it("opens Markdown's Split to edit, the page following the typing", async () => {
    const { t } = textHost("README.md", "# Hi\n");
    await mount(t, <FileView workspaceId="w1" path="README.md" />);
    fireEvent.doubleClick(screen.getByTestId("file-markdown"));
    expect((screen.getByRole("radio", { name: "Split" }) as HTMLElement).getAttribute("aria-checked")).toBe("true");
    fireEvent.change(box(), { target: { value: "# Hello\n" } });
    expect(screen.getByTestId("file-markdown").querySelector("h1")?.textContent).toBe("Hello");
  });

  it("shows only the start of a large file, read only, until Load all", async () => {
    // Long lines keep the page small enough to draw here.
    const line = "x".repeat(16 * 1024 - 1) + "\n";
    const big = line.repeat(LARGE_TEXT_CHARS / line.length + 10);
    const { t } = textHost("big.log", big);
    await mount(t, <FileView workspaceId="w1" path="big.log" />);
    expect(screen.getByTestId("file-banner").textContent).toContain(
      `Showing the first ${(LARGE_TEXT_CHARS / line.length).toLocaleString("en-US")} lines, read only.`,
    );
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(lines().length).toBe(LARGE_TEXT_CHARS / line.length);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Load all" })));
    expect(screen.queryByTestId("file-banner")).toBeNull();
    expect(lines().length).toBe(LARGE_TEXT_CHARS / line.length + 10);
  });

  it("draws at most 10,000 lines of a long file, and offers Load all only while it stays drawable", async () => {
    const { t } = textHost("long.log", "x\n".repeat(LARGE_TEXT_LINES + 5));
    await mount(t, <FileView workspaceId="w1" path="long.log" />);
    expect(lineCount()).toBe(String(LARGE_TEXT_LINES));
    expect(screen.getByTestId("file-banner").textContent).toContain("10,005 lines. Showing the first 10,000 lines, read only.");
    expect(screen.getByRole("button", { name: "Load all" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    cleanup();

    const huge = textHost("huge.log", "x\n".repeat(LOAD_ALL_LINES + 1));
    await mount(huge.t, <FileView workspaceId="w1" path="huge.log" />);
    expect(lineCount()).toBe(String(LARGE_TEXT_LINES));
    expect(screen.queryByRole("button", { name: "Load all" })).toBeNull();
    const banner = screen.getByTestId("file-banner");
    expect(banner.textContent).toContain("open it in its own app");
    expect(within(banner).getByRole("button", { name: "Open in default app" })).toBeTruthy();
  });

  it("cuts a file at whole lines, by characters or by lines", () => {
    expect(head("ab\ncd\nef", 5, 10)).toBe("ab\n");
    expect(head("a\nb\nc\n", 100, 2)).toBe("a\nb\n");
    expect(head("a\nb", 100, 10)).toBe("a\nb");
    expect(head("abcdef", 3, 10)).toBe("abc");
    expect([countLines(""), countLines("a"), countLines("a\n"), countLines("a\nb")]).toEqual([0, 1, 1, 2]);
  });

  it("shows the file as the agent left it when editing stops during a conflict", async () => {
    const { t, agent } = textHost("a.txt", "one\n");
    await mount(t, <FileView workspaceId="w1" path="a.txt" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(box(), { target: { value: "mine\n" } });
    await agent("agent\n");
    fireEvent.click(screen.getByRole("button", { name: "Revert" }));
    expect(screen.queryByTestId("agent-edit-banner")).toBeNull();
    expect(lines().map((l) => l.textContent)).toEqual(["agent"]);
  });

  it("shows an image to fit or at its size, with what it is", async () => {
    const t = new FakeTransport();
    t.handlers["files.download"] = () => ({ name: "pic.png", mime_type: "image/png", size: 3, offset: 0, data: btoa("abc") });
    await mount(t, <FileView workspaceId="w1" path="docs/pic.png" />);
    expect(screen.getByTestId("file-image")).toBeTruthy();
    expect(screen.getByTestId("file-status").textContent).toContain("3 bytes");
    expect(screen.getByTestId("file-status").textContent).toContain("PNG");
    expect(screen.getByTestId("file-image-box").className).toContain("place-items-center");
    fireEvent.click(screen.getByRole("radio", { name: "100%" }));
    expect(screen.getByTestId("file-image-box").className).not.toContain("place-items-center");
  });

  it("adds the file to the chat from ⋯", async () => {
    const { t } = textHost("a.txt", "x\n");
    const onAddToChat = vi.fn();
    await mount(t, <FileView workspaceId="w1" path="a.txt" onAddToChat={onAddToChat} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to chat" }));
    expect(onAddToChat).toHaveBeenCalledWith("a.txt");
  });
});

describe("a file opened somewhere in particular", () => {
  const diffOf = (t: FakeTransport, change: string, patch: string | null) => {
    t.handlers["git.diff"] = () => ({
      base_commit: null,
      truncated: false,
      files: [{ path: "a.txt", change, additions: 1, deletions: 1, binary: false, too_large: false, untracked: false }],
      patch,
      whole_file: true,
    });
  };

  it("opens in its changes, with File one press away", async () => {
    const { t } = textHost("a.txt", "new\n", { git: true });
    diffOf(t, "modified", "@@ -1 +1 @@\n-old\n+new\n");
    const c = await mount(t, <FileView workspaceId="w1" path="a.txt" at={{ view: "changes", n: 1 }} />);
    expect(screen.getByTestId("file-changes-view").textContent).toContain("old");
    fireEvent.click(screen.getByRole("radio", { name: "File" }));
    expect(screen.queryByTestId("file-changes-view")).toBeNull();
    c.dispose();
  });

  it("opens at a line: marked, and scrolled to", async () => {
    const scrolled: (string | null)[] = [];
    const had = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () {
      scrolled.push(this.textContent);
    };
    try {
      const { t } = textHost("a.txt", "one\ntwo\nthree\n");
      const c = await mount(t, <FileView workspaceId="w1" path="a.txt" at={{ line: 2, n: 1 }} />);
      expect(lines()[1]!.getAttribute("aria-current")).toBe("true");
      expect(lines().filter((l) => l.hasAttribute("aria-current"))).toHaveLength(1);
      expect(scrolled).toEqual(["two"]);
      c.dispose();
    } finally {
      HTMLElement.prototype.scrollIntoView = had;
    }
  });

  it("lets the keyboard reach the text it shows, page or lines", async () => {
    const { t } = textHost("a.md", "# One\n");
    const c = await mount(t, <FileView workspaceId="w1" path="a.md" />);
    expect(screen.getByRole("group", { name: "Page of a.md" }).tabIndex).toBe(0);
    fireEvent.click(screen.getByRole("radio", { name: "Source" }));
    expect(screen.getByRole("group", { name: "Lines of a.md" }).tabIndex).toBe(0);
    c.dispose();
  });

  it("opens a Markdown file at a line in its source", async () => {
    const { t } = textHost("a.md", "# One\n\ntwo\n");
    const c = await mount(t, <FileView workspaceId="w1" path="a.md" at={{ line: 3, n: 1 }} />);
    expect(lines()[2]!.getAttribute("aria-current")).toBe("true");
    c.dispose();
  });

  it("loads a long file whole when the line asked for is past its start", async () => {
    const { t } = textHost("a.txt", Array.from({ length: LARGE_TEXT_LINES + 50 }, (_, i) => `l${i + 1}`).join("\n"));
    const line = LARGE_TEXT_LINES + 20;
    const c = await mount(t, <FileView workspaceId="w1" path="a.txt" at={{ line, n: 1 }} />);
    expect(lines().find((l) => l.getAttribute("aria-current") === "true")?.textContent).toBe(`l${line}`);
    c.dispose();
  });

  it("shows a deleted file's removed lines, and no error", async () => {
    const { t } = textHost("a.txt", "");
    const gone = () => {
      throw new ZwiimClientError("not_found", "No such file.", 404);
    };
    t.handlers["workspace.list"] = () => [W];
    t.handlers["files.read"] = gone;
    diffOf(t, "deleted", "@@ -1 +0,0 @@\n-old a.txt\n");
    const c = await mount(t, <FileView workspaceId="w1" path="a.txt" at={{ view: "changes", n: 1 }} />);
    expect(screen.getByTestId("file-changes-view").textContent).toContain("old a.txt");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/No such file/)).toBeNull();
    c.dispose();
  });

  it("says so when a deleted file's lines cannot be listed", async () => {
    const { t } = textHost("a.txt", "");
    t.handlers["workspace.list"] = () => [W];
    t.handlers["files.read"] = () => {
      throw new ZwiimClientError("not_found", "No such file.", 404);
    };
    diffOf(t, "deleted", null);
    const c = await mount(t, <FileView workspaceId="w1" path="a.txt" at={{ view: "changes", n: 1 }} />);
    expect(screen.getByText("This file was deleted. Its lines can't be shown here.")).toBeTruthy();
    c.dispose();
  });
});
