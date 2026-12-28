// The Editor: a worktree's other view (DESIGN.md "Editor"). The chat and the open files are the same mounted elements in
// both views; these tests hold on to the nodes to prove it.
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { ZwiimClientError, type AgentRequest, type SessionSnapshot } from "@zwiim/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workbench } from "@/App";
import { platform } from "@/lib/platform";
import { DockLead } from "@/panels/editor/DockStrip";
import { diffLayout, rememberPanel, rememberWelcomed } from "@/lib/prefs";
import { undo } from "@codemirror/commands";
import { caretOf, caretTo, codeText, codeView, typeCode } from "./code";
import { type FakeTransport, tick } from "./fakes";
import { bridge, mount, workbenchHost, ws } from "./workbench";

// jsdom cannot render xterm; only the terminal list matters here.
vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => rememberWelcomed());

const MOD = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
const composer = () => within(screen.getByTestId("composer")).getByRole("textbox", { hidden: true }) as HTMLTextAreaElement;
/** Press a key where focus is, as the shell hears it. */
async function press(init: KeyboardEventInit) {
  fireEvent.keyDown(document.activeElement ?? window, init);
  await tick();
}
const toggleEditor = () => press({ key: "´", code: "KeyE", altKey: true, ...MOD });
async function click(el: Element) {
  fireEvent.click(el);
  await tick();
}
const openEditor = () => click(button("Editor"));
/** The title row's switch while the Editor shows; null in the Chat view. */
const chatChoice = () => screen.queryByRole("radio", { name: "Chat" });
const backToChat = () => click(chatChoice()!);
const title = () => within(screen.getByRole("banner"));
/** The title row's button for one of the Editor's parts, which says whether it shows. */
const panel = (name: string) => title().getByRole("button", { name });
const OUT_OF_VIEW = '[aria-hidden="true"], [inert], .invisible';
const inView = (el: Element) => el.closest(OUT_OF_VIEW) === null;
/** Open a file from the list on screen: the panel's, or the Explorer's (the panel stays mounted behind the Editor). */
const openFile = (name: string) => click(within(screen.getAllByTestId("file-tree").find(inView)!).getByText(name));

/** The window at `width`, before mounting or after (a resize). */
async function resize(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
    await new Promise((done) => requestAnimationFrame(done));
  });
  await tick();
}

/** Show w2, whose session s9 is live with `patch` over an idle snapshot. */
async function openSession(t: FakeTransport, patch: Partial<SessionSnapshot> = {}) {
  await click(screen.getByText("repo-w2"));
  const sub = t.sent.find((m) => m.op === "session.subscribe" && m.session_id === "s9") as { subscription_id: string };
  const snapshot = {
    status: "connected",
    live_message: null,
    tool_calls: [],
    pending_request: null,
    pending_user_message: null,
    last_error: null,
    usage: null,
    options: null,
    commands: [],
    ...patch,
  };
  await act(async () =>
    t.frame({ type: "snapshot", subscription_id: sub.subscription_id, session_id: "s9", epoch: "e", event_seq: 1, snapshot } as never),
  );
}
const permission: AgentRequest = {
  kind: "permission",
  request_id: "r1",
  title: "Run cargo test",
  tool: { tool_call_id: null, kind: "execute", text: null, diffs: [], command: "cargo test" },
  plan_markdown: null,
  options: [
    { option_id: "once", name: "Allow", kind: "allow_once" },
    { option_id: "no", name: "Reject", kind: "reject_once" },
  ],
};

/** Something in the conversation that takes focus. */
const inConversation = () => {
  const at = screen.getByTestId("transcript");
  at.tabIndex = -1;
  return at;
};

/** The button on the docked composer's row that opens the conversation, named with how it stands. */
const strip = () => within(screen.getByTestId("dock-strip")).getByRole("button", { name: /^(Show|Hide) conversation/ });
const stands = () => strip().getAttribute("aria-label");

describe("switching a worktree between Chat and Editor", () => {
  it("opens from the panel's tab row and comes back from the title row", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    expect(within(screen.getByRole("navigation", { name: "Views" })).getByRole("button", { name: "Editor" })).toBeTruthy();
    await openEditor();
    expect(screen.getByRole("radio", { name: "Editor" })).toBe(document.activeElement);
    expect(noButton("Editor")).toBeNull();
    await backToChat();
    expect(button("Editor")).toBe(document.activeElement);
    expect(chatChoice()).toBeNull();
    c.dispose();
  });

  it("keeps the button when the panel is closed, and works with ⌥⌘E", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await press({ key: "∫", code: "KeyB", altKey: true, ...MOD });
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: "Editor" })).toBeTruthy();
    await toggleEditor();
    expect(chatChoice()).toBeTruthy();
    await toggleEditor();
    expect(button("Editor")).toBeTruthy();
    c.dispose();
  });

  it("is remembered per worktree", async () => {
    let c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    await click(screen.getByTestId("workspace-w2").querySelector("button")!);
    expect(button("Editor")).toBeTruthy();
    await click(screen.getByTestId("workspace-w1").querySelector("button")!);
    expect(chatChoice()).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("zwiim.desktop.in-editor.h1")!)).toEqual(["w1"]);
    c.dispose();
    cleanup();
    c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    expect(chatChoice()).toBeTruthy();
    c.dispose();
  });

  it("never remounts the chat or a file", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openFile("a.txt");
    const box = composer();
    const pane = screen.getByTestId("file-view");
    await openEditor();
    expect(composer()).toBe(box);
    expect(screen.getByTestId("file-view")).toBe(pane);
    await backToChat();
    expect(composer()).toBe(box);
    expect(screen.getByTestId("file-view")).toBe(pane);
    c.dispose();
  });

  it("keeps a file's unsaved typing across the switch, and still asks before closing it", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openFile("a.txt");
    await click(button("Edit"));
    const text = () => screen.getByLabelText("File text") as HTMLTextAreaElement;
    fireEvent.change(text(), { target: { value: "hello from me" } });
    await openEditor();
    expect(codeText("Code of a.txt")).toBe("hello from me");
    typeCode("Code of a.txt", "!", 13);
    await backToChat();
    expect(text().value).toBe("hello from me!");
    // The caret came along, and so does undo on the way back.
    expect(text().selectionStart).toBe(14);
    await openEditor();
    act(() => void undo(codeView("Code of a.txt")));
    expect(codeText("Code of a.txt")).toBe("hello from me");
    await click(button("Close a.txt"));
    expect(screen.getByRole("dialog", { name: "Discard unsaved edits?" })).toBeTruthy();
    c.dispose();
  });

  it("shows the chat again on Chat, and the same file on the way in", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    expect(screen.getByText("No file open")).toBeTruthy();
    await backToChat();
    await openFile("a.txt");
    await openEditor();
    const files = () => screen.getByRole("navigation", { name: "Open files" });
    expect(within(files()).getByRole("button", { name: "a.txt" }).getAttribute("aria-current")).toBe("page");
    await backToChat();
    expect(composer().closest('[aria-hidden="true"]')).toBeNull();
    await openEditor();
    expect(within(files()).getByRole("button", { name: "a.txt" }).getAttribute("aria-current")).toBe("page");
    c.dispose();
  });

  it("goes back to Chat when the worktree is archived, with no Editor button", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await click(screen.getByTestId("workspace-w2").querySelector("button")!);
    await openEditor();
    await t.feedEvent("workspace.changed", { workspace: { ...ws("w2"), removed: true } });
    await tick();
    expect(chatChoice()).toBeNull();
    expect(noButton("Editor")).toBeNull();
    expect(composer().disabled).toBe(true);
    c.dispose();
  });
});

describe("the Editor's title row", () => {
  it("shows and hides each part, and says which show", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    const explorer = () => screen.queryByRole("complementary", { name: "Explorer" });
    expect(explorer()).toBeTruthy();
    await click(panel("Explorer"));
    expect(explorer()).toBeNull();
    expect(panel("Explorer").getAttribute("aria-pressed")).toBe("false");
    await click(panel("Explorer"));
    expect(explorer()).toBeTruthy();
    // Too narrow for a column of its own, the conversation is not offered one.
    await resize(850);
    expect(title().queryByRole("button", { name: "Conversation" })).toBeNull();
    expect(title().getByRole("radio", { name: "Chat" })).toBeTruthy();
    c.dispose();
  });

  it("goes to a file", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    await click(title().getByRole("button", { name: "Go to file" }));
    expect(screen.getByRole("combobox")).toBe(document.activeElement);
    c.dispose();
  });
});

describe("the composer in the Editor", () => {
  it.each([720, 859, 860, 1199, 1200, 1440])("shows at %ipx", async (width) => {
    await resize(width);
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await toggleEditor();
    expect(chatChoice()).toBeTruthy();
    expect(inView(composer())).toBe(true);
    c.dispose();
  });

  it("keeps a half-typed message, its files and focus from Chat to Editor and across 860px", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    const box = composer();
    fireEvent.change(box, { target: { value: "half" } });
    fireEvent.change(screen.getByTestId("attachment-input"), { target: { files: [new File(["x"], "notes.txt")] } });
    await tick();
    box.focus();
    const same = () => {
      expect(composer()).toBe(box);
      expect(box.value).toBe("half");
      expect(screen.getAllByText("notes.txt")).toHaveLength(1);
      expect(document.activeElement).toBe(box);
    };
    await toggleEditor();
    same();
    for (const width of [1100, 1440, 850, 720]) {
      await resize(width);
      same();
    }
    await toggleEditor();
    same();
    c.dispose();
  });

  it("opens the conversation over the code and closes it with Esc, the composer staying put", async () => {
    await resize(850);
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    const box = composer();
    const transcript = screen.getByTestId("transcript");
    expect(inView(transcript)).toBe(false);
    await click(strip());
    expect(inView(transcript)).toBe(true);
    expect(composer()).toBe(box);
    expect(screen.getByTestId("transcript")).toBe(transcript);
    act(() => inConversation().focus());
    await press({ key: "Escape" });
    expect(inView(transcript)).toBe(false);
    expect(document.activeElement).toBe(strip());
    // Its own Hide does the same.
    await click(strip());
    await click(strip());
    expect(inView(transcript)).toBe(false);
    c.dispose();
  });

  it("hides an opened conversation with its button, room for a column or not", async () => {
    const onOpen = vi.fn();
    const onShowBeside = vi.fn();
    const dock = { onOpen, onShowBeside, sessions: null };
    const c = await mount(workbenchHost(), <DockLead workspaceId="w1" sessionId={null} dock={{ ...dock, open: true }} />);
    await click(button("Hide conversation"));
    expect(onOpen).toHaveBeenCalledWith(false);
    expect(onShowBeside).not.toHaveBeenCalled();
    c.dispose();
  });

  it("has the session, the conversation's button and the message on one row", async () => {
    await resize(720);
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    const row = screen.getByTestId("dock-strip").parentElement!;
    expect(row.contains(button("Session: old task"))).toBe(true);
    expect(row.contains(composer())).toBe(true);
    expect(strip().compareDocumentPosition(composer()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    c.dispose();
  });

  it("closes the conversation when the code is pressed", async () => {
    await resize(850);
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    await press({ key: "E", code: "KeyE", shiftKey: true, ...MOD });
    await openFile("a.txt");
    await click(strip());
    fireEvent.pointerDown(screen.getByTestId("file-view"));
    await tick();
    expect(inView(screen.getByTestId("transcript"))).toBe(false);
    c.dispose();
  });

  it("shows a permission card over the docked composer with the conversation closed", async () => {
    await resize(850);
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t, { status: "prompting", pending_request: permission });
    await openEditor();
    expect(inView(button(/^Allow/))).toBe(true);
    expect(stands()).toBe("Show conversation. Needs you: Run cargo test");
    expect(inView(screen.getByTestId("transcript"))).toBe(false);
    c.dispose();
  });

  it("closes an open conversation with Esc before the card under it is denied", async () => {
    await resize(850);
    const t = workbenchHost();
    t.handlers["session.respond"] = () => ({});
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t, { status: "prompting", pending_request: permission });
    await openEditor();
    await click(strip());
    act(() => inConversation().focus());
    await press({ key: "Escape" });
    expect(inView(screen.getByTestId("transcript"))).toBe(false);
    expect(t.calls.some((x) => x.op === "session.respond")).toBe(false);
    c.dispose();
  });

  it("says on its button what the agent is doing, else what was said last", async () => {
    await resize(850);
    const t = workbenchHost();
    t.handlers["session.history"] = (p) => ({
      session_id: p.session_id,
      turns: [
        { turn_id: "t1", role: "user", blocks: [{ type: "text", text: "Fix the login" }], timestamp: "", completed_at: null, duration_ms: null },
        { turn_id: "t2", role: "assistant", blocks: [{ type: "text", text: "Fixed it in auth.rs." }], timestamp: "", completed_at: null, duration_ms: null },
      ],
    });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    expect(stands()).toBe("Show conversation. Claude Code: Fixed it in auth.rs.");
    c.dispose();
  });

  it("hides the conversation beside the code and brings it back", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    expect(inView(screen.getByTestId("transcript"))).toBe(true);
    expect(panel("Conversation").getAttribute("aria-pressed")).toBe("true");
    act(() => panel("Conversation").focus());
    await click(panel("Conversation"));
    expect(inView(screen.getByTestId("transcript"))).toBe(false);
    expect(inView(composer())).toBe(true);
    expect(document.activeElement).toBe(panel("Conversation"));
    expect(panel("Conversation").getAttribute("aria-pressed")).toBe("false");
    // With room for it, the foot's button gives it its column back.
    await click(strip());
    expect(panel("Conversation").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("dock-strip")).toBeNull();
    await click(panel("Conversation"));
    // Its key does the same, and gives the composer the focus the conversation had.
    act(() => (document.activeElement as HTMLElement).blur());
    await press({ key: "∫", code: "KeyB", altKey: true, ...MOD });
    expect(inView(screen.getByTestId("transcript"))).toBe(true);
    expect(document.activeElement).toBe(composer());
    c.dispose();
  });

  it("names the session that shows, and lists them all to go to", async () => {
    const t = workbenchHost();
    const list = t.handlers["session.list"]!;
    const long = "Move every refund to minor units, and say why in the README";
    t.handlers["session.list"] = (p) => {
      const own = list(p) as { session_id: string; title: string }[];
      return own[0]?.title === "old task" ? [...own, { ...own[0], session_id: "s8", title: long }] : own;
    };
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    for (const width of [1440, 850]) {
      await resize(width);
      await click(button("Session: old task"));
      const all = screen.getAllByRole("menuitemradio");
      expect(all.map((x) => x.title)).toEqual(["old task", long]);
      expect(all.map((x) => x.getAttribute("aria-checked"))).toEqual(["true", "false"]);
      await click(all[1]!);
      expect(button(`Session: ${long}`)).toBeTruthy();
      await click(button(`Session: ${long}`));
      await click(screen.getByRole("menuitemradio", { name: /^old task/ }));
    }
    c.dispose();
  });

  it("starts a session from the docked composer in a worktree that has none", async () => {
    await resize(850);
    const t = workbenchHost();
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openEditor();
    expect(screen.queryByText(/^New session in/)).toBeNull();
    expect(screen.queryByRole("group", { name: "Starters" })).toBeNull();
    expect(button("Session: New session")).toBeTruthy();
    fireEvent.change(composer(), { target: { value: "Fix it" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(() => new Promise((done) => setTimeout(done, 200)));
    const starts = t.calls.filter((x) => x.op === "session.start");
    expect(starts).toHaveLength(1);
    expect(starts[0]!.params).toMatchObject({ workspace_id: "w1" });
    c.dispose();
  });
});

describe("the Editor's rail and Explorer", () => {
  const rail = () => within(screen.getByRole("navigation", { name: "Tools" }));
  const tool = (name: RegExp) => rail().getByRole("tab", { name });
  const explorer = () => screen.queryByRole("complementary", { name: "Explorer" });
  const change = (path: string, over: object = {}) => ({
    path,
    change: "modified",
    additions: 1,
    deletions: 1,
    binary: false,
    too_large: false,
    untracked: false,
    ...over,
  });
  /** A Host whose diff is `files()`, each file's patch `-old\n+new`. */
  function changedHost(files: () => ReturnType<typeof change>[] = () => [change("a.rs"), change("b.rs")]) {
    const t = workbenchHost();
    t.handlers["git.status"] = () => [];
    t.handlers["git.diff"] = (p) => ({
      base_commit: "b".repeat(40),
      truncated: false,
      files: files().filter((f) => !p.file || f.path === p.file),
      ...(p.file ? { patch: `@@ -1 +1 @@\n-old ${p.file}\n+new ${p.file}\n`, whole_file: true } : {}),
    });
    return t;
  }
  async function openWith(t = changedHost()) {
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await toggleEditor();
    await tick();
    return c;
  }
  const row = (path: string) => within(explorer()!).getByRole("button", { name: new RegExp(`^${path}, `) });

  it("names every tool on the rail and folds the Explorer when its tool is pressed again", async () => {
    const c = await openWith();
    const tabs = rail().getByRole("tablist", { name: "Explorer" });
    expect(tabs.getAttribute("aria-orientation")).toBe("vertical");
    expect(within(tabs).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Files and changes2", "Search"]);
    for (const name of ["Keyboard shortcuts", "Settings"]) expect(rail().getByRole("button", { name })).toBeTruthy();
    expect(tool(/^Files/).getAttribute("aria-selected")).toBe("true");
    act(() => tool(/^Files/).focus());
    await press({ key: "ArrowDown" });
    expect(tool(/^Search/).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tool(/^Search/));
    await click(tool(/^Search/));
    expect(explorer()).toBeNull();
    await click(tool(/^Search/));
    expect(explorer()).toBeTruthy();
    c.dispose();
  });

  it("opens the worktrees as a drawer from the title row", async () => {
    const c = await openWith();
    expect(screen.queryByRole("dialog", { name: "Sidebar" })).toBeNull();
    await click(title().getByRole("button", { name: /^Worktrees, / }));
    expect(screen.getByRole("dialog", { name: "Sidebar" })).toBeTruthy();
    c.dispose();
  });

  it("opens a changed file in its changes, and marks it viewed from the list", async () => {
    const c = await openWith();
    await click(row("a.rs"));
    expect(screen.getByTestId("file-changes-view").textContent).toContain("old a.rs");
    await click(screen.getByRole("radio", { name: "Edit" }));
    // Chosen again, its changes show again.
    await click(row("a.rs"));
    expect(screen.getByTestId("file-changes-view")).toBeTruthy();
    expect(tool(/^Files/).getAttribute("aria-label")).toBe("Files and changes, 2 files not viewed");
    await click(button("Viewed: a.rs"));
    expect(button("Viewed: a.rs").getAttribute("aria-pressed")).toBe("true");
    expect(tool(/^Files/).getAttribute("aria-label")).toBe("Files and changes, 1 file not viewed");
    expect(noButton(/^Review all/)).toBeNull();
    c.dispose();
  });

  it("drops the viewed mark when the file changes again", async () => {
    let additions = 1;
    const t = changedHost(() => [change("a.rs", { additions }), change("b.rs")]);
    const c = await openWith(t);
    // Marks last as long as the window; the test before may have left one.
    if (button("Viewed: a.rs").getAttribute("aria-pressed") === "false") await click(button("Viewed: a.rs"));
    expect(button("Viewed: a.rs").getAttribute("aria-pressed")).toBe("true");
    additions = 9;
    await t.feedEvent("workspace.diff_changed", { workspace_id: "w1" });
    await tick();
    expect(button("Viewed: a.rs").getAttribute("aria-pressed")).toBe("false");
    c.dispose();
  });

  it("shows a deleted file's removed lines", async () => {
    const t = changedHost(() => [change("gone.rs", { change: "deleted" })]);
    t.handlers["files.read"] = () => {
      throw new ZwiimClientError("not_found", "No such file.", 404);
    };
    const c = await openWith(t);
    await click(row("gone.rs"));
    await tick();
    expect(screen.getByTestId("file-changes-view").textContent).toContain("old gone.rs");
    expect(screen.queryByText(/No such file/)).toBeNull();
    c.dispose();
  });

  it("opens a search hit at its line", async () => {
    const t = changedHost();
    t.handlers["files.read"] = (p) => ({
      path: p.path,
      content: Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n"),
      etag: "e",
      truncated: false,
      binary: false,
      size: 1,
    });
    t.handlers["files.search"] = () => ({ matches: [{ path: "a.txt", line: 12, text: "line 12", start: 0, end: 4 }], truncated: false });
    const c = await openWith(t);
    await press({ key: "F", code: "KeyF", shiftKey: true, ...MOD });
    const box = screen.getByRole("textbox", { name: "Search in files" });
    expect(document.activeElement).toBe(box);
    expect(within(explorer()!).getByText("Type to search the files in this worktree.")).toBeTruthy();
    fireEvent.change(box, { target: { value: "line" } });
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect(within(explorer()!).getByRole("status").textContent).toBe("1 matching line in 1 file");
    await click(button("a.txt line 12: line 12"));
    expect(caretOf("Code of a.txt").line).toBe(12);
    expect(screen.getByTestId("file-content").querySelector('[aria-current="true"]')!.textContent).toBe("line 12");
    c.dispose();
  });

  it("opens the Explorer as a drawer under 900px, and Esc gives focus back to the rail", async () => {
    await resize(850);
    const c = await openWith();
    expect(explorer()).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Explorer" })).toBeNull();
    await click(tool(/^Files/));
    const drawer = screen.getByRole("dialog", { name: "Explorer" });
    expect(drawer.contains(document.activeElement)).toBe(true);
    await press({ key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Explorer" })).toBeNull();
    expect(document.activeElement).toBe(tool(/^Files/));
    // Choosing a file is done with it.
    await click(tool(/^Files/));
    await click(within(screen.getByRole("dialog", { name: "Explorer" })).getByRole("button", { name: /^a\.rs, / }));
    expect(screen.queryByRole("dialog", { name: "Explorer" })).toBeNull();
    expect(screen.getByTestId("file-changes-view")).toBeTruthy();
    c.dispose();
  });

  it("says a plain folder has no changes to show, with Files working", async () => {
    const t = workbenchHost();
    t.handlers["workspace.list"] = () => [{ ...ws("w1"), is_git_repo: false }];
    const c = await openWith(t);
    expect(within(explorer()!).getByText("Not a Git repository")).toBeTruthy();
    expect(within(explorer()!).getByText("a.txt")).toBeTruthy();
    c.dispose();
  });

  /** The Explorer's list with focus in it. */
  const inList = () => document.activeElement?.closest<HTMLElement>("[data-explorer-section]")?.dataset.explorerSection;
  const heading = (name: RegExp) => within(explorer()!).getByRole("button", { name });

  it("shows the files over the changes, and goes to each with ⌘⇧E and ⌘⇧R, and to Search with ⌘⇧F", async () => {
    const c = await openWith();
    expect(within(explorer()!).getByText("a.txt")).toBeTruthy();
    expect(row("a.rs")).toBeTruthy();
    await press({ key: "E", code: "KeyE", shiftKey: true, ...MOD });
    expect(inList()).toBe("files");
    await press({ key: "R", code: "KeyR", shiftKey: true, ...MOD });
    expect(inList()).toBe("changes");
    await press({ key: "F", code: "KeyF", shiftKey: true, ...MOD });
    expect(tool(/^Search/).getAttribute("aria-selected")).toBe("true");
    c.dispose();
  });

  it("folds each list, remembered, and unfolds the one that is asked for", async () => {
    let c = await openWith();
    await click(heading(/^Changes, 2 files$/));
    await click(heading(/^Files$/));
    expect(heading(/^Changes/).getAttribute("aria-expanded")).toBe("false");
    expect(within(explorer()!).queryByRole("tree")).toBeNull();
    c.dispose();
    cleanup();
    c = await mount(changedHost(), <Workbench bridge={bridge()} />);
    expect(heading(/^Changes/).getAttribute("aria-expanded")).toBe("false");
    await press({ key: "R", code: "KeyR", shiftKey: true, ...MOD });
    expect(heading(/^Changes/).getAttribute("aria-expanded")).toBe("true");
    expect(inList()).toBe("changes");
    expect(heading(/^Files$/).getAttribute("aria-expanded")).toBe("false");
    c.dispose();
  });

  /** A repository with one commit, which changed a.rs. */
  function commitHost() {
    const t = changedHost();
    const sha = "c".repeat(40);
    const diffOf = t.handlers["git.diff"]!;
    t.handlers["git.log"] = () => ({
      entries: [{ hash: "ccccccc", full_hash: sha, author: "A", date: "2026-09-24T00:00:00Z", message: "Fix", files: [], pushed: true, parents: [], refs: [] }],
      has_upstream: true,
    });
    t.handlers["git.diff"] = (p) => ({
      ...(diffOf(p) as object),
      ...(p.scope === "commit" ? { base_commit: null, commit: { sha: p.commit, subject: "Fix" }, files: [change("a.rs")] } : {}),
    });
    return t;
  }
  const openTabs = () => within(screen.getByRole("navigation", { name: "Open files" }));
  const shownTab = (name: string) => openTabs().queryByRole("button", { name })?.getAttribute("aria-current");
  const git = () => screen.queryAllByRole("toolbar", { name: "Git" }).filter(inView);

  it.each([
    ["the branch in the status bar", () => click(within(screen.getByRole("contentinfo")).getByRole("button", { name: "Git, on main" }))],
    ["its icon on the rail", () => click(rail().getByRole("button", { name: "Git" }))],
    ["⌘⇧G", () => press({ key: "G", code: "KeyG", shiftKey: true, ...MOD })],
  ])("opens Git as a tab of the Editor, from %s", async (_, ask) => {
    const c = await openWith(commitHost());
    await click(row("a.rs"));
    await ask();
    await tick();
    expect(chatChoice()).toBeTruthy();
    expect(shownTab("Git")).toBe("page");
    expect(git()).toHaveLength(1);
    // Asked for again it is the same tab, and closed it gives the file back.
    await ask();
    expect(openTabs().getAllByRole("button", { name: "Git" })).toHaveLength(1);
    await click(button("Close Git"));
    expect(shownTab("Git")).toBeUndefined();
    expect(shownTab("a.rs")).toBe("page");
    expect(git()).toHaveLength(0);
    c.dispose();
  });

  it("reviews a commit's file in the Editor's Git tab, and goes back to the commit", async () => {
    const t = commitHost();
    const c = await openWith(t);
    await click(rail().getByRole("button", { name: "Git" }));
    await tick();
    await click(screen.getAllByRole("option", { name: /^Fix/ }).find(inView)!);
    const details = () => screen.queryAllByRole("dialog", { name: "Commit details" }).find(inView);
    await click(within(details()!).getByRole("button", { name: /a\.rs/ }));
    await tick();
    expect(chatChoice()).toBeTruthy();
    expect(shownTab("Git")).toBe("page");
    expect(details()).toBeUndefined();
    const review = screen.getAllByTestId("diff-review").find(inView)!;
    expect(t.calls.filter((x) => x.op === "git.diff").map((x) => x.params)).toContainEqual(expect.objectContaining({ scope: "commit", commit: "c".repeat(40) }));
    await click(within(review).getByRole("button", { name: "Back to the list" }));
    expect(details()).toBeTruthy();
    expect(details()!.contains(document.activeElement)).toBe(true);
    c.dispose();
  });

  it("gives the Explorer's file filter the row, with the changes listed under it", async () => {
    const c = await openWith();
    const bar = within(explorer()!).getByRole("toolbar", { name: "Files" });
    expect(within(bar).getByRole("textbox", { name: "Filter files" })).toBeTruthy();
    expect(within(bar).queryByRole("button", { name: /Changed/ })).toBeNull();
    c.dispose();
  });

  it("shows a breadcrumb's folder in the Editor's Files", async () => {
    const c = await openWith();
    await click(row("a.rs"));
    await click(within(screen.getByRole("navigation", { name: "Path" })).getByRole("button", { name: "a.rs" }));
    expect(tool(/^Files/).getAttribute("aria-selected")).toBe("true");
    c.dispose();
  });
});

describe("the Editor's tabs", () => {
  const files = () => within(screen.getByRole("navigation", { name: "Open files" }));
  const shownFile = () => files().getAllByRole("button").find((b) => b.getAttribute("aria-current") === "page")?.textContent;
  /** The Editor with these files opened in turn, from its own Files list. */
  async function withFiles(...names: string[]) {
    const t = workbenchHost();
    t.handlers["workspace.tree"] = () => names.map((name) => ({ name, path: name, kind: "file" }));
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await toggleEditor();
    await press({ key: "E", code: "KeyE", shiftKey: true, ...MOD });
    for (const name of names) await openFile(name);
    return { t, c };
  }

  it("goes back and forward through the files seen, skipping closed ones", async () => {
    const { c } = await withFiles("a.txt", "b.txt", "c.txt");
    await click(button("Close b.txt"));
    await click(button("Go back"));
    expect(shownFile()).toBe("a.txt");
    expect(button("Go back").getAttribute("aria-disabled")).toBe("true");
    await click(button("Go forward"));
    expect(shownFile()).toBe("c.txt");
    expect(button("Go forward").getAttribute("aria-disabled")).toBe("true");
    await press({ key: "[", ...MOD });
    expect(shownFile()).toBe("a.txt");
    await press({ key: "]", ...MOD });
    expect(shownFile()).toBe("c.txt");
    c.dispose();
  });

  it("closes the tab with Delete on it or ⌘W, and focus goes to the tab that shows", async () => {
    const { c } = await withFiles("a.txt", "b.txt", "c.txt");
    const tab = (name: string) => files().getByRole("button", { name });
    act(() => tab("c.txt").focus());
    await press({ key: "Delete" });
    expect(files().queryByRole("button", { name: "c.txt" })).toBeNull();
    expect(tab("b.txt").getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(tab("b.txt"));
    await press({ key: "w", ...MOD });
    expect(document.activeElement).toBe(tab("a.txt"));
    c.dispose();
  });

  it("leaves focus in the composer when ⌘W closes a file from there", async () => {
    const { c } = await withFiles("a.txt", "b.txt");
    act(() => composer().focus());
    await press({ key: "w", ...MOD });
    expect(shownFile()).toBe("a.txt");
    expect(document.activeElement).toBe(composer());
    c.dispose();
  });

  it("marks a file with typing not saved", async () => {
    const { c } = await withFiles("a.txt");
    typeCode("Code of a.txt", "mine", 0);
    expect(files().getByRole("button", { name: "a.txt, Unsaved" })).toBeTruthy();
    c.dispose();
  });
});

describe("the Editor's terminal and browser", () => {
  const rail = () => within(screen.getByRole("navigation", { name: "Tools" }));

  it("shows the terminals under the code, one view of each, and back in the panel after", async () => {
    const t = workbenchHost();
    t.handlers["terminal.snapshot"] = (p) => ({ terminal_id: p.terminal_id, alive: true, data: "", seq: 0 });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await t.feedEvent("terminal.changed", { terminal: { terminal_id: "t1", title: "zsh", workspace_id: "w1" } });
    await tick();
    await openEditor();
    expect(screen.getAllByTestId("terminal")).toHaveLength(1);
    expect(screen.getByTestId("center-layout").contains(screen.getByTestId("terminal"))).toBe(true);
    // Folded and unfolded from the title row.
    expect(panel("Terminal").getAttribute("aria-pressed")).toBe("true");
    await click(panel("Terminal"));
    // Away it leaves no bar behind, and its shell stays mounted.
    expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull();
    expect(screen.getAllByTestId("terminal")).toHaveLength(1);
    await press({ key: "`", code: "Backquote", ctrlKey: true });
    expect(panel("Terminal").getAttribute("aria-pressed")).toBe("true");
    await backToChat();
    expect(screen.getAllByTestId("terminal")).toHaveLength(1);
    expect(screen.getByTestId("workspace-panel").contains(screen.getByTestId("terminal"))).toBe(true);
    c.dispose();
  });

  /** An agent opens a page in w2's session s9 while it works. */
  async function agentOpensPage(t: FakeTransport) {
    const page = { tab_id: "p1", owner: { kind: "session", session_id: "s9" }, url: "http://localhost:3000/", title: "App", position: 0, state: "live", loading: false, error: null };
    for (const tabs of [[], [page]]) {
      await act(async () => t.frame({ type: "browser.snapshot", tabs, engine: { state: "ready" } } as never));
      await tick();
    }
  }

  it("opens the browser as a tab, and a page the agent opens never takes the code away", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t, { status: "prompting" });
    await openEditor();
    await press({ key: "E", code: "KeyE", shiftKey: true, ...MOD });
    await openFile("a.txt");
    await agentOpensPage(t);
    const files = within(screen.getByRole("navigation", { name: "Open files" }));
    expect(files.getByRole("button", { name: "a.txt" }).getAttribute("aria-current")).toBe("page");
    await click(rail().getByRole("button", { name: "Browser, an agent opened a page" }));
    expect(files.getByRole("button", { name: "Browser" }).getAttribute("aria-current")).toBe("page");
    expect(rail().getByRole("button", { name: "Browser" })).toBeTruthy();
    await click(button("Close Browser"));
    expect(files.queryByRole("button", { name: "Browser" })).toBeNull();
    expect(files.getByRole("button", { name: "a.txt" }).getAttribute("aria-current")).toBe("page");
    c.dispose();
  });

  it("returns to the conversation when the browser tab was showing in the Editor", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    await press({ key: "B", code: "KeyB", shiftKey: true, ...MOD });
    expect(button("Close Browser")).toBeTruthy();
    await backToChat();
    const tabs = within(screen.getByRole("navigation", { name: "Open tabs" }));
    expect(tabs.getByRole("button", { name: "old task" }).getAttribute("aria-current")).toBe("page");
    expect(tabs.queryByRole("button", { name: "Browser" })).toBeNull();
    c.dispose();
  });
});

describe("the Editor's status bar", () => {
  const status = () => within(screen.getByRole("contentinfo"));

  it("says the branch, and how the file on screen stands", async () => {
    const t = workbenchHost();
    t.handlers["workspace.tree"] = () => ["a.txt", "b.ts"].map((name) => ({ name, path: name, kind: "file" }));
    t.handlers["files.read"] = (p) => ({ path: p.path, content: p.path === "b.ts" ? "if (a) {\n    b();\n}\n" : "hello from a", etag: "e", truncated: false, binary: false, size: 12 });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openEditor();
    expect(status().queryByTestId("file-status")).toBeNull();
    await openFile("a.txt");
    expect(status().getByTestId("file-status").textContent).toBe("Ln 1, Col 12 spacesLF");
    await openFile("b.ts");
    expect(status().getByTestId("file-status").textContent).toContain("4 spaces");
    // One file speaks at a time, and nowhere else.
    expect(screen.getAllByTestId("file-status")).toHaveLength(1);
    c.dispose();
  });

  it("gives the focus to the code when the terminal is put away from inside it", async () => {
    const t = workbenchHost();
    t.handlers["terminal.snapshot"] = (p) => ({ terminal_id: p.terminal_id, alive: true, data: "", seq: 0 });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await t.feedEvent("terminal.changed", { terminal: { terminal_id: "t1", title: "zsh", workspace_id: "w1" } });
    await openEditor();
    await openFile("a.txt");
    const hide = within(screen.getByRole("region", { name: "Terminal" })).getByRole("button", { name: "Hide terminal" });
    act(() => hide.focus());
    await click(hide);
    expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull();
    expect(document.activeElement?.closest("[data-editor-area]")?.getAttribute("data-editor-area")).toBe("code");
    c.dispose();
  });
});

describe("the overview beside the code", () => {
  it("is drawn from 1200 up, is not told to a screen reader, and goes with the room", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    await openFile("a.txt");
    const small = () => screen.getByTestId("file-content").querySelector("canvas");
    expect(small()!.getAttribute("aria-hidden")).toBe("true");
    const text = codeView("Code of a.txt");
    await resize(1199);
    expect(small()).toBeNull();
    // The same view, with its caret and undo.
    expect(codeView("Code of a.txt")).toBe(text);
    c.dispose();
  });
});

describe("the Editor from the keyboard", () => {
  const area = () => document.activeElement?.closest<HTMLElement>("[data-editor-area]")?.dataset.editorArea;
  async function openWithFile(t = workbenchHost()) {
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await toggleEditor();
    await press({ key: "E", code: "KeyE", shiftKey: true, ...MOD });
    await openFile("a.txt");
    await click(button("Skip to code"));
    return c;
  }

  it("visits every area on screen with F6, and none that is not", async () => {
    const c = await openWithFile();
    // With no terminal its bar comes when asked for, focus on New terminal, and goes the same way.
    expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull();
    const terminalKey = { key: "`", code: "Backquote", ctrlKey: true };
    await press(terminalKey);
    expect(document.activeElement).toBe(within(screen.getByRole("region", { name: "Terminal" })).getByRole("button", { name: "New terminal" }));
    const onRail = () => panel("Terminal").getAttribute("aria-pressed");
    expect(onRail()).toBe("true");
    await press(terminalKey);
    expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull();
    expect(area()).toBe("code");
    expect(onRail()).toBe("false");
    await press(terminalKey);
    await click(button("Skip to code"));
    const round = async (n: number, init: KeyboardEventInit = {}) => {
      const seen: (string | undefined)[] = [];
      for (let i = 0; i < n; i++) {
        await press({ key: "F6", ...init });
        seen.push(area());
      }
      return seen;
    };
    expect(area()).toBe("code");
    expect(await round(7)).toEqual(["terminal", "composer", "title", "rail", "explorer", "tabs", "code"]);
    expect(await round(1, { shiftKey: true })).toEqual(["tabs"]);
    await click(panel("Explorer"));
    await click(button("Skip to code"));
    expect(await round(6)).toEqual(["terminal", "composer", "title", "rail", "tabs", "code"]);
    c.dispose();
  });

  it("returns to the code with Esc from the Explorer and an idle composer", async () => {
    const c = await openWithFile();
    const filter = screen.getAllByRole("textbox", { name: "Filter files" }).find(inView)! as HTMLInputElement;
    act(() => filter.focus());
    await press({ key: "Escape" });
    expect(area()).toBe("code");
    act(() => composer().focus());
    await press({ key: "Escape" });
    expect(area()).toBe("code");
    c.dispose();
  });

  it("clears a filter with Esc before it leaves the Explorer", async () => {
    const c = await openWithFile();
    const filter = screen.getAllByRole("textbox", { name: "Filter files" }).find(inView)! as HTMLInputElement;
    act(() => filter.focus());
    fireEvent.change(filter, { target: { value: "a" } });
    await press({ key: "Escape" });
    expect(filter.value).toBe("");
    expect(document.activeElement).toBe(filter);
    c.dispose();
  });

  it("leaves Esc in the composer to Stop while the agent works", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t, { status: "prompting" });
    await openEditor();
    act(() => composer().focus());
    await press({ key: "Escape" });
    expect(screen.getByTestId("confirm-cancel")).toBeTruthy();
    c.dispose();
  });

  it("offers Skip to code and Skip to composer first", async () => {
    const c = await openWithFile();
    expect(screen.getAllByRole("button").slice(0, 2).map((b) => b.textContent)).toEqual(["Skip to code", "Skip to composer"]);
    await click(button("Skip to composer"));
    expect(document.activeElement).toBe(composer());
    await click(button("Skip to code"));
    expect(area()).toBe("code");
    c.dispose();
  });

  it("names its parts, and heads the page with the open file", async () => {
    const c = await openWithFile();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("a.txt");
    await press({ key: "`", code: "Backquote", ctrlKey: true });
    for (const name of ["Code", "Conversation", "Terminal"]) expect(screen.getByRole("region", { name })).toBeTruthy();
    c.dispose();
  });

  it("lists the Editor's actions in ⌘K only while the Editor shows", async () => {
    const t = workbenchHost();
    t.handlers["workspace.tree"] = () => ["a.txt", "b.txt"].map((name) => ({ name, path: name, kind: "file" }));
    const c = await openWithFile(t);
    await openFile("b.txt");
    const listed = async (name: string) => {
      await press({ key: "k", ...MOD });
      fireEvent.change(screen.getByRole("combobox"), { target: { value: name } });
      await tick();
      const found = screen.queryAllByRole("option").some((o) => o.textContent?.includes(name));
      await press({ key: "k", ...MOD });
      return found;
    };
    expect(await listed("Go back")).toBe(true);
    expect(await listed("Search in files")).toBe(true);
    await toggleEditor();
    expect(await listed("Go back")).toBe(false);
    expect(await listed("Search in files")).toBe(false);
    c.dispose();
  });

  it("resizes the Explorer and the conversation with the arrow keys, keeping 480 for the code", async () => {
    const c = await openWithFile();
    const separator = (name: string) => screen.getByRole("separator", { name });
    const now = (name: string) => Number(separator(name).getAttribute("aria-valuenow"));
    fireEvent.keyDown(separator("Resize Explorer"), { key: "ArrowRight" });
    expect(now("Resize Explorer")).toBe(268);
    expect(JSON.parse(localStorage.getItem("zwiim.desktop.editor")!).explorer).toBe(268);
    for (let i = 0; i < 20; i++) fireEvent.keyDown(separator("Resize conversation"), { key: "ArrowLeft" });
    expect(now("Resize conversation")).toBe(560);
    expect(separator("Resize conversation").getAttribute("aria-valuemax")).toBe("560");
    for (let i = 0; i < 20; i++) fireEvent.keyDown(separator("Resize Explorer"), { key: "ArrowRight" });
    // 1440 − the rail − 420 − 480 leaves the conversation 496.
    expect(now("Resize Explorer")).toBe(420);
    expect(now("Resize conversation")).toBe(496);
    c.dispose();
  });

  it("never lets the Explorer's edge push the conversation out from beside the code", async () => {
    await resize(1200);
    const c = await openWithFile();
    const edge = screen.getByRole("separator", { name: "Resize Explorer" });
    for (let i = 0; i < 20; i++) fireEvent.keyDown(edge, { key: "ArrowRight" });
    // 1200 − 44 − 480 − the conversation's 320.
    expect(edge.getAttribute("aria-valuenow")).toBe("356");
    expect(screen.getByRole("separator", { name: "Resize conversation" })).toBeTruthy();
    c.dispose();
  });
});

// Found in review: each of these went wrong once.
describe("the Editor's edges", () => {
  const rail = () => within(screen.getByRole("navigation", { name: "Tools" }));
  const files = () => within(screen.getByRole("navigation", { name: "Open files" }));
  const showFiles = () => press({ key: "E", code: "KeyE", shiftKey: true, ...MOD });
  const transcript = () => screen.getByTestId("transcript");
  const responded = (t: FakeTransport) => t.calls.some((x) => x.op === "session.respond");
  async function docked(patch: Partial<SessionSnapshot> = {}) {
    await resize(850);
    const t = workbenchHost();
    t.handlers["session.respond"] = () => ({});
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t, patch);
    await openEditor();
    return { t, c };
  }

  it("closes the conversation with Esc from the line that opened it, never answering the card", async () => {
    const { t, c } = await docked({ status: "prompting", pending_request: permission });
    act(() => strip().focus());
    await click(strip());
    await press({ key: "Escape" });
    expect(inView(transcript())).toBe(false);
    expect(responded(t)).toBe(false);
    c.dispose();
  });

  it("closes the conversation with Esc from an idle composer before it leaves for the code", async () => {
    const { c } = await docked();
    await click(strip());
    act(() => composer().focus());
    await press({ key: "Escape" });
    expect(inView(transcript())).toBe(false);
    expect(document.activeElement).toBe(composer());
    c.dispose();
  });

  it("never answers a waiting card with a key meant for the session's menu or its delete question", async () => {
    const { t, c } = await docked({ status: "prompting", pending_request: permission });
    const picker = () => button("Session: old task, needs you");
    await click(picker());
    await press({ key: "1" });
    await press({ key: "Escape" });
    expect(screen.queryByRole("menuitemradio")).toBeNull();
    await click(picker());
    await click(screen.getByRole("menuitem", { name: "Delete this session…" }));
    await press({ key: "1" });
    await press({ key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(responded(t)).toBe(false);
    c.dispose();
  });

  it("makes way for the terminal when it is asked for, and keeps focus as sessions are picked", async () => {
    const { c } = await docked();
    await click(strip());
    await press({ key: "`", code: "Backquote", ctrlKey: true });
    expect(inView(transcript())).toBe(false);
    await click(button("Session: old task"));
    await click(screen.getByRole("menuitem", { name: /^New session/ }));
    expect(document.activeElement).toBe(composer());
    await click(button("Session: New session"));
    await click(screen.getByRole("menuitemradio", { name: /^old task/ }));
    expect(document.activeElement).toBe(button("Session: old task"));
    c.dispose();
  });

  it("closes only the delete question with Esc, and answers nothing", async () => {
    const { t, c } = await docked({ status: "prompting", pending_request: permission });
    await click(strip());
    await click(button("Session: old task, needs you"));
    await click(screen.getByRole("menuitem", { name: "Delete this session…" }));
    await press({ key: "Escape" });
    expect(inView(transcript())).toBe(true);
    expect(responded(t)).toBe(false);
    c.dispose();
  });

  it("shows the file that was asked for, not the conversation over it", async () => {
    const { c } = await docked();
    await showFiles();
    await click(strip());
    await openFile("a.txt");
    expect(inView(transcript())).toBe(false);
    c.dispose();
  });

  it("keeps the browser tab showing when a session is picked or started", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    await press({ key: "B", code: "KeyB", shiftKey: true, ...MOD });
    const shown = () => files().getByRole("button", { name: "Browser" }).getAttribute("aria-current");
    await press({ key: "n", ...MOD });
    expect(shown()).toBe("page");
    await click(button("Session: New session"));
    await click(screen.getByRole("menuitemradio", { name: /^old task/ }));
    expect(shown()).toBe("page");
    c.dispose();
  });

  it("gives focus to the rail when the Explorer folds or loses its column under it", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    await showFiles();
    const filter = () => screen.getAllByRole("textbox", { name: "Filter files" }).find(inView)!;
    act(() => filter().focus());
    await showFiles();
    expect(document.activeElement).toBe(rail().getByRole("tab", { name: /^Files/ }));
    await showFiles();
    act(() => filter().focus());
    await resize(850);
    expect(document.activeElement).toBe(rail().getByRole("tab", { name: /^Files/ }));
    c.dispose();
  });

  it("says beside an icon on the rail what it is and its key", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    const files = rail().getByRole("tab", { name: "Files and changes" });
    expect(files.querySelector(".sr-only")!.textContent).toBe("Files and changes");
    fireEvent.pointerEnter(files.parentElement!);
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/^Files and changes \(.+\)$/);
    c.dispose();
  });

  it("narrows a wide Explorer rather than the code", async () => {
    localStorage.setItem("zwiim.desktop.editor", JSON.stringify({ explorer: 420, chat: 372, chatHidden: true }));
    await resize(930);
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    const edge = screen.getByRole("separator", { name: "Resize Explorer" });
    // 930 − 44 − 480.
    expect(edge.getAttribute("aria-valuenow")).toBe("406");
    expect(edge.getAttribute("aria-valuemax")).toBe("406");
    c.dispose();
  });

  it("stays as it was behind the chats, its panel still parked", async () => {
    rememberPanel({ width: 360, collapsed: true, terminal: 0.4, terminalCollapsed: false });
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t, { status: "prompting" });
    await openEditor();
    await press({ key: "2", code: "Digit2", altKey: true, ...MOD });
    const page = { tab_id: "p1", owner: { kind: "session", session_id: "s9" }, url: "http://localhost:3000/", title: "App", position: 0, loading: false, discarded: false, crashed: false };
    for (const tabs of [[], [page]]) {
      await act(async () => t.frame({ type: "browser.snapshot", tabs, engine: { state: "running", version: "157" } } as never));
      await tick();
    }
    expect(JSON.parse(localStorage.getItem("zwiim.desktop.panel")!).collapsed).toBe(true);
    await press({ key: "1", code: "Digit1", altKey: true, ...MOD });
    expect(rail().getByRole("button", { name: "Browser, an agent opened a page" })).toBeTruthy();
    c.dispose();
  });
});

describe("a file in the Editor", () => {
  const CODE = "Code of a.txt";
  /** a.txt open in the Editor, on a Host that keeps what is written; `agent` writes as an agent would. */
  async function withCode(content: string, over: { readonly?: boolean } = {}) {
    const t = workbenchHost();
    const file = { content, etag: 1 };
    const read = () => ({ path: "a.txt", content: file.content, etag: `e${file.etag}`, mtime_ms: null, readonly: !!over.readonly, line_ending: "lf" });
    t.handlers["files.read"] = read;
    t.handlers["files.write"] = (p) => {
      if (p.etag !== `e${file.etag}`) throw new ZwiimClientError("file_changed", "File has changed on disk.", 409);
      file.content = p.content;
      file.etag++;
      return read();
    };
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openFile("a.txt");
    await openEditor();
    const agent = async (next: string) => {
      file.content = next;
      file.etag++;
      await t.feedEvent("workspace.diff_changed", { workspace_id: "w1" });
      await tick();
    };
    return { c, file, agent };
  }

  it("is typed in without pressing Edit, and saved with ⌘S", async () => {
    const { c, file } = await withCode("one\n");
    for (const name of ["Edit", "Done", "Save", "Revert"]) expect(noButton(name)).toBeNull();
    typeCode(CODE, "!", 3);
    expect(screen.queryByTestId("editing-pill")).toBeNull();
    expect(button("Save")).toBeTruthy();
    expect(button("Revert")).toBeTruthy();
    act(() => codeView(CODE).focus());
    await press({ key: "s", ...MOD });
    expect(file.content).toBe("one!\n");
    expect(noButton("Save")).toBeNull();
    expect(screen.getByTestId("file-saved").textContent).toBe("Saved");
    await backToChat();
    // Nothing unsaved: the Chat view reads it.
    expect(screen.queryByLabelText("File text")).toBeNull();
    c.dispose();
  });

  it("goes back to the file with Revert, with nothing left to undo", async () => {
    const { c } = await withCode("one\n");
    typeCode(CODE, "!", 3);
    await click(button("Revert"));
    expect(codeText(CODE)).toBe("one\n");
    act(() => void undo(codeView(CODE)));
    expect(codeText(CODE)).toBe("one\n");
    c.dispose();
  });

  it("asks what to keep when the agent writes under unsaved typing", async () => {
    const { c, agent } = await withCode("one\n");
    typeCode(CODE, "!", 3);
    await agent("agent\n");
    expect(codeText(CODE)).toBe("one!\n");
    await click(within(screen.getByTestId("agent-edit-banner")).getByRole("button", { name: "Use agent's version" }));
    expect(codeText(CODE)).toBe("agent\n");
    act(() => void undo(codeView(CODE)));
    expect(codeText(CODE)).toBe("agent\n");
    c.dispose();
  });

  it("shows what the agent writes, keeping the caret and what was typed before undoable", async () => {
    const { c, agent, file } = await withCode("one\ntwo\n");
    typeCode(CODE, "!", 7);
    act(() => codeView(CODE).focus());
    await press({ key: "s", ...MOD });
    await agent(`zero\n${file.content}`);
    expect(codeText(CODE)).toBe("zero\none\ntwo!\n");
    expect(caretOf(CODE)).toEqual({ line: 3, column: 5 });
    act(() => void undo(codeView(CODE)));
    expect(codeText(CODE)).toBe("zero\none\ntwo\n");
    c.dispose();
  });

  it("opens on the line that was at the top in the Chat view", async () => {
    const t = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n");
    const { c } = await withCode(t);
    await backToChat();
    const lines = () => screen.getByTestId("file-content");
    lines().scrollTop = 1580;
    fireEvent.scroll(lines());
    await openEditor();
    await backToChat();
    expect(lines().scrollTop).toBe(1580);
    c.dispose();
  });

  it("puts the caret in the text on Edit in the Chat view", async () => {
    const { c } = await withCode("one\n");
    await backToChat();
    await openFile("a.txt");
    await click(button("Edit"));
    await act(() => new Promise((done) => requestAnimationFrame(done)));
    expect(document.activeElement).toBe(screen.getByLabelText("File text"));
    c.dispose();
  });

  it("is read with a caret when it cannot be written", async () => {
    const { c } = await withCode("one\n", { readonly: true });
    expect(codeView(CODE).contentDOM.getAttribute("aria-readonly")).toBe("true");
    expect(screen.getByText("Read only")).toBeTruthy();
    c.dispose();
  });
});

describe("a file's changes in the Editor", () => {
  const CHANGES = "Changes to a.txt";
  const CODE = "Code of a.txt";
  const now = [...Array.from({ length: 40 }, (_, i) => `line ${i + 1}`), "new", "end"].join("\n") + "\n";
  const frame = () => act(() => new Promise((done) => requestAnimationFrame(done)));

  /** a.txt, whose line 41 was "old", open in the Editor on its changes. */
  async function withChanges(prepare: (t: FakeTransport) => void = () => {}) {
    const t = workbenchHost();
    const file = { content: now, etag: 1, patch: "@@ -41 +41 @@\n-old\n+new\n" };
    t.handlers["git.status"] = () => [];
    t.handlers["git.diff"] = (p) => ({
      base_commit: "b".repeat(40),
      truncated: false,
      files: [{ path: "a.txt", change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false }],
      ...(p.file ? { patch: file.patch, whole_file: true } : {}),
    });
    t.handlers["files.read"] = () => ({ path: "a.txt", content: file.content, etag: `e${file.etag}`, mtime_ms: null, readonly: false, line_ending: "lf" });
    prepare(t);
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openEditor();
    await click(within(screen.getByRole("complementary", { name: "Explorer" })).getByRole("button", { name: /^a.txt, / }));
    const agent = async (content: string, patch = file.patch) => {
      file.content = content;
      file.patch = patch;
      file.etag++;
      await t.feedEvent("workspace.diff_changed", { workspace_id: "w1" });
      await tick();
    };
    return { c, agent, t };
  }
  const rowNow = () => codeView(CHANGES).state.doc.line(caretOf(CHANGES).line).text;

  it("goes to Edit and back with ⌘E, on the same line", async () => {
    const { c } = await withChanges();
    expect(rowNow()).toBe("old");
    caretTo(CHANGES, caretOf(CHANGES).line + 1, 2);
    act(() => codeView(CHANGES).focus());
    await press({ key: "e", ...MOD });
    await frame();
    expect(caretOf(CODE)).toEqual({ line: 41, column: 2 });
    expect(document.activeElement).toBe(codeView(CODE).contentDOM);
    expect(screen.getByRole("radio", { name: "Edit" }).getAttribute("aria-checked")).toBe("true");
    caretTo(CODE, 42);
    await press({ key: "e", ...MOD });
    await frame();
    expect(rowNow()).toBe("end");
    expect(document.activeElement).toBe(codeView(CHANGES).contentDOM);
    c.dispose();
  });

  it("finds in every line, and Replace goes to the file's text", async () => {
    const { c } = await withChanges();
    act(() => codeView(CHANGES).focus());
    await press({ key: "f", ...MOD });
    fireEvent.change(screen.getByRole("textbox", { name: "Find" }), { target: { value: "old" } });
    await tick();
    expect(screen.getByTestId("find-count").textContent).toBe("1 of 1");
    fireEvent.change(screen.getByRole("textbox", { name: "Find" }), { target: { value: "new" } });
    await tick();
    await click(button("Show replace"));
    expect(screen.queryByRole("textbox", { name: CHANGES })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Replace with" }), { target: { value: "newer" } });
    await click(button("Replace all"));
    expect(codeText(CODE)).toBe(now.replace("new", "newer"));
    // One undo takes the Replace back.
    act(() => void undo(codeView(CODE)));
    expect(codeText(CODE)).toBe(now);
    c.dispose();
  });

  it("says when unsaved typing is not in the changes shown", async () => {
    const { c } = await withChanges();
    await click(screen.getByRole("radio", { name: "Edit" }));
    typeCode(CODE, "mine ", 0);
    await click(screen.getByRole("radio", { name: "Changes" }));
    expect(screen.getByText("Your edits are not saved, so they are not shown here")).toBeTruthy();
    await click(screen.getByRole("radio", { name: "Edit" }));
    expect(codeText(CODE)).toBe(`mine ${now}`);
    c.dispose();
  });

  it("compares unsaved typing with what the agent wrote, line by line", async () => {
    const { c, agent } = await withChanges();
    await click(screen.getByRole("radio", { name: "Edit" }));
    typeCode(CODE, "mine ", 0);
    await agent(now.replace("line 1\n", "agent 1\n"));
    await click(button("Compare"));
    const compare = screen.getByTestId("file-compare");
    expect(compare.textContent).toContain("agent 1");
    expect(compare.textContent).toContain("mine line 1");
    expect(rowNow()).toBe("mine line 1");
    c.dispose();
  });

  it("goes side by side where there is room, as the Diff tab remembers it", async () => {
    let width = 500;
    const box = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) }));
    const first = await withChanges();
    const split = () => button("Side by side");
    expect(split().getAttribute("aria-disabled")).toBe("true");
    await click(split());
    expect(diffLayout()).toBe("unified");
    await backToChat();
    first.c.dispose();
    cleanup();
    width = 700;
    const { c } = await withChanges();
    await click(split());
    expect(split().getAttribute("aria-pressed")).toBe("true");
    expect(diffLayout()).toBe("split");
    expect(screen.getByRole("textbox", { name: "a.txt before" })).toBeTruthy();
    await click(screen.getByRole("radio", { name: "Edit" }));
    expect(noButton("Side by side")).toBeNull();
    box.mockRestore();
    c.dispose();
  });

  /** Type a line's number where ⌃G opens, and go. */
  async function goToLine(n: string) {
    await press({ key: "g", ctrlKey: true });
    const palette = screen.getByRole("combobox") as HTMLInputElement;
    expect(palette.value).toBe(":");
    fireEvent.change(palette, { target: { value: `:${n}` } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining(`Go to line ${n}`)]);
    fireEvent.keyDown(palette, { key: "Enter" });
    await tick();
  }

  it("goes to a line with ⌃G, in a fold of its changes or in its text, typing not saved or not", async () => {
    const { c } = await withChanges();
    await goToLine("12");
    expect(rowNow()).toBe("line 12");
    expect(document.activeElement).toBe(codeView(CHANGES).contentDOM);
    await click(screen.getByRole("radio", { name: "Edit" }));
    expect(caretOf(CODE).line).toBe(12);
    typeCode(CODE, "mine ");
    await goToLine("30");
    expect(caretOf(CODE)).toEqual({ line: 30, column: 1 });
    expect(codeText(CODE)).toContain("mine line 12");
    await goToLine("999");
    expect(caretOf(CODE).line).toBe(codeView(CODE).state.doc.lines);
    c.dispose();
  });

  it("has no line to go to without a file open, or in the Chat view", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await openEditor();
    await press({ key: "g", ctrlKey: true });
    expect(screen.queryByRole("combobox")).toBeNull();
    await backToChat();
    await openFile("a.txt");
    await press({ key: "g", ctrlKey: true });
    expect(screen.queryByRole("combobox")).toBeNull();
    c.dispose();
  });

  it("wraps long lines from the header, remembered, and with ⌥Z where nothing is typed", async () => {
    const { c } = await withChanges();
    const wrap = () => button("Wrap long lines").getAttribute("aria-pressed");
    const wraps = (name: string) => codeView(name).contentDOM.classList.contains("cm-lineWrapping");
    expect([wrap(), wraps(CHANGES)]).toEqual(["false", false]);
    act(() => codeView(CHANGES).focus());
    await press({ key: "Ω", code: "KeyZ", altKey: true });
    expect([wrap(), wraps(CHANGES)]).toEqual(["true", true]);
    await click(screen.getByRole("radio", { name: "Edit" }));
    expect(wraps(CODE)).toBe(true);
    act(() => codeView(CODE).focus());
    await press({ key: "Ω", code: "KeyZ", altKey: true });
    act(() => composer().focus());
    await press({ key: "ż", code: "KeyZ", altKey: true });
    expect(wrap()).toBe("true");
    await click(button("Wrap long lines"));
    expect([wrap(), wraps(CODE)]).toEqual(["false", false]);
    c.dispose();
  });

  const find = async (query: string) => {
    await press({ key: "f", ...MOD });
    fireEvent.change(screen.getByRole("textbox", { name: "Find" }), { target: { value: query } });
    await tick();
  };
  const replaceAll = async (query: string, by: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "Find" }), { target: { value: query } });
    fireEvent.change(screen.getByRole("textbox", { name: "Replace with" }), { target: { value: by } });
    await tick();
    await click(button("Replace all"));
  };

  it("undoes a Replace that brought the saved text back", async () => {
    const { c } = await withChanges();
    await click(screen.getByRole("radio", { name: "Edit" }));
    act(() => codeView(CODE).focus());
    await find("new");
    await click(button("Show replace"));
    await replaceAll("new", "bar");
    await replaceAll("bar", "new");
    expect(codeText(CODE)).toBe(now);
    act(() => void undo(codeView(CODE)));
    expect(codeText(CODE)).toBe(now.replace("new", "bar"));
    act(() => void undo(codeView(CODE)));
    expect(codeText(CODE)).toBe(now);
    c.dispose();
  });

  it("goes to Edit on Replace while comparing", async () => {
    const { c, agent } = await withChanges();
    await click(screen.getByRole("radio", { name: "Edit" }));
    typeCode(CODE, "mine ", 0);
    await agent(now.replace("line 1\n", "agent 1\n"));
    await click(button("Compare"));
    act(() => codeView(CHANGES).focus());
    await find("mine");
    await click(button("Show replace"));
    await replaceAll("mine", "ours");
    expect(codeText(CODE)).toBe(`ours ${now}`);
    c.dispose();
  });

  it("shows what is on disk in Changes while the agent's write waits on unsaved typing", async () => {
    const { c, agent } = await withChanges();
    await click(screen.getByRole("radio", { name: "Edit" }));
    typeCode(CODE, "mine ", 0);
    await click(screen.getByRole("radio", { name: "Changes" }));
    await agent(`top\n${now}`, "@@ -0,0 +1 @@\n+top\n@@ -41 +42 @@\n-old\n+new\n");
    const text = codeView(CHANGES).state.doc.toJSON();
    expect(text.slice(0, 2)).toEqual(["top", "line 1"]);
    expect(text.slice(-4)).toEqual(["line 40", "old", "new", "end"]);
    c.dispose();
  });

  it("opens on the first change however late the comparison comes", async () => {
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    const { c } = await withChanges((t) => {
      const diffOf = t.handlers["git.diff"]!;
      t.handlers["git.diff"] = async (p) => {
        if (p.file) await held;
        return diffOf(p);
      };
    });
    expect(screen.queryByRole("textbox", { name: CODE })).toBeNull();
    await act(async () => answer());
    await tick();
    await tick();
    expect(rowNow()).toBe("old");
    c.dispose();
  });

  it("leaves what is selected and shown alone when another file changes", async () => {
    const { c, agent } = await withChanges();
    const view = codeView(CHANGES);
    act(() => view.dispatch({ selection: { anchor: 0, head: 5 }, userEvent: "select" }));
    const before = view.state;
    await agent(now);
    expect(codeView(CHANGES)).toBe(view);
    expect(view.state.doc).toBe(before.doc);
    expect(view.state.selection.main.toJSON()).toEqual({ anchor: 0, head: 5 });
    c.dispose();
  });

  it("marks a search hit in the text of a file that shows its changes", async () => {
    const { c } = await withChanges((t) => {
      t.handlers["files.search"] = () => ({ matches: [{ path: "a.txt", line: 12, text: "line 12", start: 0, end: 4 }], truncated: false });
    });
    await press({ key: "F", code: "KeyF", shiftKey: true, ...MOD });
    fireEvent.change(screen.getByRole("textbox", { name: "Search in files" }), { target: { value: "line" } });
    await act(() => new Promise((done) => setTimeout(done, 200)));
    await click(button("a.txt line 12: line 12"));
    expect(caretOf(CODE).line).toBe(12);
    expect(screen.getByTestId("file-content").querySelector('[aria-current="true"]')?.textContent).toBe("line 12");
    c.dispose();
  });

  it("goes past the lines a large file opens with", async () => {
    const many = Array.from({ length: 12_000 }, (_, i) => `line ${i + 1}`).join("\n");
    const { c } = await withChanges((t) => {
      t.handlers["files.read"] = () => ({ path: "a.txt", content: many, etag: "e1", mtime_ms: null, readonly: false, line_ending: "lf" });
    });
    await click(screen.getByRole("radio", { name: "File" }));
    await goToLine("11500");
    expect(caretOf(CODE).line).toBe(11_500);
    c.dispose();
  });
});
