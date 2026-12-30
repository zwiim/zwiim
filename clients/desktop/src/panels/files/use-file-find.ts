// Find and replace in the file on screen, whichever way it is drawn: in lines, in the cells of a table being edited, on a
// rendered page or in a PDF.

import { useDeferredValue, useEffect, useMemo, useState, type RefObject } from "react";
import { findInTable, findMatches, replaceInTable, replaceMatches, type DelimitedTable } from "@zwiim/preview";
import type { PdfHandle } from "@zwiim/preview/pdf";
import type { FileLine } from "@zwiim/sdk";
import { at, useFind } from "../preview/FindBar";
import { useDomFind } from "../preview/dom-find";
import type { Shown } from "./use-file-load";

export function useFileFind({
  active,
  root,
  content,
  shown,
  text,
  page,
  comparison,
  table,
  onShowText,
  onText,
  onTable,
}: {
  active: boolean;
  root: RefObject<HTMLElement | null>;
  /** What is under the header, where a rendered page is searched. */
  content: RefObject<HTMLElement | null>;
  shown: Shown | null;
  text: string | null;
  /** Markdown shows as a page alone. */
  page: boolean;
  /** The lines drawn in place of the text. */
  comparison: readonly FileLine[] | null;
  /** A CSV/TSV being edited, searched cell by cell, the way replace changes it. */
  table: DelimitedTable | null;
  /** Leave the comparison for the file's own text. */
  onShowText(): void;
  /** What replacing makes of the text, or of the table. */
  onText(text: string): void;
  onTable(table: DelimitedTable): void;
}) {
  // The text as shown in lines, or the rendered page. A page framed at its own origin cannot be searched from here.
  const searched = useMemo(
    () => (comparison ? comparison.map((l) => l.text).join("\n") : text !== null && !page ? text : null),
    [comparison, text, page],
  );
  const where: "cells" | "text" | "dom" | "pdf" | "page" | null = table
    ? "cells"
    : searched !== null
      ? "text"
      : shown && "pdf" in shown
        ? "pdf"
        : shown && ("sheets" in shown || "word" in shown || page)
          ? "dom"
          : shown && "html" in shown
            ? "page"
            : null;
  const find = useFind(active && !!where, root);
  const query = useDeferredValue(find.query);
  const matches = useMemo(
    () => (find.open && searched !== null ? findMatches(searched, query, find.options) : []),
    [find.open, searched, query, find.options],
  );
  const cells = useMemo(
    () => (find.open && table ? findInTable(table, query, find.options) : []),
    [find.open, table, query, find.options],
  );
  const domCount = useDomFind(content, find.open && where === "dom", query, find.options, find.current);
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

  /** The current of `all`, or every one, and where the first of them is replaced up to. */
  function choose<M extends { start: number }>(all: readonly M[], which: "current" | "all") {
    const i = at(find, all.length);
    const chosen = which === "all" ? [...all] : all.slice(i, i + 1);
    // The next match starts after the replacement, even one the replacement itself contains.
    return chosen.length ? { chosen, first: chosen[0]!, after: chosen[0]!.start + find.replacement.length } : null;
  }

  /** Replaces the current match, moving to the next, or every match. Nothing is written until Save. */
  function replace(which: "current" | "all") {
    if (table) {
      const some = choose(cells, which);
      if (!some) return;
      const { chosen, first, after } = some;
      const next = replaceInTable(table, chosen, find.replacement);
      onTable(next);
      const left = findInTable(next, query, find.options).findIndex(
        (m) => m.r > first.r || (m.r === first.r && (m.c > first.c || (m.c === first.c && m.start >= after))),
      );
      return find.setCurrent(Math.max(0, left));
    }
    // What it found is in the comparison, not in the file.
    if (comparison) return onShowText();
    const some = searched === null ? null : choose(matches, which);
    if (!some) return;
    const next = replaceMatches(searched!, some.chosen, find.replacement);
    onText(next);
    const left = findMatches(next, query, find.options).findIndex((m) => m.start >= some.after);
    find.setCurrent(Math.max(0, left));
  }

  return {
    find,
    /** Null when there is nothing to search. */
    where,
    matches,
    current: at(find, matches.length),
    cells: { matches: cells, current: at(find, cells.length) },
    count: where === "dom" ? domCount : where === "pdf" ? pdfFound?.total : where === "cells" ? cells.length : matches.length,
    replace,
    onPdf: setPdf,
    /** A PDF's own place among its matches, and how to move it. */
    pdf:
      where === "pdf"
        ? {
            current: Math.max(0, (pdfFound?.current ?? 1) - 1),
            onStep: (by: 1 | -1) => pdf?.find(query, find.options, by > 0 ? "next" : "previous"),
          }
        : null,
  };
}
