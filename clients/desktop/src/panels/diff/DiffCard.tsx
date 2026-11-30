// One file of the review: a header that stays in view while its lines
// scroll past, and its changes, loaded once the card is open and nears the
// view. Folded, it is only its header.

import { useMemo, useRef, useState, type RefObject } from "react";
import { Check, ChevronDown, FileText } from "lucide-react";
import { fullFile, type DiffFile, type DiffRequest, type FileLine } from "@zwiim/sdk";
import { previewKind } from "@zwiim/preview";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { FileLineRef } from "@/lib/page-handoff";
import type { DiffLayout } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { FileChanges } from "../FileChanges";
import { AskedNote, AskLine } from "./AskLine";
import { Counts } from "./DiffList";
import { ImageDiff } from "./ImageDiff";
import { useFilePatch, useNearView, type PatchState } from "./patch";
import { LETTER, splitPath } from "./scope";

/** A card draws at most this many lines until asked for the rest, so a big review stays quick. */
export const CARD_LINES = 1000;

/** Five squares, shaded by the share of added and removed lines. */
function Blocks({ file }: { file: DiffFile }) {
  const a = file.additions ?? 0;
  const d = file.deletions ?? 0;
  const total = a + d || 1;
  const na = Math.round((5 * a) / total);
  const nd = Math.min(5 - na, Math.round((5 * d) / total));
  return (
    <span className="flex shrink-0 gap-px" aria-hidden>
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} className={cn("size-1.5 rounded-xs", i < na ? "bg-done" : i < na + nd ? "bg-destructive" : "bg-muted")} />
      ))}
    </span>
  );
}

/** The path, or for a rename the old name → the new path. */
function CardPath({ file }: { file: DiffFile }) {
  const [dir, name] = splitPath(file.path);
  if (file.old_path) {
    const [oldDir, oldName] = splitPath(file.old_path);
    return (
      <span className="min-w-0 truncate font-mono text-xs" title={`${file.old_path} → ${file.path}`}>
        <span className="text-faint">{oldDir === dir ? oldName : file.old_path} → </span>
        {oldDir === dir ? name : file.path}
      </span>
    );
  }
  return (
    <span className="min-w-0 truncate font-mono text-xs" title={file.path}>
      <span className="text-faint">{dir}</span>
      {name}
    </span>
  );
}

export function DiffCard({
  workspaceId,
  file,
  request,
  revision,
  active,
  current,
  folded,
  viewed,
  layout,
  wrap,
  whole,
  scroller,
  onFold,
  onViewed,
  onOpenFile,
  onAsk,
}: {
  workspaceId: string;
  file: DiffFile;
  /** How the review asks for patches: its scope and options. */
  request: DiffRequest;
  revision: number;
  /** The review is on screen: a hidden one asks the Host nothing. */
  active: boolean;
  /** The card the review is at. */
  current: boolean;
  folded: boolean;
  viewed: boolean;
  layout: DiffLayout;
  wrap: boolean;
  /** Every line, nothing folded. */
  whole: boolean;
  scroller: RefObject<HTMLElement | null>;
  onFold(folded: boolean): void;
  onViewed(): void;
  onOpenFile(path: string): void;
  /** Ask the chat about one line; absent while the worktree has no chat. */
  onAsk?(path: string, at: FileLineRef): void;
}) {
  const box = useRef<HTMLElement>(null);
  const near = useNearView(box, scroller);
  const image = file.binary && previewKind(file.path) === "image";
  const { state, retry } = useFilePatch(
    workspaceId,
    file,
    image ? { ...request, images: true } : { ...request, whole_file: true },
    revision,
    active && near && !folded && (image || (!file.binary && !file.too_large)),
  );
  const [dir, name] = splitPath(file.path);
  const { letter, label, className } = LETTER[file.change];
  const open = !folded;

  return (
    <section
      ref={box}
      className={cn("border-border bg-card mb-3 rounded-card border transition-colors", current && "border-brand/45")}
      aria-label={file.path}
      aria-current={current || undefined}
      data-path={file.path}
      data-testid="diff-card"
    >
      <header
        className={cn(
          "bg-card sticky top-0 z-10 flex h-9 items-center gap-2 rounded-t-card px-2 text-ui",
          open ? "border-border border-b" : "rounded-b-card",
        )}
      >
        <button
          type="button"
          className="text-faint hover:bg-muted hover:text-foreground grid size-6 shrink-0 place-items-center rounded-control transition-colors"
          aria-expanded={open}
          aria-label={open ? `Fold ${file.path}` : `Unfold ${file.path}`}
          onClick={() => onFold(open)}
        >
          <ChevronDown className={cn("size-3.5 transition-transform duration-150", folded && "-rotate-90")} />
        </button>
        <span className={cn("w-3 shrink-0 text-center font-mono text-2xs font-semibold", className)} title={label}>
          {letter}
        </span>
        <CardPath file={file} />
        <Counts file={file} />
        {!file.binary && !file.too_large && <Blocks file={file} />}
        <span className="flex-1" />
        <Tooltip content="Mark as viewed (V)">
          <button
            type="button"
            className={cn(
              "flex h-6 shrink-0 items-center gap-1.5 rounded-control border px-2 text-xs transition-colors",
              viewed ? "border-done/35 bg-done/10 text-done" : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
            aria-pressed={viewed}
            aria-label={`Viewed ${file.path}`}
            onClick={onViewed}
          >
            <span
              className={cn(
                "grid size-3 place-items-center rounded-xs border",
                viewed ? "bg-done border-done text-done-foreground" : "border-faint text-transparent",
              )}
            >
              <Check className="size-2.5" strokeWidth={3} />
            </span>
            Viewed
          </button>
        </Tooltip>
        {file.change !== "deleted" && (
          <Tooltip content="Open file">
            <Button size="icon-sm" variant="ghost" className="size-6" aria-label={`Open ${file.path}`} onClick={() => onOpenFile(file.path)}>
              <FileText className="size-3.5" />
            </Button>
          </Tooltip>
        )}
      </header>
      {open && (
        <div className={cn("[content-visibility:auto]", !wrap && "overflow-x-auto")}>
          <Body
            file={file}
            name={name}
            dir={dir}
            image={image}
            state={state}
            layout={layout}
            wrap={wrap}
            whole={whole}
            ignoringWhitespace={!!request.ignore_whitespace}
            onRetry={retry}
            onOpenFile={onOpenFile}
            onAsk={onAsk && ((at) => onAsk(file.path, at))}
          />
        </div>
      )}
    </section>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <div className="text-muted-foreground flex items-center gap-3 px-4 py-4 text-ui">{children}</div>;
}

function Body({
  file,
  name,
  image,
  state,
  layout,
  wrap,
  whole,
  ignoringWhitespace,
  onRetry,
  onOpenFile,
  onAsk,
}: {
  file: DiffFile;
  name: string;
  dir: string;
  image: boolean;
  state: PatchState;
  layout: DiffLayout;
  wrap: boolean;
  whole: boolean;
  ignoringWhitespace: boolean;
  onRetry(): void;
  onOpenFile(path: string): void;
  onAsk?(at: FileLineRef): void;
}) {
  const patch = state.status === "ready" ? state.diff.patch : undefined;
  const lines = useMemo(() => (typeof patch === "string" ? fullFile(patch, null) : null), [patch]);
  const [opened, setOpened] = useState<Record<number, number>>({});
  const [limit, setLimit] = useState(CARD_LINES);
  const [asking, setAsking] = useState<FileLine | null>(null);
  const [asked, setAsked] = useState<FileLine | null>(null);

  if (state.status === "error")
    return (
      <Note>
        <span className="text-destructive flex-1" role="alert">
          {state.error}
        </span>
        <Button size="xs" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </Note>
    );
  if (image && state.status === "ready" && state.diff.images)
    return <ImageDiff path={file.path} change={file.change} images={state.diff.images} />;
  if (file.binary) return image && state.status === "loading" ? <Loading /> : <Note>Binary file, not shown.</Note>;
  if (file.too_large || (state.status === "ready" && patch === null))
    return (
      <Note>
        <span className="flex-1">
          Too large to show here
          {file.additions !== null ? `: ${(file.additions + (file.deletions ?? 0)).toLocaleString()} changed lines` : ""}.
        </span>
        {file.change !== "deleted" && (
          <Button size="xs" variant="ghost" onClick={() => onOpenFile(file.path)}>
            Open file
          </Button>
        )}
      </Note>
    );
  if (!lines) return <Loading />;
  if (!lines.some((l) => l.kind !== "ctx"))
    return (
      <Note>
        {file.old_path
          ? "Moved, with no changes inside."
          : ignoringWhitespace
            ? "Only whitespace changed, and whitespace changes are hidden."
            : "No changes to show."}
      </Note>
    );
  const at = (l: FileLine): FileLineRef => ({
    line: (l.kind === "del" ? l.old : l.new) ?? 0,
    snippet: l.text,
    removed: l.kind === "del",
  });
  const where = (l: FileLine) => `${name}:${at(l).line}`;
  return (
    <div className="py-1">
      <FileChanges
        path={file.path}
        lines={lines}
        layout={layout}
        opened={opened}
        onReveal={(from, more) => setOpened((o) => ({ ...o, [from]: (o[from] ?? 0) + more }))}
        wrap={wrap}
        whole={whole}
        words
        limit={limit}
        moreStep={CARD_LINES}
        onMore={() => setLimit((n) => n + CARD_LINES)}
        onAsk={
          onAsk &&
          ((l) => {
            setAsked(null);
            setAsking(l);
          })
        }
        below={(l) =>
          l === asking ? (
            <AskLine
              where={where(l)}
              onCancel={() => setAsking(null)}
              onSend={(question) => {
                onAsk?.({ ...at(l), question });
                setAsking(null);
                setAsked(l);
              }}
            />
          ) : l === asked ? (
            <AskedNote where={where(l)} />
          ) : null
        }
      />
    </div>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-2 px-4 py-3" role="status" aria-label="Loading">
      {["w-3/4", "w-1/2", "w-2/3"].map((w) => (
        <span key={w} className={cn("animate-shimmer bg-muted h-3 rounded-sm", w)} />
      ))}
    </div>
  );
}
