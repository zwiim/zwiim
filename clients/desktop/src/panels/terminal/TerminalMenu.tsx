import { useEffect, useRef, useState } from "react";
import { ExternalLink, MoreHorizontal, Settings } from "lucide-react";
import type { Preview } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { errorMessage, useController } from "@/lib/host-context";
import { cn } from "@/lib/utils";

/** What the ⋯ menu offers; an absent action is left out. */
export interface TerminalMenuActions {
  clear?(): void;
  copyAll?(): void;
  rename?(): void;
  runSetup?(): void;
  /** The worktree's servers, to open one; and Settings for its preview URLs. */
  previews?: { workspaceId: string; open(url: string): void; settings: (() => void) | null };
  /** Open as a center tab, or bring it back to the panel. */
  place?: { label: string; run(): void };
  stop?(): void;
}

const SEP = <div className="bg-border my-1 h-px" role="separator" />;

/** The dock's ⋯: the terminal's actions, then its place, then Stop. */
export function TerminalMenu({
  actions,
  side,
  disabled,
  onError,
}: {
  actions: TerminalMenuActions;
  /** Upward from a folded dock, which sits at the window's foot. */
  side: "top" | "bottom";
  disabled?: boolean;
  onError(msg: string): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [servers, setServers] = useState(false);
  const { clear, copyAll, rename, runSetup, previews, place, stop } = actions;
  return (
    <div className="relative flex shrink-0">
      <Tooltip content="More">
        <Button
          ref={trigger}
          size="icon-sm"
          variant="ghost"
          aria-label="Terminal actions"
          aria-haspopup="menu"
          aria-expanded={open || servers}
          disabled={disabled}
          onClick={() => {
            setServers(false);
            setOpen((o) => !o);
          }}
        >
          <MoreHorizontal />
        </Button>
      </Tooltip>
      <Menu
        open={open}
        anchor={trigger}
        side={side}
        align="end"
        label="Terminal actions"
        className="w-60"
        onClose={() => setOpen(false)}
      >
        {clear && (
          <MenuItem shortcut="Mod+K" onSelect={clear}>
            Clear
          </MenuItem>
        )}
        {copyAll && <MenuItem onSelect={copyAll}>Copy all output</MenuItem>}
        {rename && <MenuItem onSelect={rename}>Rename…</MenuItem>}
        {(runSetup || previews || place) && (clear || copyAll || rename) && SEP}
        {runSetup && <MenuItem onSelect={runSetup}>Run setup again</MenuItem>}
        {previews && (
          // The list opens where the menu was, once this one has closed.
          <MenuItem onSelect={() => setTimeout(() => setServers(true))}>Preview URLs…</MenuItem>
        )}
        {place && <MenuItem onSelect={place.run}>{place.label}</MenuItem>}
        {stop && (
          <>
            {SEP}
            <MenuItem className="text-destructive" onSelect={stop}>
              Stop this terminal
            </MenuItem>
          </>
        )}
      </Menu>
      {previews && (
        <PreviewsMenu
          open={servers}
          anchor={trigger}
          side={side}
          previews={previews}
          onClose={() => setServers(false)}
          onError={onError}
        />
      )}
    </div>
  );
}

/** The worktree's servers, asked for anew each time since they come and go; each opens in the browser. */
function PreviewsMenu({
  open,
  anchor,
  side,
  previews,
  onClose,
  onError,
}: {
  open: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  side: "top" | "bottom";
  previews: NonNullable<TerminalMenuActions["previews"]>;
  onClose(): void;
  onError(msg: string): void;
}) {
  const controller = useController();
  const [items, setItems] = useState<Preview[] | null>(null);
  const asked = useRef(0);
  const latest = useRef({ onClose, onError });
  latest.current = { onClose, onError };
  useEffect(() => {
    if (!open) return;
    const n = ++asked.current;
    setItems(null);
    controller.client.request("workspace.previews", { workspace_id: previews.workspaceId }).then(
      (r) => n === asked.current && setItems(r.previews),
      (e) => {
        if (n !== asked.current) return;
        latest.current.onClose();
        latest.current.onError(errorMessage(e));
      },
    );
  }, [open, controller, previews.workspaceId]);
  return (
    <Menu open={open} anchor={anchor} side={side} align="end" label="Previews" className="w-72" onClose={onClose}>
      {items === null ? (
        <p className="text-muted-foreground text-ui px-2 py-1.5">Looking for servers…</p>
      ) : items.length === 0 ? (
        <p className="text-muted-foreground text-ui px-2 py-1.5">No servers running in this worktree.</p>
      ) : (
        items.map((p) => (
          <MenuItem key={p.url} className="h-auto py-1.5" onSelect={() => previews.open(p.url)}>
            <ExternalLink className="text-muted-foreground size-4 shrink-0" />
            <span className="flex min-w-0 flex-col">
              {p.name && <span className="truncate">{p.name}</span>}
              <span className={cn("truncate font-mono text-xs", p.name && "text-muted-foreground")}>{p.url}</span>
            </span>
          </MenuItem>
        ))
      )}
      {previews.settings && (
        <>
          {SEP}
          <MenuItem onSelect={previews.settings}>
            <Settings className="text-muted-foreground size-4" />
            Edit preview URLs…
          </MenuItem>
        </>
      )}
    </Menu>
  );
}
