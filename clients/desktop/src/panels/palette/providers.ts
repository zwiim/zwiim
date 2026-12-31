// What the ⌘K palette lists, one provider per kind of row: actions (the
// shortcut table's commands), chats, worktrees, files (`files.find`) and
// settings rows (the settings search index). Each takes what the store or the
// Host already said and the query, and returns rows best first; the palette
// only draws them and runs what is picked.

import type { ReactNode } from "react";
import fuzzysort from "fuzzysort";
import type { FoundFiles, OptionsRequest } from "@zwiim/sdk";
import { EDITOR_THEME, GO_TO_LINE, MOVE_CHAT_LABEL, TYPE_ITS_NUMBER, UNAVAILABLE } from "@/constants";
import { SHORTCUTS, shortcut, type ShortcutId } from "@/lib/shortcuts";
import type { SessionState } from "@/lib/session-state";
import type { SettingsTarget } from "@/settings/open";
import type { SearchHit } from "@/settings/search";

/** The filter chips, in Tab order. */
export const SCOPES = [
  ["all", "All"],
  ["action", "Actions"],
  ["chat", "Chats"],
  ["file", "Files"],
  ["worktree", "Worktrees"],
  ["setting", "Settings"],
] as const;
export type Scope = (typeof SCOPES)[number][0];

/** The steps a row opens in place. */
export type Drill = "model" | "worktree" | "theme";

/** What a picked row does. */
export type RowRun =
  | { kind: "command"; id: ShortcutId }
  | { kind: "chat"; workspaceId: string | null; sessionId: string }
  | { kind: "worktree"; workspaceId: string }
  | { kind: "file"; path: string }
  | { kind: "line"; line: number }
  | { kind: "setting"; target: SettingsTarget }
  | { kind: "review" }
  | { kind: "move"; sessionId: string }
  | { kind: "options"; request: OptionsRequest }
  | { kind: "drill"; drill: Drill }
  | { kind: "theme"; theme: string }
  | { kind: "ask" }
  | { kind: "new" };

export type RowIcon =
  | "action"
  | "chat"
  | "file"
  | "worktree"
  | "setting"
  | "new"
  | "ask"
  | "need"
  | "theme"
  | "diff"
  | "model"
  | "keys"
  | "panel"
  | "terminal";

export interface Row {
  /** Unique in the list: the option's id. */
  key: string;
  title: string;
  /** The title with what matched marked; else the title's own matched characters. */
  titleNode?: ReactNode;
  /** Indexes of the title's characters the query matched. */
  marks?: readonly number[];
  subtitle?: string;
  icon: RowIcon;
  /** A combo from the shortcut table, shown on the right. */
  combo?: string;
  /** The row is what is in use (a ✓). */
  current?: boolean;
  /** A Git letter for a changed file. */
  git?: string;
  /** A session's state, for its dot. */
  state?: SessionState;
  /** It waits on the person (the suggestion row). */
  need?: boolean;
  /** Why the row does nothing now; it stays listed, `aria-disabled`, and says so. */
  blocked?: string;
  run: RowRun;
}

export interface Group {
  caption: string | null;
  rows: Row[];
}

/** Below this a match is too loose to list (1 is exact). */
const THRESHOLD = 0.4;

/** How well `text` matches `query`, and which characters did; null when it does not (an empty query matches all). */
export function matchText(query: string, text: string): { score: number; marks: readonly number[] } | null {
  const q = query.trim();
  if (!q) return { score: 1, marks: [] };
  const r = fuzzysort.single(q, text);
  return r && r.score >= THRESHOLD ? { score: r.score, marks: r.indexes } : null;
}

/** `rows` that match `query` on their title (or `also`), best first, with their marks. */
function ranked(query: string, rows: Row[], also: (row: Row) => string = () => ""): Row[] {
  if (!query.trim()) return rows;
  return rows
    .map((row) => {
      const title = matchText(query, row.title);
      const other = title ? null : matchText(query, also(row));
      const hit = title ?? other;
      const marked: Row = { ...row, marks: title ? title.marks : [] };
      return hit ? { row: marked, score: hit.score - (title ? 0 : 0.1) } : null;
    })
    .filter((x): x is { row: Row; score: number } => x !== null)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.row);
}

/** The row for a line of the open file, for a query of ":" and its number; null for any other query. */
export function lineRow(query: string): Row | null {
  const typed = /^:(\d*)$/.exec(query.trim());
  if (!typed) return null;
  const line = Number(typed[1]);
  return {
    key: "line",
    title: line ? `${GO_TO_LINE} ${line}` : GO_TO_LINE,
    subtitle: line ? undefined : TYPE_ITS_NUMBER,
    icon: "file",
    blocked: line ? undefined : TYPE_ITS_NUMBER,
    run: { kind: "line", line },
  };
}

/** Commands the palette never lists: the palette itself, and the tab keys (there is a row per chat). */
const UNLISTED = (id: ShortcutId) => id === "palette" || id.startsWith("tab-");

const ACTION_ICON: Partial<Record<ShortcutId, RowIcon>> = {
  "new-session": "new",
  "new-chat": "chat",
  "new-chat-anywhere": "chat",
  jump: "need",
  "show-review": "diff",
  "show-files": "file",
  "open-file": "file",
  "show-git": "worktree",
  "toggle-sidebar": "panel",
  "toggle-panel": "panel",
  "toggle-terminal": "terminal",
  "model-picker": "model",
  agents: "model",
  settings: "setting",
  "shortcut-sheet": "keys",
};

/**
 * The commands on screen now, as the table lists them (its label and combo), and the
 * palette's own steps: "Agent, model and effort" opens in place when `modelStep` says
 * what is in use, "Switch worktree" does while there is another to switch to, and
 * "Editor theme" does with the name of the one in use.
 */
export function actionRows(
  query: string,
  enabled: (id: ShortcutId) => boolean,
  steps: { model: string | null; worktrees: boolean; theme?: string },
  /** The chat shown with no workspace, and why it cannot move (null: it can): "Move chat to worktree…". */
  move: { sessionId: string; blocked: string | null } | null = null,
): Row[] {
  const rows: Row[] = [];
  if (move) {
    rows.push({
      key: "action:move",
      title: MOVE_CHAT_LABEL,
      subtitle: move.blocked ? `${UNAVAILABLE}: ${move.blocked}` : undefined,
      icon: "worktree",
      blocked: move.blocked ?? undefined,
      run: { kind: "move", sessionId: move.sessionId },
    });
  }
  for (const s of SHORTCUTS) {
    if ((s.scope !== "app" && s.scope !== "composer" && !s.inPalette) || UNLISTED(s.id) || !enabled(s.id)) continue;
    const drill = s.id === "model-picker" && steps.model !== null;
    rows.push({
      key: `action:${s.id}`,
      title: s.label,
      subtitle: drill ? steps.model! : undefined,
      icon: ACTION_ICON[s.id] ?? "action",
      combo: s.combo,
      run: drill ? { kind: "drill", drill: "model" } : { kind: "command", id: s.id },
    });
  }
  if (steps.worktrees) {
    rows.push({
      key: "action:switch-worktree",
      title: "Switch worktree",
      icon: "worktree",
      combo: shortcut("next-worktree").combo,
      run: { kind: "drill", drill: "worktree" },
    });
  }
  if (steps.theme !== undefined) {
    rows.push({ key: "action:editor-theme", title: EDITOR_THEME, subtitle: steps.theme, icon: "theme", run: { kind: "drill", drill: "theme" } });
  }
  return ranked(query, rows);
}

/** A chat as the palette lists it. */
export interface ChatSource {
  /** Null: a chat with no workspace. */
  workspaceId: string | null;
  sessionId: string;
  title: string;
  /** The worktree it is in; "No workspace" for a chat that has none. */
  where: string;
  /** ISO time it last changed. */
  updatedAt: string;
  state: SessionState;
  /** Its tab's combo, when it is a tab of the worktree shown (⌘1…). */
  combo?: string;
}

const STATE_WORDS: Partial<Record<SessionState, string>> = { working: "working", "needs you": "needs you", failed: "failed" };

/** Chats, newest first; with a query, best match first (its worktree's name counts too). */
export function chatRows(query: string, chats: readonly ChatSource[]): Row[] {
  const rows = [...chats]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(
      (c): Row => ({
        key: `chat:${c.sessionId}`,
        title: c.title,
        subtitle: [c.where, STATE_WORDS[c.state]].filter(Boolean).join(" · "),
        icon: "chat",
        state: c.state,
        combo: c.combo,
        run: { kind: "chat", workspaceId: c.workspaceId, sessionId: c.sessionId },
      }),
    );
  return ranked(query, rows, (r) => r.subtitle ?? "");
}

/** A worktree as the palette lists it. */
export interface WorktreeSource {
  workspaceId: string;
  name: string;
  /** Its repository, branch and chats: "zwiim · ashish/pune · 2 chats". */
  detail: string;
  current: boolean;
}

/** Worktrees as given (the sidebar's order); with a query, best match first. */
export function worktreeRows(query: string, worktrees: readonly WorktreeSource[]): Row[] {
  const rows = worktrees.map(
    (w): Row => ({
      key: `worktree:${w.workspaceId}`,
      title: w.name,
      subtitle: w.detail,
      icon: "worktree",
      current: w.current,
      run: { kind: "worktree", workspaceId: w.workspaceId },
    }),
  );
  return ranked(query, rows, (r) => r.subtitle ?? "");
}

/** What `files.find` answered, in its order (best first), each changed file with its letter. */
export function fileRows(found: FoundFiles | null, changed: ReadonlyMap<string, string>): Row[] {
  return (found?.files ?? []).map((f): Row => {
    const dir = f.path.slice(0, Math.max(0, f.path.length - f.name.length - 1));
    return {
      key: `file:${f.path}`,
      title: f.name,
      subtitle: dir || undefined,
      icon: "file",
      git: changed.get(f.path),
      run: { kind: "file", path: f.path },
    };
  });
}

/** The settings search's hits, as rows: the page and heading under the title. */
export function settingRows(hits: readonly SearchHit[]): Row[] {
  return hits.map(
    (h): Row => ({
      key: `setting:${h.target.tab}/${h.target.settingId ?? ""}`,
      title: plainText(h.title),
      titleNode: h.title,
      subtitle: h.tabLabel ? `Settings › ${h.tabLabel}${h.group ? ` · ${h.group}` : ""}` : "Settings",
      icon: "setting",
      run: { kind: "setting", target: h.target },
    }),
  );
}

function plainText(nodes: readonly ReactNode[]): string {
  return nodes
    .map((n) =>
      typeof n === "string"
        ? n
        : n && typeof n === "object" && "props" in n
          ? String((n.props as { children?: unknown }).children ?? "")
          : "",
    )
    .join("");
}

/** The current chat's models and efforts, for the "Agent and model" step. */
export interface ModelSource {
  agentName: string;
  models: readonly { value: string; label: string; description: string | null }[];
  model: string | null;
  efforts: readonly { value: string; label: string }[];
  effort: string | null;
}

/** The "Agent and model" step: the agent's models, its efforts, and the full picker for anything else. */
export function modelGroups(query: string, source: ModelSource): Group[] {
  const models = ranked(
    query,
    source.models.map(
      (m): Row => ({
        key: `model:${m.value}`,
        title: m.label,
        subtitle: m.description ?? undefined,
        icon: "model",
        current: m.value === source.model,
        run: { kind: "options", request: { model: m.value } },
      }),
    ),
  );
  const efforts = ranked(
    query,
    source.efforts.map(
      (e): Row => ({
        key: `effort:${e.value}`,
        title: e.label,
        icon: "action",
        current: e.value === source.effort,
        run: { kind: "options", request: { effort: e.value } },
      }),
    ),
  );
  const more = ranked(query, [
    {
      key: "model:picker",
      title: "Other agents, mode and more",
      subtitle: "Opens the model picker",
      icon: "model",
      combo: shortcut("model-picker").combo,
      run: { kind: "command", id: "model-picker" },
    } satisfies Row,
  ]);
  return [
    { caption: source.agentName, rows: models },
    { caption: "Effort", rows: efforts },
    { caption: null, rows: more },
  ].filter((g) => g.rows.length > 0);
}

/** The "Editor theme" step: the themes for the window as it is. */
export const themeRows = (query: string, choices: readonly { value: string; label: string }[], current: string): Row[] =>
  ranked(
    query,
    choices.map((c): Row => ({ key: `theme:${c.value}`, title: c.label, icon: "theme", current: c.value === current, run: { kind: "theme", theme: c.value } })),
  );

/** How many rows a kind shows under All, and alone. */
export const ALL_LIMIT = 4;
export const SCOPE_LIMIT = 50;

/** Every kind's rows for the query, before the scope picks and caps them. */
export interface Sources {
  actions: Row[];
  chats: Row[];
  worktrees: Row[];
  files: Row[];
  settings: Row[];
}

const CAPTIONS: Record<Exclude<Scope, "all">, string> = {
  action: "Actions",
  chat: "Chats",
  worktree: "Worktrees",
  file: "Files",
  setting: "Settings",
};

/**
 * What the list shows for a scope and query. Empty under All, it suggests what
 * matters in the worktree and the recent chats; otherwise each kind's best
 * rows, a few each under All.
 */
export function groupsFor(scope: Scope, query: string, sources: Sources, empty: { suggested: Group; recent: Row[] }): Group[] {
  if (scope === "all" && !query.trim()) {
    return [empty.suggested, { caption: "Recent", rows: empty.recent.slice(0, 5) }].filter((g) => g.rows.length > 0);
  }
  const of: Record<Exclude<Scope, "all">, Row[]> = {
    action: sources.actions,
    chat: sources.chats,
    worktree: sources.worktrees,
    file: sources.files,
    setting: sources.settings,
  };
  const order: Exclude<Scope, "all">[] = scope === "all" ? ["action", "chat", "worktree", "file", "setting"] : [scope];
  const limit = scope === "all" ? ALL_LIMIT : SCOPE_LIMIT;
  return order
    .map((k) => ({ caption: CAPTIONS[k], rows: of[k].slice(0, limit) }))
    .filter((g) => g.rows.length > 0);
}
