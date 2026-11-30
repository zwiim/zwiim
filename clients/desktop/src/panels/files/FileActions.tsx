import { useRef, useState } from "react";
import { Loader2, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { errorMessage } from "@/lib/host-context";
import { cn } from "@/lib/utils";

/** A switch drawn inside a menu item, which is the control: the item toggles it. */
function SwitchMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "ml-auto inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors duration-120",
        on ? "bg-brand" : "bg-control-off",
      )}
    >
      <span
        className={cn(
          "size-3 rounded-full bg-white shadow-sm transition-[translate] duration-150",
          on ? "translate-x-3" : "translate-x-0",
        )}
      />
    </span>
  );
}

/** The list's ⋯: which files show, fold everything, list again. */
export function ListOptions({
  ignored,
  hidden,
  canFilter,
  onIgnored,
  onHidden,
  onCollapse,
  onRefresh,
}: {
  ignored: boolean;
  hidden: boolean;
  /** The Host can leave ignored and hidden files out; an older one lists them all. */
  canFilter: boolean;
  onIgnored(on: boolean): void;
  onHidden(on: boolean): void;
  onCollapse(): void;
  onRefresh(): void;
}) {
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
      <Menu open={open} anchor={anchor} side="bottom" align="end" label="Files options" onClose={() => setOpen(false)}>
        {canFilter && (
          <>
            <MenuItem aria-label={`Show ignored files: ${ignored ? "on" : "off"}`} onSelect={() => onIgnored(!ignored)}>
              Show ignored files
              <SwitchMark on={ignored} />
            </MenuItem>
            <MenuItem aria-label={`Show hidden files: ${hidden ? "on" : "off"}`} onSelect={() => onHidden(!hidden)}>
              Show hidden files
              <SwitchMark on={hidden} />
            </MenuItem>
            <div className="bg-border my-1 h-px" role="separator" />
          </>
        )}
        <MenuItem onSelect={onCollapse}>Collapse all</MenuItem>
        <MenuItem onSelect={onRefresh}>Refresh</MenuItem>
      </Menu>
    </div>
  );
}

/** What a row's menu can do; an action left out is not offered. */
export interface RowActions {
  onOpen?(): void;
  onAddToChat?(): void;
  onCopyPath(): void;
  onRename?(): void;
  onDelete?(): void;
}

/** A file or folder's menu, from right-click, its ⋯, or Shift+F10 and the context-menu key. */
export function RowMenu({
  open,
  anchor,
  side,
  name,
  actions,
  onClose,
}: {
  open: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  side: "top" | "bottom";
  name: string;
  actions: RowActions;
  onClose(): void;
}) {
  const { onOpen, onAddToChat, onCopyPath, onRename, onDelete } = actions;
  return (
    <Menu open={open} anchor={anchor} side={side} align="start" label={name} className="left-8" onClose={onClose}>
      {onOpen && <MenuItem onSelect={onOpen}>Open</MenuItem>}
      {onAddToChat && <MenuItem onSelect={onAddToChat}>Add to chat</MenuItem>}
      <MenuItem onSelect={onCopyPath}>Copy path</MenuItem>
      {(onRename || onDelete) && <div className="bg-border my-1 h-px" role="separator" />}
      {onRename && <MenuItem onSelect={onRename}>Rename…</MenuItem>}
      {onDelete && (
        <MenuItem className="text-destructive" onSelect={onDelete}>
          Delete…
        </MenuItem>
      )}
    </Menu>
  );
}

/** Asks for a new name in the same folder; the Host's refusal reads under the field. */
export function RenameDialog({
  name,
  folder,
  onRename,
  onClose,
}: {
  name: string;
  folder: boolean;
  onRename(next: string): Promise<void>;
  onClose(): void;
}) {
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = value.trim();

  async function rename() {
    if (!next || next === name) return onClose();
    setBusy(true);
    setError(null);
    try {
      await onRename(next);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <Dialog className="max-w-md" dismissible={!busy} onClose={onClose}>
      <DialogHeader title={folder ? "Rename folder" : "Rename file"} />
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void rename();
        }}
      >
        <Input
          autoFocus
          aria-label="New name"
          className="font-mono"
          value={value}
          invalid={!!error}
          disabled={busy}
          // The name without its extension is selected, as in Finder.
          onFocus={(e) => {
            const dot = folder ? -1 : name.lastIndexOf(".");
            e.currentTarget.setSelectionRange(0, dot > 0 ? dot : name.length);
          }}
          onChange={(e) => setValue(e.target.value)}
        />
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={busy || !next}>
            {busy && <Loader2 className="animate-spin" />}
            Rename
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Asks before a file or folder goes; it can't be taken back. */
export function DeleteDialog({
  name,
  folder,
  onDelete,
  onClose,
}: {
  name: string;
  folder: boolean;
  onDelete(): Promise<void>;
  onClose(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <Dialog className="max-w-md" dismissible={!busy} onClose={onClose}>
      <DialogHeader title={`Delete ${name}?`} />
      <div className="flex flex-col gap-3 p-4">
        <p className="text-muted-foreground text-sm leading-relaxed">
          {folder ? "The folder and everything in it are deleted from the disk." : "The file is deleted from the disk."}{" "}
          This can't be undone.
        </p>
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => void remove()}>
            {busy && <Loader2 className="animate-spin" />}
            Delete
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
