// Driving the agent from the Editor's code: asking about lines, notes, edits and approvals in place, and following it.
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { ZwiimClientError, type SessionSnapshot } from "@zwiim/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workbench } from "@/App";
import { FOLLOW_SETTLE_MS, FOLLOW_TABS } from "@/constants";
import { platform } from "@/lib/platform";
import { moveRequests } from "@/panels/editor/drive/requests";
import { rememberDiffLayout, rememberWelcomed } from "@/lib/prefs";
import { caretTo, codeText, codeView, typeCode } from "./code";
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
beforeEach(() => rememberWelcomed());

const MOD = platform() === "macos" ? { metaKey: true } : { ctrlKey: true };
const CODE = "Code of a.txt";
const CHANGES = "Changes to a.txt";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const composer = () => within(screen.getByTestId("composer")).getByRole("textbox", { hidden: true }) as HTMLTextAreaElement;
async function press(init: KeyboardEventInit) {
  fireEvent.keyDown(document.activeElement ?? window, init);
  await tick();
}
async function click(el: Element) {
  fireEvent.click(el);
  await tick();
}
const askKey = () => press({ key: "l", ...MOD });
const noteKey = () => press({ key: "m", shiftKey: true, ...MOD });

/** Select from line `from` to the end of line `to`. */
function selectLines(name: string, from: number, to: number) {
  act(() => {
    const view = codeView(name);
    view.dispatch({ selection: { anchor: view.state.doc.line(from).from, head: view.state.doc.line(to).to }, userEvent: "select" });
  });
}
const bar = () => screen.queryByRole("toolbar", { name: /^Lines? / });
const box = () => screen.queryByRole("group", { name: /^(Edit|Ask|Note) about / });
const asked = () => within(box()!).getByRole("textbox") as HTMLTextAreaElement;
async function say(text: string) {
  fireEvent.change(asked(), { target: { value: text } });
  fireEvent.keyDown(asked(), { key: "Enter" });
  await tick();
}
const sent = (t: FakeTransport) => t.calls.filter((c) => c.op === "session.follow_up").map((c) => c.params.blocks);
const chips = () => screen.queryAllByTestId("pending-page-block").map((c) => c.textContent);

const OLD = "@@ -2 +2 @@\n-old\n+two\n";

/** w2 in the Editor with a.txt open, its session s9 live with `patch` over an idle snapshot. */
async function drive({ content = "one\ntwo\nthree\nfour\n", patch = null as string | null, snapshot = {} as Partial<SessionSnapshot>, prepare = (_: FakeTransport) => {} } = {}) {
  const t = workbenchHost();
  const file = { content, etag: 1 };
  t.handlers["files.read"] = (p) => ({ path: p.path, content: file.content, etag: `e${file.etag}`, mtime_ms: null, readonly: false, line_ending: "lf" });
  t.handlers["files.write"] = (p) => {
    file.content = p.content;
    file.etag++;
    return { etag: `e${file.etag}`, mtime_ms: null };
  };
  t.handlers["session.follow_up"] = () => ({ outcome: "sent" });
  t.handlers["git.status"] = () => [];
  t.handlers["git.diff"] = (p) => ({
    base_commit: "b".repeat(40),
    truncated: false,
    files: patch ? [{ path: "a.txt", change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false }] : [],
    ...(p.file && patch ? { patch, whole_file: true } : {}),
  });
  prepare(t);
  const c = await mount(t, <Workbench bridge={bridge()} />);
  await click(screen.getByText("repo-w2"));
  const sub = t.sent.find((m) => m.op === "session.subscribe" && m.session_id === "s9") as { subscription_id: string } | undefined;
  let seq = 1;
  if (sub)
    await act(async () =>
      t.frame({
        type: "snapshot",
        subscription_id: sub.subscription_id,
        session_id: "s9",
        epoch: "e",
        event_seq: seq,
        snapshot: {
          status: "connected",
          live_message: null,
          tool_calls: [],
          pending_request: null,
          pending_user_message: null,
          last_error: null,
          usage: null,
          options: null,
          commands: [],
          ...snapshot,
        },
      } as never),
    );
  await click(button("Editor"));
  await click(screen.getByRole("tab", { name: /^Files/ }));
  const inView = (el: Element) => el.closest('[aria-hidden="true"], [inert], .invisible') === null;
  await click(within(screen.getAllByTestId("file-tree").find(inView)!).getAllByText("a.txt").at(-1)!);
  /** The agent writes the file. */
  const write = async (next: string) => {
    file.content = next;
    file.etag++;
    await t.feedEvent("workspace.diff_changed", { workspace_id: "w2" });
    await tick();
  };
  /** Something the session's agent does. */
  const event = async (type: string, payload: object) => {
    await act(async () => t.frame({ type: "event", subscription_id: sub!.subscription_id, event: { session_id: "s9", seq: ++seq, type, payload } } as never));
    await tick();
  };
  const turn = {
    starts: (message_id = "m") => event("agent.user_message", { message_id, blocks: [{ type: "text", text: "x" }] }),
    ends: (stop_reason = "end_turn") => event("agent.turn_complete", { stop_reason }),
  };
  /** What waits behind the running turn, as the Host lists it. */
  const queue = async (follow_ups: { follow_up_id: string; text: string }[]) => {
    await t.feedEvent("session.changed", {
      session: { ...(t.handlers["session.list"]!({ workspace_id: "w2" }) as object[])[0], workspace_id: "w2", follow_ups: follow_ups.map((f) => ({ ...f, attachments: 0 })) },
    } as never);
    await tick();
  };
  /** The session as its Host lists it. */
  const listed = async (patch: object) => {
    await t.feedEvent("session.changed", { session: { ...(t.handlers["session.list"]!({ workspace_id: "w2" }) as object[])[0], workspace_id: "w2", ...patch } } as never);
    await tick();
  };
  const detach = async () => {
    await act(async () => t.frame({ type: "detached", subscription_id: sub!.subscription_id, session_id: "s9", reason: "session_not_live" } as never));
    await tick();
  };
  return { t, c, file, write, event, turn, queue, listed, detach };
}

describe("asking about lines", () => {
  it("offers Edit, Ask, Note and Copy reference over selected lines", async () => {
    const { c } = await drive();
    expect(bar()).toBeNull();
    selectLines(CODE, 2, 3);
    expect(bar()!.getAttribute("aria-label")).toBe("Lines 2–3");
    expect(within(bar()!).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent!.trim().split(" ")[0])).toEqual([
      "Edit",
      "Ask",
      "Note",
      "Copy reference",
    ]);
    caretTo(CODE, 2);
    expect(bar()).toBeNull();
    c.dispose();
  });

  it("does not count a line the selection only reaches the start of", async () => {
    const { c } = await drive();
    act(() => codeView(CODE).dispatch({ selection: { anchor: 4, head: 8 }, userEvent: "select" }));
    expect(bar()!.getAttribute("aria-label")).toBe("Line 2");
    c.dispose();
  });

  it("asks about the selected lines in the worktree's session", async () => {
    const { t, c } = await drive();
    selectLines(CODE, 2, 3);
    await askKey();
    expect(document.activeElement).toBe(asked());
    await say("Why?");
    expect(sent(t)).toEqual([[{ type: "text", text: "Why?\n\n`a.txt`, lines 2–3:\n\n```txt\ntwo\nthree\n```" }]]);
    expect(box()).toBeNull();
    await act(() => new Promise((done) => requestAnimationFrame(done)));
    expect(document.activeElement).toBe(codeView(CODE).contentDOM);
    c.dispose();
  });

  it("takes the caret's line when nothing is selected", async () => {
    const { t, c } = await drive();
    caretTo(CODE, 3);
    await askKey();
    await say("Why?");
    expect(sent(t)[0][0].text).toContain("`a.txt`, line 3:");
    c.dispose();
  });

  it("collects notes as chips, sent with the next message", async () => {
    const { t, c } = await drive();
    selectLines(CODE, 1, 1);
    await noteKey();
    await say("Rename this");
    caretTo(CODE, 4);
    await noteKey();
    await say("Drop this");
    expect(sent(t)).toEqual([]);
    expect(chips()).toEqual(["a.txt:1", "a.txt:4"]);
    fireEvent.keyDown(composer(), { key: "Enter" });
    await tick();
    expect(sent(t)[0].map((b: { text: string }) => b.text.split("\n")[0])).toEqual(["Rename this", "Drop this"]);
    expect(chips()).toEqual([]);
    c.dispose();
  });

  it("says lines typed and not saved are not on disk yet", async () => {
    const { t, c } = await drive();
    typeCode(CODE, "!", 3);
    await askKey();
    await say("Why?");
    expect(sent(t)[0][0].text).toContain("line 1 (typed, not saved yet):\n\n```txt\none!\n```");
    c.dispose();
  });

  it("works on Changes, with removed lines marked", async () => {
    const { t, c } = await drive({ patch: OLD });
    await click(screen.getByRole("radio", { name: "Changes" }));
    selectLines(CHANGES, 2, 3);
    await askKey();
    await say("Why?");
    expect(sent(t)[0][0].text).toBe("Why?\n\n`a.txt`, line 2:\n\n```diff\n-old\n+two\n```");
    c.dispose();
  });

  it("takes the lines in a fold the selection goes over", async () => {
    const many = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
    const { t, c } = await drive({ content: ["one", "two", ...many].join("\n") + "\n", patch: OLD });
    await click(screen.getByRole("radio", { name: "Changes" }));
    selectLines(CHANGES, 1, codeView(CHANGES).state.doc.lines);
    await askKey();
    await say("Why?");
    expect(sent(t)[0][0].text).toContain("lines 1–62");
    expect(sent(t)[0][0].text).toContain("\n line 50\n");
    c.dispose();
  });

  it("keeps what was typed when the agent writes, when Ask becomes Note, and after Esc", async () => {
    const { c, write } = await drive();
    selectLines(CODE, 2, 2);
    await askKey();
    fireEvent.change(asked(), { target: { value: "Why" } });
    await write("zero\none\ntwo\nthree\nfour\n");
    expect(codeText(CODE)).toContain("zero");
    expect(asked().value).toBe("Why");
    expect(within(box()!).getByText("a.txt:3")).toBeTruthy();
    await click(within(box()!).getByRole("radio", { name: "Note" }));
    expect(asked().value).toBe("Why");
    fireEvent.keyDown(asked(), { key: "Escape" });
    await tick();
    expect(box()).toBeNull();
    expect(bar()!.getAttribute("aria-label")).toBe("Line 3");
    await askKey();
    expect(asked().value).toBe("Why");
    c.dispose();
  });

  it("offers nothing without a session, and says why", async () => {
    const { t, c } = await drive({ prepare: (t) => (t.handlers["session.list"] = () => []) });
    selectLines(CODE, 2, 2);
    expect(within(bar()!).getByRole("button", { name: /^Ask/ }).getAttribute("aria-disabled")).toBe("true");
    await askKey();
    expect(box()).toBeNull();
    expect(sent(t)).toEqual([]);
    c.dispose();
  });

  it("leaves the text in the box when sending fails", async () => {
    const { c } = await drive({
      prepare: (t) => {
        t.handlers["session.follow_up"] = () => {
          throw new Error("no agent");
        };
      },
    });
    await askKey();
    await say("Why?");
    expect(asked().value).toBe("Why?");
    expect(within(box()!).getByRole("alert").textContent).toContain("no agent");
    c.dispose();
  });

  it("leaves the file's own keys out of the box", async () => {
    const { c } = await drive({ patch: OLD });
    await askKey();
    fireEvent.keyDown(asked(), { key: "e", ...MOD });
    await tick();
    expect(box()).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: CHANGES })).toBeNull();
    c.dispose();
  });
});

describe("the lines selected, in the composer", () => {
  const chip = () => screen.queryByTestId("selected-lines")?.textContent ?? null;
  async function send(text: string) {
    fireEvent.change(composer(), { target: { value: text } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await tick();
  }

  it("shows them as one chip that follows the selection", async () => {
    const { c } = await drive();
    expect(chip()).toBeNull();
    selectLines(CODE, 2, 3);
    expect(chip()).toBe("a.txt:2–3");
    selectLines(CODE, 4, 4);
    expect(chip()).toBe("a.txt:4");
    caretTo(CODE, 1);
    expect(chip()).toBeNull();
    c.dispose();
  });

  it("waits for the mouse to be done selecting", async () => {
    const { c } = await drive();
    fireEvent.mouseDown(codeView(CODE).contentDOM, { button: 0 });
    selectLines(CODE, 2, 3);
    await tick();
    expect(chip()).toBeNull();
    expect(bar()).toBeNull();
    act(() => void window.dispatchEvent(new MouseEvent("mouseup")));
    selectLines(CODE, 2, 3);
    expect(chip()).toBe("a.txt:2–3");
    expect(bar()).toBeTruthy();
    c.dispose();
  });

  it("sends them after the text, once", async () => {
    const { t, c } = await drive();
    selectLines(CODE, 2, 2);
    await send("Make it 2");
    expect(sent(t)[0]).toEqual([
      { type: "text", text: "Make it 2" },
      { type: "text", text: "`a.txt`, line 2:\n\n```txt\ntwo\n```" },
    ]);
    expect(chip()).toBeNull();
    await send("And again");
    expect(sent(t)[1]).toEqual([{ type: "text", text: "And again" }]);
    selectLines(CODE, 3, 3);
    expect(chip()).toBe("a.txt:3");
    c.dispose();
  });

  it("stays away once removed, until other lines are selected", async () => {
    const { t, c, write } = await drive();
    selectLines(CODE, 2, 2);
    await click(button("Remove a.txt:2"));
    expect(chip()).toBeNull();
    // The same lines, moved down by the agent, are not other lines.
    await write("zero\none\ntwo\nthree\nfour\n");
    expect(chip()).toBeNull();
    await send("Hello");
    expect(sent(t)[0]).toHaveLength(1);
    selectLines(CODE, 1, 2);
    expect(chip()).toBe("a.txt:1–2");
    c.dispose();
  });

  it("does not make Send work with nothing typed", async () => {
    const { t, c } = await drive();
    selectLines(CODE, 2, 2);
    await send("");
    expect(sent(t)).toEqual([]);
    c.dispose();
  });

  it("carries nothing in the Chat view, or from another worktree", async () => {
    const { t, c } = await drive();
    selectLines(CODE, 2, 2);
    await click(screen.getByRole("radio", { name: "Chat" }));
    expect(chip()).toBeNull();
    await send("Hello");
    expect(sent(t)[0]).toHaveLength(1);
    c.dispose();
  });

  it("keeps them when sending fails", async () => {
    const { c } = await drive({
      prepare: (t) => {
        t.handlers["session.follow_up"] = () => {
          throw new Error("no agent");
        };
      },
    });
    selectLines(CODE, 2, 2);
    await send("Make it 2");
    expect(chip()).toBe("a.txt:2");
    c.dispose();
  });
});

describe("editing lines", () => {
  const editKey = () => press({ key: "i", ...MOD });
  const strip = () => screen.queryByTestId("drive-strip");
  const RESULT = "Changes to a.txt";
  const writes = (t: FakeTransport) => t.calls.filter((c) => c.op === "files.write").map((c) => [c.params.content, c.params.etag]);
  async function ask(line = 2) {
    selectLines(CODE, line, line);
    await editKey();
    await say("Make it 2");
  }

  it("sends an Edit and shows what changed, to keep", async () => {
    const { t, c, turn, write } = await drive();
    await ask();
    expect(sent(t)[0][0].text).toBe("Make it 2\n\n`a.txt`, line 2:\n\n```txt\ntwo\n```");
    await turn.starts();
    expect(strip()!.textContent).toContain("Working on “Make it 2”");
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    expect(strip()!.textContent).toContain("Changed since you asked: “Make it 2”");
    expect(codeView(RESULT).state.doc.toString()).toBe("one\ntwo\n2\nthree\nfour");
    await click(button("Keep"));
    expect(strip()).toBeNull();
    expect(codeText(CODE)).toBe("one\n2\nthree\nfour\n");
    expect(writes(t)).toEqual([]);
    c.dispose();
  });

  it("puts the lines back with Undo, keeping what was saved meanwhile", async () => {
    const { t, c, file, turn, write } = await drive();
    await ask();
    await turn.starts();
    typeCode(CODE, "!", codeText(CODE).length - 1);
    act(() => codeView(CODE).focus());
    await press({ key: "s", ...MOD });
    expect(file.content).toBe("one\ntwo\nthree\nfour!\n");
    await write("one\n2\nthree\nfour!\n");
    await turn.ends();
    await click(button("Undo"));
    expect(writes(t).at(-1)).toEqual(["one\ntwo\nthree\nfour!\n", "e3"]);
    expect(strip()).toBeNull();
    c.dispose();
  });

  it("writes nothing when the same lines changed again", async () => {
    const { t, c, turn, write } = await drive();
    await ask();
    await turn.starts();
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    await write("one\nII\nthree\nfour\n");
    expect(strip()!.textContent).toContain("These lines changed again since. Undo them in Changes.");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(writes(t)).toEqual([]);
    c.dispose();
  });

  it("undoes only its own lines when others changed after", async () => {
    const { t, c, turn, write } = await drive();
    await ask();
    await turn.starts();
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    await write("one\n2\nthree\nFOUR\n");
    expect(codeView(RESULT).state.doc.toString()).toBe("one\ntwo\n2\nthree\nFOUR");
    await click(button("Undo"));
    expect(writes(t)).toEqual([["one\ntwo\nthree\nFOUR\n", "e3"]]);
    c.dispose();
  });

  it("takes its copy when a queued Edit goes out, not when it was asked", async () => {
    const { t, c, turn, write, queue } = await drive({ prepare: (t) => (t.handlers["session.follow_up"] = () => ({ outcome: "queued" })) });
    await turn.starts();
    await ask();
    await queue([{ follow_up_id: "f1", text: sent(t)[0][0].text }]);
    expect(strip()!.textContent).toContain("Waits for the agent: “Make it 2”");
    await write("ONE\ntwo\nthree\nfour\n");
    await turn.ends();
    expect(strip()!.textContent).toContain("Waits");
    await queue([]);
    await turn.starts("f1");
    await write("ONE\n2\nthree\nfour\n");
    await turn.ends();
    await click(button("Undo"));
    expect(writes(t)).toEqual([["ONE\ntwo\nthree\nfour\n", "e3"]]);
    c.dispose();
  });

  it("drops an Edit taken out of the queue", async () => {
    const { t, c, turn, queue } = await drive({ prepare: (t) => (t.handlers["session.follow_up"] = () => ({ outcome: "queued" })) });
    await turn.starts();
    await ask();
    await queue([{ follow_up_id: "f1", text: sent(t)[0][0].text }]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await queue([]);
      expect(strip()).not.toBeNull();
      await act(async () => vi.advanceTimersByTime(10_000));
      expect(strip()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    c.dispose();
  });

  it("says so when nothing changed, or it was stopped", async () => {
    const { c, turn } = await drive();
    await ask();
    await turn.starts();
    await turn.ends();
    expect(strip()!.textContent).toContain("No change to this file");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await click(within(strip()!).getByRole("button", { name: "Close" }));
    await ask();
    await turn.starts("m2");
    await turn.ends("cancelled");
    expect(strip()!.textContent).toContain("Stopped before it finished. No change to this file");
    c.dispose();
  });

  it("names how many other files the turn changed", async () => {
    const { c, turn, write, event } = await drive();
    await ask();
    await turn.starts();
    for (const [id, path] of [["1", "a.txt"], ["2", "b.txt"], ["3", "src/c.ts"], ["4", "b.txt"]])
      await event("agent.tool_call", { tool_call_id: id, title: `Edit ${path}`, kind: "edit", status: "completed", content: null });
    await event("agent.tool_call", { tool_call_id: "5", title: "Read d.txt", kind: "read", status: "completed", content: null });
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    expect(strip()!.textContent).toContain("2 other files changed too. Undo is for this one.");
    c.dispose();
  });

  it("counts the other files a terminal command changed", async () => {
    let changed: string[] = ["mine.txt"];
    const { c, turn, write } = await drive({
      prepare: (t) => {
        const read = t.handlers["files.read"]!;
        t.handlers["files.read"] = (p) => (p.path === "a.txt" ? read(p) : { ...(read(p) as object), content: "same\n" });
        t.handlers["git.diff"] = () => ({
          base_commit: "b".repeat(40),
          truncated: false,
          files: changed.map((path) => ({ path, change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false })),
        });
      },
    });
    await ask();
    await turn.starts();
    changed = ["mine.txt", "a.txt", "b.txt", "c.txt"];
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    await tick();
    expect(strip()!.textContent).toContain("2 other files changed too. Undo is for this one.");
    c.dispose();
  });

  it("saves first when there is unsaved typing, and sends nothing if that fails", async () => {
    const { t, c, file } = await drive();
    typeCode(CODE, "!", 3);
    await editKey();
    expect(within(box()!).getByRole("button", { name: /^Save and edit/ })).toBeTruthy();
    await say("Make it 2");
    expect(file.content).toBe("one!\ntwo\nthree\nfour\n");
    expect(sent(t)[0][0].text).toContain("line 1:\n\n```txt\none!");
    typeCode(CODE, "?", 4);
    file.etag = 9;
    t.handlers["files.write"] = () => {
      throw new ZwiimClientError("file_changed", "changed");
    };
    await editKey();
    await say("Again");
    expect(sent(t)).toHaveLength(1);
    expect(asked().value).toBe("Again");
    expect(within(box()!).getByRole("alert").textContent).toBe("Your typing could not be saved, so nothing was sent.");
    c.dispose();
  });

  it("keeps the result through Chat view and back", async () => {
    const { c, turn, write } = await drive();
    await ask();
    await turn.starts();
    await write("one\n2\nthree\nfour\n");
    await click(screen.getByRole("radio", { name: "Chat" }));
    await turn.ends();
    expect(strip()).toBeNull();
    await click(button("Editor"));
    expect(strip()!.textContent).toContain("Changed since you asked");
    c.dispose();
  });
});

describe("approving an edit on the code", () => {
  const PROPOSED = "Changes to a.txt";
  const region = () => screen.queryByRole("region", { name: "Approval" });
  const inRegion = (name: string | RegExp) => within(region()!).getByRole("button", { name });
  const answers = (t: FakeTransport) => t.calls.filter((c) => c.op === "session.respond").map((c) => c.params.answer);
  const request = (diffs = [{ path: "a.txt", old_text: "two" as string | null, new_text: "2" }], request_id = "r1") => ({
    kind: "permission",
    request_id,
    title: "Edit a.txt",
    tool: { tool_call_id: "1", kind: "edit", text: null, diffs, command: null },
    plan_markdown: null,
    options: [
      { option_id: "once", name: "Allow", kind: "allow_once" },
      { option_id: "all", name: "Always allow", kind: "allow_always" },
      { option_id: "no", name: "Reject", kind: "reject_once" },
    ],
  });
  const respond = { prepare: (t: FakeTransport) => void (t.handlers["session.respond"] = () => ({})) };

  it("opens the file with the change drawn, and says nothing is written yet", async () => {
    const { t, c, turn, event } = await drive({ prepare: (t) => (t.handlers["session.respond"] = () => ({})) });
    await turn.starts();
    await click(button("Close a.txt"));
    await event("agent.request", request());
    expect(region()!.textContent).toContain("Claude Code wants to change this file. Nothing is written yet.");
    expect(within(region()!).getAllByRole("button").map((b) => b.textContent)).toEqual(["Allow", "Always allow", "Reject"]);
    expect(codeView(PROPOSED).state.doc.toString()).toBe("one\ntwo\n2\nthree\nfour");
    // The card keeps its answers, and leaves the change to the code.
    const card = screen.getByTestId("request-card");
    expect(card.textContent).toContain("The change is on the code.");
    expect(within(card).queryByTestId("permission-tool")).toBeNull();
    expect(within(card).getByRole("button", { name: "Allow" })).toBeTruthy();
    await click(inRegion("Allow"));
    expect(answers(t)).toEqual([{ option_id: "once" }]);
    c.dispose();
  });

  it("answers once, from the strip or the card", async () => {
    let done = () => {};
    const { t, c, turn, event } = await drive({
      prepare: (t) => (t.handlers["session.respond"] = () => new Promise((ok) => (done = () => ok({})))),
    });
    await turn.starts();
    await event("agent.request", request());
    await click(inRegion("Allow"));
    await click(within(screen.getByTestId("request-card")).getByRole("button", { name: "Reject" }));
    await click(inRegion("Reject"));
    expect(answers(t)).toEqual([{ option_id: "once" }]);
    await act(async () => done());
    await tick();
    expect(screen.getByTestId("approval-receipt").textContent).toContain("Allowed");
    c.dispose();
  });

  it("says why when an answer fails, and takes another", async () => {
    const { t, c, turn, event } = await drive({
      prepare: (t) => {
        t.handlers["session.respond"] = () => {
          throw new Error("gone");
        };
      },
    });
    await turn.starts();
    await event("agent.request", request());
    await click(inRegion("Allow"));
    expect(within(region()!).getByRole("alert").textContent).toContain("gone");
    await click(inRegion("Reject"));
    expect(answers(t)).toHaveLength(2);
    c.dispose();
  });

  it("goes back to the file when it is answered elsewhere", async () => {
    const { c, turn, event } = await drive(respond);
    await turn.starts();
    await event("agent.request", request());
    await event("agent.request_resolved", { request_id: "r1" });
    expect(region()).toBeNull();
    expect(codeText(CODE)).toBe("one\ntwo\nthree\nfour\n");
    c.dispose();
  });

  it("draws one that cannot be placed as its own lines", async () => {
    const { c, turn, event } = await drive(respond);
    await turn.starts();
    await event("agent.request", request([{ path: "a.txt", old_text: "t", new_text: "T" }]));
    expect(codeView(PROPOSED).state.doc.toString()).toBe("t\nT");
    expect(screen.getByText("Shown apart: these lines were not found once in the file")).toBeTruthy();
    c.dispose();
  });

  it("shows a new file that is not on disk yet", async () => {
    const { c, t, turn, event } = await drive(respond);
    const read = t.handlers["files.read"]!;
    t.handlers["files.read"] = (p) => {
      if (p.path === "new.txt") throw new ZwiimClientError("not_found", "no such file");
      return read(p);
    };
    await turn.starts();
    await event("agent.request", request([{ path: "new.txt", old_text: null, new_text: "hi\n" }]));
    expect(codeView("Changes to new.txt").state.doc.toString()).toBe("hi");
    c.dispose();
  });

  it("steps through an approval of several files", async () => {
    const { c, turn, event } = await drive(respond);
    await turn.starts();
    await event("agent.request", request([{ path: "a.txt", old_text: "two", new_text: "2" }, { path: "b.txt", old_text: "one", new_text: "1" }]));
    expect(region()!.textContent).toContain("File 1 of 2");
    await click(inRegion("Next file"));
    expect(region()!.textContent).toContain("File 2 of 2");
    expect(codeView("Changes to b.txt").state.doc.toString()).toBe("one\n1\ntwo\nthree\nfour");
    c.dispose();
  });

  it("leaves unsaved typing on screen, and shows the change when asked", async () => {
    const { c, turn, event } = await drive(respond);
    await turn.starts();
    typeCode(CODE, "!", 3);
    await event("agent.request", request());
    expect(codeText(CODE)).toBe("one!\ntwo\nthree\nfour\n");
    await click(inRegion("Show the change"));
    expect(codeView(PROPOSED).state.doc.toString()).toBe("one\ntwo\n2\nthree\nfour");
    await click(inRegion("Back to your typing"));
    expect(codeText(CODE)).toBe("one!\ntwo\nthree\nfour\n");
    c.dispose();
  });

  it("leaves another file with unsaved typing on screen; the card shows the change", async () => {
    const { c, turn, event } = await drive(respond);
    await turn.starts();
    typeCode(CODE, "!", 3);
    await event("agent.request", request([{ path: "b.txt", old_text: "two", new_text: "2" }]));
    expect(region()).toBeNull();
    expect(codeText(CODE)).toContain("one!");
    await click(within(screen.getByTestId("request-card")).getByRole("button", { name: "Show the change" }));
    expect(codeView("Changes to b.txt").state.doc.toString()).toContain("2");
    c.dispose();
  });

  it("does not take away an open box", async () => {
    const { c, turn, event } = await drive(respond);
    await turn.starts();
    await askKey();
    await event("agent.request", request());
    expect(box()).toBeTruthy();
    expect(document.activeElement).toBe(asked());
    expect(inRegion("Show the change")).toBeTruthy();
    c.dispose();
  });

  it("leaves the browser tab showing", async () => {
    const { c, turn, event } = await drive(respond);
    await turn.starts();
    await press({ key: "b", shiftKey: true, ...MOD });
    await event("agent.request", request());
    expect(region()).toBeNull();
    await click(within(screen.getByTestId("request-card")).getByRole("button", { name: "Show the change" }));
    expect(region()).toBeTruthy();
    c.dispose();
  });

  it("does nothing for a command, or a file outside the worktree", async () => {
    const { c, turn, event } = await drive(respond);
    await turn.starts();
    await event("agent.request", request([], "r1"));
    expect(region()).toBeNull();
    await event("agent.request", request([{ path: "<path>", old_text: "a", new_text: "b" }], "r2"));
    expect(region()).toBeNull();
    expect(screen.queryByRole("button", { name: "Show the change" })).toBeNull();
    c.dispose();
  });

  it("does not take number keys in the code as an answer", async () => {
    const { t, c, turn, event } = await drive(respond);
    await turn.starts();
    await event("agent.request", request());
    act(() => codeView(PROPOSED).focus());
    await press({ key: "1" });
    await press({ key: "Enter" });
    expect(answers(t)).toEqual([]);
    c.dispose();
  });
});

describe("following the agent", () => {
  const follow = () => screen.queryByRole("button", { name: "Follow Claude Code" });
  const on = () => follow()?.getAttribute("aria-pressed") === "true";
  const tabs = () => within(screen.getByRole("navigation", { name: "Open files" })).getAllByRole("button", { name: /\.txt$/ }).filter((b) => !b.getAttribute("aria-label")).map((b) => b.textContent);
  const shown = () => screen.getByRole("navigation", { name: "Open files" }).querySelector('[aria-current="page"]')?.textContent;
  let calls = 0;
  type Event = Awaited<ReturnType<typeof drive>>["event"];
  const edits = (event: Event, path: string) =>
    event("agent.tool_call", { tool_call_id: `c${++calls}`, title: `Edit ${path}`, kind: "edit", status: "in_progress", content: null });
  const settle = () => act(() => new Promise((done) => setTimeout(done, FOLLOW_SETTLE_MS + 50)));
  async function message(text = "Go on") {
    fireEvent.change(composer(), { target: { value: text } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await tick();
  }
  /** Following, a.txt open by hand and a turn running. */
  async function working(more: Parameters<typeof drive>[0] = {}) {
    const d = await drive(more);
    await message();
    await d.turn.starts();
    return d;
  }

  it("opens the file the agent edits, and shows its button only while the agent works", async () => {
    const { c, turn, event } = await drive();
    expect(follow()).toBeNull();
    await message();
    await turn.starts();
    expect(on()).toBe(true);
    composer().focus();
    await edits(event, "b.txt");
    expect(shown()).toBe("b.txt");
    expect(document.activeElement).toBe(composer());
    await turn.ends();
    expect(follow()).toBeNull();
    c.dispose();
  });

  it("shows the lines that changed as they are written", async () => {
    const many = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`);
    const { c, event, write } = await working({ content: many.join("\n") + "\n" });
    await edits(event, "a.txt");
    many[59] = "sixty";
    await write(many.join("\n") + "\n");
    expect(codeView(CODE).state.doc.lineAt(codeView(CODE).state.selection.main.head).text).toBe("sixty");
    c.dispose();
  });

  it.each<[string, () => void]>([
    ["a press", () => fireEvent.pointerDown(codeView(CODE).contentDOM)],
    ["a scroll", () => fireEvent.wheel(codeView(CODE).contentDOM)],
    ["a key", () => fireEvent.keyDown(codeView(CODE).contentDOM, { key: "ArrowDown" })],
  ])("stops with %s in the code", async (_, act_) => {
    const { c, event } = await working();
    act_();
    await tick();
    expect(on()).toBe(false);
    await edits(event, "b.txt");
    expect(shown()).toBe("a.txt");
    await click(follow()!);
    expect(shown()).toBe("b.txt");
    c.dispose();
  });

  it("stops when a file is opened by hand, and comes back with a message", async () => {
    const { c, turn, event } = await working();
    await edits(event, "b.txt");
    await click(within(screen.getByRole("navigation", { name: "Open files" })).getByText("a.txt"));
    expect(on()).toBe(false);
    await turn.ends();
    await message("More");
    await turn.starts("m2");
    expect(on()).toBe(true);
    c.dispose();
  });

  it("does not come back with an Edit from the code", async () => {
    const { c, turn } = await drive();
    selectLines(CODE, 2, 2);
    fireEvent.pointerDown(codeView(CODE).contentDOM);
    await press({ key: "i", ...MOD });
    await say("Make it 2");
    await turn.starts();
    expect(on()).toBe(false);
    c.dispose();
  });

  it("holds while a box is open", async () => {
    const { c, event } = await working();
    await askKey();
    await edits(event, "b.txt");
    expect(shown()).toBe("a.txt");
    c.dispose();
  });

  it("holds while the file has unsaved typing", async () => {
    const { c, event } = await working();
    typeCode(CODE, "!", 3);
    await edits(event, "b.txt");
    expect(shown()).toContain("a.txt");
    c.dispose();
  });

  it("leaves the browser tab showing", async () => {
    const { c, event } = await working();
    await press({ key: "b", shiftKey: true, ...MOD });
    await edits(event, "b.txt");
    expect(shown()).toBe("Browser");
    c.dispose();
  });

  it("changes file at most once in a while, and ends on the last", async () => {
    const { c, event } = await working();
    await edits(event, "b.txt");
    await edits(event, "c.txt");
    await edits(event, "d.txt");
    expect(shown()).toBe("b.txt");
    await settle();
    expect(shown()).toBe("d.txt");
    c.dispose();
  });

  it("keeps a tab for each file that changed, but only so many", async () => {
    const { c, event } = await working();
    await edits(event, "b.txt");
    await edits(event, "c.txt");
    await settle();
    expect(tabs()).toEqual(["a.txt", "b.txt", "c.txt"]);
    for (let i = 0; i < FOLLOW_TABS; i++) await edits(event, `n${i}.txt`);
    await settle();
    expect(tabs()).toEqual(["a.txt", ...Array.from({ length: FOLLOW_TABS }, (_, i) => `n${i}.txt`)]);
    c.dispose();
    // Many files, each opened, and two real waits.
  }, 20_000);

  /** The files on disk, changed with a terminal command: no edit call says so. */
  function disk() {
    const now: Record<string, string> = { "a.txt": "one\ntwo\n", "b.txt": lines(40), "c.txt": "c\n" };
    const base = { ...now };
    const prepare = (t: FakeTransport) => {
      t.handlers["files.read"] = (p) => ({ path: p.path, content: now[p.path], etag: now[p.path], mtime_ms: null, readonly: false, line_ending: "lf" });
      t.handlers["git.diff"] = (p) => ({
        base_commit: "b".repeat(40),
        truncated: false,
        files: Object.keys(now)
          .filter((path) => now[path] !== base[path])
          .map((path) => ({ path, change: "modified", additions: 1, deletions: 1, binary: false, too_large: false, untracked: false })),
        ...(p.file ? { patch: patchOf(p.file), whole_file: true } : {}),
      });
    };
    const patchOf = (path: string) => {
      const [was, is] = [base[path]!.split("\n"), now[path]!.split("\n")];
      const at = is.findIndex((l, i) => l !== was[i]);
      return at < 0 ? "" : `@@ -${at + 1} +${at + 1} @@\n-${was[at]}\n+${is[at]}\n`;
    };
    const run = async (t: FakeTransport, changes: Record<string, string>) => {
      Object.assign(now, changes);
      await t.feedEvent("workspace.diff_changed", { workspace_id: "w2" });
      await tick();
      await tick();
    };
    return { prepare, run };
  }
  const lines = (n: number, at = 0, text = "") => Array.from({ length: n }, (_, i) => (i + 1 === at ? text : `line ${i + 1}`)).join("\n") + "\n";
  const place = () => screen.queryByTestId("follow-place")?.textContent;

  it("goes to files a terminal command changed, with a tab for each", async () => {
    const { prepare, run } = disk();
    const { t, c } = await working({ prepare });
    await run(t, { "b.txt": lines(40, 30, "x"), "c.txt": "C\n" });
    expect(tabs()).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(shown()).toBe("c.txt");
    c.dispose();
  });

  it("sees a file change again when its counts are the same, and says which line", async () => {
    const { prepare, run } = disk();
    const { t, c } = await working({ prepare });
    await run(t, { "b.txt": lines(40, 30, "x") });
    await run(t, { "c.txt": "C\n" });
    await settle();
    expect(shown()).toBe("c.txt");
    await run(t, { "b.txt": lines(40, 30, "y") });
    await settle();
    expect(shown()).toBe("b.txt");
    expect(place()).toBe("b.txt:30");
    c.dispose();
  });

  it("leaves alone what had changed before the turn", async () => {
    const { prepare, run } = disk();
    const { t, c, turn } = await drive({ prepare });
    await run(t, { "b.txt": lines(40, 3, "mine") });
    await message();
    await turn.starts();
    await run(t, { "c.txt": "C\n" });
    expect(tabs()).toEqual(["a.txt", "c.txt"]);
    c.dispose();
  });

  it("does not go to a terminal's change once the person is in the code", async () => {
    const { prepare, run } = disk();
    const { t, c } = await working({ prepare });
    fireEvent.wheel(codeView(CODE).contentDOM);
    await tick();
    await run(t, { "b.txt": lines(40, 30, "x") });
    expect(shown()).toBe("a.txt");
    expect(place()).toBe("b.txt:30");
    c.dispose();
  });

  it("sees what changed just as the turn ended", async () => {
    const { prepare, run } = disk();
    const { t, c, turn } = await working({ prepare });
    await turn.ends();
    await run(t, { "b.txt": lines(40, 30, "x") });
    expect(shown()).toBe("b.txt");
    c.dispose();
  });
});

describe("what a review of Drive found", () => {
  const strip = () => screen.queryByTestId("drive-strip");
  const nav = () => within(screen.getByRole("navigation", { name: "Open files" }));
  const shown = () => screen.getByRole("navigation", { name: "Open files" }).querySelector('[aria-current="page"]')?.textContent;
  const writes = (t: FakeTransport) => t.calls.filter((c) => c.op === "files.write").map((c) => c.params.content);
  const answers = (t: FakeTransport) => t.calls.filter((c) => c.op === "session.respond");
  const respond = (t: FakeTransport) => void (t.handlers["session.respond"] = () => ({}));
  const request = (diffs: { path: string; old_text: string | null; new_text: string }[] = [{ path: "a.txt", old_text: "two", new_text: "2" }]) => ({
    kind: "permission", request_id: "r1", title: "Edit", plan_markdown: null,
    tool: { tool_call_id: "1", kind: "edit", text: null, diffs, command: null },
    options: [{ option_id: "once", name: "Allow", kind: "allow_once" }, { option_id: "no", name: "Reject", kind: "reject_once" }],
  });
  const frame = () => act(() => new Promise((done) => requestAnimationFrame(done)));
  async function message() {
    fireEvent.change(composer(), { target: { value: "Go on" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await tick();
  }
  let calls = 0;
  const editCall = (path: string) => ({ tool_call_id: `r${++calls}`, title: `Edit ${path}`, kind: "edit", status: "in_progress", content: null });
  async function edit(line: number, text = "Make it so") {
    selectLines(CODE, line, line);
    await press({ key: "i", ...MOD });
    await say(text);
  }

  it.each(["1", "Enter", "Escape"])("takes no %s meant for the code as an answer when a proposal comes", async (key) => {
    const { t, c, turn, event } = await drive({ prepare: respond });
    await turn.starts();
    act(() => codeView(CODE).focus());
    await event("agent.request", request());
    expect(document.activeElement).toBe(codeView(CHANGES).contentDOM);
    await press({ key });
    act(() => (document.activeElement as HTMLElement).blur());
    fireEvent.keyDown(document.body, { key });
    await tick();
    expect(answers(t)).toEqual([]);
    c.dispose();
  });

  it("never closes a tab with typing that Follow opened", async () => {
    const { c, turn, event } = await drive();
    await message();
    await turn.starts();
    await event("agent.tool_call", editCall("b.txt"));
    expect(shown()).toBe("b.txt");
    await click(screen.getByRole("radio", { name: "Chat" }));
    await click(within(screen.getByRole("navigation", { name: "Open tabs" })).getByText("b.txt"));
    await click(button("Edit"));
    fireEvent.change(screen.getByLabelText("File text"), { target: { value: "mine" } });
    await tick();
    await click(within(screen.getByRole("navigation", { name: "Open tabs" })).getByText("a.txt"));
    await event("agent.tool_call", editCall("c.txt"));
    await click(button("Editor"));
    await act(() => new Promise((done) => setTimeout(done, FOLLOW_SETTLE_MS + 50)));
    expect(nav().getByText("b.txt")).toBeTruthy();
    c.dispose();
  });

  it("keeps an edit outside the worktree in sight on the card", async () => {
    const { c, turn, event } = await drive({ prepare: respond });
    await turn.starts();
    await event("agent.request", request([{ path: "a.txt", old_text: "two", new_text: "2" }, { path: "<path>", old_text: "root", new_text: "evil" }]));
    expect(screen.getByRole("region", { name: "Approval" }).textContent).toContain("It would do more than this");
    expect(within(screen.getByTestId("request-card")).getByTestId("permission-tool").textContent).toContain("evil");
    c.dispose();
  });

  it("asks about the lines it was opened on, whatever the agent changes", async () => {
    const many = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`);
    const { c, turn, write } = await drive({ content: many.join("\n") + "\n" });
    selectLines(CODE, 2, 3);
    await message();
    await turn.starts();
    await askKey();
    many[59] = "sixty";
    await write(many.join("\n") + "\n");
    expect(box()!.getAttribute("aria-label")).toBe("Ask about lines 2–3");
    c.dispose();
  });

  it("keeps the lines and the focus side by side when the agent writes", async () => {
    const wide = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width: 700, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) }));
    const { c, write } = await drive({ patch: OLD });
    await click(screen.getByRole("radio", { name: "Changes" }));
    await click(button("Side by side"));
    const now = "a.txt now";
    selectLines(now, 1, 3);
    await askKey();
    composer().focus();
    await write("one\ntwo\nthree\nfour\nfive\n");
    expect(box()!.getAttribute("aria-label")).toBe("Ask about lines 1–3");
    expect(document.activeElement).toBe(composer());
    wide.mockRestore();
    rememberDiffLayout("unified");
    c.dispose();
  });

  it("takes back both of two Edits on one file", async () => {
    let outcome = "sent";
    const { t, c, turn, write, queue } = await drive({ prepare: (t) => (t.handlers["session.follow_up"] = () => ({ outcome })) });
    await edit(2);
    await turn.starts();
    outcome = "queued";
    await edit(4, "And this");
    await queue([{ follow_up_id: "f1", text: sent(t)[1][0].text }]);
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    await queue([]);
    await turn.starts("f1");
    await write("one\n2\nthree\n4\n");
    await turn.ends();
    await click(button("Undo"));
    expect(writes(t)).toEqual(["one\ntwo\nthree\nfour\n"]);
    c.dispose();
  });

  it("ends an Edit whose agent went away, and lets one that runs be closed", async () => {
    const { c, turn, detach } = await drive();
    await edit(2);
    await turn.starts();
    expect(within(strip()!).getByRole("button", { name: "Close" })).toBeTruthy();
    await detach();
    expect(strip()!.textContent).toContain("Stopped before it finished. No change to this file");
    c.dispose();
  });

  it("sees an Edit through while another session is on screen", async () => {
    const { c, turn, write, listed } = await drive();
    await edit(2);
    await turn.starts();
    await listed({ status: "in_progress", live: true });
    await click(button("New session"));
    expect(strip()).not.toBeNull();
    await write("one\n2\nthree\nfour\n");
    expect(strip()!.textContent).toContain("Working on");
    await listed({ status: "pending_review", live: true });
    expect(strip()!.textContent).toContain("Changed since you asked");
    c.dispose();
  });

  it("says the lines are back when the person put them back", async () => {
    const { c, turn, write } = await drive();
    await edit(2);
    await turn.starts();
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    await write("one\ntwo\nthree\nfour\n");
    expect(strip()!.textContent).toContain("The lines are back as they were.");
    c.dispose();
  });

  it("judges the result by the file as the turn left it, however late that is read", async () => {
    const { c, file, turn } = await drive();
    await edit(2);
    await turn.starts();
    // Written, and the feed has not said so yet.
    file.content = "one\n2\nthree\nfour\n";
    file.etag++;
    await turn.ends();
    expect(strip()!.textContent).toContain("Changed since you asked");
    c.dispose();
  });

  it("holds Undo while typing is not saved", async () => {
    const { t, c, turn, write } = await drive();
    await edit(2);
    await turn.starts();
    typeCode(CODE, "!", 3);
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    await click(within(screen.getByTestId("agent-edit-banner")).getByRole("button", { name: /^Keep/ }));
    await click(button("Undo"));
    expect(writes(t)).toEqual([]);
    c.dispose();
  });

  it("leaves the caret where it was once a proposal is answered", async () => {
    const { c, turn, event } = await drive({ prepare: respond });
    await turn.starts();
    caretTo(CODE, 4);
    await event("agent.request", request());
    await event("agent.request_resolved", { request_id: "r1" });
    expect(codeView(CODE).state.doc.lineAt(codeView(CODE).state.selection.main.head).number).toBe(4);
    c.dispose();
  });

  it("goes on following after an answer on the strip", async () => {
    const { c, turn, event } = await drive({ prepare: respond });
    await message();
    await turn.starts();
    await event("agent.request", request());
    const allow = within(screen.getByRole("region", { name: "Approval" })).getByRole("button", { name: "Allow" });
    fireEvent.pointerDown(allow);
    await click(allow);
    expect(button("Follow Claude Code").getAttribute("aria-pressed")).toBe("true");
    c.dispose();
  });

  it("says where the lines are once the typing over them is saved", async () => {
    const { t, c } = await drive({ patch: OLD });
    typeCode(CODE, "zero\n", 0);
    await click(screen.getByRole("radio", { name: "Changes" }));
    selectLines(CHANGES, 4, 4);
    await press({ key: "i", ...MOD });
    await say("Make it so");
    expect(sent(t)[0][0].text).toContain("`a.txt`, line 4:\n\n```txt\nthree");
    c.dispose();
  });

  it("does not offer lines again that the agent changed after they were sent", async () => {
    const { c, write } = await drive();
    selectLines(CODE, 2, 2);
    await click(button("Remove a.txt:2"));
    await write("one\ntwo!\nthree\nfour\n");
    expect(screen.queryByTestId("selected-lines")).toBeNull();
    c.dispose();
  });

  it("says the change is on the code only while it is, and shows it over typing when the card is asked", async () => {
    const { c, turn, event } = await drive({ prepare: respond });
    await turn.starts();
    typeCode(CODE, "!", 3);
    await event("agent.request", request());
    const card = within(screen.getByTestId("request-card"));
    expect(card.getByTestId("permission-tool")).toBeTruthy();
    await click(card.getByRole("button", { name: "Show the change" }));
    expect(codeView(CHANGES)).toBeTruthy();
    expect(screen.getByTestId("request-card").textContent).toContain("The change is on the code.");
    c.dispose();
  });

  it("stops for a file opened by hand that Follow had been to", async () => {
    const { c, turn, event } = await drive();
    await message();
    await turn.starts();
    await event("agent.tool_call", editCall("b.txt"));
    await click(nav().getByText("a.txt"));
    await turn.ends();
    await message();
    await turn.starts("m2");
    expect(button("Follow Claude Code").getAttribute("aria-pressed")).toBe("true");
    await click(nav().getByText("b.txt"));
    expect(button("Follow Claude Code").getAttribute("aria-pressed")).toBe("false");
    c.dispose();
  });

  it("keeps an Edit with its file when that is renamed", async () => {
    const { c, turn, write } = await drive();
    await edit(2);
    await turn.starts();
    act(() => moveRequests(c, "w2", (path) => (path === "a.txt" ? "z.txt" : null)));
    expect(strip()).toBeNull();
    act(() => moveRequests(c, "w2", (path) => (path === "z.txt" ? "a.txt" : null)));
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    expect(strip()!.textContent).toContain("Changed since you asked");
    c.dispose();
  });

  it("has no bar over a proposal's lines", async () => {
    const { c, turn, event, write } = await drive({ prepare: respond });
    await edit(2);
    await turn.starts();
    await write("one\n2\nthree\nfour\n");
    await turn.ends();
    selectLines(CHANGES, 1, 1);
    expect(bar()).toBeTruthy();
    await turn.starts("m2");
    await event("agent.request", request([{ path: "a.txt", old_text: "three", new_text: "3" }]));
    selectLines(CHANGES, 1, 1);
    expect(bar()).toBeNull();
    c.dispose();
  });

  it("leaves focus in the Explorer's drawer when the agent goes to another file", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 800 });
    const { c, turn, event } = await drive();
    await message();
    await turn.starts();
    await click(screen.getByRole("tab", { name: /^Search/ }));
    await frame();
    const field = within(screen.getByRole("dialog", { name: "Explorer" })).getAllByRole("textbox")[0]!;
    field.focus();
    await event("agent.tool_call", editCall("b.txt"));
    await frame();
    expect(document.activeElement).toBe(field);
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
    c.dispose();
  });
});
