// An Edit asked for from the code, from being sent to its Keep or Undo. The file is copied as the agent sets out, and
// what is different when its turn ends is the result. One per file, in this window only.

import { useSyncExternalStore } from "react";
import { ZwiimClientError, type HostController } from "@zwiim/sdk";
import { editedFiles } from "./follow";
import { rebase } from "./merge";
import type { Sent } from "./send";

export interface EditRequest {
  /** Its number, unlike any other's. */
  n: number;
  workspaceId: string;
  sessionId: string;
  path: string;
  /** What was asked. */
  say: string;
  state: "queued" | "working" | "done";
  /** The file as the agent set out; null when the person's own save since cannot be told from the agent's lines. */
  before: string | null;
  /** The file as the turn left it; null while it runs, or when the file is gone. */
  after: string | null;
  /** How the turn ended, when it did not finish. */
  cut: "stopped" | "failed" | null;
  /** Other files the turn changed. */
  others: number;
}

/** What only the watcher needs of one. */
interface Watch {
  text: string;
  /** The message's id once it is the turn's: ours, or its place in the queue. */
  message: string | null;
  begun: boolean;
  others: Set<string>;
  gone?: ReturnType<typeof setTimeout>;
}

/** A message that left the queue shows as the turn's within this, or it was taken out. */
const LEFT_QUEUE_MS = 5_000;

/** The requests of one Host. */
interface Asked {
  requests: Map<string, EditRequest>;
  watches: Map<number, Watch>;
  listeners: Set<() => void>;
  /** Stops watching the Host's sessions; null while nothing is waited for. */
  stop: (() => void) | null;
}
const hosts = new WeakMap<HostController, Asked>();
function askedOf(controller: HostController): Asked {
  let asked = hosts.get(controller);
  if (!asked) hosts.set(controller, (asked = { requests: new Map(), watches: new Map(), listeners: new Set(), stop: null }));
  return asked;
}
let count = 0;

const keyOf = (workspaceId: string, path: string) => `${workspaceId}\n${path}`;
const tell = (asked: Asked) => {
  for (const l of [...asked.listeners]) l();
};
function put(asked: Asked, r: EditRequest, change: Partial<EditRequest>): void {
  const { requests } = asked;
  const key = keyOf(r.workspaceId, r.path);
  const now = requests.get(key);
  if (now?.n !== r.n) return;
  requests.set(key, { ...now, ...change });
  tell(asked);
}

export function useEditRequest(controller: HostController, workspaceId: string, path: string): EditRequest | null {
  const { requests, listeners } = askedOf(controller);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => requests.get(keyOf(workspaceId, path)) ?? null,
  );
}

/** Kept, or not worth showing any more. */
export function dropRequest(controller: HostController, r: EditRequest): void {
  const asked = askedOf(controller);
  const { requests, watches } = asked;
  const key = keyOf(r.workspaceId, r.path);
  if (requests.get(key)?.n === r.n) requests.delete(key);
  const watch = watches.get(r.n);
  if (watch?.gone) clearTimeout(watch.gone);
  watches.delete(r.n);
  tell(asked);
}

const read = (controller: HostController, r: Pick<EditRequest, "workspaceId" | "path">) =>
  controller.client.request("files.read", { workspace_id: r.workspaceId, path: r.path });

/** Ask for an edit: `send` sends `text`, once the file has been copied. */
export async function requestEdit(
  controller: HostController,
  ask: Pick<EditRequest, "workspaceId" | "sessionId" | "path" | "say"> & { text: string },
  send: () => Promise<Sent>,
): Promise<void> {
  const asked = askedOf(controller);
  const { requests, watches } = asked;
  const { content } = await read(controller, ask);
  const { outcome, id } = await send();
  const { text, ...rest } = ask;
  const earlier = requests.get(keyOf(ask.workspaceId, ask.path));
  const r: EditRequest = {
    ...rest,
    n: ++count,
    state: outcome === "queued" ? "queued" : "working",
    // Asked again before the first is done, both are one change to take back.
    before: earlier?.state === "working" ? earlier.before : content,
    after: null,
    cut: null,
    others: 0,
  };
  if (earlier) dropRequest(controller, earlier);
  requests.set(keyOf(r.workspaceId, r.path), r);
  watches.set(r.n, { text, message: outcome === "queued" ? null : id, begun: outcome === "steered", others: new Set() });
  asked.stop ??= controller.store.subscribe(() => watch(controller));
  tell(asked);
  watch(controller);
}

function watch(controller: HostController): void {
  const asked = askedOf(controller);
  for (const r of [...asked.requests.values()]) {
    const w = asked.watches.get(r.n);
    if (!w) continue;
    if (r.state === "queued") waitInQueue(controller, r, w);
    else if (r.state === "working") untilDone(controller, r, w);
  }
  if (!asked.watches.size) {
    asked.stop?.();
    asked.stop = null;
  }
}

function waitInQueue(controller: HostController, r: EditRequest, w: Watch): void {
  const asked = askedOf(controller);
  const { sessions, sessionsByWorkspace } = controller.store.getState();
  const queue = sessionsByWorkspace[r.workspaceId]?.find((s) => s.session_id === r.sessionId)?.follow_ups ?? [];
  // The Host sends it under its place in the queue, not under the id we gave.
  w.message ??= queue.filter((f) => f.text === w.text).at(-1)?.follow_up_id ?? null;
  const sent = sessions[r.sessionId]?.live.userMessage;
  if (!w.message) {
    // It may have gone out before the queue was seen.
    if (sent?.blocks.some((b) => b.type === "text" && b.text === w.text)) w.message = sent.message_id;
    else return;
  }
  if (sent?.message_id === w.message) {
    if (w.gone) clearTimeout(w.gone);
    w.begun = true;
    put(asked, r, { state: "working" });
    // The file as it is now that the agent sets out: what waited before it may have changed it.
    void read(controller, r).then(
      (file) => put(asked, r, { before: file.content }),
      () => put(asked, r, { before: null }),
    );
  } else if (!queue.some((f) => f.follow_up_id === w.message)) w.gone ??= setTimeout(() => dropRequest(controller, r), LEFT_QUEUE_MS);
}

function untilDone(controller: HostController, r: EditRequest, w: Watch): void {
  const state = controller.store.getState();
  const view = state.sessions[r.sessionId];
  if (!view || view.attach !== "live") return;
  const workspace = state.workspaces?.find((x) => x.workspace_id === r.workspaceId);
  if (view.agentStatus === "prompting") {
    w.begun = true;
    if (workspace) for (const path of editedFiles(view, workspace)) w.others.add(path);
    return;
  }
  if (!w.begun) return;
  askedOf(controller).watches.delete(r.n);
  w.others.delete(r.path);
  const cut = view.lastError ? "failed" : view.lastStopReason === "cancelled" ? "stopped" : null;
  const done = { state: "done" as const, cut: cut as EditRequest["cut"], others: w.others.size };
  void read(controller, r).then(
    (file) => put(askedOf(controller), r, { ...done, after: file.content }),
    () => put(askedOf(controller), r, { ...done, after: null }),
  );
}

/** The person saved the file while the agent worked on it: theirs is not the agent's to take back. */
export function savedMeanwhile(controller: HostController, workspaceId: string, path: string, from: string, to: string): void {
  const asked = askedOf(controller);
  const r = asked.requests.get(keyOf(workspaceId, path));
  if (r?.state === "working" && r.before !== null) put(asked, r, { before: rebase(from, to, r.before) });
}

/** `file` without the agent's lines; null when they changed again since, or were never told apart. */
export function without(r: EditRequest, file: string): string | null {
  return r.before === null || r.after === null ? null : rebase(r.after, r.before, file);
}

/** Take the agent's lines back out of the file; false when that cannot be done any more. */
export async function undoRequest(controller: HostController, r: EditRequest): Promise<boolean> {
  for (let again = false; ; again = true) {
    const file = await read(controller, r);
    const content = without(r, file.content);
    if (content === null) return false;
    try {
      await controller.client.request("files.write", { workspace_id: r.workspaceId, path: r.path, content, etag: file.etag });
      dropRequest(controller, r);
      return true;
    } catch (e) {
      // Written between the two: once more, from what it is now.
      if (again || !(e instanceof ZwiimClientError) || e.code !== "file_changed") throw e;
    }
  }
}
