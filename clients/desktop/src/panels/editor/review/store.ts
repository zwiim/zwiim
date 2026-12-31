// What agents changed in a worktree and the person has not kept or undone, as the Host has it: one list per worktree for
// everything that shows it, read again when the Host says files, or the review, may have moved.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hasCapability, ZwiimClientError, type HostController, type ReviewDetail, type ReviewFile, type ReviewTarget } from "@zwiim/sdk";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { plural } from "@/lib/utils";

/** The last decision, to put back; and what went wrong with the one after it. */
export interface Said {
  text: string;
  putBack: string | null;
  error: boolean;
  /** What was undone, to tell the agent why. */
  undone?: Undone | null;
}

/** An undone change or file, as the agent is told of it. */
export interface Undone {
  label: string;
  text: string;
}

interface Place {
  files: ReviewFile[] | null;
  /** Names the list the files are from. */
  listId: string;
  truncated: boolean;
  said: Said | null;
  /** A decision is on its way. */
  busy: boolean;
  /** Goes up with each decision: what was read before it is old. */
  decisions: number;
  /** The worktree's revision and decisions the list was asked for at. */
  asked: string;
}

const NONE: Place = { files: null, listId: "", truncated: false, said: null, busy: false, decisions: 0, asked: "" };
const hosts = new WeakMap<HostController, Map<string, Place>>();
const listeners = new Set<() => void>();

const placeOf = (c: HostController, id: string): Place => hosts.get(c)?.get(id) ?? NONE;
function put(c: HostController, id: string, change: Partial<Place>): void {
  let places = hosts.get(c);
  if (!places) hosts.set(c, (places = new Map()));
  places.set(id, { ...placeOf(c, id), ...change });
  for (const l of [...listeners]) l();
}

const listen = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export interface Review extends Omit<Place, "files" | "asked"> {
  /** Null until known. */
  files: readonly ReviewFile[] | null;
}

/** What is being read, and whether it is to be read again after: files change faster than a large repository is compared. */
const reading = new WeakMap<HostController, Map<string, { again: (() => Promise<void>) | null }>>();
async function once(c: HostController, what: string, read: () => Promise<void>): Promise<void> {
  let all = reading.get(c);
  if (!all) reading.set(c, (all = new Map()));
  const now = all.get(what);
  if (now) return void (now.again = read);
  const mine: { again: (() => Promise<void>) | null } = { again: read };
  all.set(what, mine);
  while (mine.again) {
    const next = mine.again;
    mine.again = null;
    // Mid-merge, say: what was known stays, and the next change asks again.
    await next().catch(() => {});
  }
  all.delete(what);
}

/** The review of worktree `id`, kept up while used; null where the Host has none, and for no worktree. */
export function useReview(id: string | null): Review | null {
  const controller = useController();
  const has = useHost(
    (s) => !!id && hasCapability(s.connection.compat, "workspace.review") && !!s.workspaces?.find((w) => w.workspace_id === id)?.is_git_repo,
  );
  const revision = useHost((s) => (has ? (s.diffRevision[id!] ?? 0) : 0));
  const place = useSyncExternalStore(listen, () => (has ? placeOf(controller, id!) : NONE));
  const { decisions } = place;
  useEffect(() => {
    const asked = `${revision} ${decisions}`;
    if (!has || placeOf(controller, id!).asked === asked) return;
    put(controller, id!, { asked });
    void once(controller, `list ${id!}`, async () => {
      const at = placeOf(controller, id!).asked;
      const { list_id, files, truncated } = await controller.client.request("review.list", { workspace_id: id! });
      // One asked for since a decision, or a change, is on its way.
      if (placeOf(controller, id!).decisions === Number(at.split(" ")[1])) put(controller, id!, { listId: list_id, files, truncated });
    });
  }, [controller, id, has, revision, decisions]);
  return has ? place : null;
}

/** File `path` of `review`, read while `on`: null when it has nothing to review; `fresh` once read since the last decision, `current` once read since anything changed. */
export function useReviewFile(id: string, path: string, review: Review | null, on: boolean): { detail: ReviewDetail | null; fresh: boolean; current: boolean } {
  const controller = useController();
  const revision = useHost((s) => s.diffRevision[id] ?? 0);
  const listed = !!review?.files?.some((f) => f.path === path);
  const [read, setRead] = useState<{ detail: ReviewDetail | null; decisions: number; revision: number }>({ detail: null, decisions: 0, revision: -1 });
  const n = useRef(0);
  const decisions = review?.decisions ?? 0;
  useEffect(() => {
    const mine = ++n.current;
    if (!listed) return setRead({ detail: null, decisions, revision });
    if (!on) return;
    void once(controller, `file ${id} ${path}`, async () => {
      if (mine !== n.current) return;
      const d = await controller.client.request("review.file", { workspace_id: id, file: path });
      if (decisions === placeOf(controller, id).decisions) setRead({ detail: d.kept_id === null && d.now_id === null ? null : d, decisions, revision });
    });
  }, [controller, id, path, listed, on, revision, decisions]);
  return { detail: listed ? read.detail : null, fresh: read.decisions === decisions, current: read.decisions === decisions && read.revision === revision };
}

export type Decision = "keep" | "undo";

/** Keep or undo `target`, `what` it is in words. False, and said, when the Host did not. */
export async function decide(controller: HostController, id: string, decision: Decision, target: ReviewTarget, what: string, undone: Undone | null = null): Promise<boolean> {
  if (placeOf(controller, id).busy) return false;
  put(controller, id, { busy: true });
  const next = () => placeOf(controller, id).decisions + 1;
  try {
    const params = { workspace_id: id, ...target };
    const done = decision === "keep" ? { ...(await controller.client.request("review.keep", params)), left: [] } : await controller.client.request("review.undo", params);
    const left = done.left.length ? ` ${plural(done.left.length, "file", "files")} could not be undone.` : "";
    const text = `${decision === "keep" ? "Kept" : "Undid"} ${what}.${left}`;
    put(controller, id, { busy: false, decisions: next(), said: { text, putBack: done.put_back, error: !!left, undone } });
    return true;
  } catch (e) {
    // It moved: it is read again, and what could be put back still can.
    const { said } = placeOf(controller, id);
    const moved = e instanceof ZwiimClientError && e.code === "review_moved";
    put(controller, id, { busy: false, ...(moved && { decisions: next() }), said: { text: errorMessage(e), putBack: said?.putBack ?? null, error: true } });
    return false;
  }
}

/** Say that something about the review went wrong, over what was said; the last decision can still be put back. */
export function sayWrong(controller: HostController, id: string, e: unknown): void {
  put(controller, id, { said: { text: errorMessage(e), putBack: placeOf(controller, id).said?.putBack ?? null, error: true } });
}

/** What was undone is being told: it is not offered again. */
export function toldWhy(controller: HostController, id: string): void {
  const { said } = placeOf(controller, id);
  if (said) put(controller, id, { said: { ...said, undone: null } });
}

/** Take the last decision back. */
export async function putBack(controller: HostController, id: string): Promise<void> {
  const { said, busy, decisions } = placeOf(controller, id);
  if (!said?.putBack || busy) return;
  put(controller, id, { busy: true });
  try {
    await controller.client.request("review.put_back", { workspace_id: id, put_back: said.putBack });
    put(controller, id, { busy: false, decisions: decisions + 1, said: { text: "Put back.", putBack: null, error: false } });
  } catch (e) {
    const moved = e instanceof ZwiimClientError && e.code === "review_moved";
    const text = moved ? "The files changed since, so it can't be put back." : errorMessage(e);
    put(controller, id, { busy: false, said: { text, putBack: moved ? null : said.putBack, error: true } });
  }
}
