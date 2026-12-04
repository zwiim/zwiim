import { useState } from "react";
import type { Connector } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { Caption, hostOf } from "./parts";

/**
 * Where a local connector's server may connect. It starts with nowhere; the
 * hosts it tried and was refused are listed with Allow, and the ones allowed
 * with Remove.
 */
export function BlockedHosts({ connector, onConnector }: { connector: Connector; onConnector(c: Connector): void }) {
  const controller = useController();
  const online = useOnline();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const local = connector.local;
  if (!local) return null;
  const id = connector.connector_id;

  async function change(origin: string, allow: boolean) {
    setBusy(origin);
    setError(null);
    try {
      const r = await (allow ? controller.allowConnectorEndpoint(id, origin) : controller.removeConnectorEndpoint(id, origin));
      onConnector(r.connector);
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(null);
  }

  return (
    <div>
      <Caption>Network</Caption>
      <div className="ring-border divide-border bg-muted rounded-card divide-y ring-1 ring-inset">
        {local.blocked_hosts.map((b) => (
          <div key={b.origin} data-testid={`blocked-${b.origin}`} className="flex min-h-12 items-center gap-3 px-4 py-2">
            <div className="text-ui min-w-0 flex-1 truncate">
              Blocked: <span className="font-mono">{hostOf(b.origin)}</span>
              <span className="text-muted-foreground"> · {b.count === 1 ? "1 time" : `${b.count} times`}</span>
            </div>
            <Button size="sm" variant="outline" disabled={!online || busy !== null} onClick={() => void change(b.origin, true)}>
              Allow
            </Button>
          </div>
        ))}
        {local.allowed_hosts.map((origin) => (
          <div key={origin} data-testid={`allowed-${origin}`} className="flex min-h-12 items-center gap-3 px-4 py-2">
            <div className="text-ui min-w-0 flex-1 truncate">
              Allowed: <span className="font-mono">{hostOf(origin)}</span>
            </div>
            <Button size="sm" variant="ghost" disabled={!online || busy !== null} onClick={() => void change(origin, false)}>
              Remove
            </Button>
          </div>
        ))}
        <p className="text-muted-foreground px-4 py-2 text-xs">
          {local.blocked_hosts.length + local.allowed_hosts.length === 0
            ? "It can't reach any host. One it tries to reach shows up here to allow."
            : "It reaches only the hosts allowed here. A change applies the next time it starts."}
        </p>
      </div>
      {error && (
        <p className="text-destructive pt-2 text-xs" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
