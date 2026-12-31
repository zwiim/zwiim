// What changed in the file on screen: on the branch, or as the review compared it. Its change bars and the Changes view
// are drawn from it.

import { useEffect, useMemo, useRef, useState } from "react";
import { fullFile, type DiffFile, type DiffRequest, type FileContent, type FileLine } from "@zwiim/sdk";
import { useController } from "@/lib/host-context";
import { lineChanges } from "../DiffPanel";
import { sameLines } from "../editor/code/rows";
import { carryChanges, type LineChanges } from "./FileText";

/** Lines changed against a base, for the text `text`. */
export type GivenChanges = LineChanges & { text: string };

export function useFileChanges({
  workspaceId,
  path,
  on,
  given,
  from,
  revision,
  loading,
  onDisk,
  missing,
  text,
  view,
  code,
}: {
  workspaceId: string;
  path: string;
  /** It is text, in a Git repository. */
  on: boolean;
  /** Already known, so nothing is read. */
  given: GivenChanges | undefined;
  /** The comparison they come from; the branch's by default. */
  from: DiffRequest | undefined;
  /** The worktree's, and whether the file is being read for it. */
  revision: number;
  loading: boolean;
  onDisk: FileContent | null;
  /** The file could not be read. */
  missing: boolean;
  /** The text on screen, which the bars stand beside. */
  text: string | null;
  view: "file" | "changes";
  code: boolean;
}) {
  const controller = useController();
  // Null until it is known; a comparison that failed names no file.
  const [diff, setDiff] = useState<{ file: DiffFile | null; patch: string | null; revision: number } | null>(null);
  const scopeKey = from ? JSON.stringify(from) : "";
  // A commit's change (one commit, or the last) ends at that commit, not at the working copy, so it shows as its
  // hunks alone and draws no change bars over the file as it is now.
  const pastImage = from?.scope === "commit" || from?.scope === "last_commit";
  useEffect(() => {
    if (!on || given) return;
    let live = true;
    controller.loadDiff(workspaceId, path, from ?? {}).then(
      (d) => live && setDiff({ file: d.files.find((f) => f.path === path) ?? null, patch: d.patch ?? null, revision }),
      () => live && setDiff({ file: null, patch: null, revision }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, workspaceId, path, on, given, revision, scopeKey]);

  // Gone from disk: all there is to show is what its change removed.
  const gone = missing && diff?.file?.change === "deleted" ? diff : null;
  const read = useMemo(() => {
    if (gone) return fullFile(gone.patch, null);
    return view === "changes" && diff?.file && onDisk
      ? fullFile(diff.patch, diff.file.change === "deleted" || pastImage ? null : onDisk.content)
      : null;
  }, [view, diff, onDisk, gone, pastImage]);
  // The file and its comparison are read apart. Until both are of the same moment, and when neither says anything new,
  // the lines the person is reading in the Editor stay the very ones they were.
  const reading = useRef<FileLine[] | null>(null);
  const inStep = !loading && diff?.revision === revision;
  const lines = code && reading.current && read && (!inStep || sameLines(reading.current, read)) ? reading.current : read;
  reading.current = lines;

  const base = useMemo((): GivenChanges | undefined => {
    if (given) return given;
    if (!diff?.file || !onDisk || diff.file.change === "deleted" || !diff.patch || pastImage) return undefined;
    return { ...lineChanges(fullFile(diff.patch, onDisk.content)), text: onDisk.content };
  }, [given, diff, onDisk, pastImage]);
  const bars = useMemo(() => (base && text !== null ? carryChanges(base, base.text, text) : undefined), [base, text]);

  return {
    /** The comparison has come, or failed. */
    known: !!diff,
    /** How the file differs from its base. */
    file: diff?.file ?? null,
    gone: !!gone,
    /** It is of the same moment as the file. */
    inStep,
    /** The Changes view's lines; null while the file shows, or when there are none to draw. */
    lines,
    /** The change bars beside `text`. */
    bars,
  };
}
