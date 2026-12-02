// A tool call read the way a person reads it: what it does (Run, Read,
// Edit…) and what it works on (a command, a path, a query), and in plain
// words for its row (`toolWords`), the same live and in the history. It began
// as the mobile transcript's reading (`clients/mobile/src/sessions/transcript.ts`);
// the plain words are desktop's alone for now, and mobile has yet to follow.

import { firstQuestion, zwiimTool, type ZwiimToolGroup } from "@zwiim/sdk";
import { basename, editChanges, parseCodexPatch, type FileDiff } from "@/lib/diff";

/** The most of a tool's input or output the transcript shows. More (an
 * image's base64, a huge log) takes seconds to lay out and is not read. */
const SHOWN_CHARS = 20_000;

/** A tool's text cut to what the transcript shows, saying how much is left out. */
export function clipToolText(text: string): string {
  if (text.length <= SHOWN_CHARS) return text;
  return `${text.slice(0, SHOWN_CHARS)}\n… ${(text.length - SHOWN_CHARS).toLocaleString("en-US")} more characters`;
}

/** What a tool does, from the agent's kind for a live call. */
const KIND_VERBS: Record<string, string> = {
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  execute: "Run",
  fetch: "Fetch",
  think: "Think",
};

/** What a tool does, from its name in a transcript. */
const NAME_VERBS: Record<string, string> = {
  bash: "Run",
  shell: "Run",
  exec_command: "Run",
  read: "Read",
  edit: "Edit",
  multiedit: "Edit",
  write: "Write",
  grep: "Search",
  glob: "Search",
  websearch: "Search the web",
  web_search: "Search the web",
  webfetch: "Fetch",
  task: "Agent",
  agent: "Agent",
  todowrite: "Todos",
  // Gemini
  read_file: "Read",
  read_many_files: "Read",
  write_file: "Write",
  replace: "Edit",
  run_shell_command: "Run",
  search_file_content: "Search",
  list_directory: "List",
  web_fetch: "Fetch",
  google_web_search: "Search the web",
  // Claude titles it so live.
  exitplanmode: "Exited Plan Mode",
  // Codex
  apply_patch: "Edit",
  write_stdin: "Input",
  codex_script: "Script",
  request_user_input: "Ask",
  view_image: "View",
};

const TARGET_KEYS = [
  "command",
  "cmd",
  "pattern",
  "query",
  "url",
  "file_path",
  "notebook_path",
  "path",
  "description",
  "session_command",
];
const PATH_KEYS = new Set(["file_path", "notebook_path", "path"]);
/** Verbs whose target is a file. */
const FILE_VERBS = new Set(["Read", "Edit", "Write", "Delete"]);

export interface ToolSummary {
  /** Run, Read, Edit…; the tool's own name when it has no common verb. */
  verb: string;
  /** What it works on, on one line; empty when nothing says. */
  target: string;
  /** Its input as a person reads it: the whole command, or what the target leaves out. */
  input: string | null;
  /** The file it works on, when it works on one. */
  path?: string | null;
  /** The changes an edit makes, a file each, read from its input. */
  changes?: FileDiff[] | null;
  /** Which of Zwiim's own tools it is, for its icon; absent for any other tool. */
  group?: ZwiimToolGroup;
  /** A connector's (any MCP server's but Zwiim's own) tool: the server and the tool's name. */
  mcp?: { server: string; tool: string };
}

/** An MCP tool's name, as Claude (`mcp__server__tool`) or Codex (`mcp.server.tool`) spells it. */
const MCP_NAME = /^mcp(?:__([^_\s][^\s]*?)__|\.([^.\s]+)\.)(\S+)$/;

/** The server and tool an MCP name stands for; null for any other name, and for Zwiim's own server. */
function mcpTool(name: string): { server: string; tool: string } | null {
  const m = MCP_NAME.exec(name.trim());
  const server = m && (m[1] ?? m[2])!;
  return m && server && !/^zwiim[-_]mcp$/.test(server) ? { server, tool: m[3]! } : null;
}

/** A title without the backticks agents wrap commands in. */
const unquote = (title: string) => {
  const t = title.trim();
  return t.length > 1 && t.startsWith("`") && t.endsWith("`") ? t.slice(1, -1) : t;
};

/**
 * A command given as one double-quoted shell word — Codex's `zsh -lc "…"`
 * script once its shell is dropped — as the script itself.
 */
const shellUnquote = (command: string) => {
  const m = /^"((?:[^"\\]|\\.)*)"$/s.exec(command);
  return m ? m[1]!.replace(/\\(["\\$`])/g, "$1") : command;
};

const firstLine = (text: string) => text.trim().split("\n")[0]!.trim();

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** The keys a change already shows. */
const CHANGE_KEYS = new Set(["old_string", "new_string", "edits", "content", "replace_all"]);

/** Codex's apply_patch: its patch is its input, and says which files it adds, changes or deletes. */
function patchTool(input: string | null): ToolSummary | null {
  const files = parseCodexPatch(input ?? "");
  if (!files) return null;
  const ops = new Set(files.map((f) => f.op));
  const verb = ops.size > 1 ? "Edit" : ops.has("add") ? "Write" : ops.has("delete") ? "Delete" : "Edit";
  const path = files[0]!.diff.path;
  // A deleted file has no lines to show.
  const changes = files.map((f) => f.diff).filter((d) => d.lines.length > 0);
  return { verb, target: path ?? "", input: null, path, changes: changes.length > 0 ? changes : null };
}

/** What a Codex or question tool works on, where its input does not name it under a common key. */
function codexTarget(name: string, args: Record<string, unknown>): string | null {
  if (name === "request_user_input" || name.endsWith("ask_user_question")) return firstQuestion(args);
  if (name === "codex_script") return str(args.source);
  return null;
}

/** A call from a transcript: the tool's name and its input as JSON. */
export function historyTool(name: string, input: string | null): ToolSummary {
  const summary = readHistoryTool(name, input);
  const own = zwiimTool(name);
  if (own) return { ...summary, group: own.group };
  const mcp = mcpTool(name);
  return mcp ? { ...summary, verb: mcp.tool, mcp } : summary;
}

function readHistoryTool(name: string, input: string | null): ToolSummary {
  if (name === "context_compaction") return { verb: "Chat compacted", target: "", input: null };
  if (name === "apply_patch") {
    const patch = patchTool(input);
    if (patch) return patch;
  }
  let args: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = input ? JSON.parse(input) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
  } catch {
    // Not JSON (or cut short): shown as it is.
  }
  const verb = zwiimTool(name)?.label ?? NAME_VERBS[name.toLowerCase()] ?? name;
  if (!args) {
    const target = firstLine(input ?? "");
    return { verb, target, input: input?.trim() === target ? null : input };
  }
  const value = (key: string) => {
    const v = args[key];
    return Array.isArray(v) ? v.join(" ") : typeof v === "string" ? v : null;
  };
  const key = TARGET_KEYS.find((k) => value(k)?.trim());
  const named = codexTarget(name, args);
  const target = firstLine(named ?? (key ? value(key)! : ""));
  const path = key && PATH_KEYS.has(key) ? value(key) : null;
  const changes = editChanges(name, input);
  const change = changes?.[0] ?? null;
  const command = value("command") ?? value("cmd");
  if (command !== null) return { verb, target, input: command, path, changes };
  // A script reads in full; the rest of the input, one argument a line.
  const script = name === "codex_script" ? named : null;
  const rest = Object.entries(args).filter(
    ([k]) => k !== key && !(change && CHANGE_KEYS.has(k)) && !(script !== null && k === "source"),
  );
  const shown = rest.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v, null, 2)}`).join("\n");
  const all = [script, shown].filter(Boolean).join("\n\n");
  return { verb, target, input: all || null, path, changes };
}

/**
 * Titles Codex gives its live calls, in its own words: `Read file 'a.ts'`,
 * `List files in 'src'`, `Search for 'x' in src`.
 */
const CODEX_TITLES: [RegExp, string][] = [
  [/^Read file '(.+)'$/, "Read"],
  [/^List files(?: in '(.+)')?$/, "List"],
  [/^Search (?:for )?(.+)$/, "Search"],
  [/^View Image (.+)$/, "View"],
  [/^Compact conversation$/, "Chat compacted"],
];

/**
 * A live call: the agent's title ("Read src/a.ts", "`ls -la`") and kind, and
 * for Zwiim's own tools the input the Host sends with it.
 */
export function liveTool(title: string | null, kind: string | null | undefined, input?: string | null): ToolSummary {
  const t = unquote(title ?? "");
  const own = zwiimTool(t);
  if (own) return input ? historyTool(t, input) : { verb: own.label, target: "", input: null, group: own.group };
  const summary = (verb: string, whole: string): ToolSummary => ({
    verb,
    target: firstLine(whole),
    // A command reads in full on expand; the row shows its first line.
    input: verb === "Run" ? whole : null,
    path: FILE_VERBS.has(verb) ? firstLine(whole) : null,
  });
  // A command's title is the command, whatever word it starts with; a Codex
  // MCP tool's is `mcp.<server>.<tool>`.
  const mcp = mcpTool(t);
  if (mcp) return { verb: mcp.tool, target: "", input: null, mcp };
  if (kind === "execute") return summary("Run", shellUnquote(t));
  for (const [pattern, verb] of CODEX_TITLES) {
    const m = pattern.exec(t);
    if (m) return summary(verb, m[1] ?? "");
  }
  // Claude titles a search "Find `pattern`".
  if (kind === "search" && /^find\s/i.test(t)) return summary("Search", unquote(t.slice(5)));
  // The title often starts with the verb already ("Read src/a.ts", "Write a.ts").
  const [word = "", ...rest] = t.split(" ");
  const named = NAME_VERBS[word.toLowerCase()] ?? KIND_VERBS[word.toLowerCase()];
  if (named && named.toLowerCase() === word.toLowerCase() && rest.length > 0) {
    return summary(named, unquote(rest.join(" ")));
  }
  const verb = kind ? KIND_VERBS[kind] : undefined;
  if (!verb) return { verb: t ? firstLine(t) : "Tool call", target: "", input: null };
  // Codex titles an edit "Editing files"; its content names them.
  if (verb === "Edit" && /^Edit(?:ing)? files$/.test(t)) return { verb, target: "", input: null };
  return summary(verb, t);
}

/** What kind of work a call is, for its icon and the fold line's counts. */
export type ActivityKind = "read" | "edit" | "run" | "search" | "web" | "image" | "connector" | "agent" | "other";

/**
 * A call in plain words: what it does (`verb`) and on what (`target`), read
 * together as "Read a.rs" or "Run cargo"; the raw command or path it acts on
 * (`chip`) only when that says more than the words.
 */
export interface ToolWords {
  verb: string;
  target: string;
  chip?: string;
  kind: ActivityKind;
}

/** A call as a transcript holds it (its tool's name and input) or as it runs (the agent's title and kind). */
export type ToolSource =
  | { name: string; input_preview: string | null }
  | { title: string | null; kind?: string | null; input?: string | null };

/** The call `source` describes, read once for its row and its words. */
export function readTool(source: ToolSource): ToolSummary {
  return "name" in source
    ? historyTool(source.name, source.input_preview)
    : liveTool(source.title, source.kind, source.input);
}

/** A call in plain words, the same from the transcript and live. */
export function toolWords(source: ToolSource): ToolWords {
  return wordsFor(readTool(source));
}

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif)$/i;
const EDIT_VERBS = new Set(["Edit", "Write", "Delete", "Move"]);

/** Words that run the command after them, not the program a command is about. */
const WRAPPERS = new Set(["sudo", "env", "command", "exec", "nohup", "time"]);

/**
 * What a command runs: its first word past any `cd … &&`, wrappers (`sudo`,
 * `env` and their flags) and `NAME=value`, without its path. A quoted first
 * word ("/My Tools/rg") is one word.
 */
export function programOf(command: string): string {
  let line = firstLine(command);
  for (;;) {
    const cd = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/.exec(line);
    if (!cd) break;
    line = line.slice(cd[0].length);
  }
  const words = [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) continue;
    if (WRAPPERS.has(w)) {
      // A wrapper's flags, and `env -u NAME`'s name.
      while (words[i + 1]?.startsWith("-")) i += words[i + 1] === "-u" ? 2 : 1;
      continue;
    }
    break;
  }
  const first = words[i] ?? "";
  return basename(first) || first;
}

/** The host of a web address, or the address itself when it is not one. */
const hostOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

/**
 * `tool` in plain words. A file reads by its name, its path in the chip when
 * that has more; a command by the program it runs, the command in the chip;
 * a connector's tool as asking its server. `images` is how many images the
 * call returned: a read that returned one looks at an image.
 */
export function wordsFor(tool: ToolSummary, images = 0): ToolWords {
  const only = (verb: string, target: string, chip: string | null | undefined, kind: ActivityKind): ToolWords => {
    const c = chip?.trim();
    // The chip shows only when it says more than the words.
    return c && c !== target && c !== verb ? { verb, target, chip: c, kind } : { verb, target, kind };
  };
  if (tool.mcp) return only("Ask", tool.mcp.server, tool.mcp.tool, "connector");
  const { verb, target } = tool;
  if (tool.group === "browser") return only(verb, "", target, "web");
  if (tool.group === "delegation") return only(verb, "", target, "agent");
  if (verb === "Read" || verb === "View" || EDIT_VERBS.has(verb)) {
    const files = tool.changes?.length ?? 0;
    if (files > 1) return { verb, target: `${files} files`, kind: "edit" };
    const path = tool.changes?.[0]?.path ?? tool.path ?? target;
    const name = path ? basename(path) : "";
    const image = verb === "View" || (verb === "Read" && (images > 0 || IMAGE_FILE.test(path)));
    const kind: ActivityKind = image ? "image" : verb === "Read" ? "read" : "edit";
    return only(image && verb === "Read" ? "View" : verb, name, path, kind);
  }
  switch (verb) {
    case "Run": {
      const command = firstLine(tool.input || target);
      return only("Run", programOf(command), command, "run");
    }
    case "Search":
      return only("Search", "", target, "search");
    case "Search the web":
      return only(verb, "", target, "web");
    case "Fetch":
      return only("Fetch", target ? hostOf(target) : "", target, "web");
    case "List":
      return only("List files", "", target, "read");
    case "Input":
    case "Script":
      return only(verb, "", target, "run");
    case "Agent":
      return only("Agent", "", target, "agent");
    default:
      return only(verb, "", target, "other");
  }
}

/**
 * A Zwiim delegation (`delegate_to_agent`): the agent it hands the work to
 * and the task it was given, from the call's input. Null for any other call.
 */
export function delegationOf(name: string | null | undefined, input: string | null | undefined): { agent: string; task: string } | null {
  if (!/(?:__|\.)delegate_to_agent$/.test(name?.trim() ?? "") || !zwiimTool(name)) return null;
  try {
    const args: unknown = input ? JSON.parse(input) : null;
    const a = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
    return { agent: str(a.agent_type) ?? "", task: str(a.task) ?? "" };
  } catch {
    // Cut short: still a delegation, to an agent the call no longer names.
    return { agent: "", task: "" };
  }
}

/** The task a delegation's start reply ("Delegation successful. task_id=…") names; null for any other reply. */
export function delegationStarted(output: string | null | undefined): string | null {
  const m = /^\s*Delegation successful\.\s*task_id=([\w-]+)/.exec(output ?? "");
  return m ? m[1]! : null;
}

/** How a delegated task stood when a status check (`get_delegation_status`) last reported on it. */
export interface DelegationReport {
  status: "running" | "completed" | "failed" | "canceled" | "unknown";
  /** Its answer once completed; else what the report says of it. */
  text: string | null;
}

/** Whether a call is Zwiim's `get_delegation_status`. */
export const isDelegationStatus = (name: string | null | undefined) =>
  /(?:__|\.)get_delegation_status$/.test(name?.trim() ?? "") && !!zwiimTool(name);

/** The tasks a status check's reply (`{"tasks":[…]}`) reports on, by id; later reports win. */
export function delegationReports(outputs: readonly (string | null | undefined)[]): Map<string, DelegationReport> {
  const out = new Map<string, DelegationReport>();
  for (const output of outputs) {
    let tasks: unknown;
    try {
      tasks = (JSON.parse(output ?? "") as { tasks?: unknown }).tasks;
    } catch {
      continue;
    }
    if (!Array.isArray(tasks)) continue;
    for (const t of tasks as Record<string, unknown>[]) {
      const id = str(t?.task_id);
      const status = str(t?.status);
      if (!id || !status) continue;
      const known = ["running", "completed", "failed", "canceled"].includes(status);
      out.set(id, {
        status: (known ? status : "unknown") as DelegationReport["status"],
        text: str(t.text)?.trim() || str(t.message)?.trim() || null,
      });
    }
  }
  return out;
}
