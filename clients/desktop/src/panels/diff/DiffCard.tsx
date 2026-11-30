// One file of the review: a header that stays in view while its lines
// scroll past, and its changes, loaded once the card nears the view.

import { useMemo, useRef, useState, type RefObject } from "react";
import { fullFile, type DiffFile, type DiffRequest } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import type { DiffLayout } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { FileChanges } from "../FileChanges";
import { Counts } from "./DiffList";
import { useFilePatch, useNearView } from "./patch";
import { LETTER, splitPath } from "./scope";

export function DiffCard({
  workspaceId,
  file,
  request,
  revision,
  active,
  current,
  layout,
  scroller,
  onOpenFile,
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
  layout: DiffLayout;
  scroller: RefObject<HTMLElement | null>;
  onOpenFile(path: string): void;
}) {
  const box = useRef<HTMLElement>(null);
  const near = useNearView(box, scroller);
  const { state, retry } = useFilePatch(
    workspaceId,
    file,
    { ...request, whole_file: true },
    revision,
    active && near && !file.binary && !file.too_large,
  );
  const [opened, setOpened] = useState<Record<number, number>>({});
  const patch = state.status === "ready" ? state.diff.patch : undefined;
  const lines = useMemo(() => (patch ? fullFile(patch, null) : null), [patch]);
  const [dir, name] = splitPath(file.path);
  const { letter, label, className } = LETTER[file.change];

  return (
    <section
      ref={box}
      className={cn("border-border bg-card mb-3 rounded-card border", current && "border-brand/45")}
      aria-label={file.path}
      aria-current={current || undefined}
      data-path={file.path}
      data-testid="diff-card"
    >
      <header className="bg-card border-border sticky top-0 z-10 flex h-9 items-center gap-2 rounded-t-card border-b px-3 text-ui">
        <span className={cn("w-3 shrink-0 text-center font-mono text-2xs font-semibold", className)} title={label}>
          {letter}
        </span>
        <span className="min-w-0 truncate font-mono text-xs" title={file.path}>
          <span className="text-faint">{dir}</span>
          {name}
        </span>
        <Counts file={file} />
      </header>
      <div className="[content-visibility:auto]">
        <Body
          file={file}
          state={state}
          lines={lines}
          layout={layout}
          opened={opened}
          onReveal={(at, more) => setOpened((o) => ({ ...o, [at]: (o[at] ?? 0) + more }))}
          onRetry={retry}
          onOpenFile={onOpenFile}
        />
      </div>
    </section>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <div className="text-muted-foreground flex items-center gap-3 px-4 py-4 text-ui">{children}</div>;
}

function Body({
  file,
  state,
  lines,
  layout,
  opened,
  onReveal,
  onRetry,
  onOpenFile,
}: {
  file: DiffFile;
  state: ReturnType<typeof useFilePatch>["state"];
  lines: ReturnType<typeof fullFile> | null;
  layout: DiffLayout;
  opened: Record<number, number>;
  onReveal(at: number, more: number): void;
  onRetry(): void;
  onOpenFile(path: string): void;
}) {
  const tooLarge = file.too_large || (state.status === "ready" && state.diff.patch === null);
  if (file.binary) return <Note>Binary file, not shown.</Note>;
  if (tooLarge)
    return (
      <Note>
        <span className="flex-1">Too large to show here.</span>
        {file.change !== "deleted" && (
          <Button size="xs" variant="ghost" onClick={() => onOpenFile(file.path)}>
            Open file
          </Button>
        )}
      </Note>
    );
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
  if (!lines)
    return (
      <div className="flex flex-col gap-2 px-4 py-3" role="status" aria-label="Loading">
        {["w-3/4", "w-1/2", "w-2/3"].map((w) => (
          <span key={w} className={cn("animate-shimmer bg-muted h-3 rounded-sm", w)} />
        ))}
      </div>
    );
  return (
    <div className="py-1">
      <FileChanges path={file.path} lines={lines} layout={layout} opened={opened} onReveal={onReveal} />
    </div>
  );
}
