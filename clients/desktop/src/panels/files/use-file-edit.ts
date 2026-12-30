// The file on screen as something to type into: what was read, what was typed over it and is not saved, and writing it
// with the etag it was read at. Text is typed into as lines, a CSV/TSV as a table.

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { delimitedEditable, delimiterFor, parseDelimited, serializeDelimited, type DelimitedTable } from "@zwiim/preview";
import { hasCapability, ZwiimClientError } from "@zwiim/sdk";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { savedMeanwhile } from "../editor/drive/requests";
import { useConflict } from "./conflict";
import { lineEnding } from "./FileText";
import type { Place } from "./place";
import { countLines, head, LARGE_TEXT_CHARS, LARGE_TEXT_LINES, LOAD_ALL_LINES, useFileLoad, type Typed } from "./use-file-load";

export function useFileEdit({
  workspaceId,
  path,
  page,
  mode,
  code,
  startEditing,
  openLine,
  place,
  onStop,
}: {
  workspaceId: string;
  path: string;
  /** An HTML page framed at its own origin. */
  page: boolean;
  mode: "rendered" | "source";
  /** In the Editor, where typing is no mode to enter or leave. */
  code: boolean;
  startEditing: boolean;
  /** The line it opens at. */
  openLine: number | undefined;
  /** Where the person is in it, which has what they can undo. */
  place: RefObject<Place | null>;
  /** Editing was left; `table`: a CSV/TSV's. */
  onStop(table: boolean): void;
}) {
  const controller = useController();
  // A CSV/TSV being edited: the table, and the text and etag it was read at.
  const [sheet, setSheet] = useState<{ table: DelimitedTable; source: string; etag: string } | null>(null);
  // Typing is on; `typed` holds what was typed, once it differs from the file.
  const [editing, setEditing] = useState(startEditing);
  const [typed, setTyped] = useState<Typed | null>(null);
  const typedRef = useRef<Typed | null>(typed);
  typedRef.current = typed;
  const [saving, setSaving] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wholeLarge, setWholeLarge] = useState((openLine ?? 0) > LARGE_TEXT_LINES);
  const [epoch, setEpoch] = useState(0);
  /** The text as Replace left it: the person's doing, even when it is the saved text again. */
  const [replaced, setReplaced] = useState<string | null>(null);

  const load = useFileLoad({ workspaceId, path, page, mode, typed: typedRef });
  const { name, shown, setShown, partial, conflict, lastRead, refresh } = load;
  const { comparing, setComparing, keepMine, useTheirs: takeTheirs, revert } = useConflict({
    conflict,
    setConflict: load.setConflict,
    typed,
    setTyped,
    show: (file) => setShown({ text: file }),
  });
  const canWrite = useHost((s) => hasCapability(s.connection.compat, "files.write"));
  const dirty = useMemo(
    () => (sheet ? serializeDelimited(sheet.table) !== sheet.source : !!typed && typed.text !== typed.source),
    [sheet, typed],
  );

  const delimiter = delimiterFor(name);
  const first = shown && "sheets" in shown ? shown.sheets[0] : undefined;
  const sheetEditable = !!delimiter && !!first && !first.truncated && canWrite;
  const read = shown && "text" in shown ? shown.text : null;
  // Each line is a row on the page: past the caps only the start shows, read only.
  const totalLines = useMemo(() => (read ? countLines(read.content) : 0), [read]);
  const tooBig = !!read && (read.content.length > LARGE_TEXT_CHARS || totalLines > LARGE_TEXT_LINES);
  const canLoadAll = totalLines <= LOAD_ALL_LINES;
  // Read again, or typed in since, the text is not what Replace left.
  useEffect(() => setReplaced(null), [read?.etag]);
  const large = tooBig && !(wholeLarge && canLoadAll);
  const readText = read ? (large ? head(read.content, LARGE_TEXT_CHARS, LARGE_TEXT_LINES) : read.content) : null;
  const text = read ? (typed?.text ?? readText) : partial ? partial.text : null;
  // Typing and replace save the whole text back, so only text the Host read
  // exactly (no U+FFFD standing in for bytes it could not decode), whole and
  // not too big to draw, into a file it can write.
  const replaceable = !!read && canWrite && !read.readonly && !read.content.includes("\uFFFD") && !tooBig;
  // Typing goes through a textarea, which has only "\n": text with one kind of
  // line ending is edited and saved back with that ending, mixed ones only by replace.
  const eol = replaceable ? lineEnding(read.content) : null;
  const canType = !!eol;
  const largeBytes = useMemo(() => (large && read ? new Blob([read.content]).size : 0), [large, read]);
  const shownLines = large && readText !== null ? countLines(readText) : 0;

  /** What was typed is gone, so there is nothing to undo. */
  function dropUndo() {
    if (place.current) place.current = { ...place.current, undo: undefined };
    setEpoch((n) => n + 1);
  }

  /** Starts editing the CSV/TSV; false, with the reason shown, when it cannot be. */
  async function startSheet(): Promise<boolean> {
    if (!delimiter) return false;
    setError(null);
    try {
      const file = await controller.client.request("files.read", { workspace_id: workspaceId, path });
      const table = parseDelimited(file.content, delimiter);
      if (!delimitedEditable(table)) {
        setError("Only files up to 1,000 rows and 100 columns can be edited here.");
        return false;
      }
      setSheet({ table, source: file.content, etag: file.etag });
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  }

  /** Leaves editing; what was typed and not saved goes. */
  function stop() {
    setSheet(null);
    setTyped(null);
    setError(null);
    // During a conflict the file is what the agent left, not what was read.
    revert();
    dropUndo();
    setEditing(false);
    onStop(!!sheet);
  }

  /** Makes `next` the text; back to what was read, nothing is edited. */
  function edit(next: string) {
    if (!read) return;
    // The Chat view opens on typing that is not saved.
    if (code) setEditing(next !== (typed?.source ?? read.content));
    setTyped((e) => {
      const source = e?.source ?? read.content;
      return next === source ? null : { source, etag: e?.etag ?? read.etag, text: next };
    });
  }

  /** Writes what was typed; false when it could not. */
  async function save(): Promise<boolean> {
    const from = sheet ?? typed;
    if (!from) return true;
    setSaving(true);
    setError(null);
    try {
      const body = sheet ? serializeDelimited(sheet.table) : typed!.text;
      const saved = await controller.client.request("files.write", { workspace_id: workspaceId, path, content: body, etag: from.etag });
      setSavedOnce(true);
      savedMeanwhile(controller, workspaceId, path, from.source, body);
      if (sheet) stop();
      else {
        // Show what was saved at once; typing that went on during the save stays as edits on top of it.
        setShown((s) => (s && "text" in s ? { text: { ...s.text, ...saved, content: body } } : s));
        if (lastRead.current) lastRead.current = { ...lastRead.current, ...saved, content: body };
        setTyped((e) => (e && e.text !== body ? { ...e, source: body, etag: saved.etag } : null));
        if (code && typedRef.current?.text === body) setEditing(false);
      }
      void refresh();
      return true;
    } catch (e) {
      if (e instanceof ZwiimClientError && e.code === "file_changed" && !sheet) {
        // Someone wrote it since: say so and ask, with what it is now.
        if (!(await load.conflictFromDisk())) setError(errorMessage(e));
      } else if (e instanceof ZwiimClientError && e.code === "file_changed") {
        setError("This file changed on disk since you started editing. Revert to see the latest version.");
      } else setError(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return {
    load,
    /** The text as read; null for anything else. */
    read,
    /** The file on disk, which is not what is shown while typing waits on it. */
    onDisk: conflict?.theirs ?? read,
    /** What shows: as typed, else as read, whole or its start. */
    text,
    typed,
    dirty,
    /** Can be typed into; `replaceable`: at least by Replace. */
    canType,
    replaceable,
    typing: (editing || code) && canType,
    editing,
    startTyping: () => setEditing(true),
    /** The person's typing in lines. */
    onLines(lines: string) {
      setReplaced(null);
      edit(eol === "\r\n" ? lines.replace(/\n/g, "\r\n") : lines);
    },
    onReplaced(next: string) {
      if (!read) return;
      setReplaced(next);
      edit(next);
    },
    /** The text is the person's doing, though nothing of it is unsaved. */
    mine: text !== null && text === replaced,
    /** Goes up when there is nothing left to undo. */
    epoch,
    sheet,
    sheetEditable,
    startSheet,
    onTable: (table: DelimitedTable) => setSheet((e) => e && { ...e, table }),
    /** How many lines it has; null when it was not read whole. */
    totalLines: read ? totalLines : null,
    /** Only its start shows. */
    large: large ? { bytes: largeBytes, shown: shownLines, canLoadAll } : null,
    loadAll: () => setWholeLarge(true),
    saving,
    savedOnce,
    save,
    stop,
    error,
    setError,
    conflict: {
      /** The file as it is now; null without one. */
      theirs: conflict?.theirs ?? null,
      comparing,
      setComparing,
      keepMine,
      takeTheirs() {
        takeTheirs();
        dropUndo();
        if (code) setEditing(false);
      },
    },
  };
}
