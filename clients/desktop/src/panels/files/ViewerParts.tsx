import { useRef, useState } from "react";
import { AlertTriangle, Info, Lock, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** The file's path as steps; each folder shows itself in Files. */
export function Breadcrumbs({ path, onReveal }: { path: string; onReveal?(path: string): void }) {
  const parts = path.split("/");
  return (
    <nav className="flex min-w-0 shrink items-center overflow-hidden text-xs whitespace-nowrap" aria-label="Path">
      {parts.map((part, i) => {
        const last = i === parts.length - 1;
        const at = parts.slice(0, i + 1).join("/");
        return (
          <span key={at} className={cn("flex items-center", !last && (part.length > 4 ? "min-w-0 shrink" : "shrink-0"))}>
            {i > 0 && (
              <span className="text-faint px-0.5" aria-hidden>
                /
              </span>
            )}
            {onReveal ? (
              <button
                type="button"
                className={cn(
                  "hover:bg-muted hover:text-foreground h-6 min-w-0 truncate rounded-chip px-1 transition-colors",
                  last ? "text-foreground font-medium" : "text-muted-foreground",
                )}
                title="Show in Files"
                aria-current={last ? "page" : undefined}
                onClick={() => onReveal(at)}
              >
                {part}
              </button>
            ) : (
              <span className={cn("truncate px-1", last ? "text-foreground font-medium" : "text-muted-foreground")}>{part}</span>
            )}
          </span>
        );
      })}
    </nav>
  );
}

/** Says the file is being edited, beside its path. */
export function EditingPill() {
  return (
    <span
      className="bg-brand-soft text-brand animate-fade-in flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium"
      data-testid="editing-pill"
    >
      <span className="bg-brand size-1.5 rounded-full" aria-hidden />
      Editing
    </span>
  );
}

/** How the file on screen differs from its base: its letter and line counts. */
export function ChangeChip({ letter, additions, deletions }: { letter: string; additions: number | null; deletions: number | null }) {
  return (
    <Tooltip content="Changed on this branch">
      <span className="bg-muted flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 font-mono text-xs @max-[560px]/file:hidden" data-testid="change-chip">
        <span className="font-semibold">{letter}</span>
        {additions !== null && <span className="text-done">+{additions}</span>}
        {deletions !== null && <span className="text-destructive">−{deletions}</span>}
      </span>
    </Tooltip>
  );
}

/** A strip under the header that asks something about the file, or says what it is. */
export function Banner({
  tone,
  children,
  actions,
}: {
  tone: "warn" | "info";
  children: React.ReactNode;
  actions: React.ReactNode;
}) {
  const Icon = tone === "warn" ? AlertTriangle : Info;
  return (
    <div
      className={cn(
        "animate-fade-in flex shrink-0 items-center gap-3 border-b px-4 py-2 text-xs",
        tone === "warn" ? "bg-warn/10 border-warn/30" : "bg-muted",
      )}
      role={tone === "warn" ? "alert" : "status"}
      data-testid={tone === "warn" ? "agent-edit-banner" : "file-banner"}
    >
      <Icon className={cn("size-4 shrink-0", tone === "warn" ? "text-warn" : "text-muted-foreground")} aria-hidden />
      <p className="min-w-0 flex-1">{children}</p>
      <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
    </div>
  );
}

/** Says that only the start of a large file shows, and offers the rest of it. */
export function LargeFileBanner({
  size,
  lines,
  shown,
  tooLong,
  onLoadAll,
  opening,
  onOpenElsewhere,
}: {
  size: number;
  /** How many lines it has; null when it was not read whole. */
  lines: number | null;
  /** How many of them show. */
  shown: number;
  /** Too long to be drawn whole here at all. */
  tooLong: boolean;
  onLoadAll: (() => void) | null;
  opening: boolean;
  onOpenElsewhere(): void;
}) {
  return (
    <Banner
      tone="info"
      actions={
        <>
          {onLoadAll && (
            <Button size="xs" variant="outline" onClick={onLoadAll}>
              Load all
            </Button>
          )}
          <Button size="xs" variant="ghost" disabled={opening} onClick={onOpenElsewhere}>
            Open in default app
          </Button>
        </>
      }
    >
      <span className="font-medium">
        Large file, {sizeLabel(size)}
        {lines !== null && `, ${lines.toLocaleString("en-US")} lines`}.
      </span>{" "}
      Showing the first {shown.toLocaleString("en-US")} lines, read only.
      {tooLong && " Too long to show whole here: open it in its own app."}
    </Banner>
  );
}

/** What the viewer's ⋯ holds; an action left out is not offered. */
export interface ViewerActions {
  onOpenElsewhere(): void;
  onReload(): void;
  onCopyPath(): void;
  onAddToChat?(): void;
}

export function ViewerMenu({ actions, opening }: { actions: ViewerActions; opening: boolean }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <div className="relative">
      <Tooltip content="More">
        <Button
          ref={anchor}
          size="icon-sm"
          variant="ghost"
          aria-label="More"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <MoreHorizontal />
        </Button>
      </Tooltip>
      <Menu open={open} anchor={anchor} side="bottom" align="end" label="File" onClose={() => setOpen(false)}>
        {actions.onAddToChat && <MenuItem onSelect={actions.onAddToChat}>Add to chat</MenuItem>}
        <MenuItem onSelect={actions.onCopyPath}>Copy path</MenuItem>
        <MenuItem disabled={opening} onSelect={actions.onOpenElsewhere}>
          Open in default app
        </MenuItem>
        <MenuItem onSelect={actions.onReload}>Reload</MenuItem>
      </Menu>
    </div>
  );
}

/** The strip under the file: where the caret is and what the file is on the left, whether it is saved on the right. */
export function StatusBar(status: FileStatus) {
  return (
    <div className="flex h-6 shrink-0 border-t px-4">
      <StatusFacts {...status} className="flex-1" />
    </div>
  );
}

/** What the line under a file says: where the caret is, what the file is, whether it is saved. */
export interface FileStatus {
  facts: string[];
  state: string | null;
  readOnly: boolean;
}

/** The status line's words, on a bar of their own or in the Editor's last row. */
export function StatusFacts({ facts, state, said, readOnly, className }: FileStatus & { /** What was just done with the file, or why not. */ said?: string | null; className?: string }) {
  return (
    <div className={cn("text-muted-foreground flex items-center gap-3 text-xs whitespace-nowrap tabular-nums", className)} data-testid="file-status">
      {said !== undefined && (
        <span className="text-foreground" role="status" data-testid="file-said">
          {said}
        </span>
      )}
      {readOnly && (
        <span className="flex items-center gap-1">
          <Lock className="size-3" aria-hidden />
          Read only
        </span>
      )}
      {facts.map((f) => (
        <span key={f}>{f}</span>
      ))}
      {state && (
        <span className="ml-auto" role="status" data-testid="file-saved">
          {state}
        </span>
      )}
    </div>
  );
}

/** About how big `bytes` is, for a person: `14.2 MB`, `84 KB`. */
export function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}
