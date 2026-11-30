import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useController } from "@/lib/host-context";

/** How often a Run terminal's output may ask the Host again for its server. */
const ASK_EVERY_MS = 2000;

/**
 * The server a running Run terminal serves, as the Host finds it
 * (`workspace.previews`, its first): asked when it starts and again as it
 * prints, until there is one.
 */
export function useDevServer(workspaceId: string, runId: string | null): string | null {
  const controller = useController();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!runId) return;
    let live = true;
    let found = false;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      last = Date.now();
      controller.client.request("workspace.previews", { workspace_id: workspaceId }).then(
        (r) => {
          const first = r.previews[0]?.url ?? null;
          if (!live || !first) return;
          found = true;
          setUrl(first);
        },
        () => {},
      );
    };
    ask();
    const off = controller.onTerminalOutput((id, out) => {
      if (id !== runId || found || out.kind !== "append") return;
      clearTimeout(timer);
      timer = setTimeout(ask, Math.max(0, last + ASK_EVERY_MS - Date.now()));
    });
    return () => {
      live = false;
      clearTimeout(timer);
      off();
    };
  }, [controller, workspaceId, runId]);
  return url;
}

/** `localhost:5173` for `http://localhost:5173/`. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Over the Run terminal: "Dev server localhost:5173", which opens in the Zwiim browser. */
export function DevServerStrip({ url, onOpen }: { url: string; onOpen(url: string): void }) {
  return (
    <div className="text-muted-foreground flex h-8 shrink-0 items-center gap-2 border-b pr-1 pl-3 text-xs" data-testid="dev-server">
      <span className="bg-done size-1.5 shrink-0 rounded-full" aria-hidden />
      <span>Dev server</span>
      <button
        type="button"
        className="text-done rounded-chip font-mono text-xs underline-offset-2 hover:underline"
        aria-label={`Open ${hostOf(url)} in the Zwiim browser`}
        onClick={() => onOpen(url)}
      >
        {hostOf(url)}
      </button>
      <span className="flex-1" />
      <Button size="xs" variant="ghost" onClick={() => onOpen(url)}>
        <ExternalLink />
        Open in browser
      </Button>
    </div>
  );
}
