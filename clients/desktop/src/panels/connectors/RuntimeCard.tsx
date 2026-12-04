import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { LocalConnector, RuntimeName, RuntimeState } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { RUNTIME_NAME, shortVersion } from "@/lib/connectors";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { ProgressBar } from "@/panels/GithubCloneDialog";
import { Attention, Step } from "./parts";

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

/** Whether a runtime still stands in the way: the Host's answer when it has one, else the connector's. */
export function runtimeWaits(status: Runtimes | null, runtime: RuntimeName, need: string | null): boolean {
  if (status && !status.supported) return false;
  const live = status?.[runtime] ?? null;
  if (live) return live.state !== "ready";
  return need !== null;
}

/**
 * What a local connector's Node or uv needs, as a step: what is missing, with
 * a button that has Zwiim download its own copy, then the download's progress,
 * Resume once it stopped part way, and Try again when it failed. `need` and
 * `found` are from the connector, shown until the Host's own answer arrives.
 * Render it only while `runtimeWaits`.
 */
export function RuntimeStep({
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
  /** The card's first step: its button is the one to press. */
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
  const wanted = live?.need ?? need ?? name;
  const was = live?.found ?? found;
  const failure = live?.state === "missing" ? live.error : null;
  const progress = live && live.done !== null && live.total ? Math.min(100, (live.done / live.total) * 100) : null;
  const variant = primary ? "default" : "outline";
  const failed = error && (
    <p className="text-destructive text-xs" role="alert">
      {error}
    </p>
  );

  if (state === "installing") {
    return (
      <Step title={`Downloading ${name} for Zwiim…`} label={`${name} for local connectors`}>
        <ProgressBar percent={progress} fill="bg-brand" label={amount(live!) || `Downloading ${name}`} />
        {amount(live!) && <p className="text-muted-foreground text-xs tabular-nums">{amount(live!)}</p>}
        {failed}
      </Step>
    );
  }
  if (state === "paused") {
    return (
      <Step
        title={`The ${name} download stopped`}
        detail={live && amount(live) ? `Downloaded ${amount(live)}. Resume carries on from there.` : undefined}
        label={`${name} for local connectors`}
      >
        <Button size="sm" variant={variant} disabled={!online || busy} onClick={() => void install()}>
          {busy && <Loader2 className="animate-spin" />}
          Resume
        </Button>
        {failed}
      </Step>
    );
  }
  return (
    <Step
      title={`Needs ${wanted}${was ? ` (found ${shortVersion(was)})` : ""}`}
      detail="Zwiim can download its own copy. It stays in Zwiim's folder and your PATH is left alone."
      label={`${name} for local connectors`}
    >
      {failure && (
        <p className="text-destructive text-xs" role="alert">
          Couldn't install it: {failure}
        </p>
      )}
      <Button size="sm" variant={variant} disabled={!online || busy} onClick={() => void install()}>
        {busy && <Loader2 className="animate-spin" />}
        {failure ? "Try again" : `Install ${name} for Zwiim`}
      </Button>
      {failed}
    </Step>
  );
}

/**
 * The Node or uv a server about to be added needs, on its own card; nothing
 * once it is ready. Adding doesn't wait for it: the connector starts when it
 * arrives.
 */
export function RuntimeCard({ runtime }: { runtime: RuntimeName }) {
  const { status, set } = useRuntimes();
  if (!status || !runtimeWaits(status, runtime, null)) return null;
  return (
    <Attention label={`${RUNTIME_NAME[runtime]} needed`}>
      <RuntimeStep runtime={runtime} status={status} set={set} primary={false} />
    </Attention>
  );
}

/** A local connector's package install as a step: under way, or why it failed with Try again. Null otherwise. */
export function InstallStep({
  local,
  busy,
  online,
  primary,
  onTryAgain,
}: {
  local: LocalConnector;
  busy: boolean;
  online: boolean;
  primary: boolean;
  onTryAgain(): void;
}) {
  if (local.install === "installing") {
    return (
      <Step
        title={
          <span className="flex items-center gap-2">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            Installing {local.package.name} {local.package.version}…
          </span>
        }
        detail="It starts once the install is done."
      />
    );
  }
  if (local.install !== "failed") return null;
  return (
    <Step
      role="alert"
      title={`Couldn't install ${local.package.name}`}
      detail={`${local.install_error ?? "The install didn't finish."} What it already downloaded is kept.`}
    >
      <Button size="sm" variant={primary ? "default" : "outline"} disabled={!online || busy} onClick={onTryAgain}>
        {busy && <Loader2 className="animate-spin" />}
        Try again
      </Button>
    </Step>
  );
}
