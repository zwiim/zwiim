import { useId } from "react";
import {
  ArrowRightLeft,
  Bot,
  Brain,
  FileCode2,
  FilePen,
  FilePlus2,
  FileText,
  FolderOpen,
  Globe,
  Image,
  Keyboard,
  ListCollapse,
  ListTodo,
  MessageCircleQuestion,
  Minus,
  Plug,
  Plus,
  Search,
  Terminal,
  Trash2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import type { ActivityKind } from "@/lib/tools";
import { cn } from "@/lib/utils";
import { Collapse } from "./Collapse";

/** Each kind of work's icon, on its rows and in a folded turn's counts. */
export const KIND_ICONS: Record<ActivityKind | "think", LucideIcon> = {
  read: FileText,
  edit: FilePen,
  run: Terminal,
  search: Search,
  web: Globe,
  image: Image,
  connector: Plug,
  agent: Bot,
  think: Brain,
  other: Wrench,
};

/** Verbs with an icon of their own, over their kind's. */
const VERB_ICONS: Record<string, LucideIcon> = {
  Write: FilePlus2,
  Delete: Trash2,
  Move: ArrowRightLeft,
  "List files": FolderOpen,
  Todos: ListTodo,
  "Updated tasks": ListTodo,
  "Chat compacted": ListCollapse,
  Input: Keyboard,
  Script: FileCode2,
  Ask: MessageCircleQuestion,
};

/** The icon a call's row shows: its verb's, else its kind's. */
export function rowIcon(verb: string, kind: ActivityKind): LucideIcon {
  return (kind !== "connector" && VERB_ICONS[verb]) || KIND_ICONS[kind];
}

/**
 * The raw command, path or text a row works on: grey, mono, cut to fit, the
 * whole of it in a tooltip. `soft` is a preview in the row's own voice.
 */
export function RowChip({ text, soft, testId }: { text: string; soft?: boolean; testId?: string }) {
  const chip = (
    <code
      className={cn(
        "bg-muted text-muted-foreground rounded-chip block h-6 min-w-0 truncate px-2 text-xs leading-6",
        soft ? "text-faint font-sans" : "font-mono",
      )}
      data-testid={testId}
    >
      {text}
    </code>
  );
  return (
    // The chip gives way first: it shrinks to nothing before the row's words do, so a long preview never
    // draws over "Thinking" or a verb.
    <Tooltip content={<span className="block max-w-120 break-all whitespace-pre-wrap">{text}</span>} className="min-w-0 shrink-[999]">
      {chip}
    </Tooltip>
  );
}

/** An edit's lines added and removed. */
export function Counts({
  diffs,
  testId = "diff-counts",
}: {
  diffs: readonly { added: number; removed: number }[];
  testId?: string;
}) {
  const added = diffs.reduce((n, d) => n + d.added, 0);
  const removed = diffs.reduce((n, d) => n + d.removed, 0);
  return (
    <span className="flex shrink-0 gap-1 font-mono text-xs" data-testid={testId}>
      <span className="text-done">+{added}</span>
      <span className="text-destructive">−{removed}</span>
    </span>
  );
}

/**
 * One row of a turn's work: its kind's icon (a + on hover, a − while open),
 * what it did in plain words, then whatever the row adds (the chip, counts, a
 * thumbnail, its state). A row with details is a button that opens them in
 * place; one without is plain, so what is inside it can be a control.
 */
export function ActivityRow({
  icon,
  words,
  running,
  open,
  onToggle,
  label,
  children,
  details,
  after,
  detailsClassName,
  className,
}: {
  /** Its kind's icon, or the agent's logo. */
  icon: React.ReactNode;
  words: React.ReactNode;
  running?: boolean;
  open: boolean;
  onToggle(): void;
  /** The button's name, where its words alone do not say enough. */
  label?: string;
  /** After the words: chip, counts, thumbnail, state. */
  children?: React.ReactNode;
  /** What it opens to; none, and the row does not open. */
  details?: React.ReactNode;
  /** Under the row, open or not: a running sub-agent's "Now:" line. */
  after?: React.ReactNode;
  /** In place of the details' own indent and type. */
  detailsClassName?: string;
  className?: string;
}) {
  const id = useId();
  const content = (
    <>
      {/* The swap is instant: a hover reveal in a list does not fade, or the two glyphs show doubled mid-fade. */}
      <span className="text-muted-foreground grid size-4 shrink-0 place-items-center *:col-start-1 *:row-start-1">
        <span
          className={cn(
            "grid place-items-center",
            details && (open ? "opacity-0" : "group-hover/row:opacity-0 group-focus-visible/row:opacity-0"),
          )}
        >
          {icon}
        </span>
        {details && (
          <>
            <Plus
              className={cn(
                "size-3.5 opacity-0",
                !open && "group-hover/row:opacity-100 group-focus-visible/row:opacity-100",
              )}
              aria-hidden
            />
            <Minus className={cn("size-3.5", open ? "opacity-100" : "opacity-0")} aria-hidden />
          </>
        )}
      </span>
      {/* Running: the words shimmer, only where motion is allowed. */}
      <span
        className={cn("text-foreground/90 flex min-w-0 overflow-hidden whitespace-nowrap", running && "motion-safe:animate-shimmer")}
        data-testid="row-words"
      >
        {words}
      </span>
      {children}
    </>
  );
  const row = "-mx-2 flex min-h-8 w-[calc(100%+1rem)] min-w-0 items-center gap-2.5 rounded-control px-2 py-0.5 text-left";
  if (!details)
    return (
      <>
        <div className={cn(row, className)}>{content}</div>
        {after}
      </>
    );
  return (
    <>
      <button
        type="button"
        className={cn("group/row hover:bg-muted cursor-pointer transition-colors duration-120", row, className)}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        onClick={onToggle}
      >
        {content}
      </button>
      {after}
      <Collapse open={open} id={id}>
        <div className={detailsClassName ?? "mt-1 mb-2 ml-6 flex min-w-0 flex-col gap-2 text-xs"}>{details}</div>
      </Collapse>
    </>
  );
}
