import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Pencil, Search } from "lucide-react";
import {
  delimitedEditable,
  delimiterFor,
  findInTable,
  findMatches,
  imageMime,
  replaceInTable,
  replaceMatches,
  parseDelimited,
  previewErrorMessage,
  previewKind,
  serializeDelimited,
  type DelimitedTable,
} from "@zwiim/preview";
import type { PdfHandle } from "@zwiim/preview/pdf";
import { readSheet, type Sheet } from "@zwiim/preview/sheet";
import { renderWord } from "@zwiim/preview/word";
import {
  fullFile,
  hasCapability,
  isMarkdown,
  readChunks,
  readFile,
  readRange,
  ZwiimClientError,
  type DiffFile,
  type FileContent,
} from "@zwiim/sdk";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SegmentedControl } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";
import { isTauri, openFileBytes } from "@/lib/bridge";
import { languageFor } from "@/lib/highlight";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { isModKey } from "@/lib/platform";
import { diffLayout, markdownStyle } from "@/lib/prefs";
import { matches as matchesKey, shortcut } from "@/lib/shortcuts";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import { lineChanges } from "../DiffPanel";
import { FileChanges } from "../FileChanges";
import { at, FindBar, useFind } from "../preview/FindBar";
import { useDomFind } from "../preview/dom-find";
import { HtmlView } from "../preview/HtmlView";
import { PdfView } from "../preview/PdfView";
import { PreviewFailure, PreviewLoading } from "../preview/PreviewState";
import { SheetEditor } from "../preview/SheetEditor";
import { SheetView } from "../preview/SheetView";
import { WordView } from "../preview/WordView";
import { carryChanges, FileText, lineEnding, type LineChanges } from "./FileText";
import { changedLines, lineDiff } from "./line-diff";
import { Banner, Breadcrumbs, ChangeChip, EditingPill, sizeLabel, StatusBar, ViewerMenu } from "./ViewerParts";

type Shown =
  | { text: FileContent }
  | { image: string; bytes: number }
  | { sheets: Sheet[] }
  | { word: string }
  | { pdf: true }
  | { html: true }
  | { none: true };

/** Text past this many characters shows its start only, read-only, until Load all. */
export const LARGE_TEXT_CHARS = 2 * 1024 * 1024;
/** How long "Updated · lines …" stays after the file changes under you. */
const UPDATED_MS = 3200;

const LETTER: Record<DiffFile["change"], string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

/** `files.read` refuses a file too big for the editor; that is a state here, not an error. */
function isTooLarge(e: unknown): boolean {
  return e instanceof ZwiimClientError && e.code === "invalid_input" && /too large/i.test(e.message);
}

/** `text` up to its last line that ends within `chars`. */
function head(text: string, chars: number): string {
  const cut = text.slice(0, chars);
  const nl = cut.lastIndexOf("\n");
  return nl > 0 ? cut.slice(0, nl + 1) : cut;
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
  onStopEditing,
  onDirty,
  onReveal,
  onAddToChat,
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
  /** Done leaves editing through this, rather than staying in the viewer. */
  onStopEditing?(): void;
  /** Whether there are unsaved edits, as that changes. */
  onDirty?(dirty: boolean): void;
  /** Show a folder (or the file) in the Files list. */
  onReveal?(path: string): void;
  /** Hand the file to the chat. */
  onAddToChat?(path: string): void;
}) {
  const controller = useController();
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const loads = useRef(0);
  const imageUrl = useRef<string | null>(null);
  const name = path.slice(path.lastIndexOf("/") + 1);
  const kind = previewKind(name);
  // A page renders only in the app, where it gets its own origin.
  const page = kind === "html" && isTauri();
  const [mode, setMode] = useState<"rendered" | "source">("rendered");
  const markdownFile = isMarkdown(path);
  const [md, setMd] = useState<"preview" | "source" | "split">("preview");
  // A CSV/TSV being edited: the table, and the text and etag it was read at.
  const [sheetEdit, setSheetEdit] = useState<{ table: DelimitedTable; source: string; etag: string } | null>(null);
  // Typing is on; `textEdit` holds what was typed, once it differs from the file.
  const [editing, setEditing] = useState(startEditing);
  const [textEdit, setTextEdit] = useState<{ source: string; etag: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // The file changed on disk under unsaved edits: what it is now, and whether the two are compared.
  const [conflict, setConflict] = useState<{ theirs: FileContent } | null>(null);
  const [comparing, setComparing] = useState(false);
  // Lines that changed under you while you read, and when.
  const [flash, setFlash] = useState<{ lines: Set<number> } | null>(null);
  const [wholeLarge, setWholeLarge] = useState(false);
  // A file too large for `files.read`: its start, read as a range.
  const [partial, setPartial] = useState<{ text: string; size: number } | null>(null);
  const [view, setView] = useState<"file" | "changes">("file");
  const [actual, setActual] = useState(false);
  const [imageSize, setImageSize] = useState<{ w: number; h: number } | null>(null);
  const [caret, setCaret] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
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
  const lastRead = useRef<FileContent | null>(null);
  const editsRef = useRef({ textEdit, editing });
  editsRef.current = { textEdit, editing };

  const refresh = useCallback(async () => {
    const load = ++loads.current;
    setFailure(null);
    if (kind === "external") return setShown({ none: true });
    if (kind === "pdf" || (page && mode === "rendered")) {
      setShown(kind === "pdf" ? { pdf: true } : { html: true });
      setReloads((n) => n + 1);
      return;
    }
    setLoading(true);
    try {
      let next: Shown;
      if (kind === "image" || kind === "sheet" || kind === "word") {
        const bytes = await readFile(controller.client, workspaceId, path);
        if (kind === "sheet") next = { sheets: readSheet(bytes, name).sheets };
        else if (kind === "word") next = { word: await renderWord(bytes) };
        else {
          // A read overtaken by a newer one must not revoke the URL that one shows.
          if (load !== loads.current) return;
          if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
          imageUrl.current = URL.createObjectURL(new Blob([bytes as BlobPart], { type: imageMime(path) }));
          next = { image: imageUrl.current, bytes: bytes.length };
        }
      } else {
        let read: FileContent;
        try {
          read = await controller.client.request("files.read", { workspace_id: workspaceId, path });
        } catch (e) {
          // Too large to open whole: its start, read only, from a Host that reads ranges.
          if (!isTooLarge(e) || !hasCapability(controller.client.state.compat, "file_ranges")) throw e;
          const range = await readRange(controller.client, workspaceId, path, 0, LARGE_TEXT_CHARS);
          if (load !== loads.current) return;
          setPartial({ text: head(new TextDecoder().decode(range.bytes), LARGE_TEXT_CHARS), size: range.size });
          setShown({ none: true });
          return;
        }
        if (load !== loads.current) return;
        setPartial(null);
        const before = lastRead.current;
        lastRead.current = read;
        const { textEdit: typed } = editsRef.current;
        if (before && before.etag !== read.etag && typed && typed.text !== typed.source && typed.etag !== read.etag) {
          // Unsaved edits on a file that changed: nothing is replaced until the person says.
          setConflict({ theirs: read });
          return;
        }
        if (before && before.etag !== read.etag && before.content !== read.content) {
          const lines = changedLines(before.content, read.content);
          if (lines.size) setFlash({ lines });
        }
        next = { text: read };
      }
      if (load === loads.current) setShown(next);
    } catch (e) {
      if (load === loads.current) {
        setShown(null);
        setFailure(e);
      }
    } finally {
      if (load === loads.current) setLoading(false);
    }
  }, [controller, workspaceId, path, kind, name, page, mode]);

  // Once per file; ⋯ › Reload reads it again. Text alone also reloads when the workspace's files change.
  const revision = useHost((s) => (kind === "text" ? (s.diffRevision[workspaceId] ?? 0) : 0));
  useEffect(() => {
    void refresh();
  }, [refresh, revision]);
  useEffect(
    () => () => {
      if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
    },
    [],
  );
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), UPDATED_MS);
    return () => clearTimeout(timer);
  }, [flash]);
  const onViewError = useCallback((e: unknown) => setFailure(e), []);

  // What this branch changed in the file, for its change bars and the Changes view.
  const [diff, setDiff] = useState<{ file: DiffFile | null; patch: string | null } | null>(null);
  useEffect(() => {
    if (!isGitRepo || kind !== "text" || given) return;
    let live = true;
    controller.loadDiff(workspaceId, path).then(
      (d) => live && setDiff({ file: d.files.find((f) => f.path === path) ?? null, patch: d.patch ?? null }),
      () => live && setDiff(null),
    );
    return () => {
      live = false;
    };
  }, [controller, workspaceId, path, isGitRepo, kind, given, revision]);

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
  const markdown = markdownFile && !!read;
  const large = !!read && read.content.length > LARGE_TEXT_CHARS && !wholeLarge;
  const readText = read ? (large ? head(read.content, LARGE_TEXT_CHARS) : read.content) : null;
  const text = read ? (textEdit?.text ?? readText) : partial ? partial.text : null;
  // Typing and replace save the whole text back, so only text the Host read
  // exactly (no U+FFFD standing in for bytes it could not decode), whole, into a file it can write.
  const replaceable =
    !!read && canWrite && !read.readonly && !read.content.includes("�") && read.content.length <= LARGE_TEXT_CHARS;
  // Typing goes through a textarea, which has only "\n": text with one kind of
  // line ending is edited and saved back with that ending, mixed ones only by replace.
  const eol = replaceable ? lineEnding(read.content) : null;
  const canType = !!eol;
  const typing = editing && canType;
  // Text that can't be typed into here (replace may still change it).
  const readOnly = (!!read && !canType) || !!partial;
  const preview = markdown && md === "preview";
  const largeBytes = useMemo(() => (large && read ? new Blob([read.content]).size : 0), [large, read]);

  function startEdit() {
    if (sheetEditable && !sheetEdit) return void startSheetEdit();
    if (!canType || editing) return;
    setEditing(true);
    if (markdown && md === "preview") setMd("split");
    setView("file");
    // The textarea mounts with editing; put the caret in it.
    requestAnimationFrame(() => root.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="File text"]')?.focus());
  }

  function stopEdit() {
    // Replace on a CSV/TSV edits it; left open, it would start editing again.
    if (sheetEdit) find.setReplacing(false);
    setSheetEdit(null);
    setTextEdit(null);
    setEditError(null);
    setConflict(null);
    setComparing(false);
    setEditing(false);
    if (onStopEditing) onStopEditing();
  }

  async function save() {
    const edit = sheetEdit ?? textEdit;
    if (!edit) return;
    setSaving(true);
    setEditError(null);
    try {
      const body = sheetEdit ? serializeDelimited(sheetEdit.table) : textEdit!.text;
      const saved = await controller.client.request("files.write", { workspace_id: workspaceId, path, content: body, etag: edit.etag });
      setSavedOnce(true);
      if (sheetEdit) stopEdit();
      else {
        // Show what was saved at once; typing that went on during the save stays as edits on top of it.
        setShown((s) => (s && "text" in s ? { text: { ...s.text, ...saved, content: body } } : s));
        if (lastRead.current) lastRead.current = { ...lastRead.current, ...saved, content: body };
        setTextEdit((e) => (e && e.text !== body ? { ...e, source: body, etag: saved.etag } : null));
      }
      void refresh();
    } catch (e) {
      if (e instanceof ZwiimClientError && e.code === "file_changed" && !sheetEdit) {
        // Someone wrote it since: say so and ask, with what it is now.
        const theirs = await controller.client.request("files.read", { workspace_id: workspaceId, path }).catch(() => null);
        if (theirs) {
          lastRead.current = theirs;
          setConflict({ theirs });
        } else setEditError(errorMessage(e));
      } else if (e instanceof ZwiimClientError && e.code === "file_changed") {
        setEditError("This file changed on disk since you started editing. Revert to see the latest version.");
      } else setEditError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  /** Keep the typed text over what the file is now: Save will write it. */
  function keepMine() {
    if (!conflict || !textEdit) return;
    const { theirs } = conflict;
    setShown({ text: theirs });
    setTextEdit(textEdit.text === theirs.content ? null : { source: theirs.content, etag: theirs.etag, text: textEdit.text });
    setConflict(null);
    setComparing(false);
  }

  /** Drop the typing for what the file is now. */
  function useTheirs() {
    if (!conflict) return;
    setShown({ text: conflict.theirs });
    setTextEdit(null);
    setConflict(null);
    setComparing(false);
  }

  // What find searches: the text as shown in lines, or the rendered page. A
  // page framed at its own origin cannot be searched from here.
  const findText = text !== null && !preview ? text : null;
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
    if (!diff?.file || !read || diff.file.change === "deleted" || !diff.patch) return undefined;
    return { ...lineChanges(fullFile(diff.patch, read.content)), text: read.content };
  }, [given, diff, read]);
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
    if (canType && !editing) setEditing(true);
  }, [find.replacing, replaceable, markdown, md, canType, editing]);
  const starting = useRef(false);
  useEffect(() => {
    if (!find.replacing || !sheetEditable || sheetEdit || starting.current) return;
    starting.current = true;
    void startSheetEdit().then((ok) => {
      starting.current = false;
      if (!ok) find.setReplacing(false);
    });
  });

  /** Replaces the current match, moving to the next, or every match. Nothing is written until Save. */
  function replace(which: "current" | "all") {
    if (sheetEdit) return replaceCells(which);
    if (!read || findText === null) return;
    const i = at(find, matches.length);
    const chosen = which === "all" ? matches : matches.slice(i, i + 1);
    if (!chosen.length) return;
    const next = replaceMatches(findText, chosen, find.replacement);
    edit(next);
    // The next match starts after the replacement, even one the replacement itself contains.
    const after = chosen[0]!.start + find.replacement.length;
    const left = findMatches(next, query, find.options).findIndex((m) => m.start >= after);
    find.setCurrent(Math.max(0, left));
  }

  /** Makes `next` the text; back to what was read, nothing is edited. */
  function edit(next: string) {
    if (!read) return;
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
    if (isModKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (dirty && !saving) void save();
      return;
    }
    // ⌘E edits here; in a text field elsewhere it dictates.
    if (matchesKey(e, shortcut("dictate").combo) && !(editing || sheetEdit)) {
      e.preventDefault();
      startEdit();
    }
  }

  const editable = (canType && canWrite) || sheetEditable;
  const inEdit = typing || !!sheetEdit;
  const lines = text === null ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const language = languageFor(path);
  const facts: string[] = [];
  if (shown && "image" in shown) {
    if (imageSize) facts.push(`${imageSize.w} × ${imageSize.h}`);
    facts.push(sizeLabel(shown.bytes), (name.split(".").pop() ?? "").toUpperCase());
  } else if (preview && text !== null) {
    const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
    facts.push(`${words} ${words === 1 ? "word" : "words"}`, "Markdown");
  } else if (text !== null) {
    facts.push(typing ? `Ln ${caret.line}, Col ${caret.col}` : `${lines} ${lines === 1 ? "line" : "lines"}`);
    if (language) facts.push(language[0]!.toUpperCase() + language.slice(1));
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
  const changed = !given && diff?.file && read ? diff.file : null;
  const compareLines = useMemo(
    () => (comparing && conflict && textEdit ? lineDiff(conflict.theirs.content, textEdit.text) : null),
    [comparing, conflict, textEdit],
  );
  const [opened, setOpened] = useState<Record<number, number>>({});

  const body = () => {
    if (failure) return <PreviewFailure error={failure} name={name} opening={opening} onOpen={() => void openElsewhere()} />;
    if (partial)
      return <FileText text={partial.text} path={path} matches={matches} current={at(find, matches.length)} />;
    if (shown && "none" in shown)
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center" data-testid="file-no-preview">
          <p className="text-muted-foreground text-xs">
            No preview for <span className="text-foreground font-mono">{name}</span> here yet.
          </p>
          <Button size="sm" variant="outline" disabled={opening} onClick={() => void openElsewhere()}>
            {opening && <Loader2 className="animate-spin" />} Open in default app
          </Button>
        </div>
      );
    if (shown && "pdf" in shown)
      return <PdfView key={reloads} workspaceId={workspaceId} path={path} onError={onViewError} onHandle={setPdf} />;
    if (shown && "html" in shown) return <HtmlView workspaceId={workspaceId} path={path} reloadKey={reloads} onError={onViewError} />;
    if (sheetEdit)
      return (
        <SheetEditor
          table={sheetEdit.table}
          onChange={(table) => setSheetEdit((e) => e && { ...e, table })}
          matches={cellMatches}
          current={at(find, cellMatches.length)}
        />
      );
    if (shown && "sheets" in shown) return <SheetView sheets={shown.sheets} />;
    if (shown && "word" in shown) return <WordView html={shown.word} />;
    if (shown && "image" in shown)
      return (
        <div
          className={cn("bg-muted/40 min-h-0 flex-1 overflow-auto p-4", !actual && "grid place-items-center")}
          data-testid="file-image-box"
        >
          <img
            className={cn("rounded-chip shadow-sm", !actual && "max-h-full max-w-full object-contain")}
            src={shown.image}
            alt={name}
            data-testid="file-image"
            onLoad={(e) => setImageSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          />
        </div>
      );
    if (!shown || text === null) return <PreviewLoading />;
    if (compareLines)
      return (
        <div className="min-h-0 flex-1 overflow-auto" data-testid="file-compare">
          <p className="text-muted-foreground border-b px-4 py-1.5 text-xs">Your edits, against the file as the agent left it</p>
          <FileChanges
            path={path}
            lines={compareLines}
            layout={layout}
            opened={opened}
            onReveal={(at, more) => setOpened((o) => ({ ...o, [at]: (o[at] ?? 0) + more }))}
          />
        </div>
      );
    if (view === "changes" && diff?.file && read)
      return (
        <div className="min-h-0 flex-1 overflow-auto" data-testid="file-changes-view">
          <FileChanges
            path={path}
            lines={fullFile(diff.patch, diff.file.change === "deleted" ? null : read.content)}
            layout={layout}
            opened={opened}
            onReveal={(at, more) => setOpened((o) => ({ ...o, [at]: (o[at] ?? 0) + more }))}
          />
        </div>
      );
    const rendered = (
      <div
        className="min-h-0 flex-1 overflow-auto"
        data-testid="file-markdown"
        title={editable && !inEdit ? "Double-click to edit" : undefined}
        onDoubleClick={() => editable && !inEdit && startEdit()}
      >
        <Markdown text={text} className={book ? "markdown-book px-8 py-10" : "max-w-3xl px-6 py-4"} />
      </div>
    );
    if (preview) return rendered;
    const source = (
      <FileText
        text={text}
        path={path}
        changes={shownChanges}
        bars={!given}
        flash={flash?.lines}
        matches={matches}
        current={at(find, matches.length)}
        onChange={typing ? (v) => edit(eol === "\r\n" ? v.replace(/\n/g, "\r\n") : v) : undefined}
        onCaret={(line, col) => setCaret({ line, col })}
        onDoubleClick={editable && !inEdit ? startEdit : undefined}
      />
    );
    if (markdown && md === "split")
      return (
        <div className="grid min-h-0 flex-1 grid-cols-2">
          <div className="flex min-h-0 min-w-0 flex-col border-r">{source}</div>
          {rendered}
        </div>
      );
    return source;
  };

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col" data-testid="file-view" onKeyDown={onKeyDown}>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs">
        <Breadcrumbs path={path} onReveal={onReveal} />
        {inEdit && <EditingPill />}
        <span className="flex-1" />
        {actions}
        {changed && !inEdit && (
          <>
            <ChangeChip letter={LETTER[changed.change]} additions={changed.additions} deletions={changed.deletions} />
            {!markdown && (
              <SegmentedControl
                label="Show"
                value={view}
                onChange={(v) => setView(v)}
                options={[
                  { value: "file" as const, label: "File" },
                  { value: "changes" as const, label: "Changes" },
                ]}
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
        {findIn && (
          <Tooltip content="Find and replace">
            <Button size="icon-sm" variant="ghost" aria-label="Find" onClick={() => find.show()}>
              <Search />
            </Button>
          </Tooltip>
        )}
        {inEdit ? (
          <>
            <Button size="xs" variant="ghost" onClick={stopEdit} disabled={saving}>
              {dirty ? "Revert" : "Done"}
            </Button>
            <Button size="xs" variant="brand" aria-label="Save" onClick={() => void save()} disabled={!dirty || saving}>
              {saving && <Loader2 className="animate-spin" />} Save <Kbd keys="Mod+S" />
            </Button>
          </>
        ) : (
          editable && (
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
      {conflict && (
        <Banner
          tone="warn"
          actions={
            <>
              <Button size="xs" variant="ghost" aria-pressed={comparing} onClick={() => setComparing((c) => !c)}>
                Compare
              </Button>
              <Button size="xs" variant="outline" onClick={keepMine}>
                Keep mine
              </Button>
              <Button size="xs" variant="outline" onClick={useTheirs}>
                Use agent's version
              </Button>
            </>
          }
        >
          <span className="font-medium">The agent changed this file while you were editing.</span> Your edits are not saved yet.
        </Banner>
      )}
      {(large || partial) && (
        <Banner
          tone="info"
          actions={
            <>
              {large && (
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
            Large file, {sizeLabel(partial ? partial.size : largeBytes)}.
          </span>{" "}
          Showing the first {sizeLabel(LARGE_TEXT_CHARS)}, read only.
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
      <div ref={content} className="flex min-h-0 flex-1 flex-col">
        {body()}
      </div>
      {(text !== null || (shown && "image" in shown)) && <StatusBar facts={facts} state={state} readOnly={readOnly && !preview} />}
    </div>
  );
}

