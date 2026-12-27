// A file's part of the review: what is left of it to keep or undo, drawn in place of its changes, and deciding on it.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { fullFile, type FileLine } from "@zwiim/sdk";
import { useController, useOnline } from "@/lib/host-context";
import { sameLines } from "../code/rows";
import type { Drive } from "../drive/attach";
import { LINE_BOX, type Ask } from "../drive/SelectionBox";
import { ChangeActions } from "./ChangeActions";
import { stretches, type Handle, type Marks } from "./marks";
import { ReviewBar } from "./ReviewBar";
import { decide, useReview, useReviewFile, type Decision } from "./store";
import { UndoDialog } from "./UndoDialog";
import { changeName, NOT_CONNECTED, SAVE_FIRST, YOURS } from "./words";

/** What is left to review of `path`, while its changes show (`shown`). */
export function useFileReview(workspaceId: string, path: string, { code, active, shown }: { code: boolean; active: boolean; shown: boolean }) {
  const review = useReview(code ? workspaceId : null);
  const { detail, fresh } = useReviewFile(workspaceId, path, review, active);
  const [showAll, setShowAll] = useState(false);
  const patch = detail?.patch ?? null;
  const read = useMemo(() => (patch === null ? null : fullFile(patch, null)), [patch]);
  // Read again with nothing new, the lines stay the very ones the person is reading.
  const last = useRef<readonly FileLine[] | null>(null);
  const lines = read && last.current && sameLines(last.current, read) ? last.current : read;
  last.current = lines;
  return { review, detail, fresh, showAll, setShowAll, lines: shown && !showAll ? lines : null };
}

export function useReviewUi({
  data: { review, detail, fresh, showAll, setShowAll, lines },
  workspaceId,
  path,
  active,
  unsaved,
  working,
  blocked,
  split,
  drive,
  onAsk,
  onFile,
  focusCode,
}: {
  data: ReturnType<typeof useFileReview>;
  workspaceId: string;
  path: string;
  active: boolean;
  unsaved: boolean;
  working: boolean;
  /** Something else is drawn over it, or waits for an answer: its keys are off. */
  blocked: boolean;
  /** Drawn side by side. */
  split: boolean;
  drive: Drive | null;
  onAsk(ask: Ask): void;
  onFile(path: string): void;
  focusCode(): void;
}): { marks: Marks | null; rows: ReactNode; bar: ReactNode; onKeyDown(e: KeyboardEvent): void } {
  const controller = useController();
  const online = useOnline();
  const handle = useRef<Handle | null>(null);
  const [at, setAt] = useState(0);
  const [sure, setSure] = useState<number | null>(null);
  const count = useMemo(() => (lines ? stretches(lines).length : 0), [lines]);
  // Drawn and decided on must be the same changes: else the file is decided on whole.
  const changes = lines && count === detail?.changes.length ? detail.changes : null;
  const n = changes?.length ?? 0;
  const made = useRef<HTMLElement[]>([]);
  const els = useMemo(() => {
    while (made.current.length < n) made.current.push(document.createElement("div"));
    return made.current.slice(0, n);
  }, [n]);
  const marks = useMemo<Marks | null>(() => (n ? { els, onAt: setAt, handle } : null), [els, n]);
  const now = Math.min(at, Math.max(0, n - 1));
  const busy = !!review?.busy || !fresh;

  // Decided on, a change goes: the next one takes its place, and the caret goes to it.
  const then = useRef<number | null>(null);
  useEffect(() => {
    if (then.current === null || !fresh) return;
    const k = then.current;
    then.current = null;
    if (n) handle.current?.go(Math.min(k, n - 1));
    if (!document.activeElement || document.activeElement === document.body) focusCode();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, fresh]);

  async function act(decision: Decision, k: number) {
    const change = changes?.[k];
    if (!change || !detail || busy || !online || (decision === "undo" && unsaved)) return;
    const seen = { kept_id: detail.kept_id, now_id: detail.now_id };
    then.current = k;
    if (!(await decide(controller, workspaceId, decision, { file: path, change, seen }, changeName(k, n).toLowerCase()))) then.current = null;
  }
  const undo = (k: number) => (unsaved ? undefined : detail?.yours ? setSure(k) : void act("undo", k));
  const ask = (k: number) => {
    if (!drive) return;
    handle.current?.pick(k);
    drive.wanted.current = true;
    onAsk("ask");
  };
  const step = (by: 1 | -1) => {
    const files = review?.files ?? [];
    if (now + by >= 0 && now + by < n) return handle.current?.go(now + by);
    const i = files.findIndex((f) => f.path === path);
    const to = files[i + by];
    if (i >= 0 && to) onFile(to.path);
  };

  const cannot = online ? null : NOT_CONNECTED;
  return {
    marks,
    rows: marks && (
      <>
        <ChangeActions els={els} at={now} tight={split} busy={busy} cannot={cannot} cannotUndo={unsaved ? SAVE_FIRST : null} onKeep={(k) => void act("keep", k)} onUndo={undo} onAsk={ask} />
        {sure !== null && (
          <UndoDialog title="Undo this change?" body={`${YOURS} Any in this change go too.`} onUndo={() => void act("undo", sure)} onClose={() => setSure(null)} />
        )}
      </>
    ),
    bar: review && active && (
      <ReviewBar
        workspaceId={workspaceId}
        review={review}
        path={path}
        changes={n}
        at={now}
        unsaved={unsaved}
        working={working}
        showAll={showAll}
        onShowAll={setShowAll}
        onStep={step}
        onFile={onFile}
      />
    ),
    onKeyDown(e) {
      if (!marks || blocked || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const on = e.target as Element;
      if (on.closest(`[${LINE_BOX}]`) || !on.closest("[data-change], .cm-content")) return;
      const run = { j: () => step(1), k: () => step(-1), y: () => void act("keep", now), n: () => undo(now), a: () => ask(now) }[e.key];
      // Held down, a key decides once.
      if (!run || (e.repeat && (e.key === "y" || e.key === "n"))) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    },
  };
}
