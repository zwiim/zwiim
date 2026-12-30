import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Columns2, Loader2, Pencil, Search, WrapText } from "lucide-react";
import {
  delimitedEditable,
  delimiterFor,
  findInTable,
  findMatches,
  replaceInTable,
  replaceMatches,
  parseDelimited,
  previewErrorMessage,
  previewKind,
  serializeDelimited,
  type DelimitedTable,
} from "@zwiim/preview";
import type { PdfHandle } from "@zwiim/preview/pdf";
import { fullFile, hasCapability, isMarkdown, isSessionWorking, readChunks, ZwiimClientError, type DiffFile, type DiffRequest, type FileLine } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SegmentedControl } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import { CHANGES_LABEL, SIDE_BY_SIDE, SPLIT_ROOM, WRAP_LINES } from "@/constants";
import { isTauri, openFileBytes } from "@/lib/bridge";
import { languageFor } from "@/lib/highlight";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { plural } from "@/lib/utils";
import { CODE_SCROLL, FILE_EDITOR } from "@/lib/panel-busy";
import { isModKey } from "@/lib/platform";
import { codeWrap, diffLayout, markdownStyle, rememberCodeWrap, rememberDiffLayout } from "@/lib/prefs";
import { matches as matchesKey, shortcut } from "@/lib/shortcuts";
import { useNarrow } from "@/lib/use-narrow";
import { usePref } from "@/lib/use-pref";
import type { OpenAt } from "../center/tabs";
import { lineChanges } from "../DiffPanel";
import { indentOf, toDoc } from "../editor/code/text";
import { focusOn } from "../editor/code/focus";
import { hasSides, sameLines } from "../editor/code/rows";
import { movedLine } from "../editor/drive/merge";
import { besides, fileOf, proposalFor, proposalLines, proposedFiles } from "../editor/drive/proposal";
import { LINE_BOX, useSelectionBox, type Ask, type DriveTo } from "../editor/drive/SelectionBox";
import { at, FindBar, useFind } from "../preview/FindBar";
import { useDomFind } from "../preview/dom-find";
import { PreviewLoading } from "../preview/PreviewState";
import { DriveStrip, ProposalStrip, RequestStrip, type Look } from "../editor/drive/DriveStrip";
import { dropRequest, savedMeanwhile, undoRequest, useEditRequest, without } from "../editor/drive/requests";
import { ConflictBanner, useConflict } from "./conflict";
import type { Place } from "./place";
import { carryChanges, lineEnding, type LineChanges } from "./FileText";
import { lineDiff } from "./line-diff";
import {
  countLines,
  head,
  LARGE_TEXT_CHARS,
  LARGE_TEXT_LINES,
  LOAD_ALL_LINES,
  useFileLoad,
  type Typed,
} from "./use-file-load";
import { NOT_SAVED_NOTE, PreviewBody, TextBody } from "./ViewerBody";
import { useWriting, writingAt } from "../editor/review/writing";
import { useFileReview, useReviewUi } from "../editor/review/use-file-review";
import { Banner, Breadcrumbs, ChangeChip, EditingPill, sizeLabel, StatusBar, StatusFacts, ViewerMenu } from "./ViewerParts";

export { LARGE_TEXT_CHARS, LARGE_TEXT_LINES, LOAD_ALL_LINES };

/** What a file with no lines of its own hands the text body. */
const NO_LINES = { bars: false, matches: [], current: 0, onCaret: () => {} };

const LETTER: Record<DiffFile["change"], string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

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

/** `lines a–b` for the lines that changed, by index. */
function linesLabel(lines: ReadonlySet<number>): string {
  const sorted = [...lines].sort((a, b) => a - b);
  const first = sorted[0]! + 1;
  const last = sorted[sorted.length - 1]! + 1;
  return first === last ? `line ${first}` : `lines ${first}–${last}`;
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
  changes?: LineChanges & { text: string };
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
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  // A line is a line of the text, not of the page made from it.
  const [mode, setMode] = useState<"rendered" | "source">(openAt?.line ? "source" : "rendered");
  const markdownFile = isMarkdown(path);
  const [md, setMd] = useState<"preview" | "source" | "split">(openAt?.line ? "source" : "preview");
  // A CSV/TSV being edited: the table, and the text and etag it was read at.
  const [sheetEdit, setSheetEdit] = useState<{ table: DelimitedTable; source: string; etag: string } | null>(null);
  // Typing is on; `textEdit` holds what was typed, once it differs from the file.
  const [editing, setEditing] = useState(startEditing);
  const [textEdit, setTextEdit] = useState<Typed | null>(null);
  const typedRef = useRef<Typed | null>(textEdit);
  typedRef.current = textEdit;
  const [saving, setSaving] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [wholeLarge, setWholeLarge] = useState((openAt?.line ?? 0) > LARGE_TEXT_LINES);
  const [view, setView] = useState<"file" | "changes">(openAt?.view === "changes" ? "changes" : "file");
  const [actual, setActual] = useState(false);
  const [imageSize, setImageSize] = useState<{ w: number; h: number } | null>(null);
  // Where the person is in the file, kept from the Chat view to the Editor and from its text to its changes.
  const place = useRef<Place | null>(null);
  const [epoch, setEpoch] = useState(0);
  /** The text as Replace left it: the person's doing, even when it is the saved text again. */
  const [replaced, setReplaced] = useState<string | null>(null);
  /** What was typed is gone, so there is nothing to undo. */
  const dropUndo = () => {
    if (place.current) place.current = { ...place.current, undo: undefined };
    setEpoch((n) => n + 1);
  };
  const [caret, setCaret] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  // A page renders only in the app, where it gets its own origin.
  const isPage = previewKind(path.slice(path.lastIndexOf("/") + 1)) === "html" && isTauri();
  const load = useFileLoad({ workspaceId, path, page: isPage, mode, typed: typedRef });
  const { kind, name, shown, setShown, failure, setFailure, loading, reloads, partial, flash, conflict, lastRead, refresh, revision } = load;
  const page = isPage;
  const delimiter = delimiterFor(name);
  const compat = useHost((s) => s.connection.compat);
  const canWrite = hasCapability(compat, "files.write");
  const isGitRepo = useHost((s) => s.workspaces?.find((w) => w.workspace_id === workspaceId)?.is_git_repo ?? false);
  const dirty = useMemo(
    () => (sheetEdit ? serializeDelimited(sheetEdit.table) !== sheetEdit.source : !!textEdit && textEdit.text !== textEdit.source),
    [sheetEdit, textEdit],
  );
  useEffect(() => onDirty?.(dirty), [onDirty, dirty]);
  const book = usePref(markdownStyle) === "book";
  const layout = usePref(diffLayout);
  const wrap = usePref(codeWrap);
  const onViewError = useCallback((e: unknown) => setFailure(e), [setFailure]);
  const conflictActions = useConflict({
    conflict,
    setConflict: load.setConflict,
    typed: textEdit,
    setTyped: setTextEdit,
    show: (file) => setShown({ text: file }),
  });

  // What changed in the file, for its change bars and the Changes view: on the branch, or as the review compared it.
  // Null until it is known; a comparison that failed names no file.
  const [diff, setDiff] = useState<{ file: DiffFile | null; patch: string | null; revision: number } | null>(null);
  const scopeKey = changesFrom ? JSON.stringify(changesFrom) : "";
  // A commit's change (one commit, or the last) ends at that commit, not at the working copy, so it shows as its
  // hunks alone and draws no change bars over the file as it is now.
  const pastImage = changesFrom?.scope === "commit" || changesFrom?.scope === "last_commit";
  useEffect(() => {
    if (!isGitRepo || kind !== "text" || given) return;
    let live = true;
    controller.loadDiff(workspaceId, path, changesFrom ?? {}).then(
      (d) => live && setDiff({ file: d.files.find((f) => f.path === path) ?? null, patch: d.patch ?? null, revision }),
      () => live && setDiff({ file: null, patch: null, revision }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, workspaceId, path, isGitRepo, kind, given, revision, scopeKey]);

  // Asked again for a file already open.
  const askedAt = useRef(openAt?.n);
  useEffect(() => {
    if (!openAt || openAt.n === askedAt.current) return;
    askedAt.current = openAt.n;
    if (sheetEdit || (editing && !code)) return;
    // Its text, for a line of it; its changes do not have typing that is not saved.
    if (openAt.view !== "same") {
      if (!(editing && openAt.view === "changes")) setView(openAt.view ?? "file");
      conflictActions.setComparing(false);
    }
    if (!openAt.line) return;
    setMd("source");
    setMode("source");
    if (openAt.line > LARGE_TEXT_LINES) setWholeLarge(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAt]);

  async function openElsewhere() {
    setOpening(true);
    setOpenError(null);
    try {
      const chunks = readChunks(controller.client, workspaceId, path);
      const first = await chunks.next();
      if (first.done) return;
      async function* bytes() {
        yield first.value!.bytes;
        for await (const c of chunks) yield c.bytes;
      }
      await openFileBytes(first.value.name, first.value.mime_type, bytes());
    } catch (e) {
      setOpenError(previewErrorMessage(e, name) ?? errorMessage(e));
    } finally {
      setOpening(false);
    }
  }

  /** Starts editing the CSV/TSV; false, with the reason shown, when it cannot be. */
  async function startSheetEdit(): Promise<boolean> {
    if (!delimiter) return false;
    setEditError(null);
    try {
      const file = await controller.client.request("files.read", { workspace_id: workspaceId, path });
      const table = parseDelimited(file.content, delimiter);
      if (!delimitedEditable(table)) {
        setEditError("Only files up to 1,000 rows and 100 columns can be edited here.");
        return false;
      }
      setSheetEdit({ table, source: file.content, etag: file.etag });
      return true;
    } catch (e) {
      setEditError(errorMessage(e));
      return false;
    }
  }

  const sheet = shown && "sheets" in shown ? shown.sheets[0] : undefined;
  const sheetEditable = !!delimiter && !!sheet && !sheet.truncated && canWrite;
  const read = shown && "text" in shown ? shown.text : null;
  // Gone from disk: all there is to show is what its change removed.
  const gone = !read && !!failure && diff?.file?.change === "deleted" ? diff : null;
  const markdown = markdownFile && !!read;
  // Each line is a row on the page: past the caps only the start shows, read only.
  const totalLines = useMemo(() => (read ? countLines(read.content) : 0), [read]);
  const tooBig = !!read && (read.content.length > LARGE_TEXT_CHARS || totalLines > LARGE_TEXT_LINES);
  const canLoadAll = totalLines <= LOAD_ALL_LINES;
  // Read again, or typed in since, the text is not what Replace left.
  useEffect(() => setReplaced(null), [read?.etag]);
  const large = tooBig && !(wholeLarge && canLoadAll);
  const readText = read ? (large ? head(read.content, LARGE_TEXT_CHARS, LARGE_TEXT_LINES) : read.content) : null;
  const text = read ? (textEdit?.text ?? readText) : partial ? partial.text : null;
  // Typing and replace save the whole text back, so only text the Host read
  // exactly (no U+FFFD standing in for bytes it could not decode), whole and
  // not too big to draw, into a file it can write.
  const replaceable = !!read && canWrite && !read.readonly && !read.content.includes("\uFFFD") && !tooBig;
  // Typing goes through a textarea, which has only "\n": text with one kind of
  // line ending is edited and saved back with that ending, mixed ones only by replace.
  const eol = replaceable ? lineEnding(read.content) : null;
  const canType = !!eol;
  const typing = (editing || code) && canType;
  // Text that can't be typed into here (replace may still change it).
  const readOnly = (!!read && !canType) || !!partial;
  const preview = markdown && md === "preview";
  const largeBytes = useMemo(() => (large && read ? new Blob([read.content]).size : 0), [large, read]);
  const shownLines = large && readText !== null ? countLines(readText) : 0;

  function startEdit() {
    if (sheetEditable && !sheetEdit) return void startSheetEdit();
    if (!canType || (editing && !code)) return;
    if (!code) setEditing(true);
    if (markdown && md === "preview") setMd("split");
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

  function stopEdit() {
    // Replace on a CSV/TSV edits it; left open, it would start editing again.
    if (sheetEdit) find.setReplacing(false);
    setSheetEdit(null);
    setTextEdit(null);
    setEditError(null);
    // During a conflict the file is what the agent left, not what was read.
    conflictActions.revert();
    dropUndo();
    setEditing(false);
    if (onStopEditing) onStopEditing();
  }

  /** Writes what was typed; false when it could not. */
  async function save(): Promise<boolean> {
    const edit = sheetEdit ?? textEdit;
    if (!edit) return true;
    setSaving(true);
    setEditError(null);
    try {
      const body = sheetEdit ? serializeDelimited(sheetEdit.table) : textEdit!.text;
      const saved = await controller.client.request("files.write", { workspace_id: workspaceId, path, content: body, etag: edit.etag });
      setSavedOnce(true);
      savedMeanwhile(controller, workspaceId, path, edit.source, body);
      if (sheetEdit) stopEdit();
      else {
        // Show what was saved at once; typing that went on during the save stays as edits on top of it.
        setShown((s) => (s && "text" in s ? { text: { ...s.text, ...saved, content: body } } : s));
        if (lastRead.current) lastRead.current = { ...lastRead.current, ...saved, content: body };
        setTextEdit((e) => (e && e.text !== body ? { ...e, source: body, etag: saved.etag } : null));
        if (code && typedRef.current?.text === body) setEditing(false);
      }
      void refresh();
      return true;
    } catch (e) {
      if (e instanceof ZwiimClientError && e.code === "file_changed" && !sheetEdit) {
        // Someone wrote it since: say so and ask, with what it is now.
        if (!(await load.conflictFromDisk())) setEditError(errorMessage(e));
      } else if (e instanceof ZwiimClientError && e.code === "file_changed") {
        setEditError("This file changed on disk since you started editing. Revert to see the latest version.");
      } else setEditError(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
  }

  // The comparison is with the file on disk, which is not what is shown while typing waits on it.
  const onDisk = conflict?.theirs ?? read;
  // An Edit asked for from these lines: once its turn is over, what it did shows in place of the file.
  const asked = useEditRequest(controller, workspaceId, path);
  const request = code && !conflict ? asked : null;
  const [settledFor, setSettledFor] = useState(0);
  const undone = useMemo(() => (request?.state === "done" && read ? without(request, read.content) : null), [request, read]);
  // What agents changed here and is not kept yet, where the Host remembers it.
  const reviewing = useFileReview(workspaceId, path, { code, active, shown: view === "changes" || !!gone });
  const undoLines = useMemo(
    () => (!reviewing.review && settledFor === asked?.n && undone !== null && read && undone !== read.content ? lineDiff(undone, read.content) : null),
    [undone, read, settledFor, asked, reviewing.review],
  );
  const [undoing, setUndoing] = useState(false);
  // An edit the agent asks leave to make here, drawn on the file as it is on disk.
  const pending = useHost((s) => (code && driveTo?.sessionId ? s.sessions[driveTo.sessionId]?.pendingRequest : null));
  const workspace = useHost((s) => s.workspaces?.find((w) => w.workspace_id === workspaceId));
  const toChange = useMemo(() => (workspace ? proposedFiles(pending, workspace) : []), [pending, workspace]);
  const proposing = pending?.kind === "permission" && toChange.includes(path) ? pending : null;
  // Not text, or too large to be read whole, its place cannot be found.
  const unread = kind !== "text" || !!partial;
  const proposalOver = onDisk ? onDisk.content : failure || unread ? null : undefined;
  const proposal = useMemo(() => {
    if (!proposing || proposalOver === undefined || !workspace) return null;
    const diffs = proposing.tool!.diffs.filter((d) => fileOf(d, workspace) === path);
    const placed = unread ? ({ kind: "apart", diffs } as const) : proposalFor(proposalOver, diffs);
    return {
      testId: "file-proposal",
      lines: proposalLines(proposalOver, placed),
      note: placed.kind === "apart" ? "Shown apart: these lines were not found once in the file" : undefined,
    };
  }, [proposing, proposalOver, workspace, path, unread]);

  // It takes the file's place as it comes, unless the person is typing or asking there: then they say when.
  const [ask, setAsk] = useState<Ask | null>(null);
  const arrived = proposal ? proposing!.request_id : undoLines ? `edit-${asked!.n}` : null;
  const [look, setLook] = useState<{ at: string; shown: boolean; waited: boolean } | null>(null);
  const calm = !dirty && !ask;
  if (arrived && look?.at !== arrived) setLook({ at: arrived, shown: calm, waited: !calm });
  const looking = !!arrived && look?.at === arrived && look.shown;
  const looks: Look | null =
    arrived && look?.at === arrived && look.waited
      ? {
          shown: look.shown,
          onShow: (shown) => {
            if (shown) setAsk(null);
            setLook({ at: arrived, shown, waited: true });
          },
        }
      : null;
  // Another reading place than the file's own: closing it leaves the person where they were.
  const overPlace = useRef<Place | null>(null);
  const drawnFor = useRef<string | null>(null);
  if (looking && drawnFor.current !== arrived) overPlace.current = null;
  drawnFor.current = looking ? arrived : null;
  const showAsked = driveTo?.showAsked ?? 0;
  const shownAsked = useRef(showAsked);
  useEffect(() => {
    if (shownAsked.current === showAsked) return;
    shownAsked.current = showAsked;
    if (active && proposal && !looking) looks?.onShow(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAsked]);
  const drawnProposal = active && looking && proposal ? proposing!.request_id : null;
  useEffect(() => {
    if (!drawnProposal || !driveTo) return;
    driveTo.onProposal(drawnProposal);
    return () => driveTo.onProposal(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawnProposal]);
  // The turn ended, maybe before the file was read again: what is said of it waits for that.
  const doneN = asked?.state === "done" ? asked.n : 0;
  useEffect(() => {
    if (!doneN) return;
    let live = true;
    void refresh().then(() => live && setSettledFor(doneN));
    return () => {
      live = false;
    };
  }, [doneN, refresh]);
  const over = !looking ? null : (proposal ?? { testId: "file-result", lines: undoLines!, note: undefined });

  const { comparing } = conflictActions;
  const compareLines = useMemo(
    () => (comparing && conflict && textEdit ? lineDiff(conflict.theirs.content, textEdit.text) : null),
    [comparing, conflict, textEdit],
  );
  const changesRead = useMemo(() => {
    if (gone) return fullFile(gone.patch, null);
    return view === "changes" && diff?.file && onDisk
      ? fullFile(diff.patch, diff.file.change === "deleted" || pastImage ? null : onDisk.content)
      : null;
  }, [view, diff, onDisk, gone, pastImage]);
  // The file and its comparison are read apart. Until both are of the same moment, and when neither says anything new,
  // the lines the person is reading in the Editor stay the very ones they were.
  const reading = useRef<FileLine[] | null>(null);
  const inStep = !loading && diff?.revision === revision;
  const changesLines =
    code && reading.current && changesRead && (!inStep || sameLines(reading.current, changesRead)) ? reading.current : changesRead;
  reading.current = changesLines;
  // The Editor draws a comparison as lines, which find searches whole, folded or not.
  // What the agent writes here shows as it comes, over anything but what the person is doing.
  const written = useWriting(
    driveTo?.sessionId ?? null,
    workspaceId,
    path,
    onDisk ?? (failure ? null : undefined),
    code && active && calm && !pending && !over && !compareLines,
    LARGE_TEXT_CHARS,
  );
  const writtenPlace = useRef<Place | null>(null);
  if (!written) writtenPlace.current = null;
  const reviewLines = over || compareLines || written ? null : reviewing.lines;
  const comparison = code ? (over?.lines ?? compareLines ?? written?.lines ?? reviewLines ?? changesLines) : null;

  // Too narrow for two columns, it is one, whatever is chosen.
  const narrow = useNarrow(root, SPLIT_ROOM);
  const sideBySide = layout === "split";
  const shownLayout = code && narrow ? "unified" : layout;
  const twoSided = !!comparison && hasSides(comparison);

  // What find searches: the text as shown in lines, or the rendered page. A
  // page framed at its own origin cannot be searched from here.
  const findText = useMemo(
    () => (comparison ? comparison.map((l) => l.text).join("\n") : text !== null && !preview ? text : null),
    [comparison, text, preview],
  );
  // A CSV/TSV being edited is searched cell by cell, the way replace changes it.
  const findIn: "cells" | "text" | "dom" | "pdf" | "page" | null = sheetEdit
    ? "cells"
    : findText !== null
      ? "text"
      : shown && "pdf" in shown
        ? "pdf"
        : shown && ("sheets" in shown || "word" in shown || (read && preview))
          ? "dom"
          : shown && "html" in shown
            ? "page"
            : null;
  const find = useFind(active && !!findIn, root);
  const baseChanges = useMemo((): (LineChanges & { text: string }) | undefined => {
    if (given) return given;
    if (!diff?.file || !onDisk || diff.file.change === "deleted" || !diff.patch || pastImage) return undefined;
    return { ...lineChanges(fullFile(diff.patch, onDisk.content)), text: onDisk.content };
  }, [given, diff, onDisk, pastImage]);
  const shownChanges = useMemo(
    () => (baseChanges && text !== null ? carryChanges(baseChanges, baseChanges.text, text) : undefined),
    [baseChanges, text],
  );
  const query = useDeferredValue(find.query);
  const matches = useMemo(
    () => (find.open && findText !== null ? findMatches(findText, query, find.options) : []),
    [find.open, findText, query, find.options],
  );
  const cellMatches = useMemo(
    () => (find.open && sheetEdit ? findInTable(sheetEdit.table, query, find.options) : []),
    [find.open, sheetEdit, query, find.options],
  );
  const domCount = useDomFind(content, find.open && findIn === "dom", query, find.options, find.current);
  // pdf.js finds, counts and keeps its own current match.
  const [pdf, setPdf] = useState<PdfHandle | null>(null);
  const [pdfFound, setPdfFound] = useState<{ current: number; total: number } | null>(null);
  useEffect(() => {
    if (!pdf) return;
    pdf.onFindCount((current, total) => setPdfFound({ current, total }));
    return () => pdf.onFindCount(null);
  }, [pdf]);
  useEffect(() => {
    if (!pdf) return;
    setPdfFound(null);
    if (find.open && query) pdf.find(query, find.options);
    else pdf.closeFind();
  }, [pdf, find.open, query, find.options]);
  const count =
    findIn === "dom" ? domCount : findIn === "pdf" ? pdfFound?.total : findIn === "cells" ? cellMatches.length : matches.length;
  // Replace works on the source, typed into: opening it leaves the rendered
  // Markdown and starts editing (a CSV/TSV says why it cannot, closing the row again).
  useEffect(() => {
    if (!find.replacing || !replaceable) return;
    if (markdown && md === "preview") setMd("source");
    if (canType && !typing) setEditing(true);
    if (code) showText();
  }, [find.replacing, replaceable, markdown, md, canType, typing, code]);
  const starting = useRef(false);
  useEffect(() => {
    if (!find.replacing || !sheetEditable || sheetEdit || starting.current) return;
    starting.current = true;
    void startSheetEdit().then((ok) => {
      starting.current = false;
      if (!ok) find.setReplacing(false);
    });
  });

  /** Leave a comparison for the file's own text. */
  function showText() {
    setView("file");
    conflictActions.setComparing(false);
  }

  /** Replaces the current match, moving to the next, or every match. Nothing is written until Save. */
  function replace(which: "current" | "all") {
    if (sheetEdit) return replaceCells(which);
    // What it found is in the comparison, not in the file.
    if (comparison) return showText();
    if (!read || findText === null) return;
    const i = at(find, matches.length);
    const chosen = which === "all" ? matches : matches.slice(i, i + 1);
    if (!chosen.length) return;
    const next = replaceMatches(findText, chosen, find.replacement);
    setReplaced(next);
    edit(next);
    // The next match starts after the replacement, even one the replacement itself contains.
    const after = chosen[0]!.start + find.replacement.length;
    const left = findMatches(next, query, find.options).findIndex((m) => m.start >= after);
    find.setCurrent(Math.max(0, left));
  }

  /** Makes `next` the text; back to what was read, nothing is edited. */
  function edit(next: string) {
    if (!read) return;
    // The Chat view opens on typing that is not saved.
    if (code) setEditing(next !== (textEdit?.source ?? read.content));
    setTextEdit((e) => {
      const source = e?.source ?? read.content;
      return next === source ? null : { source, etag: e?.etag ?? read.etag, text: next };
    });
  }

  function replaceCells(which: "current" | "all") {
    if (!sheetEdit) return;
    const i = at(find, cellMatches.length);
    const chosen = which === "all" ? cellMatches : cellMatches.slice(i, i + 1);
    if (!chosen.length) return;
    const table = replaceInTable(sheetEdit.table, chosen, find.replacement);
    setSheetEdit({ ...sheetEdit, table });
    const { r, c, start } = chosen[0]!;
    const after = start + find.replacement.length;
    const left = findInTable(table, query, find.options).findIndex(
      (m) => m.r > r || (m.r === r && (m.c > c || (m.c === c && m.start >= after))),
    );
    find.setCurrent(Math.max(0, left));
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
    if (matchesKey(e, shortcut("dictate").combo) && !sheetEdit && (code || !editing)) {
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
    if (!request || undoing) return;
    setUndoing(true);
    setEditError(null);
    try {
      // Refused, the strip says so once the file has been read again.
      await undoRequest(controller, request);
      await refresh();
      focusCode();
    } catch (e) {
      setEditError(errorMessage(e));
    } finally {
      setUndoing(false);
    }
  }

  const { drive, ui: lineBox } = useSelectionBox({
    code,
    to: driveTo,
    // Lines that are not written yet are answered, not asked about.
    on: active && !written && !(looking && proposal) && (!!comparison || (text !== null && !preview)),
    workspaceId,
    path,
    // Your typing is what Compare draws; the file's changes are of what is on disk.
    saved: comparison ? !!over || !compareLines : !dirty,
    open: ask,
    setOpen: setAsk,
    save: dirty && !sheetEdit ? save : null,
    // Changes shows the file as it is on disk; the typing about to be saved moves its lines.
    moved: (line) => (comparison && !compareLines && textEdit ? movedLine(toDoc(textEdit.source), toDoc(textEdit.text), line) : line),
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
    blocked: !reviewLines || !!pending || !!ask,
    split: shownLayout === "split" && twoSided,
    drive: driveTo?.sessionId ? drive : null,
    to: driveTo,
    onAsk: setAsk,
    asked: openAt,
    onFile: (next, change) => driveTo?.onReview(next, change),
    focusCode,
  });

  const editable = (canType && canWrite) || sheetEditable;
  // In the Editor typing is no mode to enter or leave: there is Save while there is something to save.
  const inEdit = (typing && !code) || !!sheetEdit;
  const canSave = inEdit || (code && dirty);
  const lines = text === null ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const language = languageFor(path);
  const saved = read?.content ?? null;
  const indent = useMemo(() => {
    if (!code || !saved) return null;
    const unit = indentOf(saved, language);
    return unit === "\t" ? "Tabs" : plural(unit.length, "space", "spaces");
  }, [code, saved, language]);
  const facts: string[] = [];
  if (shown && "image" in shown) {
    if (imageSize) facts.push(`${imageSize.w} × ${imageSize.h}`);
    facts.push(sizeLabel(shown.bytes), (name.split(".").pop() ?? "").toUpperCase());
  } else if (preview && text !== null) {
    const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
    facts.push(`${words} ${words === 1 ? "word" : "words"}`, "Markdown");
  } else if (text !== null) {
    facts.push(typing || code ? `Ln ${caret.line}, Col ${caret.col}` : `${lines} ${lines === 1 ? "line" : "lines"}`);
    if (language) facts.push(language[0]!.toUpperCase() + language.slice(1));
    if (code && indent) facts.push(indent);
    if (read) facts.push(lineEnding(read.content) === "\r\n" ? "CRLF" : "LF");
  }
  const state = saving
    ? "Saving…"
    : dirty
      ? "Edited · not saved"
      : flash
        ? `Updated · ${linesLabel(flash.lines)}`
        : savedOnce
          ? "Saved"
          : inEdit
            ? "Editing · no changes yet"
            : null;
  const changed = !given && diff?.file && (read || gone) ? diff.file : null;
  const codeBody = code ? { wrap, epoch, mine: text !== null && text === replaced } : null;
  // A line past what a large file opens with waits for the rest of it, and a line of the text for the text.
  const beyond = code && large && canLoadAll && (openAt?.line ?? 0) > shownLines;
  useEffect(() => {
    if (beyond) setWholeLarge(true);
  }, [beyond]);
  const here = !comparison || !!gone || openAt?.view === "changes" || openAt?.view === "same";
  // The lines that just changed, once what is drawn has them.
  const [changedTo, setChangedTo] = useState<{ line: number; n: number; openAt?: number } | null>(null);
  const caughtUp = !isGitRepo || inStep;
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
    goTo: { line: over.lines.find((l) => l.kind !== "ctx")?.new ?? firstAfter(over.lines), n: goToOf(arrived!) },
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
          lines={{ bars: false, matches, current: at(find, matches.length), onCaret: (line, col) => setCaret({ line, col }), goTo: shownResult.goTo }}
          editable={null}
          place={overPlace}
          code={codeBody}
          drive={proposal ? null : drive}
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
          place={writtenPlace}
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
          lines={{ bars: false, matches, current: at(find, matches.length), onCaret: (line, col) => setCaret({ line, col }), goTo }}
          editable={null}
          place={place}
          code={codeBody}
          drive={drive}
        />
      );
    if (gone && changesLines?.length)
      return <TextBody path={path} text="" layout={shownLayout} compare={null} changes={changesLines} markdown={null} book={false} lines={{ ...NO_LINES, goTo }} editable={null} place={place} code={codeBody} drive={drive} />;
    if (gone)
      return <p className="text-muted-foreground text-ui m-auto p-6 text-center">This file was deleted. Its lines can't be shown here.</p>;
    // It may be gone because it was deleted: that is known once its change is.
    if (failure && openAt?.view === "changes" && isGitRepo && kind === "text" && !diff) return <PreviewLoading />;
    // Its changes were asked for: not its text first, which would leave the caret at the top.
    if (code && view === "changes" && isGitRepo && kind === "text" && !given && !diff) return <PreviewLoading />;
    const preview_ = PreviewBody({
      workspaceId,
      path,
      shown,
      failure,
      reloads,
      opening,
      onOpenElsewhere: () => void openElsewhere(),
      onError: onViewError,
      onPdf: setPdf,
      sheet: sheetEdit && {
        table: sheetEdit.table,
        onChange: (table) => setSheetEdit((e) => e && { ...e, table }),
        matches: cellMatches,
        current: at(find, cellMatches.length),
      },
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
        changes={changesLines}
        markdown={markdown ? md : null}
        book={book}
        lines={{
          changes: shownChanges,
          bars: !given,
          flash: flash?.lines,
          matches,
          current: at(find, matches.length),
          onChange: typing
            ? (v) => {
                setReplaced(null);
                edit(eol === "\r\n" ? v.replace(/\n/g, "\r\n") : v);
              }
            : undefined,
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
      <div className="@container/file flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs">
        <Breadcrumbs path={path} onReveal={onReveal} />
        {inEdit && <EditingPill />}
        <span className="flex-1" />
        {actions}
        {/* What the agent did or proposes takes the place of both views. */}
        {changed && !inEdit && !over && (
          <>
            <ChangeChip letter={LETTER[changed.change]} additions={changed.additions} deletions={changed.deletions} />
            {!gone && (!markdown || view === "changes") && (
              <SegmentedControl
                label="Show"
                value={view}
                onChange={(v) => {
                  // Replace is for the file's text, and opens on it.
                  if (v === "changes") find.setReplacing(false);
                  setView(v);
                }}
                options={
                  code
                    ? [
                        { value: "changes" as const, label: CHANGES_LABEL },
                        { value: "file" as const, label: canType ? "Edit" : "File" },
                      ]
                    : [
                        { value: "file" as const, label: "File" },
                        { value: "changes" as const, label: CHANGES_LABEL },
                      ]
                }
              />
            )}
          </>
        )}
        {page && (
          <SegmentedControl
            label="Show"
            value={mode}
            onChange={(v) => setMode(v)}
            options={[
              { value: "rendered" as const, label: "Rendered" },
              { value: "source" as const, label: "Source" },
            ]}
          />
        )}
        {markdown && (
          <SegmentedControl
            label="Markdown"
            value={md}
            onChange={(v) => setMd(v)}
            options={[
              { value: "preview" as const, label: "Preview" },
              { value: "source" as const, label: "Source" },
              { value: "split" as const, label: "Split" },
            ]}
          />
        )}
        {shown && "image" in shown && (
          <SegmentedControl
            label="Zoom"
            value={actual ? "actual" : "fit"}
            onChange={(v) => setActual(v === "actual")}
            options={[
              { value: "fit" as const, label: "Fit" },
              { value: "actual" as const, label: "100%" },
            ]}
          />
        )}
        {code && (comparison || (text !== null && !preview)) && (
          <Tooltip content={WRAP_LINES}>
            <Button
              size="icon-sm"
              variant={wrap ? "secondary" : "ghost"}
              aria-label={WRAP_LINES}
              aria-pressed={wrap}
              onClick={() => rememberCodeWrap(!wrap)}
            >
              <WrapText />
            </Button>
          </Tooltip>
        )}
        {twoSided && (
          <Tooltip content={narrow ? "Needs a wider code area" : SIDE_BY_SIDE}>
            <Button
              size="icon-sm"
              variant={sideBySide && !narrow ? "secondary" : "ghost"}
              aria-label={SIDE_BY_SIDE}
              aria-pressed={sideBySide && !narrow}
              aria-disabled={narrow || undefined}
              className="aria-disabled:opacity-50"
              onClick={() => !narrow && rememberDiffLayout(sideBySide ? "unified" : "split")}
            >
              <Columns2 />
            </Button>
          </Tooltip>
        )}
        {findIn && (
          <Tooltip content="Find and replace">
            <Button size="icon-sm" variant="ghost" aria-label="Find" onClick={() => find.show()}>
              <Search />
            </Button>
          </Tooltip>
        )}
        {canSave ? (
          <>
            <Button size="xs" variant="ghost" onClick={stopEdit} disabled={saving}>
              {dirty ? "Revert" : "Done"}
            </Button>
            <Button size="xs" variant="brand" aria-label="Save" onClick={() => void save()} disabled={!dirty || saving}>
              {saving && <Loader2 className="animate-spin" />} Save <Kbd keys="Mod+S" />
            </Button>
          </>
        ) : (
          editable &&
          !typing && (
            <Tooltip content="Edit (double-click the text, or ⌘E)">
              <Button size="xs" variant="ghost" onClick={startEdit} disabled={loading}>
                <Pencil /> Edit
              </Button>
            </Tooltip>
          )
        )}
        <ViewerMenu
          opening={opening}
          actions={{
            onOpenElsewhere: () => void openElsewhere(),
            onReload: () => void refresh(),
            onCopyPath: () => void navigator.clipboard?.writeText(path).catch(() => {}),
            onAddToChat: onAddToChat && (() => onAddToChat(path)),
          }}
        />
      </div>
      {proposing && (
        <ProposalStrip
          sessionId={driveTo!.sessionId!}
          request={proposing}
          files={toChange}
          path={path}
          look={looks}
          besides={workspace ? besides(proposing, workspace) : 0}
          onNext={(next) => driveTo!.onOpen(next)}
        />
      )}
      {written && <DriveStrip title={written.done ? "Written" : `${driveTo!.agent} is writing…`} />}
      {request && !proposing && !written && <RequestStrip settled={settledFor === request.n} back={undone !== null && undone === read?.content} unsaved={dirty} look={looks} request={request} reviewed={!!reviewing.review} lines={undoLines} file={read?.content ?? null} undoing={undoing} onUndo={() => void undo()} onClose={() => dropRequest(controller, request)} />}
      {conflict && (
        <ConflictBanner
          comparing={comparing}
          onCompare={() => conflictActions.setComparing((c) => !c)}
          onKeepMine={conflictActions.keepMine}
          onUseTheirs={() => {
            conflictActions.useTheirs();
            dropUndo();
            if (code) setEditing(false);
          }}
        />
      )}
      {(large || partial) && (
        <Banner
          tone="info"
          actions={
            <>
              {large && canLoadAll && (
                <Button size="xs" variant="outline" onClick={() => setWholeLarge(true)}>
                  Load all
                </Button>
              )}
              <Button size="xs" variant="ghost" disabled={opening} onClick={() => void openElsewhere()}>
                Open in default app
              </Button>
            </>
          }
        >
          <span className="font-medium">
            Large file, {sizeLabel(partial ? partial.size : largeBytes)}
            {read && `, ${totalLines.toLocaleString("en-US")} lines`}.
          </span>{" "}
          Showing the first {(partial ? countLines(partial.text) : shownLines).toLocaleString("en-US")} lines, read only.
          {large && !canLoadAll && " Too long to show whole here: open it in its own app."}
        </Banner>
      )}
      {find.open && findIn && (
        <FindBar
          find={find}
          count={count}
          note={findIn === "page" ? "Switch to Source to search this page." : undefined}
          onReplace={(replaceable && (findIn === "text" || markdown)) || sheetEdit || sheetEditable ? replace : undefined}
          {...(findIn === "pdf" && {
            current: Math.max(0, (pdfFound?.current ?? 1) - 1),
            onStep: (by: 1 | -1) => pdf?.find(query, find.options, by > 0 ? "next" : "previous"),
          })}
        />
      )}
      {editError && (
        <p className="text-destructive px-4 pt-3 text-xs" role="alert">
          {editError}
        </p>
      )}
      {openError && (
        <p className="text-destructive px-4 pt-3 text-xs" role="alert" data-testid="open-error">
          {openError}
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
          ? active && statusSlot && createPortal(<StatusFacts facts={facts} state={state} readOnly={readOnly && !preview} />, statusSlot)
          : <StatusBar facts={facts} state={state} readOnly={readOnly && !preview} />)}
    </div>
  );
}

