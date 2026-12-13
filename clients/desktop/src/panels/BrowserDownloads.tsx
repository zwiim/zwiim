// The Browser's ⋯ › Downloads…: the finished files in the shown tab's
// downloads folder, newest first, as the Host lists them. For a Host on this
// computer each file shows in Finder and copies its path, and a document,
// picture or archive opens; anything else is only shown. For a Host elsewhere there is no path to use, so
// a file copies its name.

import { useEffect, useState } from "react";
import { formatBytes, type BrowserDownloads, type BrowserTab } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { isTauri, openDownload, revealPath } from "@/lib/bridge";
import { errorMessage, useController, useHost, useRemoteHost } from "@/lib/host-context";
import { relativeTime } from "@/panels/git/status";

/** Kinds that open in their app: documents, media and data, as the desktop shell's own list. Anything else is shown in Finder. */
const OPENABLE_KINDS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "pages", "numbers",
  "key", "csv", "tsv", "txt", "md", "log", "html", "htm", "json", "xml", "png", "jpg", "jpeg", "gif",
  "webp", "heic", "bmp", "tif", "tiff", "svg", "mp3", "wav", "m4a", "mp4", "mov", "webm", "zip",
]);

const kindOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

export function BrowserDownloadsDialog({ tab, onClose }: { tab: BrowserTab; onClose(): void }) {
  const controller = useController();
  const remote = useRemoteHost();
  // A download ending leaves the Host's list: read the folder again then.
  const busy = useHost((s) => s.downloads.length);
  const [listed, setListed] = useState<BrowserDownloads | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // A reply after a newer read, or after closing, is dropped.
    let gone = false;
    controller.listBrowserDownloads(tab.tab_id).then(
      (l) => {
        if (gone) return;
        setListed(l);
        setError(null);
      },
      (e) => !gone && setError(errorMessage(e)),
    );
    return () => {
      gone = true;
    };
  }, [controller, tab.tab_id, busy]);

  // Paths are this computer's only when the Host is on it and the shell can use them.
  const local = !remote && isTauri() && !!listed?.folder;
  const pathOf = (name: string) => `${listed!.folder}/${name}`;
  const act = (step: Promise<void>) => {
    setError(null);
    step.catch((e) => setError(errorMessage(e)));
  };

  return (
    <Dialog onClose={onClose} className="max-w-lg">
      <DialogHeader title={tab.owner.kind === "session" ? "This chat's downloads" : "Downloads"} />
      <div className="flex max-h-96 min-h-0 flex-col gap-1 overflow-y-auto p-4">
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
        {listed && listed.files.length === 0 && <p className="text-muted-foreground text-ui py-4 text-center">Nothing downloaded yet.</p>}
        {listed && listed.files.length > 0 && (
          <ul className="flex flex-col">
            {listed.files.map((f) => (
              <li key={f.name} aria-label={f.name} className="flex min-h-10 items-center gap-2 border-b py-1.5 last:border-b-0">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-mono text-xs" title={f.name}>
                    {f.name}
                  </span>
                  <span className="text-muted-foreground text-2xs tabular-nums">
                    {formatBytes(f.size)} · {relativeTime(new Date(f.modified_ms).toISOString())}
                  </span>
                </div>
                {local ? (
                  <>
                    {OPENABLE_KINDS.has(kindOf(f.name)) && (
                      <Button size="xs" variant="ghost" onClick={() => act(openDownload(pathOf(f.name)))}>
                        Open
                      </Button>
                    )}
                    <Button size="xs" variant="ghost" onClick={() => act(revealPath(pathOf(f.name)))}>
                      Show in Finder
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => act(copy(pathOf(f.name)))}>
                      Copy path
                    </Button>
                  </>
                ) : (
                  <Button size="xs" variant="ghost" onClick={() => act(copy(f.name))}>
                    Copy name
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

const copy = (text: string) => navigator.clipboard?.writeText(text) ?? Promise.resolve();
