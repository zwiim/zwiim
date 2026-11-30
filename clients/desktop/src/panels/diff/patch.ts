// One review card's patch, fetched once the card is open and near the view,
// and again when the file's changes move on.

import { useEffect, useRef, useState, type RefObject } from "react";
import type { DiffFile, DiffRequest, WorkspaceDiff } from "@zwiim/sdk";
import { errorMessage, useController } from "@/lib/host-context";
import { signature } from "./scope";

/** How far outside the view a card starts loading, so it is ready when scrolled to. */
const NEAR = "600px 0px";

/** Whether `ref` is in (or near) `root`'s view. Without IntersectionObserver, always. */
export function useNearView(ref: RefObject<HTMLElement | null>, root: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), {
      root: root.current,
      rootMargin: NEAR,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, root]);
  return near;
}

export type PatchState =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; diff: WorkspaceDiff };

/**
 * `file`'s patch as `request` asks, loaded while `enabled`. What was loaded
 * stays shown while disabled; it loads again once enabled after the request,
 * the file's changes or `revision` moved.
 */
export function useFilePatch(
  workspaceId: string,
  file: DiffFile,
  request: DiffRequest,
  revision: number,
  enabled: boolean,
): { state: PatchState; retry(): void } {
  const controller = useController();
  const [state, setState] = useState<PatchState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([workspaceId, file.path, signature(file), request, revision, attempt]);
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || loaded.current === key) return;
    loaded.current = key;
    let live = true;
    controller.loadDiff(workspaceId, file.path, request).then(
      (diff) => live && setState({ status: "ready", diff }),
      (e: unknown) => {
        if (!live) return;
        loaded.current = null;
        setState({ status: "error", error: errorMessage(e) });
      },
    );
    return () => {
      live = false;
      if (loaded.current === key) loaded.current = null;
    };
    // `key` stands for the request, the file and the revision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);
  return { state, retry: () => setAttempt((a) => a + 1) };
}
