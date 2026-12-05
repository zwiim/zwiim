import { useState } from "react";
import { Loader2, X } from "lucide-react";
import type { Connector, FolderChoice } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { pickFolder } from "@/lib/bridge";
import { errorMessage, useController, useOnline, useRemoteHost } from "@/lib/host-context";
import { ErrorLine, MONO_INPUT } from "./parts";
import { Item, Lane } from "./Reach";

/** A folder as it is being chosen: the name its server asks for, where it is, and whether the server may change files in it. */
export interface FolderDraft {
  name: string;
  path: string;
  write: boolean;
}

type Access = "read" | "write";

/**
 * One folder being chosen: its name and how much the server may do in it on
 * the first line, where it is (typed, or picked in the system's own dialog on
 * this computer) on the second. A server that only reads is offered no write.
 * `name` is a label, or a field when the folder is named here.
 */
export function FolderRow({
  name,
  draft,
  canWrite,
  disabled,
  onChange,
  onRemove,
}: {
  name: React.ReactNode;
  draft: FolderDraft;
  canWrite: boolean;
  disabled?: boolean;
  onChange(next: FolderDraft): void;
  onRemove?: () => void;
}) {
  const remote = useRemoteHost();
  const [error, setError] = useState<string | null>(null);
  const label = draft.name || "folder";

  async function choose() {
    setError(null);
    try {
      const picked = await pickFolder();
      if (picked) onChange({ ...draft, path: picked });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="space-y-2 py-2" data-testid={`folder-${draft.name}`}>
      <div className="flex min-h-7 items-center gap-2">
        <div className="text-ui min-w-0 flex-1 truncate font-medium">{name}</div>
        {canWrite ? (
          <SegmentedControl<Access>
            size="sm"
            label={`What ${label} lets it do`}
            value={draft.write ? "write" : "read"}
            disabled={disabled}
            onChange={(v) => onChange({ ...draft, write: v === "write" })}
            options={[
              { value: "read", label: "Read only" },
              { value: "write", label: "Read & write" },
            ]}
          />
        ) : (
          <span className="text-muted-foreground px-2 text-xs">Read only</span>
        )}
        {onRemove && (
          <Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label={`Remove ${label}`} onClick={onRemove}>
            <X />
          </Button>
        )}
      </div>
      <div className="flex items-center gap-2">
        <input
          aria-label={`Path for ${label}`}
          placeholder={`~/${draft.name || "folder"}`}
          className={MONO_INPUT}
          disabled={disabled}
          value={draft.path}
          onChange={(e) => onChange({ ...draft, path: e.target.value })}
        />
        {!remote && (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void choose()}>
            Choose…
          </Button>
        )}
      </div>
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}

/** What the Host takes for a draft: the folder, where it is, and whether it may be written to. */
export const asChoice = (d: FolderDraft, canWrite = true): FolderChoice => ({
  name: d.name,
  path: d.path.trim(),
  write: canWrite && d.write,
});

/** "Read & write" or "Read only", for a folder as approved. */
const access = (write: boolean) => (write ? "Read & write" : "Read only");

/**
 * The Folders lane of a local connector's Reach: each folder its server asks
 * for, where it is and what it may do there, with Change. One not chosen yet
 * is open to choose, and Approve starts the connector. Nothing else on the
 * computer is visible to it.
 */
export function FoldersLane({
  connector,
  primary,
  onConnector,
}: {
  connector: Connector;
  /** Nothing else stops it: Approve is the one button to press. */
  primary: boolean;
  onConnector(c: Connector): void;
}) {
  const controller = useController();
  const online = useOnline();
  const slots = connector.local?.folders ?? [];
  const approved = (): FolderDraft[] => slots.map((f) => ({ name: f.name, path: f.path ?? "", write: f.write }));
  const [drafts, setDrafts] = useState<FolderDraft[]>(approved);
  const [editing, setEditing] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (slots.length === 0) return null;
  const waiting = slots.some((f) => f.path === null);
  const edited = drafts.some((d, i) => d.path.trim() !== (slots[i]?.path ?? "") || d.write !== slots[i]?.write);
  const ready = online && !busy && edited && drafts.every((d) => d.path.trim());
  const open = (i: number) => slots[i]?.path === null || editing.has(i);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      let next = (
        await controller.setConnectorFolders(
          connector.connector_id,
          drafts.map((d, i) => asChoice(d, slots[i]?.can_write ?? true)),
        )
      ).connector;
      onConnector(next);
      setEditing(new Set());
      // A connector that waited for its folders starts now.
      if (next.status !== "active") {
        next = (await controller.validateConnector(connector.connector_id)).connector;
        onConnector(next);
      }
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  }

  const chosen = slots.filter((f) => f.path !== null).length;
  return (
    <Lane
      kind="folders"
      title="Folders"
      summary={waiting ? `${chosen} of ${slots.length} chosen` : `${slots.length} folder${slots.length === 1 ? "" : "s"}, nothing else`}
    >
      {slots.map((f, i) =>
        open(i) ? (
          <FolderRow
            key={f.name}
            name={f.name}
            draft={drafts[i]!}
            canWrite={f.can_write}
            disabled={busy}
            onChange={(d) => setDrafts((all) => all.map((x, j) => (j === i ? d : x)))}
          />
        ) : (
          <Item
            key={f.name}
            testId={`folder-${f.name}`}
            title={f.name}
            detail={<span className="font-mono">{f.path}</span>}
            aside={access(f.write)}
          >
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Change ${f.name}`}
              disabled={!online}
              onClick={() => setEditing((e) => new Set([...e, i]))}
            >
              Change
            </Button>
          </Item>
        ),
      )}
      {(waiting || editing.size > 0) && (
        <div className="flex items-center gap-2 py-2">
          <Button size="sm" variant={waiting && primary ? "default" : "secondary"} disabled={!ready} onClick={() => void save()}>
            {busy && <Loader2 className="animate-spin" />}
            {waiting ? "Approve" : "Save"}
          </Button>
          {!waiting && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setDrafts(approved());
                setEditing(new Set());
              }}
            >
              Cancel
            </Button>
          )}
          {waiting && <span className="text-muted-foreground text-xs">It starts once every folder is chosen.</span>}
        </div>
      )}
      <ErrorLine>{error}</ErrorLine>
    </Lane>
  );
}
