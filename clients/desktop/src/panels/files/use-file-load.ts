// Reading one file for the viewer, and reading it again when the workspace's
// files change. A text file that changed under unsaved typing is held as a
// conflict rather than shown; one that changed while only read is shown with
// the lines that changed, so they can glow.

import { useCallback, useEffect, useRef, useState } from "react";
import { previewKind } from "@zwiim/preview";
import { readSheet, type Sheet } from "@zwiim/preview/sheet";
import { renderWord } from "@zwiim/preview/word";
import { imageMime } from "@zwiim/preview";
import { hasCapability, readFile, readRange, ZwiimClientError, type FileContent } from "@zwiim/sdk";
import { useController, useHost } from "@/lib/host-context";
import { changedLines } from "./line-diff";

export type Shown =
  | { text: FileContent }
  | { image: string; bytes: number }
  | { sheets: Sheet[] }
  | { word: string }
  | { pdf: true }
  | { html: true }
  | { none: true };

/** Text past this many characters, or past `LARGE_TEXT_LINES`, shows its start only, read-only. */
export const LARGE_TEXT_CHARS = 2 * 1024 * 1024;
/** The most lines the viewer draws before Load all: each is a row on the page. */
export const LARGE_TEXT_LINES = 10_000;
/** Past this many lines Load all is not offered: the file opens in its own app instead. */
export const LOAD_ALL_LINES = 50_000;
/** How long "Updated · lines …" stays after the file changes under you. */
const UPDATED_MS = 3200;

/** `files.read` refuses a file too big for the editor; that is a state here, not an error. */
function isTooLarge(e: unknown): boolean {
  return e instanceof ZwiimClientError && e.code === "invalid_input" && /too large/i.test(e.message);
}

/** How many lines `text` has (a last line without a newline counts). */
export function countLines(text: string): number {
  let n = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return text.length && !text.endsWith("\n") ? n + 1 : n;
}

/** `text` up to the end of its last whole line within `chars` characters and `lines` lines; all of it when it fits. */
export function head(text: string, chars: number, lines: number): string {
  const end = Math.min(text.length, chars);
  let at = -1;
  for (let n = 0; n < lines; n++) {
    const next = text.indexOf("\n", at + 1);
    if (next === -1 || next >= end) {
      if (end === text.length) return text;
      return at === -1 ? text.slice(0, end) : text.slice(0, at + 1);
    }
    at = next;
  }
  return text.slice(0, at + 1);
}

/** The typing in progress, as the loader needs to see it. */
export interface Typed {
  source: string;
  etag: string;
  text: string;
}

export function useFileLoad({
  workspaceId,
  path,
  page,
  mode,
  typed,
}: {
  workspaceId: string;
  path: string;
  /** An HTML page framed at its own origin. */
  page: boolean;
  mode: "rendered" | "source";
  /** The typing now; read when a load lands. */
  typed: React.RefObject<Typed | null>;
}) {
  const controller = useController();
  const name = path.slice(path.lastIndexOf("/") + 1);
  const kind = previewKind(name);
  const [shown, setShown] = useState<Shown | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [reloads, setReloads] = useState(0);
  // A file too large for `files.read`: its start, read as a range.
  const [partial, setPartial] = useState<{ text: string; size: number } | null>(null);
  // Lines that changed under you while you read.
  const [flash, setFlash] = useState<{ lines: Set<number> } | null>(null);
  // The file changed on disk under unsaved typing: what it is now.
  const [conflict, setConflict] = useState<{ theirs: FileContent } | null>(null);
  /** The text as last read or saved, which the next read is compared with. */
  const lastRead = useRef<FileContent | null>(null);
  const loads = useRef(0);
  const imageUrl = useRef<string | null>(null);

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
          const start = head(new TextDecoder().decode(range.bytes), LARGE_TEXT_CHARS, LARGE_TEXT_LINES);
          setPartial({ text: start, size: range.size });
          setShown({ none: true });
          return;
        }
        if (load !== loads.current) return;
        setPartial(null);
        const before = lastRead.current;
        lastRead.current = read;
        const mine = typed.current;
        if (before && before.etag !== read.etag && mine && mine.text !== mine.source && mine.etag !== read.etag) {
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
  }, [controller, workspaceId, path, kind, name, page, mode, typed]);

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

  /** Someone wrote the file since it was read: hold what it is now as the conflict. */
  const conflictFromDisk = useCallback(async (): Promise<boolean> => {
    const theirs = await controller.client.request("files.read", { workspace_id: workspaceId, path }).catch(() => null);
    if (!theirs) return false;
    lastRead.current = theirs;
    setConflict({ theirs });
    return true;
  }, [controller, workspaceId, path]);

  return {
    kind,
    name,
    shown,
    setShown,
    failure,
    setFailure,
    loading,
    reloads,
    partial,
    flash,
    conflict,
    setConflict,
    conflictFromDisk,
    lastRead,
    refresh,
    revision,
  };
}
