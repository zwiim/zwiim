// A file's part of the review: what is left of it to keep or undo, drawn in place of its changes, and deciding on it.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { fullFile, type FileLine, type ReviewChange, type ReviewTarget } from "@zwiim/sdk";
import { useController, useHost, useOnline } from "@/lib/host-context";
import { handToChat } from "@/lib/page-handoff";
import { openReasons, rememberOpenReasons } from "@/lib/prefs";
import type { OpenAt } from "../../center/tabs";
import { focusArea } from "../areas";
import { CODE_INPUT } from "../code/options";
import { sameLines } from "../code/rows";
import type { Drive } from "../drive/attach";
import { linesText, reference, type Lines } from "../drive/lines";
import { LINE_BOX, type Ask, type DriveTo } from "../drive/SelectionBox";
import { sendFromCode } from "../drive/send";
import { ChangeActions, type Why } from "./ChangeActions";
import { stretches, type Handle, type Marks } from "./marks";
import { hasMore } from "./Reason";
import { ReviewBar } from "./ReviewBar";
import { decide, sayWrong, toldWhy, useReview, useReviewFile, type Decision } from "./store";
import { UndoDialog } from "./UndoDialog";
import { ASK_WHY_MESSAGE, changeName, isTest, NOT_CONNECTED, SAVE_FIRST, YOURS } from "./words";

/** What is left to review of `path`, while its changes show (`shown`). */
export function useFileReview(workspaceId: string, path: string, { code, active, shown }: { code: boolean; active: boolean; shown: boolean }) {
  const review = useReview(code ? workspaceId : null);
  const { detail, fresh, current } = useReviewFile(workspaceId, path, review, active);
  const [showAll, setShowAll] = useState(false);
  const patch = detail?.patch ?? null;
  const read = useMemo(() => (patch === null ? null : fullFile(patch, null)), [patch]);
  // Read again with nothing new, the lines stay the very ones the person is reading.
  const last = useRef<readonly FileLine[] | null>(null);
  const lines = read && last.current && sameLines(last.current, read) ? last.current : read;
  last.current = lines;
  return { review, detail, fresh, current, showAll, setShowAll, lines: shown && !showAll ? lines : null };
}

/** What names each change by its text, so it is known again wherever it has moved; alike ones by their order. */
function namesOf(lines: readonly FileLine[], changes: readonly [number, number][]): string[] {
  const times = new Map<string, number>();
  return changes.map(([from, to]) => {
    const text = lines.slice(from, to).map((l) => `${l.kind} ${l.text}`).join("\n");
    const n = times.get(text) ?? 0;
    times.set(text, n + 1);
    return `${n} ${text}`;
  });
}

/** One change, as the person saw it. */
interface Chosen {
  k: number;
  change: ReviewChange;
  seen: NonNullable<ReviewTarget["seen"]>;
  what: string;
  /** Its lines, to speak of it once it is gone. */
  about: Lines;
}

export function useReviewUi({
  data: { review, detail, fresh, current, showAll, setShowAll, lines },
  workspaceId,
  path,
  active,
  unsaved,
  working,
  blocked,
  split,
  drive,
  to,
  onAsk,
  asked: askedAt,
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
  /** The session to ask, and to tell. */
  to: DriveTo | null;
  onAsk(ask: Ask): void;
  /** Where the file was asked to open. */
  asked: OpenAt | undefined;
  onFile(path: string, change?: OpenAt["change"]): void;
  focusCode(): void;
}): { marks: Marks | null; rows: ReactNode; bar: ReactNode; onKeyDown(e: KeyboardEvent): void } {
  const controller = useController();
  const online = useOnline();
  const handle = useRef<Handle | null>(null);
  const [at, setAt] = useState(0);
  const [past, setPast] = useState(false);
  /** The undo that waits for a yes: the very change it was asked for, whatever moves meanwhile. */
  const [sure, setSure] = useState<Chosen | null>(null);
  const parts = useMemo(() => (lines ? stretches(lines) : []), [lines]);
  const count = parts.length;
  // Drawn and decided on must be the same changes: else the file is decided on whole.
  const changes = lines && count === detail?.changes.length ? detail.changes : null;
  const n = changes?.length ?? 0;
  const made = useRef<HTMLElement[]>([]);
  const els = useMemo(() => {
    while (made.current.length < n) made.current.push(document.createElement("div"));
    return made.current.slice(0, n);
  }, [n]);
  const reasons = changes && detail?.reasons?.length === n ? detail.reasons : null;
  const names = useMemo(() => (lines ? namesOf(lines, parts) : []), [lines, parts]);
  /** The change open to why it was made, by its name. */
  const [openName, setOpenName] = useState<string | null>(null);
  const openAt = openName === null ? -1 : names.indexOf(openName);
  const opened = openAt >= 0 && hasMore(reasons?.[openAt]) ? openAt : null;
  const [height, setHeight] = useState(0);
  const room = useMemo(() => (opened === null || !height ? null : { k: opened, height }), [opened, height]);
  /** The changes have just come on screen: where the caret then is, is the first one gone to. */
  const arriving = useRef(false);
  const arrived = useRef((_: number) => {});
  const onAt = useCallback((k: number) => {
    setAt(k);
    if (!arriving.current) return;
    arriving.current = false;
    arrived.current(k);
  }, []);
  const marks = useMemo<Marks | null>(() => (n ? { els, onAt, onPast: setPast, handle, room } : null), [els, n, onAt, room]);
  const counts = useMemo(() => (changes ?? []).map((c) => ({ added: c.new[1], removed: c.old[1] })), [changes]);
  const now = Math.min(at, Math.max(0, n - 1));
  const busy = !!review?.busy || !fresh;

  /** Gone to, a change opens, unless the person closed the last one. One that is only passed does not: opening moves the lines. */
  const openFor = (k: number) => setOpenName(openReasons() && hasMore(reasons?.[k]) ? names[k]! : null);
  const toggle = (k: number) => {
    const on = opened !== k;
    rememberOpenReasons(on);
    setOpenName(on ? names[k]! : null);
    // Its row stands in for one that has scrolled away, and what opens is under that one.
    if (on && past) handle.current?.go(k);
  };
  arrived.current = openFor;
  const shows = useRef(false);
  if (shows.current !== n > 0) arriving.current = shows.current = n > 0;

  // Decided on, a change goes: the next one takes its place, and the caret goes to it.
  const then = useRef<number | null>(null);
  useEffect(() => {
    if (then.current === null || !fresh) return;
    const k = then.current;
    then.current = null;
    if (n) {
      openFor(Math.min(k, n - 1));
      handle.current?.go(Math.min(k, n - 1));
    }
    if (!document.activeElement || document.activeElement === document.body) focusCode();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, fresh]);

  // Stepped to from another file: its first change, or its last, wherever it was left.
  const landed = useRef<number | null>(null);
  useEffect(() => {
    if (!askedAt?.change || landed.current === askedAt.n) return;
    // Typing that is not saved keeps the file on its text: the step is over, not waiting for its changes to show.
    if (!n && unsaved) landed.current = askedAt.n;
    // Behind another tab it was not read again: which change is the last is known once it is.
    if (!n || !current) return;
    landed.current = askedAt.n;
    const k = askedAt.change === "last" ? n - 1 : 0;
    openFor(k);
    handle.current?.go(k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedAt, n, current]);

  /** Change `k` as lines to speak of. */
  const linesOf = (k: number): Lines => {
    const [start, size] = changes![k]!.new;
    return { path, from: Math.max(1, start), to: Math.max(1, start + Math.max(0, size - 1)), saved: true, rows: lines!.slice(...parts[k]!) };
  };
  const pick = (k: number): Chosen | null => {
    const change = changes?.[k];
    if (!change || !detail || busy) return null;
    return { k, change, seen: { kept_id: detail.kept_id, now_id: detail.now_id }, what: changeName(k, n).toLowerCase(), about: linesOf(k) };
  };
  async function act(decision: Decision, picked: Chosen | null) {
    if (!picked || !online || (decision === "undo" && unsaved)) return;
    const { k, change, seen, what, about } = picked;
    then.current = k;
    const undone = decision === "undo" ? { label: reference(about), text: linesText(about, "I undid this change of yours.") } : null;
    if (!(await decide(controller, workspaceId, decision, { file: path, change, seen }, what, undone))) then.current = null;
  }
  const undo = (k: number) => (unsaved ? undefined : detail?.yours ? setSure(pick(k)) : void act("undo", pick(k)));
  const ask = (k: number) => {
    if (!drive) return;
    handle.current?.pick(k);
    drive.wanted.current = true;
    onAsk("ask");
  };
  const step = (by: 1 | -1) => {
    const files = review?.files ?? [];
    if (now + by >= 0 && now + by < n) {
      openFor(now + by);
      return handle.current?.go(now + by);
    }
    const i = files.findIndex((f) => f.path === path);
    const to = files[i + by];
    if (i >= 0 && to) onFile(to.path, by > 0 ? "first" : "last");
  };

  const agents = useHost((s) => s.agents);
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set());
  // The turn is over: what it did not answer can be asked again.
  useEffect(() => {
    if (!working) setAsked((all) => (all.size ? new Set() : all));
  }, [working]);
  const sessionId = to?.sessionId ?? null;
  const askWhy =
    sessionId && online && !working
      ? (k: number) => {
          const name = names[k]!;
          if (asked.has(name)) return;
          setAsked((all) => new Set([...all, name]));
          sendFromCode(controller, sessionId, linesText(linesOf(k), ASK_WHY_MESSAGE)).catch((e: unknown) => {
            setAsked((all) => new Set([...all].filter((x) => x !== name)));
            sayWrong(controller, workspaceId, e);
          });
        }
      : null;
  const files = review?.files;
  const tests = useMemo(() => (isTest(path) ? null : (files ?? []).map((f) => f.path).filter(isTest)), [files, path]);
  const why: Why | null = reasons && {
    reasons,
    opened,
    onToggle: toggle,
    agent: (id) => agents?.find((a) => a.agent === id)?.name ?? "The agent",
    tests,
    onAsk: askWhy,
    asked: (k) => asked.has(names[k]!),
    onHeight: setHeight,
  };

  const cannot = online ? null : NOT_CONNECTED;
  return {
    marks,
    rows: marks && (
      <>
        <ChangeActions els={els} counts={counts} at={now} asking={blocked} past={past} tight={split} busy={busy} cannot={cannot} cannotUndo={unsaved ? SAVE_FIRST : null} onKeep={(k) => void act("keep", pick(k))} onUndo={undo} onAsk={ask} why={why} />
        {sure !== null && (
          <UndoDialog title="Undo this change?" body={`${YOURS} Any in this change go too.`} onUndo={() => void act("undo", sure)} onClose={() => setSure(null)} />
        )}
      </>
    ),
    bar: review && active && (review.files?.length || review.said) ? (
      <ReviewBar
        workspaceId={workspaceId}
        review={review}
        path={path}
        changes={n}
        at={now}
        seen={detail && fresh ? { kept_id: detail.kept_id, now_id: detail.now_id } : null}
        unsaved={unsaved}
        working={working}
        showAll={showAll}
        onShowAll={setShowAll}
        onStep={step}
        onFile={onFile}
        onTellWhy={
          sessionId
            ? (undone) => {
                handToChat(sessionId, { kind: "note", ...undone });
                toldWhy(controller, workspaceId);
                focusArea("composer");
              }
            : null
        }
      />
    ) : null,
    onKeyDown(e) {
      if (!marks || blocked || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const on = e.target as Element;
      if (on.closest(`[${LINE_BOX}]`) || !on.closest(`[data-change], ${CODE_INPUT}`)) return;
      // On a change's own buttons, it is that change's.
      const row = on.closest<HTMLElement>("[data-change]");
      const which = row ? Number(row.dataset.change) : now;
      const run = { j: () => step(1), k: () => step(-1), y: () => void act("keep", pick(which)), n: () => undo(which), a: () => ask(which), w: () => (hasMore(reasons?.[which]) ? toggle(which) : reasons && !reasons[which] && askWhy?.(which)) }[e.key];
      // Held down, a key decides once.
      if (!run || (e.repeat && (e.key === "y" || e.key === "n"))) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    },
  };
}
