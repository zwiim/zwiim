import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { RuntimeName, RuntimeState } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { RUNTIME_NAME, shortVersion } from "@/lib/connectors";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { ProgressBar } from "@/panels/GithubCloneDialog";
import { ErrorLine, type SetupStep } from "./parts";

export interface Runtimes {
  supported: boolean;
  reason: string | null;
  node: RuntimeState;
  uv: RuntimeState;
}

/**
 * Node and uv as the Host last said, kept live: the Host's feed brings each
 * download's progress, and the Host is asked again when the window gets focus
 * (the person may have installed their own in Terminal). `onReady` runs when
 * one becomes ready. Nothing is asked while `enabled` is false (a remote server needs neither).
 */
export function useRuntimes(onReady?: (runtime: RuntimeName) => void, enabled = true) {
  const controller = useController();
  const [status, setStatus] = useState<Runtimes | null>(null);
  const latest = useRef<Runtimes | null>(null);
  const ready = useRef(onReady);
  ready.current = onReady;

  const apply = useCallback((next: Runtimes) => {
    for (const r of ["node", "uv"] as const) {
      if (next[r].state === "ready" && latest.current && latest.current[r].state !== "ready") ready.current?.(r);
    }
    latest.current = next;
    setStatus(next);
  }, []);

  const refresh = useCallback(() => {
    controller.connectorRuntimeStatus().then(apply, () => {});
  }, [controller, apply]);

  useEffect(() => {
    if (!enabled) return;
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh, enabled]);

  useEffect(
    () =>
      controller.client.subscribe({
        feed: (u) => {
          if (u.type !== "event" || u.event.type !== "connector.runtime.updated" || !latest.current) return;
          const { runtime, state } = u.event.payload;
          apply({ ...latest.current, [runtime]: state });
        },
      }),
    [controller, apply],
  );

  const set = useCallback(
    (runtime: RuntimeName, state: RuntimeState) => latest.current && apply({ ...latest.current, [runtime]: state }),
    [apply],
  );
  return { status, set };
}

const megabytes = (n: number) => Math.round(n / 1_000_000);

/** "23 of 50 MB", or "23 MB" when the size isn't known. */
function amount(state: RuntimeState): string {
  if (state.done === null) return "";
  return state.total ? `${megabytes(state.done)} of ${megabytes(state.total)} MB` : `${megabytes(state.done)} MB`;
}

/** Whether a runtime still stands in the way: the Host's answer when it has one, else the connector's. */
export function runtimeWaits(status: Runtimes | null, runtime: RuntimeName, need: string | null): boolean {
  if (status && !status.supported) return false;
  const live = status?.[runtime] ?? null;
  if (live) return live.state !== "ready";
  return need !== null;
}

/** What is missing, in a line: "Needs Node 22.21 or later (found 20.11)". */
function needLine(runtime: RuntimeName, live: RuntimeState | null, need: string | null, found: string | null) {
  const wanted = live?.need ?? need ?? RUNTIME_NAME[runtime];
  const was = live?.found ?? found;
  return `Needs ${wanted}${was ? ` (found ${shortVersion(was)})` : ""}`;
}

/**
 * Node or uv for a local connector, as one line and its one action: what is
 * missing with Install for Zwiim, the download's progress, Resume once it
 * stopped part way, and Try again when it failed. `need` and `found` are from
 * the connector, shown until the Host's own answer arrives. Render it only
 * while `runtimeWaits`.
 */
export function RuntimeAction({
  runtime,
  need = null,
  found = null,
  status,
  set,
  primary,
}: {
  runtime: RuntimeName;
  need?: string | null;
  found?: string | null;
  status: Runtimes | null;
  set(runtime: RuntimeName, state: RuntimeState): void;
  /** The one thing to do on screen: its button is the primary one. */
  primary: boolean;
}) {
  const controller = useController();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = status?.[runtime] ?? null;
  const name = RUNTIME_NAME[runtime];

  async function install() {
    setBusy(true);
    setError(null);
    try {
      const r = await controller.installConnectorRuntime(runtime);
      set(r.runtime, r.state);
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  }

  const state = live?.state ?? "missing";
  const failure = live?.state === "missing" ? live.error : null;
  const progress = live && live.done !== null && live.total ? Math.min(100, (live.done / live.total) * 100) : null;
  const variant = primary ? "default" : "secondary";

  if (state === "installing") {
    return (
      <div className="space-y-1.5" role="status" aria-label={`${name} for local connectors`}>
        <div className="text-ui flex items-center justify-between gap-3">
          <span>Getting {name} for Zwiim…</span>
          {amount(live!) && <span className="text-muted-foreground text-xs tabular-nums">{amount(live!)}</span>}
        </div>
        <ProgressBar percent={progress} fill="bg-brand" label={amount(live!) || `Downloading ${name}`} />
        <ErrorLine>{error}</ErrorLine>
      </div>
    );
  }
  const paused = state === "paused";
  return (
    <div className="space-y-1.5" role="status" aria-label={`${name} for local connectors`}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-ui">
            {paused ? `The ${name} download stopped${live && amount(live) ? ` at ${amount(live)}` : ""}.` : needLine(runtime, live, need, found)}
          </p>
          <p className="text-muted-foreground text-xs">
            {failure
              ? `Couldn't get it: ${failure}`
              : paused
                ? "Resume carries on from there."
                : "Zwiim can get its own copy. Your PATH is left alone."}
          </p>
        </div>
        <Button size="sm" variant={variant} disabled={!online || busy} onClick={() => void install()}>
          {busy && <Loader2 className="animate-spin" />}
          {paused ? "Resume" : failure ? "Try again" : `Install ${name} for Zwiim`}
        </Button>
      </div>
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}

/**
 * The Node or uv a server about to be added runs on, as an `auto` step of its
 * setup: ready, or what is missing with its action. Adding doesn't wait for
 * it; the connector starts when it arrives.
 */
export function runtimeStep(runtime: RuntimeName, status: Runtimes | null, set: (r: RuntimeName, s: RuntimeState) => void): SetupStep {
  const name = RUNTIME_NAME[runtime];
  const live = status?.[runtime] ?? null;
  const waits = status !== null && runtimeWaits(status, runtime, null);
  return {
    key: "runtime",
    title: `Get ${name}`,
    auto: true,
    ready: !waits,
    summary: !status
      ? "Checking…"
      : waits
        ? "Can wait until after adding"
        : live?.version
          ? `${name} ${shortVersion(live.version)} is ready`
          : `${name} is ready`,
    body: waits ? <RuntimeAction runtime={runtime} status={status} set={set} primary={false} /> : null,
  };
}
