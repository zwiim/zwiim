// The Editor: a worktree's other view (DESIGN.md "Editor"). The chat and the open files are the same mounted elements in
// both views; these tests hold on to the nodes to prove it.
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { AgentRequest, SessionSnapshot } from "@zwiim/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workbench } from "@/App";
import { platform } from "@/lib/platform";
import { rememberWelcomed } from "@/lib/prefs";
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
const backToChat = () => click(button("Back to chat"));
const openFile = (name: string) => click(within(screen.getByTestId("file-tree")).getByText(name));

/** The window at `width`, before mounting or after (a resize). */
async function resize(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
    await new Promise((done) => requestAnimationFrame(done));
  });
  await tick();
}
const OUT_OF_VIEW = '[aria-hidden="true"], [inert], .invisible';
const inView = (el: Element) => el.closest(OUT_OF_VIEW) === null;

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

describe("switching a worktree between Chat and Editor", () => {
  it("opens from the panel's tab row and comes back from the same corner", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    expect(within(screen.getByRole("navigation", { name: "Views" })).getByRole("button", { name: "Editor" })).toBeTruthy();
    await openEditor();
    expect(button("Back to chat")).toBe(document.activeElement);
    expect(noButton("Editor")).toBeNull();
    await backToChat();
    expect(button("Editor")).toBe(document.activeElement);
    expect(noButton("Back to chat")).toBeNull();
    c.dispose();
  });

  it("keeps the button when the panel is closed, and works with ⌥⌘E", async () => {
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await press({ key: "∫", code: "KeyB", altKey: true, ...MOD });
    expect(within(screen.getByRole("navigation", { name: "Open tabs" })).getByRole("button", { name: "Editor" })).toBeTruthy();
    await toggleEditor();
    expect(button("Back to chat")).toBeTruthy();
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
    expect(button("Back to chat")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("zwiim.desktop.in-editor.h1")!)).toEqual(["w1"]);
    c.dispose();
    cleanup();
    c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    expect(button("Back to chat")).toBeTruthy();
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
    expect(text().value).toBe("hello from me");
    await backToChat();
    expect(text().value).toBe("hello from me");
    await openEditor();
    await click(button("Close a.txt"));
    expect(screen.getByRole("dialog", { name: "Discard unsaved edits?" })).toBeTruthy();
    c.dispose();
  });

  it("shows the chat again on Back to chat, and the same file on the way in", async () => {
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
    expect(noButton("Back to chat")).toBeNull();
    expect(noButton("Editor")).toBeNull();
    expect(composer().disabled).toBe(true);
    c.dispose();
  });
});

describe("the composer in the Editor", () => {
  const strip = () => within(screen.getByTestId("dock-strip")).getByRole("button", { name: /(Show|Hide) conversation$/ });

  it.each([720, 900, 1127, 1128, 1440])("shows at %ipx", async (width) => {
    await resize(width);
    const c = await mount(workbenchHost(), <Workbench bridge={bridge()} />);
    await toggleEditor();
    expect(button("Back to chat")).toBeTruthy();
    expect(inView(composer())).toBe(true);
    c.dispose();
  });

  it("keeps a half-typed message, its files and focus from Chat to Editor and across 1128px", async () => {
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
    for (const width of [1100, 1440, 850]) {
      await resize(width);
      same();
    }
    await toggleEditor();
    same();
    c.dispose();
  });

  it("opens the conversation over the code and closes it with Esc, the composer staying put", async () => {
    await resize(1000);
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
    act(() => button("Delete old task").focus());
    await press({ key: "Escape" });
    expect(inView(transcript)).toBe(false);
    expect(document.activeElement).toBe(strip());
    // Its own Hide does the same.
    await click(strip());
    act(() => button("Hide conversation").focus());
    await click(button("Hide conversation"));
    expect(document.activeElement).toBe(strip());
    c.dispose();
  });

  it("closes the conversation when the code is pressed", async () => {
    await resize(1000);
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    await openFile("a.txt");
    await click(strip());
    fireEvent.pointerDown(screen.getByTestId("file-view"));
    await tick();
    expect(inView(screen.getByTestId("transcript"))).toBe(false);
    c.dispose();
  });

  it("shows a permission card over the docked composer with the conversation closed", async () => {
    await resize(1000);
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t, { status: "prompting", pending_request: permission });
    await openEditor();
    expect(inView(button(/^Allow/))).toBe(true);
    expect(strip().textContent).toContain("Needs you");
    expect(strip().textContent).toContain("Run cargo test");
    expect(inView(screen.getByTestId("transcript"))).toBe(false);
    c.dispose();
  });

  it("closes an open conversation with Esc before the card under it is denied", async () => {
    await resize(1000);
    const t = workbenchHost();
    t.handlers["session.respond"] = () => ({});
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t, { status: "prompting", pending_request: permission });
    await openEditor();
    await click(strip());
    act(() => button("Delete old task").focus());
    await press({ key: "Escape" });
    expect(inView(screen.getByTestId("transcript"))).toBe(false);
    expect(t.calls.some((x) => x.op === "session.respond")).toBe(false);
    c.dispose();
  });

  it("says on the strip what the agent is doing, else what was said last", async () => {
    await resize(1000);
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
    expect(strip().textContent).toContain("Claude Code");
    expect(strip().textContent).toContain("Fixed it in auth.rs.");
    c.dispose();
  });

  it("hides the conversation beside the code and brings it back", async () => {
    const t = workbenchHost();
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openSession(t);
    await openEditor();
    expect(inView(screen.getByTestId("transcript"))).toBe(true);
    await click(button("Hide conversation"));
    expect(inView(screen.getByTestId("transcript"))).toBe(false);
    expect(document.activeElement).toBe(composer());
    await click(button("Show conversation beside the code"));
    expect(inView(screen.getByTestId("transcript"))).toBe(true);
    expect(document.activeElement).toBe(composer());
    c.dispose();
  });

  it("starts a session from the docked composer in a worktree that has none", async () => {
    await resize(1000);
    const t = workbenchHost();
    t.handlers["session.start"] = () => ({ session_id: "s1" });
    const c = await mount(t, <Workbench bridge={bridge()} />);
    await openEditor();
    expect(screen.queryByText(/^New session in/)).toBeNull();
    expect(screen.queryByRole("group", { name: "Starters" })).toBeNull();
    expect(strip().textContent).toContain("New session");
    fireEvent.change(composer(), { target: { value: "Fix it" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await act(() => new Promise((done) => setTimeout(done, 200)));
    const starts = t.calls.filter((x) => x.op === "session.start");
    expect(starts).toHaveLength(1);
    expect(starts[0]!.params).toMatchObject({ workspace_id: "w1" });
    c.dispose();
  });
});
