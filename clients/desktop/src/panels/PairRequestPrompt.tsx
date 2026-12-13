import { useCallback, useEffect, useState } from "react";
import type { HostController, PairRequest } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { PAIR_ASKS } from "@/constants";
import { errorMessage, HostProvider, useController, useOnline } from "@/lib/host-context";

/**
 * A device asking to be trusted by this Mac, wherever the person is in the
 * app: its name, the four digits its screen shows, Allow or Deny. Escape
 * denies. Several waiting show one at a time, oldest first. The Host's
 * `device.pair_requests` is the truth: its feed only says one came, changed
 * or went (paired devices see the feed, so it carries no name or digits),
 * and a fresh feed snapshot reads them again too.
 */
export function PairRequestPrompt() {
  const controller = useController();
  const online = useOnline();
  const [requests, setRequests] = useState<PairRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A Host from before pairing approval has no such operation: nothing waits.
  const reload = useCallback(
    () =>
      controller.client.request("device.pair_requests", {}).then(
        ({ requests }) => setRequests(requests),
        () => {},
      ),
    [controller],
  );
  useEffect(() => {
    if (online) void reload();
  }, [online, reload]);
  useEffect(
    () =>
      controller.client.subscribe({
        feed: (u) => {
          if (u.type === "snapshot") return void reload();
          if (u.event.type === "device.pair_requested") void reload();
          if (u.event.type === "device.pair_resolved") {
            const gone = u.event.payload.request_id;
            setRequests((all) => all.filter((r) => r.request_id !== gone));
          }
        },
      }),
    [controller, reload],
  );

  const request = requests[0];
  if (!request) return null;

  async function answer(allow: boolean) {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      await controller.client.request("device.pair_answer", { request_id: request.request_id, allow });
      setRequests((all) => all.filter((r) => r.request_id !== request.request_id));
    } catch (e) {
      setError(errorMessage(e));
      void reload();
    } finally {
      setBusy(false);
    }
  }

  const title = `${request.device_name} ${PAIR_ASKS}`;
  return (
    <Dialog className="max-w-md" aria-label={title} dismissible={!busy} onClose={() => void answer(false)}>
      <div className="flex flex-col gap-2 px-5 pt-5">
        <h2 className="text-xl font-semibold tracking-tight">
          <span className="font-bold">{request.device_name}</span> {PAIR_ASKS}
        </h2>
        {request.match_code ? (
          <p className="text-muted-foreground text-sm leading-relaxed">
            Allow only if your phone shows{" "}
            <span className="text-foreground font-mono text-base font-semibold tracking-[0.2em]">
              {request.match_code}
            </span>
            .
          </p>
        ) : (
          <p className="text-muted-foreground text-sm leading-relaxed">Allow only if you just scanned this Mac's code.</p>
        )}
        {request.reused && (
          <p className="text-destructive text-sm leading-relaxed" role="alert">
            ⚠ Another phone also scanned this code. Deny unless you're sure.
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2 p-5">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void answer(false)}>
            Deny
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void answer(true)}>
            Allow
          </Button>
        </div>
        {error && (
          <p className="text-destructive text-xs" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/**
 * While the window shows another computer's host, this Mac's own Host can
 * still be asked to let a device in: a connection to it for the prompt alone.
 */
export function LocalPairRequests({ connect }: { connect(): Promise<HostController | null> }) {
  const [local, setLocal] = useState<HostController | null>(null);
  useEffect(() => {
    let gone = false;
    let made: HostController | null = null;
    connect().then(
      (c) => {
        made = c;
        if (gone) c?.dispose();
        else setLocal(c);
      },
      () => {},
    );
    return () => {
      gone = true;
      made?.dispose();
    };
  }, [connect]);
  if (!local) return null;
  return (
    <HostProvider value={local}>
      <PairRequestPrompt />
    </HostProvider>
  );
}
