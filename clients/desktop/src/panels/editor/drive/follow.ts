// Which files the agent is changing, and going along with it. Its running turn's edit calls name a file before it is
// written; what changes on disk tells the rest, as an agent often edits with a terminal command no call names files for.

import { fullFile, workspaceFile, type DiffFile, type HostController, type SessionView, type ToolCall, type WorkspaceInfo } from "@zwiim/sdk";
import { useEffect, useRef, useState } from "react";
import { FOLLOW_AFTER_MS, FOLLOW_READS, FOLLOW_SETTLE_MS, FOLLOW_TABS } from "@/constants";
import { parseUnifiedDiff } from "@/lib/diff";
import { useController, useHost } from "@/lib/host-context";
import { readTool } from "@/lib/tools";
import { changedLines } from "@/panels/files/line-diff";

type Place = Pick<WorkspaceInfo, "display_path" | "name">;

const read = new WeakMap<ToolCall, string[]>();
/** The files an edit call names, as it names them; none for any other call. Read once: it is asked with every word streamed. */
function namedIn(call: ToolCall): string[] {
  let named = read.get(call);
  if (!named) read.set(call, (named = names(call)));
  return named;
}
/** Codex names them only in its diff. */
function names(call: ToolCall): string[] {
  if (call.kind !== "edit" && call.kind !== "delete" && call.kind !== "move") return [];
  const { path } = readTool({ title: call.title, kind: call.kind, input: call.input });
  if (path) return [path];
  return ((typeof call.content === "string" && parseUnifiedDiff(call.content)) || []).flatMap((f) => f.path ?? []);
}

/** The files in the worktree `call` changes. */
const filesOf = (call: ToolCall, workspace: Place): string[] => namedIn(call).flatMap((p) => workspaceFile(p, workspace) ?? []);

/** Every file the turn under way has changed so far. */
export function editedFiles(view: SessionView | undefined, workspace: Place): string[] {
  return [...new Set(Object.values(view?.live.toolCalls ?? {}).flatMap((call) => filesOf(call, workspace)))];
}

/** The file the agent went to last; null when it is not working, or has changed none yet. */
export function editedFile(view: SessionView | undefined, workspace: Place): string | null {
  if (view?.agentStatus !== "prompting") return null;
  if (view.writing && !view.writing.done) return view.writing.path;
  const calls = Object.values(view.live.toolCalls);
  for (let i = calls.length - 1; i >= 0; i--) {
    const [path] = filesOf(calls[i]!, workspace);
    if (path) return path;
  }
  return null;
}

/** A file that changed, and the first line (1-based) that did, when known. */
export interface Changed {
  path: string;
  line?: number;
}

/** The worktree's changed files at one moment, each with its text where it was read. */
export type Look = Map<string, { file: DiffFile; text: string | null }>;

export async function look(controller: HostController, workspaceId: string): Promise<Look> {
  const { files } = await controller.loadDiff(workspaceId);
  const readable = files.filter((f) => f.change !== "deleted" && !f.binary && !f.too_large).slice(0, FOLLOW_READS);
  const texts = new Map(
    await Promise.all(
      readable.map(async ({ path }) => {
        const file = await controller.client.request("files.read", { workspace_id: workspaceId, path }).catch(() => null);
        return [path, file?.content ?? null] as const;
      }),
    ),
  );
  return new Map(files.map((file) => [file.path, { file, text: texts.get(file.path) ?? null }]));
}

/** The files that changed from one look to the next; one no longer changed is not told. */
export const changedBetween = (before: Look, now: Look): string[] =>
  [...now.keys()].filter((path) => {
    const [was, { file, text }] = [before.get(path), now.get(path)!];
    if (!was) return true;
    if (text !== null && was.text !== null) return text !== was.text;
    return file.change !== was.file.change || file.additions !== was.file.additions || file.deletions !== was.file.deletions;
  });

/** The same, the newest few, each with the line. */
async function between(controller: HostController, workspaceId: string, before: Look, now: Look): Promise<Changed[]> {
  return Promise.all(
    changedBetween(before, now).slice(-FOLLOW_TABS).map(async (path) => {
      const { text } = now.get(path)!;
      const was = before.get(path);
      if (was) {
        const lines = text !== null && was.text !== null ? changedLines(was.text, text) : null;
        return lines?.size ? { path, line: Math.min(...lines) + 1 } : { path };
      }
      // Its first change: every line it changed is the agent's.
      const diff = await controller.loadDiff(workspaceId, path).catch(() => null);
      const line = diff?.patch ? fullFile(diff.patch, null)?.find((l) => l.kind === "add")?.new : undefined;
      return line ? { path, line } : { path };
    }),
  );
}

/** The files that changed on disk last, together, while `working` and just after; null before any did. */
export function useChangedOnDisk(workspaceId: string | null, working: boolean): readonly Changed[] | null {
  const controller = useController();
  const [last, setLast] = useState<readonly Changed[] | null>(null);
  // A turn's last write is told a moment after the turn ends.
  const [watching, setWatching] = useState(false);
  useEffect(() => {
    if (working) return setWatching(true);
    const timer = setTimeout(() => setWatching(false), FOLLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [working]);
  const on = !!workspaceId && (working || watching);
  const revision = useHost((s) => (on ? (s.diffRevision[workspaceId] ?? 0) : 0));
  /** Looks again, after the one under way. */
  const again = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!on) return;
    let over = false;
    let before: Look | null = null;
    let queue = Promise.resolve();
    let waiting = false;
    const next = () => {
      if (waiting) return;
      waiting = true;
      queue = queue.then(async () => {
        waiting = false;
        if (over) return;
        try {
          const now = await look(controller, workspaceId);
          const changed = before ? await between(controller, workspaceId, before, now) : [];
          before = now;
          if (!over && changed.length) setLast(changed);
        } catch {
          // The next change is a new try.
        }
      });
    };
    again.current = next;
    next();
    return () => {
      over = true;
      again.current = null;
      setLast(null);
    };
  }, [controller, workspaceId, on]);
  const seen = useRef(revision);
  useEffect(() => {
    if (seen.current === revision) return;
    seen.current = revision;
    again.current?.();
  }, [revision]);
  return last;
}

/**
 * Go to what changes, the newest last, never sooner than `FOLLOW_SETTLE_MS` after the last time. While `held` it waits;
 * not `following`, only the newest is kept for when it does. What waits when the turn is over is let go.
 */
export function useFollow(
  { working, following, held }: { working: boolean; following: boolean; held: boolean },
  path: string | null,
  disk: readonly Changed[] | null,
  go: (changed: Changed[]) => void,
): void {
  const waiting = useRef(new Map<string, Changed>());
  const last = useRef(-Infinity);
  const latest = useRef(go);
  latest.current = go;
  const add = (c: Changed) => {
    waiting.current.delete(c.path);
    waiting.current.set(c.path, c);
  };
  useEffect(() => {
    if (path) add({ path });
  }, [path]);
  useEffect(() => disk?.forEach(add), [disk]);
  const on = following && !held;
  useEffect(() => {
    if (!on) {
      if (!working) waiting.current.clear();
      else if (!following) waiting.current = new Map([...waiting.current].slice(-1));
      return;
    }
    if (!waiting.current.size) return;
    const run = () => {
      last.current = Date.now();
      const changed = [...waiting.current.values()].slice(-FOLLOW_TABS);
      waiting.current.clear();
      latest.current(changed);
    };
    const wait = last.current + FOLLOW_SETTLE_MS - Date.now();
    if (wait <= 0) return run();
    const timer = setTimeout(run, wait);
    return () => clearTimeout(timer);
  }, [on, following, working, path, disk]);
}
