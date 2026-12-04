import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { LocalConnector, RuntimeName, RuntimeState } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { RUNTIME_NAME, shortVersion } from "@/lib/connectors";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { ProgressBar } from "@/panels/GithubCloneDialog";

interface Runtimes {
  supported: boolean;
  reason: string | null;
  node: RuntimeState;
  uv: RuntimeState;
}

/**
 * Node and uv as the Host last said, kept live: the Host's feed brings each
 * download's progress, and the Host is asked again when the window gets focus
 * (the person may have installed their own in Terminal). `onReady` runs when
 * one becomes ready.
 */
export function useRuntimes(onReady?: (runtime: RuntimeName) => void) {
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
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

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

/**
 * What a local connector's Node or uv needs: what is missing, with a button
 * that has Zwiim download its own copy, then the download's progress, Resume
 * once it stopped part way, and Try again when it failed. Nothing is shown
 * once the runtime is ready. `need` and `found` are from the connector, shown
 * until the Host's own answer arrives.
 */
export function RuntimeCard({
  runtime,
  need = null,
  found = null,
  onReady,
}: {
  runtime: RuntimeName;
  need?: string | null;
  found?: string | null;
  onReady?: () => void;
}) {
  const controller = useController();
  const online = useOnline();
  const { status, set } = useRuntimes((r) => r === runtime && onReady?.());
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

  if (status && !status.supported) return null;
  if (live?.state === "ready") return null;
  if (!live && !need) return null;

  const state = live?.state ?? "missing";
  const wanted = live?.need ?? need ?? name;
  const was = live?.found ?? found;
  const failure = live?.state === "missing" ? live.error : null;
  const progress = live && live.done !== null && live.total ? Math.min(100, (live.done / live.total) * 100) : null;

  return (
    <div className="bg-warn/10 ring-warn/30 rounded-card space-y-2 p-3 ring-1 ring-inset" role="status" aria-label={`${name} for local connectors`}>
      {state === "installing" ? (
        <>
          <p className="text-ui">Downloading {name} for Zwiim…</p>
          <ProgressBar percent={progress} fill="bg-brand" label={amount(live!) || `Downloading ${name}`} />
          {amount(live!) && <p className="text-muted-foreground text-xs">{amount(live!)}</p>}
        </>
      ) : state === "paused" ? (
        <>
          <p className="text-ui">
            {live && amount(live) ? `Downloaded ${amount(live)}. ` : ""}
            The download stopped.
          </p>
          <Button size="sm" variant="outline" disabled={!online || busy} onClick={() => void install()}>
            {busy && <Loader2 className="animate-spin" />}
            Resume
          </Button>
        </>
      ) : (
        <>
          <p className="text-ui">
            <span className="font-semibold">
              Needs {wanted}
              {was ? ` (found ${shortVersion(was)})` : ""}.
            </span>{" "}
            <span className="text-muted-foreground">
              Zwiim can download its own copy. It stays in Zwiim's folder and your PATH is left alone.
            </span>
          </p>
          {failure && (
            <p className="text-destructive text-xs" role="alert">
              Couldn't install it: {failure}
            </p>
          )}
          <Button size="sm" variant="outline" disabled={!online || busy} onClick={() => void install()}>
            {busy && <Loader2 className="animate-spin" />}
            {failure ? "Try again" : `Install ${name} for Zwiim`}
          </Button>
        </>
      )}
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** A local connector's package install: its progress, or why it failed with Try again. */
export function InstallNote({
  local,
  busy,
  online,
  onTryAgain,
}: {
  local: LocalConnector;
  busy: boolean;
  online: boolean;
  onTryAgain(): void;
}) {
  if (local.install === "installing") {
    return (
      <p className="text-muted-foreground flex items-center gap-2 text-xs" role="status">
        <Loader2 className="size-3.5 animate-spin" />
        Installing {local.package.name} {local.package.version}…
      </p>
    );
  }
  if (local.install !== "failed") return null;
  return (
    <div className="bg-destructive/5 ring-destructive/30 rounded-card space-y-2 p-3 ring-1 ring-inset" role="alert">
      <p className="text-ui">
        <span className="font-semibold">Couldn't install {local.package.name}.</span>{" "}
        <span className="text-muted-foreground">{local.install_error ?? "Try again."} What it already downloaded is kept.</span>
      </p>
      <Button size="sm" variant="outline" disabled={!online || busy} onClick={onTryAgain}>
        {busy && <Loader2 className="animate-spin" />}
        Try again
      </Button>
    </div>
  );
}
