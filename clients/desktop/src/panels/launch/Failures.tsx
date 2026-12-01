// The window's failure screens (spec §9.2.7): this Mac's Host would not start,
// or the other Mac this window shows can't be reached. Each says what went
// wrong in plain words and what to do; neither switches hosts by itself.

import { useEffect, useRef, useState } from "react";
import { Unplug } from "lucide-react";
import type { NativeBridge } from "@/lib/bridge";
import { DESKTOP_CLIENT } from "@/lib/app-info";
import { Button } from "@/components/ui/button";
import { useController, useHost } from "@/lib/host-context";
import { hostLabel } from "@/lib/remote";

/** What a start that failed means, in words; the Host's own message goes in the details. */
export function bootFailureLine(message: string): string {
  return /did not start in time/i.test(message)
    ? "It didn't answer within 20 seconds. Your projects and chats are safe."
    : "It stopped before it was ready. Your projects and chats are safe.";
}

/** What Copy diagnostics copies: versions, what failed, and the Host's start-up log (scrubbed by the Host). */
export function diagnostics(message: string, log: string | null): string {
  return [
    `Zwiim Desktop ${DESKTOP_CLIENT.version}`,
    `Start failed: ${message}`,
    "",
    "Host start-up log:",
    log?.trim() || "(not available)",
  ].join("\n");
}

export function BootFailure({
  message,
  bridge,
  onRetry,
  children,
}: {
  message: string;
  bridge: NativeBridge;
  onRetry(): void;
  /** Below the actions: another host to show instead, where there is one. */
  children?: React.ReactNode;
}) {
  const [details, setDetails] = useState(false);
  const [log, setLog] = useState<string | null>(null);
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  useEffect(() => retry.current?.focus(), []);

  async function readLog(): Promise<string | null> {
    if (log !== null || !bridge.hostStartupLog) return log;
    const read = await bridge.hostStartupLog().catch(() => null);
    setLog(read);
    return read;
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3.5 px-6 text-center" data-testid="boot-failed">
      <span
        className="bg-destructive text-background grid size-12 place-items-center rounded-card text-xl font-semibold"
        aria-hidden
      >
        Z
      </span>
      <h2 className="text-base font-semibold">Zwiim couldn't start on this Mac</h2>
      <p className="text-muted-foreground text-ui max-w-sm">{bootFailureLine(message)}</p>
      {details ? (
        <div className="bg-card rounded-card text-ui max-w-lg border px-4 py-3 text-left" data-testid="boot-details">
          <p className="break-words">{message}</p>
          {log && (
            <pre className="text-muted-foreground mt-2 max-h-48 overflow-auto font-mono text-xs whitespace-pre-wrap">
              {log}
            </pre>
          )}
        </div>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="text-brand"
          onClick={() => {
            setDetails(true);
            void readLog();
          }}
        >
          Show what went wrong
        </Button>
      )}
      <div className="flex gap-2">
        <Button ref={retry} size="sm" variant="brand" onClick={onRetry}>
          Try again
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(diagnostics(message, await readLog()));
              setCopied("done");
            } catch {
              setCopied("failed");
            }
          }}
        >
          {copied === "done" ? "Copied" : "Copy diagnostics"}
        </Button>
      </div>
      {copied === "failed" && (
        <p className="text-destructive text-xs" role="alert">
          Couldn't copy. Show what went wrong and copy it from there.
        </p>
      )}
      {children}
    </div>
  );
}

/** A connection error that means the other Mac can't be reached at all (rather than a refusal). */
const UNREACHABLE = new Set(["host_offline", "lan_unavailable", "cloud_unavailable", "network", "timeout"]);

/**
 * Over the workbench while a remote Mac has not been reached since it was
 * chosen: it says so, and offers Try again or this Mac. It never switches by
 * itself; once the Mac answers, it goes.
 */
export function RemoteOffline({
  bridge,
  hostId,
  onLocal,
  onShown,
}: {
  bridge: NativeBridge;
  hostId: string;
  onLocal(): void;
  /** It shows, or no longer: the workbench behind it is inert meanwhile. */
  onShown?(shown: boolean): void;
}) {
  const controller = useController();
  const conn = useHost((s) => s.connection);
  const reached = useRef(false);
  if (conn.status === "live") reached.current = true;
  const [name, setName] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const retryAt = useRef<number | null>(null);
  useEffect(() => {
    retryAt.current = conn.retryInMs !== null ? Date.now() + conn.retryInMs : null;
  }, [conn]);
  useEffect(() => {
    let live = true;
    void bridge.remote?.pairedHosts().then((hosts) => {
      const pin = hosts.find((h) => h.host_id === hostId);
      if (live && pin) setName(hostLabel(pin));
    });
    return () => {
      live = false;
    };
  }, [bridge, hostId]);
  const unreachable = !reached.current && conn.status !== "live" && UNREACHABLE.has(conn.error?.code ?? "");
  useEffect(() => {
    if (!unreachable) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [unreachable]);
  const retry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (unreachable) retry.current?.focus();
    onShown?.(unreachable);
  }, [unreachable, onShown]);
  useEffect(() => () => onShown?.(false), [onShown]);
  if (!unreachable) return null;
  const seconds = retryAt.current !== null ? Math.max(0, Math.ceil((retryAt.current - now) / 1000)) : null;
  const who = name ?? "The other Mac";
  return (
    <div
      className="bg-background animate-fade-in fixed inset-0 z-40 flex flex-col items-center justify-center gap-3.5 px-6 text-center"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="remote-offline-title"
      data-testid="remote-offline"
    >
      <span className="bg-accent text-muted-foreground grid size-12 place-items-center rounded-card" aria-hidden>
        <Unplug className="size-5" />
      </span>
      <h2 id="remote-offline-title" className="text-base font-semibold">
        {who} isn't reachable
      </h2>
      <p className="text-muted-foreground text-ui max-w-sm">
        It may be asleep, closed or offline. If it's awake, its agents keep working.
      </p>
      <div className="flex gap-2">
        <Button ref={retry} size="sm" variant="brand" onClick={() => controller.client.retryNow()}>
          Try again
        </Button>
        <Button size="sm" variant="outline" onClick={onLocal}>
          Use this Mac instead
        </Button>
      </div>
      {seconds !== null && conn.status === "reconnecting" && (
        <p className="text-muted-foreground text-xs tabular-nums">Trying again in {seconds}s.</p>
      )}
    </div>
  );
}
