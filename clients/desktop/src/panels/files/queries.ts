// What the Files list asks the Host as the person types or the workspace
// changes: files by name, lines by content, and the branch's changed files.
// Each answer to an older question is dropped; the Host stops the older one
// too, through the panel's `query_id`.

import { useEffect, useRef, useState } from "react";
import type { DiffFile, FoundFiles, SearchResults } from "@zwiim/sdk";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { HIDDEN_DIFF_EVERY_MS } from "../DiffPanel";

/** How long typing pauses before the Host is asked. */
export const QUERY_SETTLE_MS = 150;

export type Answer<T> = { state: "idle" } | { state: "loading" } | { state: "done"; value: T } | { state: "error"; error: string };

/** Which files a query looks at. */
export interface QueryRules {
  ignored: boolean;
  hidden: boolean;
}

function useQuery<T>(key: string | null, ask: (queryId: string) => Promise<T>): Answer<T> {
  const [answer, setAnswer] = useState<Answer<T>>({ state: "idle" });
  const queryId = useRef(crypto.randomUUID());
  const asked = useRef(0);
  const latest = useRef(ask);
  latest.current = ask;
  useEffect(() => {
    const n = ++asked.current;
    if (key === null) return setAnswer({ state: "idle" });
    setAnswer({ state: "loading" });
    const timer = setTimeout(() => {
      latest
        .current(queryId.current)
        .then((value) => n === asked.current && setAnswer({ state: "done", value }))
        .catch((e) => n === asked.current && setAnswer({ state: "error", error: errorMessage(e) }));
    }, QUERY_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return answer;
}

/** Files whose name or path holds `query` (at most `limit`, else the Host's 200); idle for an empty one. */
export function useFindFiles(workspaceId: string, query: string, rules: QueryRules, limit?: number): Answer<FoundFiles> {
  const controller = useController();
  const q = query.trim();
  return useQuery(q ? JSON.stringify([workspaceId, q, rules.ignored, rules.hidden, limit]) : null, (query_id) =>
    controller.client.request("files.find", {
      workspace_id: workspaceId,
      query: q,
      include_ignored: rules.ignored,
      include_hidden: rules.hidden,
      query_id,
      ...(limit ? { limit } : {}),
    }),
  );
}

/** Lines holding `query`, once `enabled`; idle otherwise. */
export function useSearchFiles(workspaceId: string, query: string, enabled: boolean, rules: QueryRules): Answer<SearchResults> {
  const controller = useController();
  const q = query.trim();
  return useQuery(enabled && q ? JSON.stringify([workspaceId, q, rules.ignored, rules.hidden]) : null, (query_id) =>
    controller.client.request("files.search", {
      workspace_id: workspaceId,
      query: q,
      include_ignored: rules.ignored,
      include_hidden: rules.hidden,
      query_id,
    }),
  );
}

/**
 * The files this workspace changed, as the Diff tab counts them; null until
 * known and for a plain folder. Read again when the Host says they may have
 * changed: at once while `active`, else at most every few seconds.
 */
export function useChangedFiles(workspaceId: string, isGitRepo: boolean, active: boolean): DiffFile[] | null {
  const controller = useController();
  const revision = useHost((s) => s.diffRevision[workspaceId] ?? 0);
  const [files, setFiles] = useState<DiffFile[] | null>(null);
  const loads = useRef(0);
  const lastAt = useRef(0);
  useEffect(() => setFiles(null), [workspaceId]);
  useEffect(() => {
    if (!isGitRepo) return;
    const load = () => {
      const n = ++loads.current;
      lastAt.current = Date.now();
      controller.loadDiff(workspaceId).then(
        (d) => n === loads.current && setFiles(d.files),
        () => {},
      );
    };
    const wait = active ? 0 : Math.max(0, lastAt.current + HIDDEN_DIFF_EVERY_MS - Date.now());
    const timer = setTimeout(load, wait);
    return () => clearTimeout(timer);
  }, [controller, workspaceId, isGitRepo, active, revision]);
  return files;
}
