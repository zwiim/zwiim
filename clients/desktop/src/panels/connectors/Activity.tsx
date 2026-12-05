import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Connector, ConnectorExecution } from "@zwiim/sdk";
import { callOutcome, count } from "@/lib/connectors";
import { errorMessage, useController } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import { relativeTime } from "../GitPanel";
import { GroupHeading, TONE_DOT, TONE_TEXT } from "./parts";

/** How many recent calls Activity shows. */
const ACTIVITY_LIMIT = 50;

/** A connector's recent calls, newest first, kept up to date as calls come in. */
export function ConnectorActivity({ connector }: { connector: Connector }) {
  const controller = useController();
  const id = connector.connector_id;
  const [calls, setCalls] = useState<ConnectorExecution[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // A call can start or end while the list loads: the newer copy wins.
    const seen = new Map<string, ConnectorExecution>();
    const merge = (list: ConnectorExecution[]) =>
      list
        .filter((e) => !seen.has(e.execution_id))
        .concat([...seen.values()])
        .sort((a, b) => b.received_at.localeCompare(a.received_at))
        .slice(0, ACTIVITY_LIMIT);
    let loaded: ConnectorExecution[] | null = null;
    const unsubscribe = controller.client.subscribe({
      feed: (u) => {
        if (u.type !== "event" || u.event.type !== "connector.execution") return;
        if (u.event.payload.connector_id !== id) return;
        const e = u.event.payload.execution;
        seen.set(e.execution_id, e);
        if (live && loaded) setCalls(merge(loaded));
      },
    });
    controller.listConnectorExecutions({ connector_id: id, limit: ACTIVITY_LIMIT }).then(
      (r) => {
        loaded = r.executions;
        if (live) setCalls(merge(loaded));
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
      unsubscribe();
    };
  }, [controller, id]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-3 pb-6">
      <GroupHeading title={`Last ${ACTIVITY_LIMIT} calls`}>
        <span className="text-muted-foreground text-xs">
          {calls?.[0] ? `Last call ${relativeTime(calls[0].received_at)}` : "Across every chat"}
        </span>
      </GroupHeading>
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
      {!calls && !error && <p className="text-muted-foreground text-xs">Loading calls…</p>}
      {calls?.length === 0 && (
        <p className="text-muted-foreground text-xs">No calls yet. Calls agents make through {connector.name} show here.</p>
      )}
      {calls?.map((e) => (
        <CallRow
          key={e.execution_id}
          call={e}
          opened={opened === e.execution_id}
          onOpen={() => setOpened(opened === e.execution_id ? null : e.execution_id)}
        />
      ))}
    </div>
  );
}

function CallRow({ call, opened, onOpen }: { call: ConnectorExecution; opened: boolean; onOpen(): void }) {
  const outcome = callOutcome(call);
  return (
    <div data-testid={`call-${call.execution_id}`} className="hover:bg-muted rounded-control transition-colors duration-120">
      <button type="button" className="flex min-h-10 w-full items-center gap-2 px-2 text-left" aria-expanded={opened} onClick={onOpen}>
        <ChevronRight className={cn("text-faint size-3.5 shrink-0 transition-transform duration-200", opened && "rotate-90")} />
        <span className={cn("size-2 shrink-0 rounded-full", TONE_DOT[outcome.tone])} aria-hidden />
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{call.tool}</span>
        <span className={cn("text-xs", TONE_TEXT[outcome.tone])}>{outcome.text}</span>
        <span className="text-faint min-w-16 text-right font-mono text-xs whitespace-nowrap">
          {call.upstream_ms !== null ? `${count(call.upstream_ms)} ms` : ""}
        </span>
        <span className="text-faint w-20 text-right text-xs">{relativeTime(call.received_at)}</span>
      </button>
      {opened && (
        <dl className="bg-code text-muted-foreground rounded-control mx-8 mb-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 px-3 py-2 text-xs">
          {call.detail && (
            <>
              <dt>Agent was told</dt>
              <dd className="text-foreground">{call.detail}</dd>
            </>
          )}
          <dt>Arguments</dt>
          <dd className="font-mono">{call.arg_keys.length ? call.arg_keys.join(", ") : "none"}</dd>
          <dt>Started</dt>
          <dd>{new Date(call.received_at).toLocaleString()}</dd>
          {call.upstream_ms !== null && (
            <>
              <dt>Time</dt>
              <dd>
                {count(call.upstream_ms)} ms at the service · {count(call.overhead_ms ?? 0)} ms in Zwiim
              </dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}
