import { describe, expect, it, vi } from "vitest";
import type { FoundFiles } from "@zwiim/sdk";
import { shortcut, type ShortcutId } from "@/lib/shortcuts";
import {
  actionRows,
  ALL_LIMIT,
  chatRows,
  fileRows,
  groupsFor,
  matchText,
  modelGroups,
  settingRows,
  worktreeRows,
  type ChatSource,
  type Row,
} from "@/panels/palette/providers";
import type { SearchHit } from "@/settings/search";

vi.mock("@/lib/platform", async (original) => {
  const real = await original<typeof import("@/lib/platform")>();
  return { ...real, platform: () => "macos" as const };
});

const chat = (sessionId: string, title: string, updatedAt: string, extra: Partial<ChatSource> = {}): ChatSource => ({
  workspaceId: "w1",
  sessionId,
  title,
  where: "pune",
  updatedAt,
  state: "idle",
  ...extra,
});

describe("matchText", () => {
  it("matches loosely, marks what matched, and drops what does not", () => {
    expect(matchText("", "Anything")).toEqual({ score: 1, marks: [] });
    expect(matchText("sid", "Show or hide sidebar")?.marks.length).toBe(3);
    expect(matchText("zzz", "Show or hide sidebar")).toBeNull();
  });
});

describe("actions", () => {
  const on = (ids: ShortcutId[]) => (id: ShortcutId) => ids.includes(id);

  it("lists only commands something on screen runs, with the table's label and combo", () => {
    const rows = actionRows("", on(["toggle-sidebar", "show-files", "palette", "tab-1", "model-picker"]), { model: null, worktrees: false });
    expect(rows.map((r) => r.title)).toEqual([shortcut("toggle-sidebar").label, shortcut("show-files").label, shortcut("model-picker").label]);
    expect(rows[0]!.combo).toBe(shortcut("toggle-sidebar").combo);
    // Without a chat to change, the model row runs the picker command.
    expect(rows[2]!.run).toEqual({ kind: "command", id: "model-picker" });
  });

  it("opens Agent and model in place when a chat's models are known, and adds Switch worktree", () => {
    const rows = actionRows("", on(["model-picker"]), { model: "Claude Code · Opus · High", worktrees: true });
    expect(rows[0]).toMatchObject({ subtitle: "Claude Code · Opus · High", run: { kind: "drill", drill: "model" } });
    expect(rows[1]).toMatchObject({ title: "Switch worktree", combo: shortcut("next-worktree").combo, run: { kind: "drill", drill: "worktree" } });
  });

  it("ranks by the query", () => {
    const rows = actionRows("git", on(["show-git", "toggle-sidebar", "show-files"]), { model: null, worktrees: false });
    expect(rows.map((r) => r.title)).toEqual(["Git"]);
  });
});

describe("chats", () => {
  it("lists newest first with where and state, and finds by title or worktree", () => {
    const chats = [chat("a", "Old one", "2026-01-01"), chat("b", "Fix flaky test", "2026-02-01", { state: "needs you", combo: "Mod+2" })];
    const rows = chatRows("", chats);
    expect(rows.map((r) => r.title)).toEqual(["Fix flaky test", "Old one"]);
    expect(rows[0]).toMatchObject({ subtitle: "pune · needs you", combo: "Mod+2", run: { kind: "chat", workspaceId: "w1", sessionId: "b" } });
    expect(chatRows("flaky", chats).map((r) => r.title)).toEqual(["Fix flaky test"]);
    expect(chatRows("pune", chats)).toHaveLength(2);
  });

  it("lists a chat with no workspace, which opens without one", () => {
    const rows = chatRows("", [chat("c", "Regex for logs", "2026-03-01", { workspaceId: null, where: "No workspace", state: "needs you" })]);
    expect(rows[0]).toMatchObject({ subtitle: "No workspace · needs you", run: { kind: "chat", workspaceId: null, sessionId: "c" } });
    expect(chatRows("no workspace", [chat("c", "Regex for logs", "2026-03-01", { workspaceId: null, where: "No workspace" })])).toHaveLength(1);
  });
});

describe("worktrees", () => {
  it("keeps the given order, marks the current one, and finds by name or branch", () => {
    const rows = worktreeRows("", [
      { workspaceId: "w1", name: "pune", detail: "zwiim · ashish/pune · 2 chats", current: true },
      { workspaceId: "w2", name: "kolhapur", detail: "zwiim · ashish/kolhapur · 1 chat", current: false },
    ]);
    expect(rows.map((r) => [r.title, r.current])).toEqual([
      ["pune", true],
      ["kolhapur", false],
    ]);
    expect(worktreeRows("kolha", [{ workspaceId: "w2", name: "kolhapur", detail: "", current: false }])[0]!.run).toEqual({
      kind: "worktree",
      workspaceId: "w2",
    });
  });
});

describe("files", () => {
  it("keeps the Host's order, splits the folder off, and marks changed files", () => {
    const found: FoundFiles = {
      files: [
        { name: "SessionPanel.tsx", path: "clients/desktop/src/panels/SessionPanel.tsx" },
        { name: "README.md", path: "README.md" },
      ],
      truncated: false,
    };
    const rows = fileRows(found, new Map([["README.md", "M"]]));
    expect(rows.map((r) => [r.title, r.subtitle, r.git])).toEqual([
      ["SessionPanel.tsx", "clients/desktop/src/panels", undefined],
      ["README.md", undefined, "M"],
    ]);
    expect(rows[1]!.run).toEqual({ kind: "file", path: "README.md" });
    expect(fileRows(null, new Map())).toEqual([]);
  });
});

describe("settings", () => {
  it("shows each hit with the page it is on, and opens it there", () => {
    const hits: SearchHit[] = [
      { target: { tab: "git", settingId: "branch-prefix" }, title: ["Branch ", "prefix"], tabLabel: "Git & GitHub", group: "Branches" },
      { target: { tab: "appearance" }, title: ["Appearance"] },
    ];
    const rows = settingRows(hits);
    expect(rows.map((r) => [r.title, r.subtitle])).toEqual([
      ["Branch prefix", "Settings › Git & GitHub · Branches"],
      ["Appearance", "Settings"],
    ]);
    expect(rows[0]!.run).toEqual({ kind: "setting", target: { tab: "git", settingId: "branch-prefix" } });
  });
});

describe("the Agent and model step", () => {
  it("lists the agent's models and efforts with the ones in use, then the full picker", () => {
    const groups = modelGroups("", {
      agentName: "Claude Code",
      models: [
        { value: "opus", label: "Opus", description: "Most capable" },
        { value: "haiku", label: "Haiku", description: null },
      ],
      model: "opus",
      efforts: [
        { value: "low", label: "Low" },
        { value: "high", label: "High" },
      ],
      effort: "high",
    });
    expect(groups.map((g) => g.caption)).toEqual(["Claude Code", "Effort", null]);
    expect(groups[0]!.rows.map((r) => [r.title, !!r.current])).toEqual([
      ["Opus", true],
      ["Haiku", false],
    ]);
    expect(groups[1]!.rows[0]!.run).toEqual({ kind: "options", request: { effort: "low" } });
    expect(groups[2]!.rows[0]!.run).toEqual({ kind: "command", id: "model-picker" });
  });
});

describe("groupsFor", () => {
  const row = (key: string): Row => ({ key, title: key, icon: "action", run: { kind: "ask" } });
  const many = (p: string) => Array.from({ length: 8 }, (_, i) => row(`${p}${i}`));
  const sources = { actions: many("a"), chats: many("c"), worktrees: [], files: many("f"), settings: [row("s")] };
  const empty = { suggested: { caption: "Suggested in pune", rows: [row("jump")] }, recent: many("r") };

  it("suggests and lists recent chats while empty under All", () => {
    const groups = groupsFor("all", "", sources, empty);
    expect(groups.map((g) => [g.caption, g.rows.length])).toEqual([
      ["Suggested in pune", 1],
      ["Recent", 5],
    ]);
  });

  it("shows a few of each kind under All, and one kind alone", () => {
    expect(groupsFor("all", "x", sources, empty).map((g) => [g.caption, g.rows.length])).toEqual([
      ["Actions", ALL_LIMIT],
      ["Chats", ALL_LIMIT],
      ["Files", ALL_LIMIT],
      ["Settings", 1],
    ]);
    expect(groupsFor("file", "", sources, empty).map((g) => [g.caption, g.rows.length])).toEqual([["Files", 8]]);
  });
});
