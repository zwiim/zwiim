import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { previewKind } from "@zwiim/preview";
import { isMarkdown, isSessionWorking, type DiffRequest, type FileLine } from "@zwiim/sdk";
import { SPLIT_ROOM } from "@/constants";
import { isTauri } from "@/lib/bridge";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { CODE_SCROLL, FILE_EDITOR } from "@/lib/panel-busy";
import { isModKey } from "@/lib/platform";
import { codeWrap, diffLayout, markdownStyle, rememberCodeWrap } from "@/lib/prefs";
import { matches as matchesKey, shortcut } from "@/lib/shortcuts";
import { useNarrow } from "@/lib/use-narrow";
import { usePref } from "@/lib/use-pref";
import type { OpenAt } from "../center/tabs";
import { toDoc } from "../editor/code/text";
import { focusOn } from "../editor/code/focus";
import { hasSides } from "../editor/code/rows";
import { movedLine } from "../editor/drive/merge";
import { LINE_BOX, useSelectionBox, type Ask, type DriveTo } from "../editor/drive/SelectionBox";
import { FindBar } from "../preview/FindBar";
import { PreviewLoading } from "../preview/PreviewState";
import { DriveStrip, ProposalStrip, RequestStrip } from "../editor/drive/DriveStrip";
import { dropRequest } from "../editor/drive/requests";
import { ConflictBanner } from "./conflict";
import type { Place } from "./place";
import { lineDiff } from "./line-diff";
import { useFileEdit } from "./use-file-edit";
import { countLines, LARGE_TEXT_CHARS, LARGE_TEXT_LINES, LOAD_ALL_LINES } from "./use-file-load";
import { useFileStatus } from "./use-file-status";
import { useOpenElsewhere } from "./use-open-elsewhere";
import { useFileFind } from "./use-file-find";
import { useFileChanges, type GivenChanges } from "./use-file-changes";
import { NOT_SAVED_NOTE, PreviewBody, TextBody } from "./ViewerBody";
import { useAgentView } from "../editor/drive/use-agent-view";
import { writingAt } from "../editor/review/writing";
import { useFileReview, useReviewUi } from "../editor/review/use-file-review";
import { ViewerHeader } from "./ViewerHeader";
import { LargeFileBanner, StatusBar, StatusFacts } from "./ViewerParts";

export { LARGE_TEXT_CHARS, LARGE_TEXT_LINES, LOAD_ALL_LINES };

/** What a file with no lines of its own hands the text body. */
const NO_LINES = { bars: false, matches: [], current: 0, onCaret: () => {} };

/** Numbers for what takes a file's place, a line to go to each: below any `OpenAt`'s. */
let flashes = 0;
const goTos = new Map<string, number>();
function goToOf(key: string): number {
  let n = goTos.get(key);
  if (n === undefined) goTos.set(key, (n = -1 - goTos.size));
  return n;
}

/** Following the text as it is written: a line each, below every other number to go to. */
const WRITING_GOES = -1e6;

/** The line that is now where lines were only taken out. */
function firstAfter(lines: readonly FileLine[]): number {
  const at = lines.findIndex((l) => l.kind !== "ctx");
  return lines.slice(at).find((l) => l.new !== null)?.new ?? Math.max(1, lines.filter((l) => l.new !== null).at(-1)?.new ?? 1);
}

/**
 * One file's contents in its own tab. Text opens to read; Edit (or a
 * double-click, or ⌘E) types into it, and Save (⌘S) writes it with the etag
 * it was read at. Markdown shows as a page, its source, or both. A file the
 * agent changes while you edit it asks what to keep; one that changes while
 * you read it updates and its changed lines glow. What has no preview opens
 * in its own app. `active` is whether its tab is the one showing.
 */
export function FileView({
  workspaceId,
  path,
  active = true,
  changes: given,
  actions,
  startEditing = false,
  code = false,
  changesFrom,
  at: openAt,
  onStopEditing,
  onDirty,
  onReveal,
  onAddToChat,
  driveTo = null,
  follow = false,
  statusSlot = null,
}: {
  workspaceId: string;
  path: string;
  active?: boolean;
  /** Lines changed against a base, for the text `text` (the diff tab's edit); else the viewer reads them. */
  changes?: GivenChanges;
  /** More header buttons, before the file's own. */
  actions?: React.ReactNode;
  /** Opens editing, for a view that only shows the file to edit it. */
  startEditing?: boolean;
  /** In the Editor: a file that can be typed into is, at once, in the code surface. */
  code?: boolean;
  /** The comparison its changes come from (the Diff list's scope); the branch's by default. */
  changesFrom?: DiffRequest;
  /** Where to open it. Typing under way stays as it is. */
  at?: OpenAt;
  /** Done leaves editing through this, rather than staying in the viewer. */
  onStopEditing?(): void;
  /** Whether there are unsaved edits, as that changes. */
  onDirty?(dirty: boolean): void;
  /** Show a folder (or the file) in the Files list. */
  onReveal?(path: string): void;
  /** Hand the file to the chat. */
  onAddToChat?(path: string): void;
  /** In the Editor, on screen: the session its lines can be asked about in. */
  driveTo?: DriveTo | null;
  /** Goes to the lines the agent changes, as they change. */
  follow?: boolean;
  /** In the Editor, where the file on screen says how it stands; elsewhere it has a line of its own. */
  statusSlot?: HTMLElement | null;
}) {
  const controller = useController();
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const elsewhere = useOpenElsewhere(workspaceId, path);
  // A line is a line of the text, not of the page made from it.
  const [mode, setMode] = useState<"rendered" | "source">(openAt?.line ? "source" : "rendered");
  const [md, setMd] = useState<"preview" | "source" | "split">(openAt?.line ? "source" : "preview");
  const [view, setView] = useState<"file" | "changes">(openAt?.view === "changes" ? "changes" : "file");
  const [actual, setActual] = useState(false);
  const [imageSize, setImageSize] = useState<{ w: number; h: number } | null>(null);
  // Where the person is in the file, kept from the Chat view to the Editor and from its text to its changes.
  const place = useRef<Place | null>(null);
  const [caret, setCaret] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  // A page renders only in the app, where it gets its own origin.
  const page = previewKind(path.slice(path.lastIndexOf("/") + 1)) === "html" && isTauri();
  const file = useFileEdit({
    workspaceId,
    path,
    page,
    mode,
    code,
    startEditing,
    openLine: openAt?.line,
    place,
    onStop: (table) => {
      // Replace on a CSV/TSV edits it; left open, it would start editing again.
      if (table) find.setReplacing(false);
      onStopEditing?.();
    },
  });
  const { read, onDisk, text, typed, dirty, canType, typing, sheet, sheetEditable, large, saving, save, conflict } = file;
  const { kind, shown, failure, setFailure, loading, reloads, partial, flash, refresh, revision } = file.load;
  const isGitRepo = useHost((s) => s.workspaces?.find((w) => w.workspace_id === workspaceId)?.is_git_repo ?? false);
  useEffect(() => onDirty?.(dirty), [onDirty, dirty]);
  const book = usePref(markdownStyle) === "book";
  const layout = usePref(diffLayout);
  const wrap = usePref(codeWrap);
  const onViewError = useCallback((e: unknown) => setFailure(e), [setFailure]);
  // Asked again for a file already open.
  const askedAt = useRef(openAt?.n);
  useEffect(() => {
    if (!openAt || openAt.n === askedAt.current) return;
    askedAt.current = openAt.n;
    if (sheet || (file.editing && !code)) return;
    // Its text, for a line of it; its changes do not have typing that is not saved.
    if (openAt.view !== "same") {
      if (!(file.editing && openAt.view === "changes")) setView(openAt.view ?? "file");
      conflict.setComparing(false);
    }
    if (!openAt.line) return;
    setMd("source");
    setMode("source");
    if (openAt.line > LARGE_TEXT_LINES) file.loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAt]);

  const markdown = isMarkdown(path) && !!read;
  const preview = markdown && md === "preview";
  // Text that can't be typed into here (replace may still change it).
  const readOnly = (!!read && !canType) || !!partial;

  function startEdit() {
    if (sheetEditable && !sheet) return void file.startSheet();
    if (!canType || (file.editing && !code)) return;
    if (!code) file.startTyping();
    if (preview) setMd("split");
    setView("file");
    focusCode();
  }

  /** Put the caret in the text, or its changes, once they have mounted. */
  function focusCode() {
    requestAnimationFrame(() => {
      const at = (mark: string) => root.current?.querySelector<HTMLElement>(`[${mark}]`);
      focusOn(at(FILE_EDITOR) ?? at(CODE_SCROLL));
    });
  }

  const changes = useFileChanges({
    workspaceId,
    path,
    on: isGitRepo && kind === "text",
    given,
    from: changesFrom,
    revision,
    loading,
    onDisk,
    missing: !read && !!failure,
    text,
    view,
    code,
  });
  const { gone } = changes;
  // What agents changed here and is not kept yet, where the Host remembers it.
  const reviewing = useFileReview(workspaceId, path, { code, active, shown: view === "changes" || gone });
  const [ask, setAsk] = useState<Ask | null>(null);
  const { comparing, theirs } = conflict;
  const compareLines = useMemo(() => (comparing && theirs && typed ? lineDiff(theirs.content, typed.text) : null), [comparing, theirs, typed]);
  const agent = useAgentView({
    workspaceId,
    path,
    code,
    active,
    driveTo,
    read,
    onDisk,
    conflicted: !!theirs,
    missing: !!failure,
    unread: kind !== "text" || !!partial,
    reviewed: !!reviewing.review,
    comparing: !!compareLines,
    dirty,
    asking: !!ask,
    onLook: () => setAsk(null),
    refresh,
  });
  const { over, written } = agent;
  // The Editor draws a comparison as lines, which find searches whole, folded or not.
  const reviewLines = over || compareLines || written ? null : reviewing.lines;
  const comparison = code ? (over?.lines ?? compareLines ?? written?.lines ?? reviewLines ?? changes.lines) : null;

  // Too narrow for two columns, it is one, whatever is chosen.
  const narrow = useNarrow(root, SPLIT_ROOM);
  const shownLayout = code && narrow ? "unified" : layout;
  const twoSided = !!comparison && hasSides(comparison);

  const search = useFileFind({
    active,
    root,
    content,
    shown,
    text,
    page: preview,
    comparison,
    table: sheet?.table ?? null,
    onShowText: showText,
    onText: file.onReplaced,
    onTable: file.onTable,
  });
  const { find } = search;
  // Replace works on the source, typed into: opening it leaves the rendered
  // Markdown and starts editing (a CSV/TSV says why it cannot, closing the row again).
  useEffect(() => {
    if (!find.replacing || !file.replaceable) return;
    if (preview) setMd("source");
    if (canType && !typing) file.startTyping();
    if (code) showText();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [find.replacing, file.replaceable, preview, canType, typing, code]);
  const starting = useRef(false);
  useEffect(() => {
    if (!find.replacing || !sheetEditable || sheet || starting.current) return;
    starting.current = true;
    void file.startSheet().then((ok) => {
      starting.current = false;
      if (!ok) find.setReplacing(false);
    });
  });

  /** Leave a comparison for the file's own text. */
  function showText() {
    setView("file");
    conflict.setComparing(false);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.target instanceof Element && e.target.closest(`[${LINE_BOX}]`)) return;
    if (isModKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (dirty && !saving) void save();
      return;
    }
    if (code && matchesKey(e, shortcut("wrap-lines").combo) && e.target instanceof Element && e.target.closest('[aria-readonly="true"]')) {
      e.preventDefault();
      rememberCodeWrap(!wrap);
      return;
    }
    // ⌘E edits here; in a text field elsewhere it dictates.
    if (matchesKey(e, shortcut("dictate").combo) && !sheet && (code || !file.editing)) {
      e.preventDefault();
      // In the Editor it goes back too: between a file's text and its changes.
      if (code && view === "file" && changed) {
        find.setReplacing(false);
        setView("changes");
        focusCode();
      }
      else startEdit();
    }
  }

  async function undo() {
    if (!agent.request || agent.request.undoing) return;
    file.setError(null);
    try {
      await agent.request.undo();
      focusCode();
    } catch (e) {
      file.setError(errorMessage(e));
    }
  }

  const { drive, ui: lineBox } = useSelectionBox({
    code,
    to: driveTo,
    // Lines that are not written yet are answered, not asked about.
    on: active && !written && !over?.proposed && (!!comparison || (text !== null && !preview)),
    workspaceId,
    path,
    // Your typing is what Compare draws; the file's changes are of what is on disk.
    saved: comparison ? !!over || !compareLines : !dirty,
    open: ask,
    setOpen: setAsk,
    save: dirty && !sheet ? save : null,
    // Changes shows the file as it is on disk; the typing about to be saved moves its lines.
    moved: (line) => (comparison && !compareLines && typed ? movedLine(toDoc(typed.source), toDoc(typed.text), line) : line),
    focusCode,
  });
  const agentsWork = useHost((s) => !!reviewing.review && !!s.sessionsByWorkspace[workspaceId]?.some((x) => isSessionWorking(x)));
  const reviewUi = useReviewUi({
    data: reviewing,
    workspaceId,
    path,
    active,
    unsaved: dirty,
    working: agentsWork,
    blocked: !reviewLines || agent.pending || !!ask,
    split: shownLayout === "split" && twoSided,
    drive: driveTo?.sessionId ? drive : null,
    to: driveTo,
    onAsk: setAsk,
    asked: openAt,
    onFile: (next, change) => driveTo?.onReview(next, change),
    focusCode,
  });

  const editable = canType || sheetEditable;
  // In the Editor typing is no mode to enter or leave: there is Save while there is something to save.
  const inEdit = (typing && !code) || !!sheet;
  const canSave = inEdit || (code && dirty);
  const status = useFileStatus({
    path,
    shown,
    imageSize,
    text,
    saved: read?.content ?? null,
    page: preview,
    code,
    caret: typing || code ? caret : null,
    saving,
    dirty,
    flash: flash?.lines ?? null,
    savedOnce: file.savedOnce,
    inEdit,
  });
  const changed = !given && (read || gone) ? changes.file : null;
  const differs = !inEdit && !over ? changed : null;
  const codeBody = code ? { wrap, epoch: file.epoch, mine: file.mine } : null;
  // A line past what a large file opens with waits for the rest of it, and a line of the text for the text.
  const beyond = code && !!large?.canLoadAll && (openAt?.line ?? 0) > large.shown;
  useEffect(() => {
    if (beyond) file.loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beyond]);
  const here = !comparison || gone || openAt?.view === "changes" || openAt?.view === "same";
  // The lines that just changed, once what is drawn has them.
  const [changedTo, setChangedTo] = useState<{ line: number; n: number; openAt?: number } | null>(null);
  const caughtUp = !isGitRepo || changes.inStep;
  useEffect(() => {
    // Someone asking about lines, or typing, is not moved off them.
    if (!follow || !active || !flash || !caughtUp || ask || dirty) return;
    setChangedTo({ line: Math.min(...flash.lines) + 1, n: goToOf(`flash-${++flashes}`), openAt: openAt?.n });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flash, caughtUp]);
  const asksLine = openAt?.line && !beyond && here ? { line: openAt.line, n: openAt.n } : undefined;
  const goTo = changedTo && changedTo.openAt === openAt?.n ? changedTo : asksLine;
  const shownResult = over && {
    ...over,
    // It opens on the first line that changed; its number is unlike any `OpenAt`'s.
    goTo: { line: over.lines.find((l) => l.kind !== "ctx")?.new ?? firstAfter(over.lines), n: goToOf(over.at) },
  };
  const body = () => {
    if (shownResult)
      return (
        <TextBody
          path={path}
          text=""
          layout={shownLayout}
          result={shownResult}
          compare={null}
          changes={null}
          markdown={null}
          book={false}
          lines={{ bars: false, matches: search.matches, current: search.current, onCaret: (line, col) => setCaret({ line, col }), goTo: shownResult.goTo }}
          editable={null}
          place={shownResult.place}
          code={codeBody}
          drive={shownResult.proposed ? null : drive}
        />
      );
    if (written) {
      const line = follow ? writingAt(written.lines) : null;
      return (
        <TextBody
          path={path}
          text=""
          layout="unified"
          result={{ lines: written.lines, testId: "file-writing" }}
          compare={null}
          changes={null}
          markdown={null}
          book={false}
          lines={{ ...NO_LINES, goTo: line ? { line, n: WRITING_GOES - line } : undefined }}
          editable={null}
          place={written.place}
          code={codeBody}
        />
      );
    }
    if (reviewLines)
      return (
        <TextBody
          path={path}
          text=""
          layout={shownLayout}
          result={{ lines: reviewLines as FileLine[], testId: "file-review", note: dirty ? NOT_SAVED_NOTE : undefined, marks: reviewUi.marks }}
          compare={null}
          changes={null}
          markdown={null}
          book={false}
          lines={{ bars: false, matches: search.matches, current: search.current, onCaret: (line, col) => setCaret({ line, col }), goTo }}
          editable={null}
          place={place}
          code={codeBody}
          drive={drive}
        />
      );
    if (gone && changes.lines?.length)
      return <TextBody path={path} text="" layout={shownLayout} compare={null} changes={changes.lines} markdown={null} book={false} lines={{ ...NO_LINES, goTo }} editable={null} place={place} code={codeBody} drive={drive} />;
    if (gone)
      return <p className="text-muted-foreground text-ui m-auto p-6 text-center">This file was deleted. Its lines can't be shown here.</p>;
    // It may be gone because it was deleted: that is known once its change is.
    if (failure && openAt?.view === "changes" && isGitRepo && kind === "text" && !changes.known) return <PreviewLoading />;
    // Its changes were asked for: not its text first, which would leave the caret at the top.
    if (code && view === "changes" && isGitRepo && kind === "text" && !given && !changes.known) return <PreviewLoading />;
    const preview_ = PreviewBody({
      workspaceId,
      path,
      shown,
      failure,
      reloads,
      opening: elsewhere.opening,
      onOpenElsewhere: elsewhere.open,
      onError: onViewError,
      onPdf: search.onPdf,
      sheet: sheet && { table: sheet.table, onChange: file.onTable, ...search.cells },
      actual,
      onImageSize: setImageSize,
    });
    if (failure || !partial) {
      if (preview_ !== null) return preview_;
    }
    if (text === null || (!read && !partial)) return <PreviewLoading />;
    return (
      <TextBody
        path={path}
        text={text}
        layout={shownLayout}
        compare={compareLines}
        changes={changes.lines}
        markdown={markdown ? md : null}
        book={book}
        lines={{
          changes: changes.bars,
          bars: !given,
          flash: flash?.lines,
          matches: search.matches,
          current: search.current,
          onChange: typing ? file.onLines : undefined,
          onCaret: (line, col) => setCaret({ line, col }),
          goTo,
        }}
        editable={editable && !inEdit ? startEdit : null}
        place={place}
        code={codeBody}
        unsaved={dirty}
        drive={drive}
      />
    );
  };

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col" data-testid="file-view" onKeyDown={onKeyDown}>
      <ViewerHeader
        path={path}
        onReveal={onReveal}
        actions={actions}
        editing={inEdit}
        // What the agent did or proposes takes the place of both views.
        changed={differs}
        view={
          differs && !gone && (!markdown || view === "changes")
            ? {
                value: view,
                onChange: (v) => {
                  // Replace is for the file's text, and opens on it.
                  if (v === "changes") find.setReplacing(false);
                  setView(v);
                },
              }
            : null
        }
        code={code}
        canType={canType}
        page={page ? { value: mode, onChange: setMode } : null}
        markdown={markdown ? { value: md, onChange: setMd } : null}
        zoom={shown && "image" in shown ? { value: actual ? "actual" : "fit", onChange: (v) => setActual(v === "actual") } : null}
        wrap={code && (comparison || (text !== null && !preview)) ? wrap : null}
        sideBySide={twoSided ? { on: layout === "split", narrow } : null}
        onFind={search.where ? () => find.show() : null}
        save={canSave ? { dirty, saving, onSave: () => void save(), onRevert: file.stop } : null}
        onEdit={!canSave && editable && !typing ? startEdit : null}
        loading={loading}
        opening={elsewhere.opening}
        menu={{
          onOpenElsewhere: elsewhere.open,
          onReload: () => void refresh(),
          onCopyPath: () => void navigator.clipboard?.writeText(path).catch(() => {}),
          onAddToChat: onAddToChat && (() => onAddToChat(path)),
        }}
      />
      {agent.proposal && (
        <ProposalStrip
          sessionId={driveTo!.sessionId!}
          request={agent.proposal.request}
          files={agent.proposal.files}
          path={path}
          look={agent.look}
          besides={agent.proposal.besides}
          onNext={(next) => driveTo!.onOpen(next)}
        />
      )}
      {written && <DriveStrip title={written.done ? "Written" : `${driveTo!.agent} is writing…`} />}
      {agent.request && !agent.proposal && !written && (
        <RequestStrip
          {...agent.request}
          look={agent.look}
          reviewed={!!reviewing.review}
          unsaved={dirty}
          file={read?.content ?? null}
          onUndo={() => void undo()}
          onClose={() => dropRequest(controller, agent.request!.request)}
        />
      )}
      {theirs && (
        <ConflictBanner
          comparing={comparing}
          onCompare={() => conflict.setComparing((c) => !c)}
          onKeepMine={conflict.keepMine}
          onUseTheirs={conflict.takeTheirs}
        />
      )}
      {(large || partial) && (
        <LargeFileBanner
          size={partial?.size ?? large!.bytes}
          lines={large?.lines ?? null}
          shown={partial ? countLines(partial.text) : large!.shown}
          tooLong={!!large && !large.canLoadAll}
          onLoadAll={large?.canLoadAll ? file.loadAll : null}
          opening={elsewhere.opening}
          onOpenElsewhere={elsewhere.open}
        />
      )}
      {find.open && search.where && (
        <FindBar
          find={find}
          count={search.count}
          note={search.where === "page" ? "Switch to Source to search this page." : undefined}
          onReplace={(file.replaceable && (search.where === "text" || markdown)) || sheet || sheetEditable ? search.replace : undefined}
          {...search.pdf}
        />
      )}
      {file.error && (
        <p className="text-destructive px-4 pt-3 text-xs" role="alert">
          {file.error}
        </p>
      )}
      {elsewhere.error && (
        <p className="text-destructive px-4 pt-3 text-xs" role="alert" data-testid="open-error">
          {elsewhere.error}
        </p>
      )}
      <div ref={content} data-file-body="" className="relative flex min-h-0 flex-1 flex-col" onKeyDown={reviewUi.onKeyDown}>
        {body()}
        {lineBox}
        {reviewLines && reviewUi.rows}
      </div>
      {reviewUi.bar}
      {(text !== null || (shown && "image" in shown)) &&
        (code
          ? active && statusSlot && createPortal(<StatusFacts {...status} readOnly={readOnly && !preview} />, statusSlot)
          : <StatusBar {...status} readOnly={readOnly && !preview} />)}
    </div>
  );
}

