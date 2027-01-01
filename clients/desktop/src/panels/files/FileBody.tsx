// What the viewer shows of a file: what the agent does to it, what is left to review, what its removal took away, a preview,
// or its text.

import type { RefObject } from "react";
import type { FileLine } from "@zwiim/sdk";
import type { DiffLayout } from "@/lib/prefs";
import type { MenuItem } from "../editor/code/menu";
import type { Drive } from "../editor/drive/attach";
import type { useAgentView } from "../editor/drive/use-agent-view";
import type { Marks } from "../editor/review/marks";
import { PreviewLoading } from "../preview/PreviewState";
import { toFirstChange, toWriting, type GoTo } from "./go-to";
import type { Place } from "./place";
import type { useFileChanges } from "./use-file-changes";
import type { useFileEdit } from "./use-file-edit";
import type { useFileFind } from "./use-file-find";
import type { useOpenElsewhere } from "./use-open-elsewhere";
import { NOT_SAVED_NOTE, PreviewBody, TextBody } from "./ViewerBody";

/** Lines that are not the file as it is: nothing to find, and no caret to speak of. */
const APART = { bars: false, matches: [], current: 0, onCaret: () => {} };

export function FileBody({
  workspaceId,
  path,
  file,
  changes,
  waiting,
  bars,
  agent,
  review,
  compare,
  search,
  layout,
  markdown,
  book,
  code,
  drive,
  menu,
  place,
  goTo,
  follow,
  onCaret,
  onEdit,
  elsewhere,
  actual,
  onImageSize,
}: {
  workspaceId: string;
  path: string;
  file: ReturnType<typeof useFileEdit>;
  changes: ReturnType<typeof useFileChanges>;
  /** Its changes were asked for and are not known yet. */
  waiting: boolean;
  /** Bars stand beside the lines that changed. */
  bars: boolean;
  agent: Pick<ReturnType<typeof useAgentView>, "over" | "written">;
  /** What is left to review, drawn in place of the file. */
  review: { lines: readonly FileLine[]; marks: Marks | null } | null;
  /** Your typing against the agent's version. */
  compare: FileLine[] | null;
  search: ReturnType<typeof useFileFind>;
  layout: DiffLayout;
  markdown: "preview" | "source" | "split" | null;
  book: boolean;
  /** Drawn by the Editor's code surface. */
  code: { wrap: boolean; epoch: number; mine: boolean } | null;
  drive: Drive | null;
  /** What the code's right-click menu has, where the file is typed in. */
  menu: readonly MenuItem[];
  /** Where the person is in the file. */
  place: RefObject<Place | null>;
  goTo: GoTo | undefined;
  /** Goes to the lines the agent writes, as it does. */
  follow: boolean;
  onCaret(line: number, col: number): void;
  /** Start editing; null while editing or when it can't be edited. */
  onEdit: (() => void) | null;
  elsewhere: ReturnType<typeof useOpenElsewhere>;
  /** An image at its own size rather than fitted. */
  actual: boolean;
  onImageSize(size: { w: number; h: number }): void;
}): React.ReactNode {
  const { over, written } = agent;
  const { read, text, dirty, sheet } = file;
  const { shown, failure, partial, flash, reloads, setFailure } = file.load;
  const { matches, current } = search;
  const found = { bars: false, matches, current, onCaret };
  if (over)
    return (
      <TextBody
        path={path}
        layout={layout}
        result={over}
        lines={{ ...found, goTo: toFirstChange(over.lines, over.at) }}
        place={over.place}
        code={code}
        drive={over.proposed ? null : drive}
      />
    );
  if (written)
    return (
      <TextBody
        path={path}
        layout="unified"
        result={{ lines: written.lines, testId: "file-writing" }}
        lines={{ ...APART, goTo: follow ? toWriting(written.lines) : undefined }}
        place={written.place}
        code={code}
      />
    );
  if (review)
    return (
      <TextBody
        path={path}
        layout={layout}
        result={{ lines: review.lines as FileLine[], testId: "file-review", note: dirty ? NOT_SAVED_NOTE : undefined, marks: review.marks }}
        lines={{ ...found, goTo }}
        place={place}
        code={code}
        drive={drive}
      />
    );
  if (changes.gone && changes.lines?.length)
    return <TextBody path={path} layout={layout} changes={changes.lines} lines={{ ...APART, goTo }} place={place} code={code} drive={drive} />;
  if (changes.gone) return <p className="text-muted-foreground text-ui m-auto p-6 text-center">This file was deleted. Its lines can't be shown here.</p>;
  if (waiting) return <PreviewLoading />;
  const preview = PreviewBody({
    workspaceId,
    path,
    shown,
    failure,
    reloads,
    opening: elsewhere.opening,
    onOpenElsewhere: elsewhere.open,
    onError: setFailure,
    onPdf: search.onPdf,
    sheet: sheet && { table: sheet.table, onChange: file.onTable, ...search.cells },
    actual,
    onImageSize,
  });
  if ((failure || !partial) && preview !== null) return preview;
  if (text === null || (!read && !partial)) return <PreviewLoading />;
  return (
    <TextBody
      path={path}
      text={text}
      layout={layout}
      compare={compare}
      changes={changes.lines}
      markdown={markdown}
      book={book}
      lines={{ ...found, bars, changes: changes.bars, flash: flash?.lines, onChange: file.typing ? file.onLines : undefined, goTo }}
      editable={onEdit}
      place={place}
      code={code}
      unsaved={dirty}
      drive={drive}
      menu={menu}
    />
  );
}
