// Format file: the open file, or the lines selected in it, set out by the formatter for its language: an extension that is
// on, or for JSON the one built in. It comes as something the person typed: one step to take back, not saved. What an agent
// changed and nobody has looked at yet comes first: laid out anew it could not be told apart.

import { useEffect, useRef, useState } from "react";
import { hasCapability, ZwiimClientError, type EditorExtension, type FormatResult } from "@zwiim/sdk";
import { useFormatters } from "@/lib/extensions";
import { languageFor } from "@/lib/highlight";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { useShortcut } from "@/lib/shortcuts";
import { plural } from "@/lib/utils";
import { formatJson, isJson } from "../editor/code/json";
import type { MenuItem } from "../editor/code/menu";
import { codeIdOf } from "../editor/code/snippets";
import { indentOf, toDoc } from "../editor/code/text";

/** How long what it did, or why it did not, stands in the status bar. */
const SAID_MS = 6_000;
/** The Host gives a formatter that has to start 30 seconds for that, and as many for the file. */
const WAIT_MS = 70_000;
const CHANGED = "The file changed while it was being formatted. Try again";

/** What came of it: the file as it should be, or why there is none, and what to say. */
type Came = { text?: string; say: string };

/** `why` after "Couldn’t format: ", and the line it is about. A name like YAML keeps its capitals. */
const couldNot = (why: string, line: number | null) =>
  `Couldn’t format: ${line ? `line ${line}, ` : ""}${why.replace(/^[A-Z](?=[a-z\s])/, (c) => c.toLowerCase()).replace(/\.$/, "")}`;

function byJson(text: string, path: string): Came {
  const done = formatJson(text, indentOf(toDoc(text), languageFor(path)));
  return "why" in done ? { say: couldNot(done.why, done.line) } : { text: done.text, say: "Formatted" };
}

function came(r: FormatResult): Came {
  if (r.outcome === "ignored") return { say: `${r.name} is told to leave this file alone` };
  if (r.outcome === "failed") return { say: couldNot(r.why, r.line) };
  return { text: r.text, say: `Formatted with ${[r.name, r.by.version].filter(Boolean).join(" ")}${r.by.wanted ? ", not your project’s" : ""}` };
}

/** From the start of line `from` to the end of line `to` (1-based) in `text`. */
function offsetsOf(text: string, { from, to }: { from: number; to: number }): [number, number] {
  const rows = text.split("\n");
  const start = rows.slice(0, from - 1).reduce((n, row) => n + row.length + 1, 0);
  return [start, start + rows.slice(from - 1, to).join("\n").length];
}

export function useFormat({
  workspaceId,
  path,
  on,
  canType,
  text,
  lines,
  canPick,
  onFormatted,
}: {
  workspaceId: string;
  path: string;
  /** The file is on screen. */
  on: boolean;
  /** It can be typed into. */
  canType: boolean;
  /** As it is typed. */
  text: string | null;
  /** Those selected in it; null for none. */
  lines: { from: number; to: number } | null;
  /** Lines selected now would be in `lines`. */
  canPick: boolean;
  onFormatted(next: string): void;
}): { said: string | null; run(): void; runLines(): void; /** What of this the code's right-click menu has. */ menu: MenuItem[] } {
  const controller = useController();
  const reviewed = useHost((s) => hasCapability(s.connection.compat, "workspace.review") && !!s.workspaces?.find((w) => w.workspace_id === workspaceId)?.is_git_repo);
  const formatters = useFormatters(on);
  const language = codeIdOf(path);
  const whole = formatters.find((f) => f.languages.includes(language));
  const some = formatters.find((f) => f.line_languages.includes(language));
  const canFormat = !!whole || isJson(path);
  const [said, setSaid] = useState<string | null>(null);
  const now = useRef({ text, on: on && canType, onFormatted });
  now.current = { text, on: on && canType, onFormatted };
  /** Asked for again while it is under way, it goes on. */
  const running = useRef(false);
  useEffect(() => {
    if (!said || running.current) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  /** Why it has to wait; null when nothing of the file is left to review. */
  async function toReview(): Promise<string | null> {
    if (!reviewed) return null;
    try {
      const { changes, kept_id, now_id } = await controller.client.request("review.file", { workspace_id: workspaceId, file: path });
      if (kept_id === now_id) return null;
      return `Review the ${changes.length ? plural(changes.length, "change", "changes") : "changes"} first`;
    } catch {
      return "Couldn’t see what is left to review. Try again";
    }
  }

  async function byExtension(formatter: EditorExtension, from: string, range?: [number, number]): Promise<Came> {
    setSaid("Formatting…");
    try {
      return came(await controller.client.request("extensions.format", { workspace_id: workspaceId, path, language, text: from, ...(range && { range }) }, { timeoutMs: WAIT_MS }));
    } catch (e) {
      return { say: e instanceof ZwiimClientError && e.code === "runtime_missing" ? `${formatter.name} needs Node. Get it in Settings, Extensions` : errorMessage(e) };
    }
  }

  /** What to say of it once it is done; null for nothing. */
  async function format(only: typeof lines): Promise<string | null> {
    const from = text;
    if (!on || from === null) return null;
    if (!canFormat) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const dot = name.lastIndexOf(".");
      return dot > 0 ? `No formatter for ${name.slice(dot)} files` : `No formatter for ${name}`;
    }
    if (!canType) return "This file can’t be edited here";
    setSaid(null);
    const wait = await toReview();
    if (wait) return wait;
    // Laid out for what is not there any more, it would take back what was typed since.
    const stands = () => now.current.on && now.current.text === from;
    if (!stands()) return CHANGED;
    const by = only ? some : whole;
    const range = only ? offsetsOf(from, only) : undefined;
    if (range && !from.slice(...range).trim()) return "Nothing to format in these lines";
    const { text: next, say } = by ? await byExtension(by, from, range) : byJson(from, path);
    if (next === undefined) return say;
    if (!stands()) return CHANGED;
    if (next === from) return "Already formatted";
    now.current.onFormatted(next);
    return say;
  }
  const go = (only: typeof lines) => {
    if (running.current) return;
    running.current = true;
    void format(only)
      .finally(() => (running.current = false))
      .then(setSaid);
  };
  const run = () => go(null);
  const linesToo = on && canType && !!some && !!lines;
  const runLines = () => void (linesToo && go(lines));
  // With no formatter the key still answers (`run`), but neither the palette nor the menu offers it.
  const offered = on && canType && canFormat;
  useShortcut("format-file", run, offered);
  useShortcut("format-lines", runLines, linesToo);
  const menu: MenuItem[] = [];
  if (offered) menu.push({ id: "format-file", run });
  if (on && canType && some && canPick) menu.push({ id: "format-lines", ofLines: true, run: runLines });
  return { said, run, runLines, menu };
}
