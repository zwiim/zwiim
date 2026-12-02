import { useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, GitMerge, Loader2, Minus, X } from "lucide-react";
import { resolveRefusalText, type CheckState, type ConflictView, type PrCheckItem, type PrState, type ResolveStrategy } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { openLink } from "@/lib/bridge";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";

/** A card button: 28px, the card's own sizes. */
export const CARD_BUTTON = "h-7 rounded-control px-2.5 text-xs";

export function CheckIcon({ state, className }: { state: CheckState; className?: string }) {
  switch (state) {
    case "passed":
      return <Check className={cn("text-done size-3.5", className)} aria-label="passed" />;
    case "failed":
      return <X className={cn("text-destructive size-3.5", className)} aria-label="failed" />;
    case "pending":
      return <Loader2 className={cn("text-brand size-3.5 animate-spin", className)} aria-label="running" />;
    case "skipped":
      return <Minus className={cn("text-muted-foreground size-3.5", className)} aria-label="skipped" />;
  }
}

const SEGMENT: Record<CheckState, string> = {
  passed: "bg-done",
  pending: "bg-brand animate-breathe",
  failed: "bg-destructive",
  skipped: "bg-faint",
};

/** The checks at a glance: one segment per check, passed, running, failed or skipped. */
export function ChecksBar({ pr }: { pr: PrState }) {
  if (pr.checks.items.length === 0) return null;
  return (
    <span className="flex h-1 w-20 shrink-0 gap-0.5 overflow-hidden rounded-full" aria-hidden>
      {pr.checks.items.map((c, i) => (
        <i key={`${c.name}/${i}`} className={cn("block h-full flex-1 rounded-chip", SEGMENT[c.state])} />
      ))}
    </span>
  );
}

/** The list of checks under the card; each opens its run on GitHub. */
export function CheckList({ pr }: { pr: PrState }) {
  return (
    <ul className="mt-1 max-h-48 overflow-y-auto pl-4" aria-label="Checks">
      {pr.checks.items.map((c, i) => (
        <CheckRow key={`${c.workflow ?? ""}/${c.name}/${i}`} check={c} />
      ))}
    </ul>
  );
}

function CheckRow({ check }: { check: PrCheckItem }) {
  return (
    <li>
      <button
        type="button"
        className="hover:bg-muted text-ui flex h-7 w-full items-center gap-2 rounded-control px-1.5 text-left transition-colors disabled:cursor-default disabled:hover:bg-transparent"
        disabled={!check.link}
        title={check.link ? "Open the run on GitHub" : undefined}
        aria-label={check.workflow ? `${check.workflow} / ${check.name}` : check.name}
        onClick={() => check.link && void openLink(check.link).catch(() => {})}
      >
        <CheckIcon state={check.state} />
        <span className="min-w-0 truncate">{check.name}</span>
        {check.workflow && <span className="text-muted-foreground truncate text-xs">{check.workflow}</span>}
        {check.state === "pending" && <span className="text-muted-foreground ml-auto text-xs">running</span>}
      </button>
    </li>
  );
}

/** The conflict line; it opens the list of files git couldn't merge. */
export function ConflictLine({ view }: { view: ConflictView }) {
  const [open, setOpen] = useState(false);
  if (!view.line) return null;
  return (
    <>
      <button
        type="button"
        className="text-warn-text flex items-center gap-0.5 text-left text-xs font-medium transition-opacity hover:opacity-80"
        aria-expanded={open}
        disabled={view.files.length === 0}
        onClick={() => setOpen((o) => !o)}
      >
        {view.line}
        {view.files.length > 0 && <ChevronDown className={cn("size-3 transition-transform duration-200", open && "rotate-180")} />}
      </button>
      {open && (
        <ul className="text-muted-foreground mt-1 max-h-48 overflow-y-auto font-mono text-xs" aria-label="Conflicting files" data-testid="conflict-files">
          {view.files.map((f) => (
            <li key={f} className="flex h-6 items-center gap-1.5 truncate" title={f}>
              <span className="bg-warn size-1.5 shrink-0 rounded-full" aria-hidden />
              {f}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The blocked reason under a conflict that can't be resolved yet. */
export function BlockedReason({ view }: { view: ConflictView }) {
  if (view.resolve?.state !== "blocked") return null;
  return (
    <p className="text-muted-foreground mt-1 text-xs" data-testid="conflict-blocked">
      {view.resolve.reason}
    </p>
  );
}

/**
 * Resolve with agent: hands the conflicts to the chat's agent, merging the
 * base in; the menu beside it rebases instead. While that turn runs, Stop
 * ends it.
 */
export function ResolveControls({
  workspaceId,
  view,
  base,
  onError,
}: {
  workspaceId: string;
  view: ConflictView;
  base: string;
  onError(text: string | null): void;
}) {
  const controller = useController();
  const online = useOnline();
  const [sending, setSending] = useState(false);
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const action = view.resolve!;

  async function resolve(strategy?: ResolveStrategy) {
    if (action.state !== "ready") return;
    setMenu(false);
    setSending(true);
    onError(null);
    try {
      await controller.resolveConflicts(workspaceId, action.session_id, strategy);
    } catch (e) {
      onError(resolveRefusalText(e) ?? errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (action.state !== "resolving") return;
    try {
      await controller.client.request("session.cancel", { session_id: action.session_id });
    } catch (e) {
      onError(errorMessage(e));
    }
  }

  if (action.state === "resolving") {
    return (
      <Button className={CARD_BUTTON} size="xs" variant="ghost" disabled={!online} onClick={() => void stop()}>
        Stop
      </Button>
    );
  }
  const ready = action.state === "ready" && online && !sending;
  const why = !online ? "The Host is offline" : action.state === "blocked" ? action.reason : `Merges ${base} in and hands the conflicts to this chat's agent`;
  return (
    <div className="relative flex shrink-0">
      <Tooltip content={why}>
        <Button
          className={cn(CARD_BUTTON, "bg-warn/15 text-warn-text enabled:hover:bg-warn/25 rounded-r-none")}
          size="xs"
          disabled={!ready}
          onClick={() => void resolve()}
        >
          {sending ? <Loader2 className="animate-spin" /> : <GitMerge />}
          Resolve with agent
        </Button>
      </Tooltip>
      <Button
        ref={more}
        className={cn(CARD_BUTTON, "bg-warn/15 text-warn-text enabled:hover:bg-warn/25 ml-px rounded-l-none px-1.5")}
        size="xs"
        disabled={!ready}
        aria-label="More ways to resolve"
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => setMenu((m) => !m)}
      >
        <ChevronDown />
      </Button>
      <Menu open={menu} anchor={more} side="bottom" align="end" label="Ways to resolve" className="w-56" onClose={() => setMenu(false)}>
        <MenuItem className="h-auto flex-col items-start gap-0.5 py-1.5" onSelect={() => void resolve()}>
          <span>Merge {base} in</span>
          <span className="text-muted-foreground text-xs">Default. One merge commit.</span>
        </MenuItem>
        <MenuItem className="h-auto flex-col items-start gap-0.5 py-1.5" onSelect={() => void resolve("rebase")}>
          <span>Rebase instead</span>
          <span className="text-muted-foreground text-xs">Replays each commit on {base}.</span>
        </MenuItem>
      </Menu>
    </div>
  );
}

/** The line under the card's title: the status, then the checks bar and count. */
export function StatusLine({ first, second }: { first: ReactNode; second?: ReactNode }) {
  return (
    <div className="text-muted-foreground min-w-0 flex-1 text-xs">
      <div className="truncate" data-testid="pr-status">
        {first}
      </div>
      {second && <div className="text-muted-foreground mt-1 flex items-center gap-2 text-xs">{second}</div>}
    </div>
  );
}
