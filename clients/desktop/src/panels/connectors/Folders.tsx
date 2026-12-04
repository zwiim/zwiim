import { useState } from "react";
import { Loader2 } from "lucide-react";
import type { Connector, FolderChoice } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { pickFolder } from "@/lib/bridge";
import { errorMessage, useController, useOnline, useRemoteHost } from "@/lib/host-context";
import { Caption, INPUT } from "./parts";

/** A folder as it is being chosen: the name its server asks for, where it is, and whether the server may change files in it. */
export interface FolderDraft {
  name: string;
  path: string;
  write: boolean;
}

/**
 * One folder slot: its path (typed, or picked in the system's own dialog on
 * this computer) and a switch for letting the server change files in it. A
 * server that only reads has no switch. `name` is a label, or a field when
 * the slot is named here.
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
    <div className="space-y-1.5 px-4 py-2">
      <div className="flex items-center gap-2">
        <div className="text-ui w-28 shrink-0 truncate font-medium">{name}</div>
        <input
          aria-label={`Path for ${label}`}
          placeholder={remote ? "Path on the Host's computer" : "Choose a folder"}
          className={INPUT}
          disabled={disabled}
          value={draft.path}
          onChange={(e) => onChange({ ...draft, path: e.target.value })}
        />
        {!remote && (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void choose()}>
            Choose…
          </Button>
        )}
        {onRemove && (
          <Button type="button" size="sm" variant="ghost" disabled={disabled} aria-label={`Remove ${label}`} onClick={onRemove}>
            Remove
          </Button>
        )}
      </div>
      <div className="text-muted-foreground flex items-center gap-2 pl-30 text-xs">
        {canWrite ? (
          <>
            <Switch
              checked={draft.write}
              label={`Let ${label} change files`}
              disabled={disabled}
              onChange={(write) => onChange({ ...draft, write })}
            />
            {draft.write ? "Can read and change files" : "Can only read files"}
          </>
        ) : (
          "Can only read files"
        )}
      </div>
      {error && (
        <p className="text-destructive pl-30 text-xs" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** What the Host takes for a draft: the slot, where it is, and whether it may be written to. */
export const asChoice = (d: FolderDraft, canWrite = true): FolderChoice => ({
  name: d.name,
  path: d.path.trim(),
  write: canWrite && d.write,
});

/**
 * A local connector's folders: the ones its server asks for, each approved
 * with a path and a write switch. Nothing else on the computer is visible to
 * it. Approving starts a connector that was waiting for a folder.
 */
export function Folders({ connector, onConnector }: { connector: Connector; onConnector(c: Connector): void }) {
  const controller = useController();
  const online = useOnline();
  const slots = connector.local?.folders ?? [];
  const approved = (): FolderDraft[] => slots.map((f) => ({ name: f.name, path: f.path ?? "", write: f.write }));
  const [drafts, setDrafts] = useState<FolderDraft[]>(approved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (slots.length === 0) return null;
  const waiting = slots.some((f) => f.path === null);
  const edited = drafts.some((d, i) => d.path.trim() !== (slots[i]?.path ?? "") || d.write !== slots[i]?.write);
  const ready = online && !busy && edited && drafts.every((d) => d.path.trim());

  async function approve() {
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

  return (
    <div>
      <Caption>Folders</Caption>
      <div className="ring-border divide-border bg-muted rounded-card divide-y ring-1 ring-inset">
        {slots.map((f, i) => (
          <FolderRow
            key={f.name}
            name={f.name}
            draft={drafts[i]!}
            canWrite={f.can_write}
            disabled={busy}
            onChange={(d) => setDrafts((all) => all.map((x, j) => (j === i ? d : x)))}
          />
        ))}
        <div className="flex items-center gap-2 px-4 py-2">
          <p className="text-muted-foreground min-w-0 flex-1 text-xs">
            {waiting
              ? "It can't start until each folder is approved. It sees only these folders."
              : "It sees only these folders, nothing else on this computer."}
          </p>
          <Button size="sm" disabled={!ready} onClick={() => void approve()}>
            {busy && <Loader2 className="animate-spin" />}
            Approve
          </Button>
        </div>
      </div>
      {error && (
        <p className="text-destructive pt-2 text-xs" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
