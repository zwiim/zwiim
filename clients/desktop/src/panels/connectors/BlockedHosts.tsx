import { useState } from "react";
import type { Connector } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { hostOf, Row, Section } from "./parts";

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

  const none = local.blocked_hosts.length + local.allowed_hosts.length === 0;
  return (
    <Section
      title="Network"
      note="It reaches only the hosts allowed here. A change applies the next time it starts."
      error={error}
    >
      {local.blocked_hosts.map((b) => (
        <Row
          key={b.origin}
          testId={`blocked-${b.origin}`}
          title={<span className="font-mono">{hostOf(b.origin)}</span>}
          detail={`Blocked · tried ${b.count === 1 ? "once" : `${b.count} times`}`}
        >
          <Button size="sm" variant="outline" disabled={!online || busy !== null} onClick={() => void change(b.origin, true)}>
            Allow
          </Button>
        </Row>
      ))}
      {local.allowed_hosts.map((origin) => (
        <Row key={origin} testId={`allowed-${origin}`} title={<span className="font-mono">{hostOf(origin)}</span>} detail="Allowed">
          <Button size="sm" variant="ghost" disabled={!online || busy !== null} onClick={() => void change(origin, false)}>
            Remove
          </Button>
        </Row>
      ))}
      {none && <p className="text-muted-foreground px-4 py-3 text-xs">It can't reach any host yet. One it tries to reach shows up here to allow.</p>}
    </Section>
  );
}
