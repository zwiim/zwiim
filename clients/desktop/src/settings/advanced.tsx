// The Advanced page: how much terminal output the host keeps, and where the
// host keeps worktrees and repositories. Agents run through the host, so there
// is no binary to point at here.

import { useEffect, useState } from "react";
import { DEFAULT_SCROLLBACK_BYTES, type HostFolders } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import type { NativeBridge } from "@/lib/bridge";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { LoadError, useHostSettings } from "@/settings/host-settings";
import { THIS_MAC_ONLY } from "@/settings/registry";
import { FieldError, SelectRow, SettingGroup } from "@/settings/rows";

/** The select's value for the host's default; the host keeps it as unset. */
const DEFAULT = "";

const MIB = 1024 * 1024;

/** The amounts offered, beside the default. */
const AMOUNTS = [256 * 1024, 4 * MIB, 16 * MIB];

export function AdvancedSettings({ bridge, remote }: { bridge: NativeBridge; remote: boolean }) {
  const controller = useController();
  const online = useOnline();
  const { values, error, update } = useHostSettings();
  const [folders, setFolders] = useState<HostFolders | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);

  useEffect(() => {
    controller.client.request("host.folders", {}).then(setFolders, (e) => setFolderError(errorMessage(e)));
  }, [controller]);

  // Showing a folder needs this computer's file manager, so only for a host on it.
  const reveal = remote ? undefined : bridge.folders;
  const show = (path: string) => {
    setFolderError(null);
    reveal?.reveal(path).catch((e) => setFolderError(errorMessage(e)));
  };

  if (!values) return <LoadError error={error} />;
  const kept = values["terminal.scrollback"];
  // An amount set elsewhere stays shown as chosen.
  const amounts =
    typeof kept === "number" && !AMOUNTS.includes(kept) ? [...AMOUNTS, kept].sort((a, b) => a - b) : AMOUNTS;

  return (
    <>
      <SettingGroup title="Terminal" />
      <SelectRow
        setting={{
          id: "terminal-scrollback",
          title: "Terminal output to keep",
          description: "Per terminal. What a reopened terminal or another device scrolls back through.",
        }}
        value={typeof kept === "number" ? String(kept) : DEFAULT}
        disabled={!online}
        onChange={(v) => update({ "terminal.scrollback": v === DEFAULT ? null : Number(v) })}
        options={[
          { value: DEFAULT, label: `${size(DEFAULT_SCROLLBACK_BYTES)} (default)` },
          ...amounts.map((n) => ({ value: String(n), label: size(n) })),
        ]}
      />
      {(folders || folderError) && <SettingGroup title="Folders" scope={THIS_MAC_ONLY} />}
      {folders && (
        <section className="flex flex-col" data-setting-id="host-folders" tabIndex={-1}>
          <span className="sr-only">Folders</span>
          {(
            [
              ["Worktrees", folders.worktrees],
              ["Repositories", folders.repositories],
            ] as const
          ).map(([label, path]) => (
            <div key={label} className="flex items-center gap-4 border-b py-3 last:border-b-0">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ui">{label}</span>
                <span className="text-muted-foreground truncate font-mono text-xs" title={path}>
                  {path}
                </span>
              </div>
              {reveal && (
                <Button size="xs" variant="outline" onClick={() => show(path)}>
                  Show
                </Button>
              )}
            </div>
          ))}
        </section>
      )}
      <FieldError error={folderError} />
    </>
  );
}

function size(bytes: number): string {
  return bytes >= MIB ? `${+(bytes / MIB).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}
