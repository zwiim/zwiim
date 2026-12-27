// Driving the agent from the code: what it is told about selected lines.
import type { AgentRequest, SessionView, ToolCall } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import { QUOTED_CHARS } from "@/constants";
import { editedFile, editedFiles } from "@/panels/editor/drive/follow";
import { proposalFor, proposalLines, proposedFiles } from "@/panels/editor/drive/proposal";
import { rebase } from "@/panels/editor/drive/merge";
import { linesText, reference, type Lines } from "@/panels/editor/drive/lines";

const row = (kind: "ctx" | "add" | "del") => (text: string) => ({ kind, text });
const ctx = row("ctx");
const lines = (more: Partial<Lines> = {}): Lines => ({ path: "a.ts", from: 8, to: 9, saved: true, rows: [ctx("x"), ctx("y")], ...more });

describe("selected lines, as the agent gets them", () => {
  it("names one line or a range", () => {
    expect(reference({ path: "src/limits.ts", from: 8, to: 8 })).toBe("src/limits.ts:8");
    expect(reference({ path: "src/limits.ts", from: 8, to: 12 })).toBe("src/limits.ts:8–12");
  });

  it("puts what is asked first, then where, then the lines", () => {
    expect(linesText(lines(), "Why?")).toBe("Why?\n\n`a.ts`, lines 8–9:\n\n```ts\nx\ny\n```");
    expect(linesText(lines({ to: 8, rows: [ctx("x")] }))).toBe("`a.ts`, line 8:\n\n```ts\nx\n```");
  });

  it("fences lines that hold a fence with a longer one", () => {
    expect(linesText(lines({ path: "a.md", rows: [ctx("```"), ctx("````")] }))).toBe("`a.md`, lines 8–9:\n\n`````md\n```\n````\n`````");
  });

  it("marks removed and added lines when there are any", () => {
    expect(linesText(lines({ rows: [row("del")("old"), row("add")("new"), ctx("kept")] }))).toBe(
      "`a.ts`, lines 8–9:\n\n```diff\n-old\n+new\n kept\n```",
    );
  });

  it("says when the lines are not saved", () => {
    expect(linesText(lines({ saved: false }))).toContain("`a.ts`, lines 8–9 (typed, not saved yet):");
  });

  it("sends only the range when there is too much to quote", () => {
    expect(linesText(lines({ from: 1, to: 5000, rows: [ctx("x".repeat(QUOTED_CHARS + 1))] }), "Why?")).toBe(
      "Why?\n\n`a.ts`, lines 1–5000. Too long to quote: read them in the file.",
    );
  });
});

describe("a change moved onto a newer text", () => {
  it.each<[string, string, string, string, string | null]>([
    ["changed elsewhere", "a\nb\nc\nd\n", "a\nB\nc\nd\n", "a\nb\nc\nD\n", "a\nB\nc\nD\n"],
    ["lines put in above", "a\nb\n", "a\nB\n", "x\ny\na\nb\n", "x\ny\na\nB\n"],
    ["the same line", "a\nb\n", "a\nB\n", "a\nX\n", null],
    ["lines put in at one place", "a\n", "a\nx\n", "a\ny\n", null],
    ["the very same change", "a\nb\n", "a\nB\n", "a\nB\n", "a\nB\n"],
    ["nothing changed since", "a\nb", "A\nb", "a\nb", "A\nb"],
    ["the last newline", "a\nb", "a\nb\n", "A\nx\nb", "A\nx\nb\n"],
    ["Windows line endings", "a\r\nb\r\nc\r\n", "A\r\nb\r\nc\r\n", "a\r\nb\r\nC\r\n", "A\r\nb\r\nC\r\n"],
    ["an emptied file", "", "a\n", "", "a\n"],
  ])("%s", (_, base, mine, theirs, out) => expect(rebase(base, mine, theirs)).toBe(out));
});

describe("an edit the agent proposes", () => {
  const edit = (old_text: string | null, new_text: string | null) => ({ path: "a.ts", old_text, new_text });

  it("is placed where its old text is, several in order", () => {
    expect(proposalFor("a\nb\nc\n", [edit("b", "B"), edit("B\nc", "B\nC")])).toEqual({ kind: "placed", text: "a\nB\nC\n" });
  });

  it.each([
    ["is there twice", "b\nb\n", edit("b", "B")],
    ["is not there", "a\n", edit("b", "B")],
    ["was cut short", "a\n", edit("a\n…", "B")],
    ["becomes a text cut short", "a\n", edit("a", "B\n…")],
    ["is in a file that is not there", null, edit("a", "B")],
    ["names no place", "a\n", edit("", "B")],
  ])("is set apart when its old text %s", (_, file, diff) => {
    expect(proposalFor(file, [diff])).toEqual({ kind: "apart", diffs: [diff] });
  });

  it("takes no old text as the whole file, new or written over", () => {
    expect(proposalFor(null, [edit(null, "x\n")])).toEqual({ kind: "placed", text: "x\n" });
    expect(proposalFor("a\n", [edit(null, "x\n")])).toEqual({ kind: "placed", text: "x\n" });
  });

  it("matches a Windows file by its lines, and tints only what changes", () => {
    const proposal = proposalFor("a\r\nb\r\nc\r\n", [edit("a\nb", "a\nB")]);
    expect(proposalLines("a\r\nb\r\nc\r\n", proposal).map((l) => l.kind + l.text)).toEqual(["ctxa", "delb", "addB", "ctxc"]);
  });

  it("gives lines set apart no numbers", () => {
    expect(proposalLines("a\n", proposalFor("a\n", [edit("b", "B")]))).toEqual([
      { kind: "del", text: "b", old: null, new: null },
      { kind: "add", text: "B", old: null, new: null },
    ]);
  });

  it("names the worktree's files once each, and none outside it", () => {
    const request = (diffs: { path: string | null; old_text: null; new_text: string }[]) =>
      ({ kind: "permission", request_id: "r", title: null, plan_markdown: null, options: [], tool: { tool_call_id: null, kind: "edit", text: null, command: null, diffs } }) as AgentRequest;
    const to = (path: string | null) => ({ path, old_text: null, new_text: "x" });
    const at = { name: "w", display_path: "~/w" };
    expect(proposedFiles(request([to("a.ts"), to("src/b.ts"), to("a.ts"), to("<path>"), to(null), to("../c.ts")]), at)).toEqual(["a.ts", "src/b.ts"]);
    expect(proposedFiles(null, at)).toEqual([]);
  });
});

describe("the file the agent edits", () => {
  const at = { name: "w", display_path: "~/w" };
  const call = (id: string, title: string, kind: string, content: string | null = null): ToolCall => ({ tool_call_id: id, title, kind, status: "in_progress", content });
  const view = (...calls: ToolCall[]) =>
    ({ agentStatus: "prompting", live: { userMessage: null, message: null, toolCalls: Object.fromEntries(calls.map((c) => [c.tool_call_id, c])) } }) as unknown as SessionView;

  it("is the newest edit's, from Claude's title or Codex's diff", () => {
    expect(editedFile(view(call("1", "Edit src/a.ts", "edit"), call("2", "Write b.ts", "edit")), at)).toBe("b.ts");
    expect(editedFile(view(call("1", "Editing files", "edit", "--- src/c.ts\n+++ src/c.ts\n-a\n+b")), at)).toBe("src/c.ts");
  });

  it("is not one only read, run or outside the worktree", () => {
    const calls = [call("1", "Read a.ts", "read"), call("2", "`sed -i s/a/b/ a.ts`", "execute"), call("3", "Edit /etc/hosts", "edit"), call("4", "Editing files", "edit")];
    expect(editedFile(view(...calls), at)).toBeNull();
    expect(editedFiles(view(...calls), at)).toEqual([]);
  });

  it("is none once the turn is over", () => {
    expect(editedFile({ ...view(call("1", "Edit a.ts", "edit")), agentStatus: "connected" }, at)).toBeNull();
  });
});
