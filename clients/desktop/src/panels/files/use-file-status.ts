import { useMemo } from "react";
import { languageFor } from "@/lib/highlight";
import { plural } from "@/lib/utils";
import { indentOf } from "../editor/code/text";
import { lineEnding } from "./FileText";
import type { Shown } from "./use-file-load";
import { sizeLabel, type FileStatus } from "./ViewerParts";

/** `lines a–b` for the lines that changed, by index. */
function linesLabel(lines: ReadonlySet<number>): string {
  const sorted = [...lines].sort((a, b) => a - b);
  const first = sorted[0]! + 1;
  const last = sorted[sorted.length - 1]! + 1;
  return first === last ? `line ${first}` : `lines ${first}–${last}`;
}

/** What the line under a file says: where the caret is, what the file is, and whether it is saved. */
export function useFileStatus({
  path,
  shown,
  imageSize,
  text,
  saved,
  page,
  code,
  caret,
  saving,
  dirty,
  flash,
  savedOnce,
  inEdit,
}: {
  path: string;
  shown: Shown | null;
  imageSize: { w: number; h: number } | null;
  text: string | null;
  /** The text on disk; null when it was not read whole. */
  saved: string | null;
  /** Markdown shows as a page alone. */
  page: boolean;
  code: boolean;
  /** Where the caret is; null where nothing is typed. */
  caret: { line: number; col: number } | null;
  saving: boolean;
  dirty: boolean;
  /** Lines that just changed on disk. */
  flash: ReadonlySet<number> | null;
  savedOnce: boolean;
  /** Typing is a mode that is on. */
  inEdit: boolean;
}): Omit<FileStatus, "readOnly"> {
  const language = languageFor(path);
  const indent = useMemo(() => {
    if (!code || !saved) return null;
    const unit = indentOf(saved, language);
    return unit === "\t" ? "Tabs" : plural(unit.length, "space", "spaces");
  }, [code, saved, language]);
  const facts: string[] = [];
  if (shown && "image" in shown) {
    if (imageSize) facts.push(`${imageSize.w} × ${imageSize.h}`);
    facts.push(sizeLabel(shown.bytes), (path.split(".").pop() ?? "").toUpperCase());
  } else if (page && text !== null) {
    const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
    facts.push(`${words} ${words === 1 ? "word" : "words"}`, "Markdown");
  } else if (text !== null) {
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    facts.push(caret ? `Ln ${caret.line}, Col ${caret.col}` : `${lines} ${lines === 1 ? "line" : "lines"}`);
    if (language) facts.push(language[0]!.toUpperCase() + language.slice(1));
    if (indent) facts.push(indent);
    if (saved !== null) facts.push(lineEnding(saved) === "\r\n" ? "CRLF" : "LF");
  }
  const state = saving
    ? "Saving…"
    : dirty
      ? "Edited · not saved"
      : flash
        ? `Updated · ${linesLabel(flash)}`
        : savedOnce
          ? "Saved"
          : inEdit
            ? "Editing · no changes yet"
            : null;
  return { facts, state };
}
