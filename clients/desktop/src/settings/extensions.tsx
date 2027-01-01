// The Extensions page: what a person adds for the code they type in the Editor, from the Host's list of those Zwiim was
// tried with. The Host keeps them, for every device.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, MoreHorizontal } from "lucide-react";
import type { EditorExtension } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import { openLink } from "@/lib/bridge";
import { useExtensions, type ExtensionChange } from "@/lib/extensions";
import { useOnline } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { RuntimeAction, runtimeWaits, useRuntimes } from "@/panels/connectors/RuntimeCard";
import { LoadError } from "@/settings/host-settings";
import { SettingGroup, SettingRow, useChange } from "@/settings/rows";

/** What this app can use of an extension; one of another kind is a newer Host's. */
const KNOWN: ReadonlySet<string> = new Set<EditorExtension["kind"]>(["snippets", "formatter"]);
/** It is a program, run on the Host's computer. */
const runs = (e: EditorExtension) => e.kind === "formatter";
const rowId = (e: EditorExtension) => `extension-${e.extension_id}`;

export function ExtensionsSettings() {
  const { list, error, change, turn } = useExtensions();
  const online = useOnline();
  const node = useRuntimes(undefined, !!list?.some((e) => runs(e) && !e.unsupported));
  /** The one whose adding is being asked about. */
  const [asking, setAsking] = useState<string | null>(null);
  /** The one just added or removed. Its row moved to the other group, which took the keyboard off it. */
  const [moved, setMoved] = useState<string | null>(null);
  useEffect(() => {
    if (!moved) return;
    setMoved(null);
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>(`[data-setting-id="${moved}"] button:not(:disabled)`)?.focus();
  }, [moved]);

  if (!list) return <LoadError error={error} />;
  const known = list.filter((e) => KNOWN.has(e.kind));
  const here = known.filter((e) => e.state !== "available");
  const toAdd = known.filter((e) => e.state === "available");
  const row = (e: EditorExtension) => {
    const move = async (op: ExtensionChange) => {
      await change(op, e.extension_id);
      setMoved(rowId(e));
    };
    return (
      <ExtensionRow
        key={e.extension_id}
        extension={e}
        disabled={!online}
        asking={asking === e.extension_id}
        setAsking={(on) => setAsking(on ? e.extension_id : null)}
        below={
          runs(e) && e.state !== "available" && node.status && runtimeWaits(node.status, "node", null) ? (
            <RuntimeAction runtime="node" status={node.status} set={node.set} primary={false} />
          ) : null
        }
        onAdd={() => move("extensions.add")}
        onRemove={() => move("extensions.remove")}
        onTurn={(on) => turn(e.extension_id, on)}
      />
    );
  };
  return (
    <>
      <p className="text-muted-foreground text-xs">
        Small helpers for the code you type in the Editor, made for VS Code. Each was tried with this version of Zwiim. Agents don’t use them.
      </p>
      {here.length > 0 && <SettingGroup title="Added" />}
      {here.map(row)}
      {toAdd.length > 0 && <SettingGroup title="To add" />}
      {toAdd.map(row)}
      <LoadError error={error} />
    </>
  );
}

function ExtensionRow({
  extension: e,
  disabled,
  asking,
  setAsking,
  below,
  onAdd,
  onRemove,
  onTurn,
}: {
  extension: EditorExtension;
  disabled: boolean;
  asking: boolean;
  setAsking(on: boolean): void;
  /** What it still needs. */
  below: ReactNode;
  onAdd(): Promise<unknown>;
  onRemove(): Promise<unknown>;
  onTurn(on: boolean): Promise<unknown>;
}) {
  const [failed, run] = useChange();
  const added = e.state !== "available";
  /** Adds it, or updates it. While that goes on it is the same button, so the keyboard stays on it. */
  const download = (does: string, doing: string, to = "", ask = false) => (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled || !!e.unsupported}
      aria-disabled={e.busy || undefined}
      className={cn(e.busy && "opacity-60")}
      aria-label={e.busy ? `${doing} ${e.name}` : `${does} ${e.name}${to}`}
      onClick={() => !e.busy && (ask ? setAsking(true) : run(onAdd))}
    >
      {e.busy && <Loader2 className="animate-spin" aria-hidden />}
      {e.busy ? doing : does}
    </Button>
  );
  return (
    <SettingRow setting={{ id: rowId(e), title: e.name, description: `${e.description} Version ${e.version}, ${e.license} license.${e.unsupported ? ` ${e.unsupported}.` : ""}` }} error={failed} below={below}>
      <div className="flex items-center gap-1.5">
        {!added && download("Add", "Adding", "", runs(e))}
        {added && e.update && download("Update", "Updating", ` to ${e.update}`)}
        {added && <Switch label={e.name} checked={e.state === "on"} disabled={disabled} onChange={(on) => run(() => onTurn(on))} />}
        <More name={e.name}>
          <MenuItem onSelect={() => void openLink(e.page)}>Open its page</MenuItem>
          {added && (
            <MenuItem className="text-destructive" disabled={disabled || e.busy} onSelect={() => run(onRemove)}>
              Remove
            </MenuItem>
          )}
        </More>
      </div>
      {asking && (
        <AskToAdd
          name={e.name}
          onClose={() => setAsking(false)}
          onAdd={() => {
            setAsking(false);
            void run(onAdd);
          }}
        />
      )}
    </SettingRow>
  );
}

/** What a program may do here, before it is added. */
function AskToAdd({ name, onAdd, onClose }: { name: string; onAdd(): void; onClose(): void }) {
  const title = `Add ${name}?`;
  return (
    <Dialog className="max-w-md" aria-label={title} onClose={onClose}>
      <div className="flex flex-col gap-3 px-5 pt-5">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        <p className="text-muted-foreground text-sm leading-relaxed">
          It’s a program. It runs only while you format, and is stopped five minutes after.
        </p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm leading-relaxed">
          <dt className="font-medium">Can</dt>
          <dd className="text-muted-foreground">read the worktree you format in</dd>
          <dt className="font-medium">Can’t</dt>
          <dd className="text-muted-foreground">change your files, use the network, start programs, or read anything else of yours</dd>
        </dl>
        <p className="text-muted-foreground text-sm leading-relaxed">If the worktree has its own {name} installed, that one is used, with its settings and plugins.</p>
      </div>
      <div className="flex justify-end gap-2 p-5">
        <Button variant="secondary" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" onClick={onAdd} autoFocus>
          Add
        </Button>
      </div>
    </Dialog>
  );
}

function More({ name, children }: { name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const label = `More for ${name}`;
  return (
    <>
      <Tooltip content="More">
        <Button ref={button} size="icon-sm" variant="ghost" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <MoreHorizontal />
        </Button>
      </Tooltip>
      <Menu open={open} anchor={button} side="bottom" align="end" label={label} onClose={() => setOpen(false)}>
        {children}
      </Menu>
    </>
  );
}
