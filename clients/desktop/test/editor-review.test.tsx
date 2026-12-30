// Reviewing what agents changed: Keep, Undo and Ask on each change, a file or everything, as the Host remembers it.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ZwiimClientError, type ReviewChange, type ReviewReason } from "@zwiim/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workbench } from "@/App";
import { platform } from "@/lib/platform";
import { rememberDiffLayout, rememberOpenReasons, rememberWelcomed } from "@/lib/prefs";
import { ChangeActions } from "@/panels/editor/review/ChangeActions";
import { overHeight, ROW, rowIsPast } from "@/panels/editor/review/marks";
import { caretOf, caretTo, codeEditor, codeLines, codeText, drawnLines, focusCode, selectLines, typeCode } from "./code";
import { type FakeTransport, tick } from "./fakes";
import { bridge, mount, workbenchHost } from "./workbench";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./xterm-fake")).FakeTerminal }));
vi.mock("@xterm/addon-search", async () => ({ SearchAddon: (await import("./xterm-fake")).FakeSearchAddon }));
vi.mock("@xterm/addon-web-links", async () => ({ WebLinksAddon: (await import("./xterm-fake")).FakeWebLinksAddon }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  rememberWelcomed();
  rememberDiffLayout("unified");
});

const MOD = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };
const lines = (changed: Record<number, string> = {}) => Array.from({ length: 30 }, (_, i) => changed[i + 1] ?? `line ${i + 1}`);

/** The Host's review: files as last kept and as they are, compared line for line. */
function reviewHost(t: FakeTransport, kept: Record<string, string[]>, now: Record<string, string[]>) {
  let decisions = 0;
  let before: string | null = null;
  const yours = new Set<string>();
  /** What the agent says, by the text of the line as it is now. */
  const said: Record<string, Partial<ReviewReason>> = {};
  const reasonOf = (text: string): ReviewReason | null => (said[text] ? { agent: "claude_code", what: "", why: null, instead_of: null, look_at: null, edited: false, ...said[text] } : null);
  const changesOf = (f: string): ReviewChange[] => now[f]!.flatMap((l, i) => (l === kept[f]![i] ? [] : [{ old: [i + 1, 1], new: [i + 1, 1] } as ReviewChange]));
  const pending = () => Object.keys(now).filter((f) => changesOf(f).length);
  const id = (all: Record<string, string[]>, f: string) => all[f]!.join("\n");
  t.handlers["files.read"] = (p) => ({ path: p.path, content: now[p.path]!.join("\n") + "\n", etag: id(now, p.path), mtime_ms: null, readonly: false, line_ending: "lf" });
  t.handlers["git.status"] = () => [];
  const entry = (path: string) => ({ path, change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false });
  t.handlers["git.diff"] = (p) => ({ base_commit: "b".repeat(40), truncated: false, files: Object.keys(now).map(entry), ...(p.file ? { patch: "@@ -1 +1 @@\n-was\n+line 1\n", whole_file: true } : {}) });
  const listId = () => JSON.stringify(pending().map((f) => [id(kept, f), id(now, f)]));
  t.handlers["review.list"] = () => ({ list_id: listId(), files: pending().map((f) => ({ ...entry(f), changes: changesOf(f).length, yours: yours.has(f) })), truncated: false });
  t.handlers["review.file"] = ({ file }) => {
    const changes = changesOf(file);
    if (!changes.length) return { patch: null, changes, kept_id: null, now_id: null, yours: false };
    const body = now[file]!.flatMap((l, i) => (l === kept[file]![i] ? [` ${l}`] : [`-${kept[file]![i]}`, `+${l}`]));
    return { patch: `@@ -1,30 +1,30 @@\n${body.join("\n")}\n`, changes, reasons: changes.map((c) => reasonOf(now[file]![c.new[0] - 1]!)), kept_id: id(kept, file), now_id: id(now, file), yours: yours.has(file) };
  };
  const decide = (to: Record<string, string[]>, from: Record<string, string[]>) => (p: any) => {
    if (p.seen && (p.seen.kept_id !== id(kept, p.file) || p.seen.now_id !== id(now, p.file))) throw new ZwiimClientError("review_moved", "This change moved while you read it. Look again.");
    if (p.list_id !== undefined && p.list_id !== listId()) throw new ZwiimClientError("review_moved", "This change moved while you read it. Look again.");
    before = JSON.stringify([kept, now]);
    for (const f of p.file ? [p.file] : pending())
      for (const c of p.change ? [p.change] : changesOf(f)) to[f]![c.new[0] - 1] = from[f]![c.new[0] - 1]!;
    return { put_back: `d${++decisions}`, left: [] };
  };
  t.handlers["review.keep"] = decide(kept, now);
  t.handlers["review.undo"] = decide(now, kept);
  t.handlers["review.put_back"] = (p) => {
    if (p.put_back !== `d${decisions}` || !before) throw new ZwiimClientError("review_moved", "moved");
    const [k, n] = JSON.parse(before);
    Object.assign(kept, k);
    Object.assign(now, n);
    before = null;
    return {};
  };
  return { yours, kept, now, said };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const bar = () => screen.getByTestId("review-bar");
const inBar = (name: string | RegExp) => within(bar()).getByRole("button", { name });
const CHANGES = "Changes to a.txt";
async function click(el: Element) {
  fireEvent.click(el);
  await tick();
  await tick();
}
async function press(init: KeyboardEventInit) {
  fireEvent.keyDown(document.activeElement ?? window, init);
  await tick();
  await tick();
}
const caretLine = (name = CHANGES) => codeLines(name)[caretOf(name).line - 1];
const toEnd = (name: string) => caretTo(name, codeLines(name).length, codeLines(name).at(-1)!.length + 1);
const left = () => within(screen.getByTestId("review-list")).getAllByRole("button").map((b) => b.textContent);
const params = (t: FakeTransport, op: string) => t.calls.filter((c) => c.op === op).map((c) => c.params);

/** The Editor on w2 with a.txt (3 changes) and b.txt (1) to review; a.txt opened from the list. */
async function review({ yours = false, said = {} as Record<string, Partial<ReviewReason>>, prepare = (_: FakeTransport) => {}, open = true, has = true } = {}) {
  const t = workbenchHost();
  const host = reviewHost(
    t,
    { "a.txt": lines(), "b.txt": lines() },
    { "a.txt": lines({ 2: "A", 15: "B", 28: "C" }), "b.txt": lines({ 5: "D" }) },
  );
  if (yours) host.yours.add("a.txt");
  Object.assign(host.said, said);
  t.handlers["session.follow_up"] = () => ({ outcome: "sent" });
  const hello = t.handlers["host.hello"]!({}) as { capabilities: string[] };
  if (has) t.handlers["host.hello"] = () => ({ ...hello, capabilities: [...hello.capabilities, "workspace.review"] });
  prepare(t);
  const c = await mount(t, <Workbench bridge={bridge()} />);
  await click(screen.getByText("repo-w2"));
  await click(button("Editor"));
  if (open) await click(within(screen.getByTestId("review-list")).getByRole("button", { name: /a\.txt/ }));
  const wrote = async (path: string, next: string[]) => {
    host.now[path] = next;
    await t.feedEvent("workspace.diff_changed", { workspace_id: "w2" });
    await tick();
    await tick();
  };
  return { t, c, host, wrote };
}

/** The session s9 of w2, live. */
async function live(more: Parameters<typeof review>[0] = {}) {
  const d = await review(more);
  const sub = d.t.sent.find((m) => m.op === "session.subscribe" && m.session_id === "s9") as unknown as { subscription_id: string };
  const send = async (frame: object) => {
    await act(async () => d.t.frame({ subscription_id: sub.subscription_id, ...frame } as never));
    await tick();
  };
  const snapshot = { status: "connected", live_message: null, tool_calls: [], pending_request: null, pending_user_message: null, last_error: null, usage: null, options: null, commands: [] };
  await send({ type: "snapshot", session_id: "s9", epoch: "e", event_seq: 1, snapshot });
  let seq = 1;
  const event = (type: string, payload: object) => send({ type: "event", event: { session_id: "s9", seq: ++seq, type, payload } });
  return { ...d, event };
}

describe("each change to review", () => {
  it("lists the files, and draws only what is left of one", async () => {
    const { c } = await review();
    expect(left()).toEqual(["a.txt3 changesM", "b.txt1 changeM"]);
    expect(screen.getByRole("tab", { name: "Files and changes, 2 files to review" })).toBeTruthy();
    expect(codeLines(CHANGES)).toContain("A");
    expect(codeLines(CHANGES)).not.toContain("was");
    expect(screen.getAllByRole("group", { name: /^Change \d of 3$/ })).toHaveLength(3);
    expect(bar().textContent).toContain("Change 1 of 3");
    c.dispose();
  });

  it("keeps one change and goes to the next", async () => {
    const { t, c, host } = await review();
    focusCode(CHANGES);
    await press({ key: "j" });
    expect(bar().textContent).toContain("Change 2 of 3");
    await click(button("Keep, change 2 of 3"));
    expect(params(t, "review.keep")).toEqual([
      { workspace_id: "w2", file: "a.txt", change: { old: [15, 1], new: [15, 1] }, seen: { kept_id: lines().join("\n"), now_id: host.now["a.txt"]!.join("\n") } },
    ]);
    expect(bar().textContent).toContain("Change 2 of 2");
    expect(caretLine()).toBe("C");
    expect(within(bar()).getByTestId("review-said").textContent).toBe("Kept change 2 of 3.");
    expect(params(t, "review.undo")).toEqual([]);
    c.dispose();
  });

  it("undoes one change, and puts it back", async () => {
    const { c, host } = await review();
    await click(button("Undo, change 1 of 3"));
    expect(host.now["a.txt"]![1]).toBe("line 2");
    expect(left()[0]).toBe("a.txt2 changesM");
    await click(inBar("Put it back"));
    expect(host.now["a.txt"]![1]).toBe("A");
    expect(left()[0]).toBe("a.txt3 changesM");
    expect(within(bar()).queryByRole("button", { name: "Put it back" })).toBeNull();
    c.dispose();
  });

  it("asks about a change in place", async () => {
    const { t, c } = await review();
    await click(button("Ask, change 2 of 3"));
    const box = screen.getByRole("group", { name: /^Ask about / });
    // The box is where that change's buttons were.
    expect(screen.queryByRole("group", { name: "Change 2 of 3" })).toBeNull();
    expect(screen.getByRole("group", { name: "Change 1 of 3" })).toBeTruthy();
    const area = within(box).getByRole("textbox");
    fireEvent.change(area, { target: { value: "Why?" } });
    fireEvent.keyDown(area, { key: "Enter" });
    await tick();
    const [{ blocks }] = params(t, "session.follow_up") as any;
    expect(blocks[0].text).toContain("Why?\n\n`a.txt`, line 15:");
    expect(blocks[0].text).toContain("-line 15\n+B");
    c.dispose();
  });

  it("takes no letter typed in a box of the code editor's own as a decision", async () => {
    const { t, c } = await review();
    focusCode(CHANGES);
    act(() => codeEditor(CHANGES).trigger("test", "actions.find", null));
    const find = await screen.findByRole("textbox", { name: "Find", hidden: true });
    for (const key of ["n", "y"]) fireEvent.keyDown(find, { key });
    await tick();
    expect([params(t, "review.undo"), params(t, "review.keep")]).toEqual([[], []]);
    c.dispose();
  });

  it("asks first when the person's own edits are among them", async () => {
    const { t, c } = await review({ yours: true });
    await click(button("Undo, change 1 of 3"));
    expect(params(t, "review.undo")).toEqual([]);
    const dialog = screen.getByRole("dialog", { name: "Undo this change?" });
    expect(dialog.textContent).toContain("Your own edits are in among the agent's here.");
    await click(within(dialog).getByRole("button", { name: "Undo" }));
    expect(params(t, "review.undo")).toHaveLength(1);
    c.dispose();
  });

  it("undoes only the change that was asked about, whatever the agent writes before the yes", async () => {
    const { t, c, host, wrote } = await review({ yours: true });
    await click(button("Undo, change 2 of 3"));
    await wrote("a.txt", lines({ 2: "A", 5: "New", 15: "B", 28: "C" }));
    await click(within(screen.getByRole("dialog")).getByRole("button", { name: "Undo" }));
    expect((params(t, "review.undo")[0] as any).change.new).toEqual([15, 1]);
    // The file moved, so it is refused, not aimed at another change.
    expect(host.now["a.txt"]![4]).toBe("New");
    expect(within(bar()).getByTestId("review-said").textContent).toContain("moved while you read it");
    c.dispose();
  });

  it("decides on a file, or all of them, only as they were seen", async () => {
    const { c, host } = await review();
    host.now["a.txt"] = lines({ 2: "A", 15: "B", 28: "C", 9: "Unseen" });
    await click(inBar("Keep file"));
    expect(host.kept["a.txt"]).toEqual(lines());
    host.now["b.txt"] = lines({ 5: "D", 6: "Unseen" });
    await click(inBar("More review actions"));
    await click(screen.getByRole("menuitem", { name: "Keep all" }));
    expect(host.kept["b.txt"]).toEqual(lines());
    // Read again, it can be.
    await click(inBar("Keep file"));
    expect(host.kept["a.txt"]![8]).toBe("Unseen");
    c.dispose();
  });

  it("asks the Host for one list at a time, and for the newest last", async () => {
    const { t, c } = await review();
    const list = t.handlers["review.list"]!;
    const waiting: (() => void)[] = [];
    t.handlers["review.list"] = (p) => new Promise((done) => waiting.push(() => done(list(p))));
    const asked = params(t, "review.list").length;
    for (let i = 0; i < 5; i++) await t.feedEvent("workspace.diff_changed", { workspace_id: "w2" });
    await tick();
    expect(params(t, "review.list").length).toBe(asked + 1);
    waiting.shift()!();
    await tick();
    expect(params(t, "review.list").length).toBe(asked + 2);
    waiting.shift()!();
    await tick();
    expect(params(t, "review.list").length).toBe(asked + 2);
    c.dispose();
  });

  it("reads the file again when the change moved, and says so", async () => {
    const { t, c, host } = await review();
    // Written, and the Host has not told yet.
    host.now["a.txt"] = lines({ 2: "A again", 28: "C" });
    await click(button("Undo, change 1 of 3"));
    expect(host.now["a.txt"]![1]).toBe("A again");
    expect(within(bar()).getByTestId("review-said").textContent).toContain("moved while you read it");
    expect(codeLines(CHANGES)).toContain("A again");
    expect(params(t, "review.file").length).toBeGreaterThan(1);
    c.dispose();
  });

  it("shows what the agent writes meanwhile", async () => {
    const { c, wrote } = await review();
    await wrote("a.txt", lines({ 2: "A", 20: "New" }));
    expect(codeLines(CHANGES)).toContain("New");
    expect(bar().textContent).toContain("of 2");
    c.dispose();
  });

  it("draws the buttons once side by side", async () => {
    rememberDiffLayout("split");
    const { c } = await review();
    expect(screen.getAllByRole("button", { name: "Keep, change 1 of 3" })).toHaveLength(1);
    c.dispose();
  });

  it("does not undo under unsaved typing", async () => {
    const { t, c } = await review();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Show" })).getByRole("radio", { name: "Edit" }));
    await tick();
    typeCode("Code of a.txt", "!", 0);
    await tick();
    await click(inBar("Undo file"));
    expect(params(t, "review.undo")).toEqual([]);
    expect(inBar("Undo file").getAttribute("aria-disabled")).toBe("true");
    c.dispose();
  });

  it("is the Editor without it on a Host that has no review", async () => {
    const { t, c } = await review({
      open: false,
      has: false,
    });
    expect(screen.queryByTestId("review-list")).toBeNull();
    expect(screen.queryByTestId("review-bar")).toBeNull();
    expect(params(t, "review.list")).toEqual([]);
    c.dispose();
  });
});

describe("beside the rest of the Editor", () => {
  it("has one Keep and Undo after an Edit, the review's", async () => {
    const { t, c, event, wrote } = await live();
    const at = codeLines(CHANGES).indexOf("B") + 1;
    selectLines(CHANGES, at, at);
    await press({ key: "i", ...MOD });
    const area = within(screen.getByRole("group", { name: /^Edit about / })).getByRole("textbox");
    fireEvent.change(area, { target: { value: "Better" } });
    fireEvent.keyDown(area, { key: "Enter" });
    await tick();
    expect(params(t, "session.follow_up")).toHaveLength(1);
    await event("agent.user_message", { message_id: "m", blocks: params(t, "session.follow_up")[0]!.blocks });
    await wrote("a.txt", lines({ 2: "A", 15: "Better", 28: "C" }));
    await event("agent.turn_complete", { stop_reason: "end_turn" });
    await tick();
    const strip = screen.getByTestId("drive-strip");
    expect(strip.textContent).toContain("Changed since you asked: “Better”");
    expect(within(strip).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Close"]);
    expect(codeLines(CHANGES)).toContain("Better");
    expect(screen.getAllByRole("button", { name: /^Keep, change/ })).toHaveLength(3);
    c.dispose();
  });

  it("draws an approval over it, with no key of its own", async () => {
    const { t, c, event } = await live();
    const diffs = [{ path: "a.txt", old_text: "line 9", new_text: "nine" }];
    const options = [{ option_id: "a", name: "Allow", kind: "allow_once" }];
    await event("agent.request", { kind: "permission", request_id: "r1", title: "Edit", plan_markdown: null, options, tool: { tool_call_id: null, kind: "edit", text: null, command: null, diffs } });
    expect(screen.queryByRole("group", { name: "Change 1 of 3" })).toBeNull();
    focusCode(CHANGES);
    await press({ key: "y" });
    await press({ key: "n" });
    expect([...params(t, "review.keep"), ...params(t, "review.undo"), ...params(t, "session.respond")]).toEqual([]);
    c.dispose();
  });

  it("opens a deleted file from the list of changes", async () => {
    const { c } = await review({
      open: false,
      prepare: (t) => {
        const diff = t.handlers["git.diff"]!;
        const gone = { path: "gone.txt", change: "deleted", additions: 0, deletions: 1, binary: false, too_large: false, untracked: false };
        t.handlers["git.diff"] = (p) => ({ ...(diff(p) as object), files: [gone], ...(p.file && { patch: "@@ -1 +0,0 @@\n-old\n" }) });
        t.handlers["files.read"] = () => {
          throw new ZwiimClientError("not_found", "No such file.", 404);
        };
      },
    });
    await click(button("Which changes"));
    await click(screen.getByRole("menuitemradio", { name: "All changes" }));
    await click(screen.getByRole("button", { name: /^gone\.txt, deleted/ }));
    expect(codeText("Changes to gone.txt")).toBe("old");
    expect(screen.queryByRole("button", { name: /^Viewed/ })).toBeNull();
    c.dispose();
  });
});

describe("the list of changes", () => {
  const which = () => screen.queryByRole("button", { name: "Which changes" });
  const heading = (name: string) => screen.queryByRole("button", { name });
  const listed = () => screen.queryAllByRole("list", { name: "Changed files" });

  it("shows one list at a time: what is left to review, or every change", async () => {
    const { c } = await review();
    expect(heading("To review, 2 files")).toBeTruthy();
    expect(listed()).toHaveLength(1);
    expect(screen.getByTestId("review-list").contains(listed()[0]!)).toBe(true);
    await click(which()!);
    expect(screen.getByRole("menuitemradio", { name: "To review 2" }).getAttribute("aria-checked")).toBe("true");
    await click(screen.getByRole("menuitemradio", { name: "All changes" }));
    expect(heading("To review, 2 files")).toBeNull();
    expect(screen.queryByTestId("review-list")).toBeNull();
    expect(listed()).toHaveLength(1);
    c.dispose();
  });

  it("goes back to every change, with no switch, once nothing is left", async () => {
    const { c } = await review();
    await click(inBar("More review actions"));
    await click(screen.getByRole("menuitem", { name: "Keep all" }));
    expect(which()).toBeNull();
    expect(screen.getByRole("region", { name: "Changes" })).toBeTruthy();
    expect(screen.queryByTestId("review-list")).toBeNull();
    expect(listed()).toHaveLength(1);
    c.dispose();
  });

  it("keeps the focus in the list when the row it was on is decided", async () => {
    const { c } = await review();
    const row = within(screen.getByTestId("review-list")).getByRole("button", { name: /^a\.txt, / });
    act(() => row.focus());
    await click(inBar("Keep file"));
    expect(row.isConnected).toBe(false);
    expect(document.activeElement).toBe(heading("To review, 1 file"));
    c.dispose();
  });

  it("stands a row over each change, before its lines, saying which it is and how many lines", async () => {
    const { c } = await review();
    const code = codeEditor(CHANGES);
    const rows = [1, 2, 3].map((k) => screen.getByRole("group", { name: `Change ${k} of 3` }));
    rows.forEach((row, i) => expect(row.textContent).toMatch(new RegExp(`^Change ${i + 1} of 3\\+1−1`)));
    // Between the line before and the one that came: its row, then the line that went.
    const line = code.getTopForLineNumber(5) - code.getTopForLineNumber(4);
    for (const came of ["A", "B", "C"]) {
      const n = codeLines(CHANGES).indexOf(came) + 1;
      expect(code.getTopForLineNumber(n) - code.getTopForLineNumber(n - 1)).toBe(line + ROW + line);
    }
    // Only the caret's change shows its keys.
    expect(screen.getAllByRole("group", { name: /^Change \d/ }).map((g) => g.querySelectorAll("kbd").length)).toEqual([2, 0, 0]);
    c.dispose();
  });

  it("stands the row at the top of the code once it has scrolled off, until its change has too", () => {
    const change = { top: 400, bottom: 1400 };
    expect(rowIsPast(change, 0, 20)).toBe(false);
    expect(rowIsPast(change, 380, 20)).toBe(false);
    expect(rowIsPast(change, 390, 20)).toBe(true);
    expect(rowIsPast(change, 1300, 20)).toBe(true);
    expect(rowIsPast(change, 1385, 20)).toBe(false);
    // The file's first change, unscrolled.
    expect(rowIsPast({ top: 34, bottom: 74 }, 0, 20)).toBe(false);
  });

  it("keeps the focus on a button as its row goes to the top of the code and back", () => {
    const els = [document.createElement("div")];
    document.body.append(els[0]!);
    const on = vi.fn();
    const reason: ReviewReason = { agent: "claude_code", what: "Adds it", why: "Asked for", instead_of: null, look_at: null, edited: false };
    const why = { reasons: [reason], opened: 0, onToggle: on, agent: () => "Claude Code", tests: null, onAsk: null, asked: () => false, onHeight: on };
    const ui = (past: boolean) => (
      <ChangeActions why={why} els={els} counts={[{ added: 1, removed: 0 }]} at={0} asking={false} past={past} tight={false} busy={false} cannot={null} cannotUndo={null} onKeep={on} onUndo={on} onAsk={on} />
    );
    const { rerender } = render(ui(false));
    for (const name of ["Undo, change 1 of 1", "Why, change 1 of 1"]) {
      const held = () => button(name);
      act(() => held().focus());
      for (const past of [true, false]) {
        rerender(ui(past));
        expect(els[0]!.contains(held())).toBe(!past);
        expect(document.activeElement).toBe(held());
        // What is open under it stays where it is.
        expect((els[0]!.firstElementChild as HTMLElement).style.height).toBe("34px");
      }
    }
    els[0]!.remove();
  });

  it("offers the first file to review while none is open", async () => {
    const { c } = await review({ open: false });
    await click(button("Start with a.txt"));
    expect(inBar("Keep file")).toBeTruthy();
    // The file says how it stands in the window's last row, once.
    expect(within(screen.getByRole("contentinfo")).getByTestId("file-status").textContent).toContain("Ln ");
    expect(screen.getAllByTestId("file-status")).toHaveLength(1);
    c.dispose();
  });
});

describe("why a change was made", () => {
  const SAID = {
    A: { what: "Names it `A`", why: "The caller asks for it", look_at: "Not the old callers" },
    B: { what: "Only a line" },
    C: { what: "Ends with C", instead_of: "Dropping it", edited: true },
  };
  const row = (k: number) => within(screen.getByRole("group", { name: `Change ${k} of 3` }));
  const why = (k: number) => row(k).queryByRole("button", { name: `Why, change ${k} of 3` });
  const texts = () => screen.queryAllByRole("definition").map((d) => d.textContent);
  beforeEach(() => rememberOpenReasons(true));

  it("says what each does, and opens the one gone to", async () => {
    const { c } = await review({ said: SAID });
    expect(screen.getAllByTestId("change-what").map((w) => w.textContent)).toEqual(["Names it A", "Only a line", "Before the last edit: Ends with C"]);
    // The first is open; what the agent says and what Zwiim knows stand apart.
    expect(why(1)!.getAttribute("aria-expanded")).toBe("true");
    expect(texts()).toEqual(["The caller asks for it", "Not the old callers"]);
    expect(screen.getByRole("heading", { name: "Claude Code says" })).toBeTruthy();
    expect(screen.getByText("No test file is to review with it.")).toBeTruthy();
    // One with no more than its line has nothing to open.
    focusCode(CHANGES);
    await press({ key: "j" });
    expect(why(2)).toBeNull();
    expect(texts()).toEqual([]);
    await press({ key: "j" });
    expect(texts()).toEqual(["Dropping it"]);
    c.dispose();
  });

  it("stays closed once closed, and opens again once opened", async () => {
    const { c } = await review({ said: SAID });
    focusCode(CHANGES);
    await press({ key: "w" });
    expect(texts()).toEqual([]);
    await press({ key: "j" });
    await press({ key: "j" });
    expect(texts()).toEqual([]);
    await click(why(3)!);
    expect(texts()).toEqual(["Dropping it"]);
    // Only one is open, and walking the lines moves none.
    await click(why(1)!);
    expect(texts()).toEqual(["The caller asks for it", "Not the old callers"]);
    toEnd(CHANGES);
    expect(texts()).toEqual(["The caller asks for it", "Not the old callers"]);
    c.dispose();
  });

  it("asks why where nothing was said, once the agent is done", async () => {
    const { t, c } = await live({ said: { A: SAID.A } });
    await click(button("Ask why, change 2 of 3"));
    const [sent] = params(t, "session.follow_up") as { blocks: { text: string }[] }[];
    expect(sent!.blocks[0]!.text).toMatch(/^Why did you make this change\? .*`explain_changes`/);
    expect(sent!.blocks[0]!.text).toContain("`a.txt`, line 15:\n\n```diff\n-line 15\n+B\n```");
    expect(screen.queryByRole("button", { name: "Ask why, change 2 of 3" })).toBeNull();
    // It stays where the focus is, and cannot be asked twice.
    const asked = button("Asked why, change 2 of 3");
    expect(asked.getAttribute("aria-disabled")).toBe("true");
    await click(asked);
    expect(params(t, "session.follow_up")).toHaveLength(1);
    expect(button("Ask why, change 3 of 3")).toBeTruthy();
    // While it works it may still say so by itself.
    const [session] = t.handlers["session.list"]!({ workspace_id: "w2" }) as object[];
    await t.feedEvent("session.changed", { session: { ...session, workspace_id: "w2", live: true, activity: "working", status: "in_progress", agent_status: "prompting" } } as never);
    await tick();
    expect(screen.queryByRole("button", { name: /^Ask why/ })).toBeNull();
    expect(button("Asked why, change 2 of 3")).toBeTruthy();
    // Its turn over without an answer, it can be asked again.
    await t.feedEvent("session.changed", { session: { ...session, workspace_id: "w2", live: true, activity: "idle", status: "pending_review", agent_status: "connected" } } as never);
    await tick();
    expect(button("Ask why, change 2 of 3")).toBeTruthy();
    c.dispose();
  });

  it("opens the change the caret is at, coming from the file's text", async () => {
    const { c } = await review({ said: SAID });
    const show = (name: string) => click(within(screen.getByRole("radiogroup", { name: "Show" })).getByRole("radio", { name }));
    await show("Edit");
    caretTo("Code of a.txt", 28);
    await show("Changes");
    expect(bar().textContent).toContain("Change 3 of 3");
    expect(texts()).toEqual(["Dropping it"]);
    c.dispose();
  });

  it("asks why side by side too", async () => {
    rememberDiffLayout("split");
    const { c } = await review();
    expect(screen.getAllByRole("button", { name: /^Ask why/ })).toHaveLength(3);
    c.dispose();
  });

  it("starts a message on why a change was undone", async () => {
    const { t, c } = await live({ said: SAID });
    await click(button("Undo, change 2 of 3"));
    await click(inBar("Tell the agent why"));
    expect(within(bar()).queryByRole("button", { name: "Tell the agent why" })).toBeNull();
    expect(inBar("Put it back")).toBeTruthy();
    expect((document.activeElement as HTMLElement).tagName).toBe("TEXTAREA");
    fireEvent.change(document.activeElement!, { target: { value: "It must stay." } });
    await press({ key: "Enter" });
    const sent = JSON.stringify(params(t, "session.follow_up").concat(params(t, "session.send")));
    expect(sent).toContain("I undid this change of yours.");
    expect(sent).toContain("It must stay.");
    c.dispose();
  });

  it("names tests that are to review too", async () => {
    const d = await review({ said: SAID, prepare: (t) => {
      const list = t.handlers["review.list"]!;
      t.handlers["review.list"] = (p) => {
        const all = list(p) as { files: object[] };
        return { ...all, files: [...all.files, { path: "src/b.test.ts", change: "modified", additions: 1, deletions: 0, binary: false, too_large: false, untracked: false, changes: 1, yours: false }] };
      };
    } });
    expect(screen.getByText("Tests to review too: b.test.ts")).toBeTruthy();
    d.c.dispose();
  });

  it.each([["turned off", []], ["on a Host that keeps no reasons", undefined]])("has nothing of this %s", async (_, reasons) => {
    const { c } = await review({ prepare: (t) => {
      const file = t.handlers["review.file"]!;
      t.handlers["review.file"] = (p) => ({ ...(file(p) as object), reasons });
    } });
    expect(screen.queryByRole("button", { name: /^Ask why/ })).toBeNull();
    expect(row(1).getByText("Change 1 of 3")).toBeTruthy();
    c.dispose();
  });

  it("makes the room over a change that it takes, on both sides", () => {
    expect([0, 1].map((k) => overHeight({ k: 1, height: 90 }, k))).toEqual([34, 124]);
    // Open, its row is off the top long before its lines are.
    const change = { top: 400, bottom: 1400, over: 124 };
    expect(rowIsPast(change, 280, 20)).toBe(false);
    expect(rowIsPast(change, 300, 20)).toBe(true);
  });
});

describe("watching the agent write", () => {
  const WRITING = { tool_call_id: "w1", path: "a.txt", start: true, old_text: "line 9", append: "" };
  const writing = () => screen.queryByTestId("file-writing");
  const says = () => screen.queryByTestId("drive-strip")?.textContent ?? "";
  async function begun(more: Parameters<typeof live>[0] = {}) {
    const d = await live(more);
    await d.event("agent.user_message", { message_id: "m", blocks: [{ type: "text", text: "Go" }] });
    return d;
  }

  it("draws the lines as they come, then the change to review in their place", async () => {
    const { c, host, event, wrote } = await begun();
    await event("agent.writing", { ...WRITING, append: "ni" });
    expect(says()).toMatch(/ is writing…\s*$/);
    expect(drawnLines(CHANGES)).toEqual(expect.arrayContaining(["line 8", "line 9", "ni", "line 10"]));
    await event("agent.writing", { ...WRITING, start: false, old_text: null, append: "ne\nand a half" });
    expect(codeLines(CHANGES)).toEqual(expect.arrayContaining(["nine", "and a half"]));
    expect(host.now["a.txt"]![8]).toBe("line 9");
    await event("agent.tool_call_update", { tool_call_id: "w1", title: "Edit a.txt", status: "completed", content: null });
    expect(writing()).toBeTruthy();
    await wrote("a.txt", lines({ 2: "A", 9: "nine", 15: "B", 28: "C" }));
    expect(writing()).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Keep, change/ })).toHaveLength(4);
    c.dispose();
  });

  it.each([
    ["the edit fails", { type: "agent.tool_call_update", payload: { tool_call_id: "w1", title: null, status: "failed", content: null } }],
    ["the turn is stopped", { type: "agent.turn_complete", payload: { stop_reason: "cancelled" } }],
  ])("goes when %s", async (_, { type, payload }) => {
    const { c, event } = await begun();
    await event("agent.writing", { ...WRITING, append: "nine" });
    expect(writing()).toBeTruthy();
    await event(type, payload);
    expect(writing()).toBeNull();
    expect(codeLines(CHANGES)).not.toContain("nine");
    c.dispose();
  });

  it("shows any agent's change from the diff its call carries, before it is done", async () => {
    const { c, event } = await begun();
    const call = { tool_call_id: "x1", title: "Editing files", kind: "edit", status: "in_progress" };
    await event("agent.tool_call", { ...call, content: "--- a.txt\n+++ a.txt\n-line 9\n+nine" });
    expect(codeLines(CHANGES)).toContain("nine");
    await event("agent.tool_call_update", { ...call, status: "failed", content: null });
    expect(writing()).toBeNull();
    c.dispose();
  });

  it("writes a whole file over from the top, and what is not reached stays", async () => {
    const { c, event } = await begun();
    await event("agent.writing", { ...WRITING, old_text: null, append: "line 1\nnew" });
    expect(drawnLines(CHANGES).slice(0, 5)).toEqual(["line 1", "A", "new", "line 3", "line 4"]);
    c.dispose();
  });

  it("follows into the file being written", async () => {
    const { c, event } = await live({ open: false });
    fireEvent.change(within(screen.getByTestId("composer")).getByRole("textbox"), { target: { value: "Go" } });
    fireEvent.keyDown(within(screen.getByTestId("composer")).getByRole("textbox"), { key: "Enter" });
    await tick();
    await event("agent.user_message", { message_id: "m", blocks: [{ type: "text", text: "Go" }] });
    await event("agent.writing", { ...WRITING, path: "b.txt", append: "nine" });
    await tick();
    expect(codeLines("Changes to b.txt")).toContain("nine");
    c.dispose();
  });

  it("never covers typing, a box or an approval", async () => {
    const { c, event } = await begun();
    await click(button("Ask, change 1 of 3"));
    await event("agent.writing", { ...WRITING, append: "nine" });
    expect(writing()).toBeNull();
    expect(screen.getByRole("group", { name: /^Ask about / })).toBeTruthy();
    await press({ key: "Escape" });
    expect(writing()).toBeTruthy();
    const diffs = [{ path: "a.txt", old_text: "line 12", new_text: "twelve" }];
    await event("agent.request", { kind: "permission", request_id: "r1", title: "Edit", plan_markdown: null, options: [], tool: { tool_call_id: null, kind: "edit", text: null, command: null, diffs } });
    expect(writing()).toBeNull();
    expect(codeLines(CHANGES)).toContain("twelve");
    c.dispose();
  });
});

describe("the review bar", () => {
  it("steps through every change across files, and stops at the ends", async () => {
    const { c } = await review();
    const at = () => /Change \d of \d/.exec(bar().textContent!)![0];
    await click(inBar("Previous change"));
    expect(at()).toBe("Change 1 of 3");
    await click(inBar("Next change"));
    await click(inBar("Next change"));
    expect(at()).toBe("Change 3 of 3");
    await click(inBar("Next change"));
    expect(caretLine("Changes to b.txt")).toBe("D");
    await click(inBar("Next change"));
    expect(at()).toBe("Change 1 of 1");
    c.dispose();
  });

  it("steps back into a file at its last change, and on into one at its first, wherever they were left", async () => {
    const { c } = await review();
    await click(inBar("File 1 of 2, next file"));
    await click(inBar("Previous change"));
    expect(bar().textContent).toContain("Change 3 of 3");
    expect(caretLine()).toBe("C");
    await click(inBar("Next change"));
    // Left at its end, by hand.
    toEnd("Changes to b.txt");
    await click(inBar("Previous change"));
    await click(inBar("Next change"));
    expect(caretLine("Changes to b.txt")).toBe("D");
    c.dispose();
  });

  it("steps back into a file not opened yet at its last change", async () => {
    const { c } = await review({ open: false });
    await click(within(screen.getByTestId("review-list")).getByRole("button", { name: /b\.txt/ }));
    focusCode("Changes to b.txt");
    await press({ key: "k" });
    expect(bar().textContent).toContain("Change 3 of 3");
    expect(caretLine()).toBe("C");
    c.dispose();
  });

  it("steps back to the last change of a file as it is now, not as it was last read", async () => {
    const { c, wrote } = await review();
    await click(inBar("File 1 of 2, next file"));
    // While its tab is behind another.
    await wrote("a.txt", lines({ 2: "A", 15: "B", 28: "C", 30: "E" }));
    await click(inBar("Previous change"));
    expect(bar().textContent).toContain("Change 4 of 4");
    expect(caretLine()).toBe("E");
    c.dispose();
  });

  it("does not move the caret later for a step that found typing", async () => {
    const { c } = await review();
    const show = (name: string) => click(within(screen.getByRole("radiogroup", { name: "Show" })).getByRole("radio", { name }));
    await show("Edit");
    typeCode("Code of a.txt", "x", 0);
    await tick();
    await click(within(screen.getByTestId("review-list")).getByRole("button", { name: /b\.txt/ }));
    await click(inBar("Previous change"));
    expect(screen.queryByRole("textbox", { name: CHANGES })).toBeNull();
    await click(button("Save"));
    caretTo("Code of a.txt", 1);
    await show("Changes");
    expect(caretLine()).not.toBe("C");
    c.dispose();
  });

  it("decides on a file only once it has been read", async () => {
    const { t, c } = await review();
    const read = t.handlers["review.file"]!;
    let answer = () => {};
    t.handlers["review.file"] = (p) => new Promise((done) => (answer = () => done(read(p))));
    await click(button("Keep, change 1 of 3"));
    for (const name of ["Keep file", "Undo file"]) {
      expect(inBar(name).getAttribute("aria-disabled")).toBe("true");
      await click(inBar(name));
    }
    expect(params(t, "review.keep")).toHaveLength(1);
    expect(params(t, "review.undo")).toEqual([]);
    await act(async () => answer());
    await tick();
    await click(inBar("Keep file"));
    expect(params(t, "review.keep")[1]).toMatchObject({ file: "a.txt", seen: { kept_id: expect.any(String), now_id: expect.any(String) } });
    c.dispose();
  });

  it("keeps a file, then undoes the rest", async () => {
    const { t, c, host } = await review();
    await click(inBar("Keep file"));
    expect(left()).toEqual(["b.txt1 changeM"]);
    await click(inBar("1 to review, next file"));
    await click(inBar("More review actions"));
    await click(screen.getByRole("menuitem", { name: "Undo all" }));
    await click(within(screen.getByRole("dialog", { name: "Undo 1 file?" })).getByRole("button", { name: "Undo" }));
    expect(params(t, "review.undo")).toEqual([{ workspace_id: "w2", list_id: expect.any(String) }]);
    expect(host.now["b.txt"]).toEqual(lines());
    expect(screen.queryByTestId("review-list")).toBeNull();
    expect(within(bar()).getByTestId("review-said").textContent).toBe("Undid 1 file. Nothing left to review.");
    c.dispose();
  });

  it("does not offer to undo all while an agent works", async () => {
    const { t, c } = await review();
    const [session] = t.handlers["session.list"]!({ workspace_id: "w2" }) as object[];
    await t.feedEvent("session.changed", { session: { ...session, workspace_id: "w2", live: true, activity: "working", status: "in_progress", agent_status: "prompting" } } as never);
    await tick();
    await click(inBar("More review actions"));
    expect((screen.getByRole("menuitem", { name: /Undo all/ }) as HTMLButtonElement).disabled).toBe(true);
    c.dispose();
  });

  it("shows every change since the base when asked", async () => {
    const { c } = await review();
    await click(inBar("More review actions"));
    await click(screen.getByRole("menuitemradio", { name: "All changes" }));
    expect(drawnLines(CHANGES)).toContain("was");
    expect(screen.queryByRole("group", { name: "Change 1 of 3" })).toBeNull();
    c.dispose();
  });

  it("lists a decided file again when the agent changes it", async () => {
    const { c, wrote } = await review();
    await click(inBar("Keep file"));
    await wrote("a.txt", lines({ 2: "A", 15: "B", 28: "C", 7: "E" }));
    expect(left()).toEqual(["a.txt1 changeM", "b.txt1 changeM"]);
    c.dispose();
  });
});

describe("the review's keys", () => {
  it("keeps with Y and undoes with N, in the changes", async () => {
    const { t, c } = await review();
    focusCode(CHANGES);
    await press({ key: "y" });
    await press({ key: "n" });
    expect(params(t, "review.keep").map((p: any) => p.change.new[0])).toEqual([2]);
    expect(params(t, "review.undo").map((p: any) => p.change.new[0])).toEqual([15]);
    c.dispose();
  });

  it("takes a key on a change's button for that change", async () => {
    const { t, c } = await review();
    act(() => button("Undo, change 3 of 3").focus());
    await press({ key: "n" });
    expect(params(t, "review.undo").map((p: any) => p.change.new[0])).toEqual([28]);
    c.dispose();
  });

  it("takes none of them held down, with a modifier, in a box or while typing the file", async () => {
    const { t, c } = await review();
    focusCode(CHANGES);
    await press({ key: "y", repeat: true });
    await press({ key: "y", shiftKey: true });
    await press({ key: "a" });
    expect(screen.getByRole("group", { name: /^Ask about / })).toBeTruthy();
    await press({ key: "y" });
    await press({ key: "Escape" });
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Show" })).getByRole("radio", { name: "Edit" }));
    await tick();
    focusCode("Code of a.txt");
    await press({ key: "y" });
    await press({ key: "n" });
    expect([...params(t, "review.keep"), ...params(t, "review.undo")]).toEqual([]);
    c.dispose();
  });
});
