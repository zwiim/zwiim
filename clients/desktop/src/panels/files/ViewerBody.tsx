// What the viewer shows under its header: a preview of a file that isn't
// text, or text as lines, a Markdown page, both, a comparison, or the
// branch's changes.

import { useState, type RefObject } from "react";
import { Loader2 } from "lucide-react";
import type { DelimitedTable, FindMatch } from "@zwiim/preview";
import type { PdfHandle } from "@zwiim/preview/pdf";
import type { FileLine } from "@zwiim/sdk";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { CHANGES_LABEL, CODE_LABEL } from "@/constants";
import { basename } from "@/lib/diff";
import type { DiffLayout } from "@/lib/prefs";
import { CODE_SCROLL } from "@/lib/panel-busy";
import { cn } from "@/lib/utils";
import { CodeChanges } from "../editor/code/CodeChanges";
import { CodeText } from "../editor/code/CodeText";
import { FileChanges } from "../FileChanges";
import { HtmlView } from "../preview/HtmlView";
import { PdfView } from "../preview/PdfView";
import { PreviewFailure } from "../preview/PreviewState";
import { SheetEditor } from "../preview/SheetEditor";
import { SheetView } from "../preview/SheetView";
import { WordView } from "../preview/WordView";
import { FileText, type LineChanges } from "./FileText";
import type { Place } from "./place";
import type { MenuItem } from "../editor/code/menu";
import type { Drive } from "../editor/drive/attach";
import type { Marks } from "../editor/review/marks";
import type { Shown } from "./use-file-load";

/**
 * A file that isn't text: why it can't show, its own app, a PDF, a page, a
 * table (edited or not), a document or an image. Null for text, and while loading.
 */
export function PreviewBody({
  workspaceId,
  path,
  shown,
  failure,
  reloads,
  opening,
  onOpenElsewhere,
  onError,
  onPdf,
  sheet,
  actual,
  onImageSize,
}: {
  workspaceId: string;
  path: string;
  shown: Shown | null;
  failure: unknown;
  reloads: number;
  opening: boolean;
  onOpenElsewhere(): void;
  onError(e: unknown): void;
  onPdf(pdf: PdfHandle | null): void;
  /** A CSV/TSV being edited, with find's cell matches. */
  sheet: { table: DelimitedTable; onChange(table: DelimitedTable): void; matches: Parameters<typeof SheetEditor>[0]["matches"]; current: number } | null;
  /** An image at its own size rather than fitted. */
  actual: boolean;
  onImageSize(size: { w: number; h: number }): void;
}): React.ReactNode {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (failure) return <PreviewFailure error={failure} name={name} opening={opening} onOpen={onOpenElsewhere} />;
  if (shown && "none" in shown)
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center" data-testid="file-no-preview">
        <p className="text-muted-foreground text-xs">
          No preview for <span className="text-foreground font-mono">{name}</span> here yet.
        </p>
        <Button size="sm" variant="outline" disabled={opening} onClick={onOpenElsewhere}>
          {opening && <Loader2 className="animate-spin" />} Open in default app
        </Button>
      </div>
    );
  if (shown && "pdf" in shown) return <PdfView key={reloads} workspaceId={workspaceId} path={path} onError={onError} onHandle={onPdf} />;
  if (shown && "html" in shown) return <HtmlView workspaceId={workspaceId} path={path} reloadKey={reloads} onError={onError} />;
  if (sheet) return <SheetEditor table={sheet.table} onChange={sheet.onChange} matches={sheet.matches} current={sheet.current} />;
  if (shown && "sheets" in shown) return <SheetView sheets={shown.sheets} />;
  if (shown && "word" in shown) return <WordView html={shown.word} />;
  if (shown && "image" in shown)
    return (
      <div className={cn("bg-muted/40 min-h-0 flex-1 overflow-auto p-4", !actual && "grid place-items-center")} data-testid="file-image-box">
        <img
          className={cn("rounded-chip shadow-sm", !actual && "max-h-full max-w-full object-contain")}
          src={shown.image}
          alt={name}
          data-testid="file-image"
          onLoad={(e) => onImageSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        />
      </div>
    );
  return null;
}

/** Said over a comparison with the disk while there is typing. */
export const NOT_SAVED_NOTE = "Your edits are not saved, so they are not shown here";

const changesTo = (path: string) => `${CHANGES_LABEL} to ${basename(path)}`;

/** A line diff with its folds, opened per fold. */
function Changes({ path, lines, layout, testId, note }: { path: string; lines: FileLine[]; layout: DiffLayout; testId: string; note?: string }) {
  const [opened, setOpened] = useState<Record<number, number>>({});
  return (
    <div
      className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset"
      data-testid={testId}
      {...{ [CODE_SCROLL]: "" }}
      role="group"
      aria-label={changesTo(path)}
      tabIndex={0}
    >
      {note && <p className="text-muted-foreground border-b px-4 py-1.5 text-xs">{note}</p>}
      <FileChanges
        path={path}
        lines={lines}
        layout={layout}
        opened={opened}
        onReveal={(at, more) => setOpened((o) => ({ ...o, [at]: (o[at] ?? 0) + more }))}
        words
      />
    </div>
  );
}

/** Text: compared with the agent's version, as the branch changed it, as a page, as lines, or page and lines side by side. */
export function TextBody({
  path,
  text = "",
  layout,
  result = null,
  compare = null,
  changes = null,
  markdown = null,
  book = false,
  lines,
  editable = null,
  place,
  code = null,
  unsaved = false,
  drive = null,
  menu,
}: {
  path: string;
  /** Not needed for lines drawn in its place. */
  text?: string;
  layout: DiffLayout;
  /** What the agent did, or proposes, to the file. */
  result?: { lines: FileLine[]; testId: string; note?: string; marks?: Marks | null } | null;
  /** Your typing against the file as it is now. */
  compare?: FileLine[] | null;
  /** The branch's change to the file, for the Changes view. */
  changes?: FileLine[] | null;
  /** Markdown's view, or null for any other text. */
  markdown?: "preview" | "source" | "split" | null;
  book?: boolean;
  lines: {
    changes?: LineChanges;
    bars: boolean;
    flash?: ReadonlySet<number>;
    matches: FindMatch[];
    current: number;
    onChange?(text: string): void;
    onCaret(line: number, col: number): void;
    goTo?: { line: number; n: number };
  };
  /** Double-click starts editing; null while editing or when it can't be edited. */
  editable?: (() => void) | null;
  /** Where the person is in the file, whichever way it is drawn. */
  place: RefObject<Place | null>;
  /** Drawn by the Editor's code surface (`CodeText`), rather than as the viewer's lines. */
  code?: { wrap: boolean; epoch: number; mine: boolean } | null;
  /** There is typing the file's changes do not have. */
  unsaved?: boolean;
  /** Asking about the selected lines, on the code surface. */
  drive?: Drive | null;
  /** What else its right-click menu has there. */
  menu?: readonly MenuItem[];
}) {
  const drawn = result
    ? { lines: result.lines, testId: result.testId, note: result.note, marks: result.marks }
    : compare
    ? { lines: compare, testId: "file-compare", note: "Your edits, against the file as the agent left it" }
    : changes && { lines: changes, testId: "file-changes-view", note: unsaved ? NOT_SAVED_NOTE : undefined };
  if (drawn && code) {
    const { matches, current, goTo, onCaret } = lines;
    return (
      <CodeChanges
        key={drawn.testId}
        path={path}
        {...drawn}
        {...{ matches, current, goTo, onCaret, layout, place }}
        wrap={code.wrap}
        drive={drive}
        label={changesTo(path)}
      />
    );
  }
  if (drawn) return <Changes path={path} {...drawn} layout={layout} />;
  const rendered = (
    <div
      className="focus-visible:ring-ring/50 min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset"
      data-testid="file-markdown"
      {...{ [CODE_SCROLL]: "" }}
      role="group"
      aria-label={`Page of ${basename(path)}`}
      tabIndex={0}
      title={editable ? "Double-click to edit" : undefined}
      onDoubleClick={() => editable?.()}
    >
      <Markdown text={text} className={book ? "markdown-book px-8 py-10" : "max-w-3xl px-6 py-4"} />
    </div>
  );
  if (markdown === "preview") return rendered;
  const source = code ? (
    <CodeText text={text} path={path} {...lines} {...code} drive={drive} menu={menu} label={`${CODE_LABEL} of ${basename(path)}`} place={place} />
  ) : (
    <FileText text={text} path={path} {...lines} place={place} onDoubleClick={editable ?? undefined} />
  );
  if (markdown === "split")
    return (
      <div className="grid min-h-0 flex-1 grid-cols-2">
        <div className="flex min-h-0 min-w-0 flex-col border-r">{source}</div>
        {rendered}
      </div>
    );
  return source;
}
