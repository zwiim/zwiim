import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { Compatibility, HostDiagnostics, HostUpdateApply, HostUpdateStatus } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { DESKTOP_CLIENT } from "@/lib/app-info";
import type { DesktopUpdateStatus, NativeBridge } from "@/lib/bridge";
import { errorMessage, updateRequiredMessage, useController, useHost } from "@/lib/host-context";
import { readyTarget, restartIntoUpdate, stopsText, UpdateChoices } from "@/panels/UpdateCard";
import { expectHostRestart, hostPreparedFor, isUnified, restartNow, useRestartPhase } from "@/panels/update-flow";
import { SwitchRow } from "@/settings/rows";

/** While the pane is open, how often the host's update state is read. */
const POLL_MS = 3000;

const COMPAT: Record<Compatibility["status"], string> = {
  compatible: "Compatible",
  limited: "Compatible, some features unavailable",
  update_required: "Update required",
};

const UNSUPPORTED: Record<string, string> = {
  unsigned_build: "This host was not built by the release pipeline, so it does not update itself.",
  invalid_release_key: "This host's release key is invalid, so it cannot verify updates.",
  unsupported_platform: "Updates are not published for this host's platform.",
  unsupervised: "This host was not started by its supervisor, so it cannot switch versions.",
};

const REFUSED: Record<string, string> = {
  release_changed: "The published release changed after this host first saw it, so it was refused.",
  needs_manual_install: "This host is too old to update in place. Install the new version manually.",
  verification: "The release could not be verified and was not used.",
  unsupported_platform: "No build of this release exists for this host's platform.",
};

/** What keeps a restart waiting. Open terminals do not: a restart closes them. */
export function blockersText(b: HostUpdateApply["blockers"]): string {
  const starting = b.starting ?? 0;
  const parts = [
    b.live_turns && `${b.live_turns} running turn${b.live_turns === 1 ? "" : "s"}`,
    b.pending_requests && `${b.pending_requests} waiting request${b.pending_requests === 1 ? "" : "s"}`,
    starting && `${starting} starting agent${starting === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return parts.join(", ");
}

export function mb(bytes: number) {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * Versions and updates: this app's own (through the shell's updater) and the
 * host's (the host updates itself; this only reads its state and asks it to
 * switch). The host's answers are the truth shown here.
 */
export function AboutUpdates({ bridge, remote }: { bridge: NativeBridge; remote: boolean }) {
  const controller = useController();
  const [status, setStatus] = useState<HostUpdateStatus | null>(null);
  // True once the host's answer is in.
  const read = useCallback(
    () => controller.client.request("host.update.status", {}).then((s) => (setStatus(s), true), () => false),
    [controller],
  );
  useEffect(() => {
    void read();
    const t = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(t);
  }, [read]);

  return (
    <>
      {/* One card: this app and its host update together, or each says where it stands. */}
      <section
        className="bg-card flex flex-col gap-3 rounded-card border p-4 text-xs"
        data-setting-id="updates"
        tabIndex={-1}
      >
        {status && isUnified(status, remote) ? (
          <ZwiimSection bridge={bridge} host={status} refresh={read} />
        ) : (
          <>
            <DesktopSection bridge={bridge} remote={remote} />
            <HostSection remote={remote} status={status} setStatus={setStatus} />
          </>
        )}
      </section>
      <BetaUpdatesToggle bridge={bridge} remote={remote} />
    </>
  );
}

function DesktopSection({ bridge, remote }: { bridge: NativeBridge; remote: boolean }) {
  const controller = useController();
  const updates = bridge.updates;
  const [status, setStatus] = useState<DesktopUpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The button clicked, until its call answers.
  const [pending, setPending] = useState<"check" | "install" | "restart" | null>(null);

  useEffect(() => {
    if (!updates) return;
    let stop = false;
    const read = () => updates.status().then((s) => !stop && setStatus(s), () => {});
    void read();
    const t = setInterval(read, 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [updates]);

  const run = (label: "check" | "install" | "restart", f: () => Promise<DesktopUpdateStatus | void>) => {
    setError(null);
    setPending(label);
    f()
      .then(
        (s) => s && setStatus(s),
        (e) => setError(errorMessage(e)),
      )
      .finally(() => setPending(null));
  };

  const a = status?.activity;
  return (
    <section className="flex flex-col gap-1.5" data-testid="about-desktop">
      <div className="flex items-center gap-2">
        <span className="text-ui font-medium">Zwiim Desktop</span>
        <span className="text-muted-foreground font-mono">{status?.version ?? DESKTOP_CLIENT.version}</span>
      </div>
      {!updates ? null : !status ? null : !status.supported ? (
        <p className="text-muted-foreground">This build was not made by the release pipeline, so it does not update itself.</p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground min-w-0 flex-1">
              {a?.state === "checking" && "Checking for updates…"}
              {a?.state === "up_to_date" && "Up to date."}
              {a?.state === "available" && `Version ${a.version} is available.`}
              {a?.state === "downloading" &&
                `Downloading ${a.version}… ${mb(a.downloaded)}${a.total ? ` of ${mb(a.total)}` : ""}`}
              {a?.state === "ready" && `Version ${a.version} is installed. Restarting finishes it for this app and its host.`}
              {a?.state === "failed" && <span className="text-destructive">{a.message}</span>}
            </span>
            {/* The update button is always there: busy while it checks or downloads. */}
            {a?.state !== "available" && a?.state !== "ready" && (
              <Button
                size="xs"
                variant="outline"
                disabled={pending !== null || a?.state === "checking" || a?.state === "downloading"}
                onClick={() => run("check", () => updates.check())}
              >
                {(pending === "check" || a?.state === "checking") && <Loader2 className="animate-spin" />}
                {a?.state === "downloading" ? "Downloading…" : "Check for updates"}
              </Button>
            )}
            {a?.state === "available" && (
              <Button size="xs" variant="brand" disabled={pending !== null} onClick={() => run("install", () => updates.install())}>
                {pending === "install" && <Loader2 className="animate-spin" />}
                Download and install
              </Button>
            )}
            {a?.state === "ready" && (
              <Button size="xs" variant="brand" disabled={pending !== null} onClick={() => run("restart", () => restartIntoUpdate(controller, updates, remote))}>
                {pending === "restart" && <Loader2 className="animate-spin" />}
                Restart to update
              </Button>
            )}
          </div>
          {a?.state === "available" && a.notes && (
            <p className="text-muted-foreground line-clamp-4 whitespace-pre-wrap">{a.notes}</p>
          )}
        </>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * This app and the host on this computer, as one: they update together, so
 * this is one box with one check and one Update. The host's facts are read-only
 * lines; what it needs to restart is asked with the same choices as the card.
 */
function ZwiimSection({
  bridge,
  host,
  refresh,
}: {
  bridge: NativeBridge;
  host: HostUpdateStatus;
  refresh(): Promise<boolean>;
}) {
  const controller = useController();
  const updates = bridge.updates;
  const hello = useHost((s) => s.host);
  const compat = useHost((s) => s.connection.compat);
  const phase = useRestartPhase();
  const [status, setStatus] = useState<DesktopUpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The button clicked, until its call answers.
  const [pending, setPending] = useState<"check" | "install" | "restart" | null>(null);

  useEffect(() => {
    if (!updates) return;
    let stop = false;
    const read = () => updates.status().then((s) => !stop && setStatus(s), () => {});
    void read();
    const t = setInterval(read, 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [updates]);

  const run = (label: "check" | "install" | "restart", f: () => Promise<DesktopUpdateStatus | void>) => {
    setError(null);
    setPending(label);
    f()
      .then(
        (s) => s && setStatus(s),
        (e) => setError(errorMessage(e)),
      )
      .finally(() => setPending(null));
  };

  const a = status?.activity;
  const desktopVersion = status?.version ?? DESKTOP_CLIENT.version;
  const last = host.last_result;
  const installed = updates && a?.state === "ready" ? a : null;
  // Installing this app's update stages the host that comes with it: read again,
  // and only then say whether the host is ready, so a stale answer cannot send
  // this app off alone.
  const installedVersion = installed?.version;
  const [readFor, setReadFor] = useState<string | null>(null);
  useEffect(() => {
    if (!installedVersion) return;
    let stop = false;
    void refresh().then((ok) => ok && !stop && setReadFor(installedVersion));
    return () => {
      stop = true;
    };
  }, [installedVersion, refresh]);
  const ready = installed && readFor === installed.version ? installed : null;
  // Restarting is under way, or waits for agents or for the user; else a ready update.
  const target =
    phase.kind !== "idle" && phase.target.host
      ? phase.target
      : ready && hostPreparedFor(host, ready.version)
        ? readyTarget(host, updates!, ready.version)
        : null;
  const hostNotes = host.available?.notes;
  return (
    <section className="flex flex-col gap-1.5" data-testid="about-zwiim">
      <div className="flex items-center gap-2">
        <span className="text-ui font-medium">Zwiim</span>
        <span className="text-muted-foreground font-mono" data-testid="about-versions">
          {desktopVersion === host.version ? desktopVersion : `Desktop ${desktopVersion} · Host ${host.version}`}
        </span>
      </div>
      <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt>Protocol</dt>
        <dd className="font-mono">{hello ? `${hello.protocol} · revision ${hello.revision ?? 0}` : "—"}</dd>
        <dt>Compatibility</dt>
        <dd data-testid="about-compat">{compat ? COMPAT[compat.status] : "—"}</dd>
        <dt>Channel</dt>
        <dd className="font-mono">{host.channel}</dd>
      </dl>
      {compat?.status === "update_required" && <p className="text-muted-foreground">{updateRequiredMessage(compat, false)}</p>}
      {compat?.status === "limited" && (
        <p className="text-muted-foreground">
          Not available on this host: <span className="font-mono">{compat.missing.join(", ")}</span>
        </p>
      )}
      {!host.supported && (
        <p className="text-muted-foreground" data-testid="host-update-unsupported">
          {UNSUPPORTED[host.unsupported_reason ?? ""] ?? "This host does not update itself."}
        </p>
      )}
      {host.trial && (
        <p className="text-muted-foreground" data-testid="host-update-trial">
          Checking version {host.trial.version} after the update. If it fails, the host returns to {host.trial.from}.
        </p>
      )}
      {last?.outcome === "rolled_back" && !host.trial && (
        <p className="text-destructive" data-testid="host-update-rolled-back">
          The update to {last.version} failed, so the host went back to {last.from}.
          {last.reason ? ` ${last.reason}` : ""}
        </p>
      )}
      {!updates ? null : !status ? null : !status.supported ? (
        <p className="text-muted-foreground">This build was not made by the release pipeline, so it does not update itself.</p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground min-w-0 flex-1">
              {a?.state === "checking" && "Checking for updates…"}
              {a?.state === "up_to_date" && "Up to date."}
              {a?.state === "available" && `Version ${a.version} is available.`}
              {a?.state === "downloading" &&
                `Downloading ${a.version}… ${mb(a.downloaded)}${a.total ? ` of ${mb(a.total)}` : ""}`}
              {a?.state === "failed" && "Couldn't reach the update server. Check your connection and try again."}
            </span>
            {/* The update button is always there: busy while it checks or downloads. */}
            {a?.state !== "available" && a?.state !== "ready" && (
              <Button
                size="xs"
                variant="outline"
                disabled={pending !== null || a?.state === "checking" || a?.state === "downloading"}
                onClick={() => run("check", () => updates.check())}
              >
                {(pending === "check" || a?.state === "checking") && <Loader2 className="animate-spin" />}
                {a?.state === "downloading" ? "Downloading…" : "Check for updates"}
              </Button>
            )}
            {a?.state === "available" && (
              <Button size="xs" variant="brand" disabled={pending !== null} onClick={() => run("install", () => updates.install())}>
                {pending === "install" && <Loader2 className="animate-spin" />}
                Update
              </Button>
            )}
          </div>
          {a?.state === "failed" && <p className="text-muted-foreground font-mono break-words">{a.message}</p>}
          {a?.state === "available" && a.notes && (
            <p className="text-muted-foreground line-clamp-4 whitespace-pre-wrap">{a.notes}</p>
          )}
        </>
      )}
      {target ? (
        <UpdateChoices
          target={target}
          blockers={host.blockers ?? null}
          detail={`Zwiim ${target.version} is ready. This app and its host update together. ${stopsText(host.blockers ?? null)} Sessions and workspaces are kept.`}
        />
      ) : (
        ready && (
          <div className="flex flex-col gap-1.5">
            <p className="text-muted-foreground">
              {`Zwiim ${ready.version} is downloaded for this app, but its host couldn't be prepared (it stays on ${host.version}). Restart to update this app.`}
            </p>
            <div>
              <Button
                size="xs"
                variant="brand"
                disabled={pending !== null || phase.kind === "restarting"}
                onClick={() => run("restart", () => restartNow(controller, readyTarget(host, updates!, ready.version)))}
              >
                {pending === "restart" && <Loader2 className="animate-spin" />}
                Restart to update
              </Button>
            </div>
          </div>
        )
      )}
      {hostNotes && hostNotes !== (a?.state === "available" ? a.notes : null) && (
        <p className="text-muted-foreground line-clamp-6 whitespace-pre-wrap" data-testid="host-update-notes">
          {hostNotes}
        </p>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function HostSection({
  remote,
  status,
  setStatus,
}: {
  remote: boolean;
  status: HostUpdateStatus | null;
  setStatus(status: HostUpdateStatus): void;
}) {
  const controller = useController();
  const hello = useHost((s) => s.host);
  const compat = useHost((s) => s.connection.compat);
  const [applied, setApplied] = useState<HostUpdateApply | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(label: string, f: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const check = () =>
    run("check", async () => {
      setStatus(await controller.client.request("host.update.check", {}));
    });
  const apply = (mode: "when_idle" | "now") =>
    run(`apply:${mode}`, async () => {
      expectHostRestart();
      setApplied(await controller.client.request("host.update.apply", { mode }));
    });

  const s = status;
  const last = s?.last_result;
  const failed = s?.activity.state === "failed" ? s.activity : null;
  return (
    <section className="flex flex-col gap-1.5 border-t pt-3" data-testid="about-host">
      <div className="flex items-center gap-2">
        <span className="text-ui font-medium">{remote ? "Host" : "Host on this computer"}</span>
        <span className="text-muted-foreground font-mono">{hello?.version ?? "—"}</span>
      </div>
      <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt>Protocol</dt>
        <dd className="font-mono">
          {hello ? `${hello.protocol} · revision ${hello.revision ?? 0}` : "—"}
        </dd>
        <dt>Compatibility</dt>
        <dd data-testid="about-compat">{compat ? COMPAT[compat.status] : "—"}</dd>
        {s && (
          <>
            <dt>Channel</dt>
            <dd className="font-mono">{s.channel}</dd>
          </>
        )}
      </dl>
      {compat?.status === "update_required" && (
        <p className="text-muted-foreground">{updateRequiredMessage(compat, remote)}</p>
      )}
      {compat?.status === "limited" && (
        <p className="text-muted-foreground">
          Not available on this host: <span className="font-mono">{compat.missing.join(", ")}</span>
        </p>
      )}
      {s && !s.supported && (
        <p className="text-muted-foreground" data-testid="host-update-unsupported">
          {UNSUPPORTED[s.unsupported_reason ?? ""] ?? "This host does not update itself."}
        </p>
      )}
      {s?.trial && (
        <p className="text-muted-foreground" data-testid="host-update-trial">
          Checking version {s.trial.version} after the update. If it fails, the host returns to {s.trial.from}.
        </p>
      )}
      {last?.outcome === "rolled_back" && !s?.trial && (
        <p className="text-destructive" data-testid="host-update-rolled-back">
          The update to {last.version} failed, so the host went back to {last.from}.
          {last.reason ? ` ${last.reason}` : ""}
        </p>
      )}
      {s?.supported && (
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground min-w-0 flex-1" data-testid="host-update-state">
            {s.staged
              ? `Version ${s.staged.version} is ready. Restarting the host finishes the update; sessions and workspaces are kept.`
              : s.activity.state === "checking"
                ? "Checking for updates…"
                : s.activity.state === "downloading"
                  ? `Downloading ${s.activity.version}…`
                  : s.available
                    ? s.bundled_with_desktop
                      ? `Version ${s.available.version} is available. It comes with the next Desktop update.`
                      : `Version ${s.available.version} is available.`
                    : s.last_checked
                      ? "Up to date."
                      : null}
          </span>
          {s.staged ? (
            <Button size="xs" variant="brand" disabled={busy !== null} onClick={() => void apply("when_idle")}>
              {busy === "apply:when_idle" && <Loader2 className="animate-spin" />}
              {busy === "apply:when_idle" ? "Restarting…" : "Restart host"}
            </Button>
          ) : (
            <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => void check()}>
              {busy === "check" && <Loader2 className="animate-spin" />}
              {busy === "check" ? "Checking…" : "Check for updates"}
            </Button>
          )}
        </div>
      )}
      {(s?.staged || s?.available) && s.available?.notes && (
        <p className="text-muted-foreground line-clamp-6 whitespace-pre-wrap" data-testid="host-update-notes">
          {s.available.notes}
        </p>
      )}
      {failed && (
        <p className="text-muted-foreground break-words">
          {REFUSED[failed.reason] ?? "The last update check failed."} <span className="font-mono">{failed.message}</span>
        </p>
      )}
      {applied?.state === "restart_pending" && (
        <div className="flex items-center gap-2" data-testid="host-update-pending">
          <span className="text-muted-foreground min-w-0 flex-1">
            The host restarts when {blockersText(applied.blockers) || "its work"} finishes.
          </span>
          <Button size="xs" variant="destructive" disabled={busy !== null} onClick={() => void apply("now")}>
            {busy === "apply:now" && <Loader2 className="animate-spin" />}
            Restart now
          </Button>
        </div>
      )}
      {applied?.state === "restart_pending" && (
        <p className="text-muted-foreground">Restarting now stops running turns and closes terminals.</p>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * Beta updates: this app's channel and, on this computer, the host's, set
 * together so the host Desktop brings matches. A remote host keeps its own
 * channel; only its operator can change it.
 */
function BetaUpdatesToggle({ bridge, remote }: { bridge: NativeBridge; remote: boolean }) {
  const updates = bridge.updates;
  const controller = useController();
  const hostCan = useHost((s) => !remote && (s.host?.capabilities ?? []).includes("host.update.channel"));
  const [channel, setChannel] = useState<DesktopUpdateStatus["channel"] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!updates) return;
    let stop = false;
    void (async () => {
      const mine = (await updates.status()).channel;
      // The host on this computer is the truth: follow it if they differ.
      const host = hostCan
        ? (await controller.client.request("host.update.status", {}).catch(() => null))?.channel
        : undefined;
      const next = host && host !== mine ? (await updates.setChannel(host)).channel : mine;
      if (!stop) setChannel(next);
    })().catch(() => {});
    return () => {
      stop = true;
    };
  }, [updates, controller, hostCan]);

  if (!updates || channel === null) return null;
  const set = async (next: DesktopUpdateStatus["channel"]) => {
    setBusy(true);
    try {
      if (hostCan) await controller.client.request("host.update.set_channel", { channel: next });
      setChannel((await updates.setChannel(next)).channel);
      void updates.check().catch(() => {});
      if (hostCan) void controller.client.request("host.update.check", {}).catch(() => {});
    } finally {
      setBusy(false);
    }
  };
  return (
    <SwitchRow
      setting={{
        id: "beta-updates",
        title: "Get beta updates",
        description:
          "New features a week or two early, with rough edges. " +
          (remote ? "Applies to this app; the host keeps its own setting. " : "Applies to this app and its host. ") +
          "Turning it off keeps the version you have until a newer stable one ships.",
      }}
      testId="beta-updates"
      checked={channel === "beta"}
      disabled={busy}
      onChange={(on) => set(on ? "beta" : "stable")}
    />
  );
}

const SCHEMA: Record<HostDiagnostics["database"]["schema"]["state"], string> = {
  fresh: "new",
  current: "up to date",
  pending: "migrations pending",
  newer: "from a newer version",
};

function adapterText(a: HostDiagnostics["adapters"][string]): string {
  if (!a.installed) return a.setup.state === "installing" ? "setting up" : "not installed";
  const health = a.healthy === null ? "not checked yet" : a.healthy ? "healthy" : "unhealthy";
  return `${a.version ?? "?"} · ${health}${a.authenticated ? "" : " · not signed in"}`;
}

/**
 * What support needs, on request: the host's own report (versions, protocol,
 * adapters, update and migration state; it never includes secrets) and this
 * app's version. Copied as JSON.
 */
export function DiagnosticsSection({ bridge }: { bridge: NativeBridge }) {
  const controller = useController();
  const [d, setD] = useState<HostDiagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const load = () => {
    setError(null);
    controller.client.request("host.diagnostics", {}).then(setD, (e) => setError(errorMessage(e)));
  };
  const copy = async () => {
    const desktop = await bridge.updates?.status().catch(() => null);
    const report = {
      desktop: { version: desktop?.version ?? DESKTOP_CLIENT.version, updates: desktop?.activity ?? null },
      host: d,
    };
    await navigator.clipboard?.writeText(JSON.stringify(report, null, 2));
    setCopied(true);
  };

  return (
    <section
      className="flex flex-col gap-2 py-3"
      data-testid="about-diagnostics"
      data-setting-id="diagnostics"
      tabIndex={-1}
    >
      <div className="flex items-center gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-ui">Diagnostics</span>
          <span className="text-muted-foreground text-xs">
            Versions and the host&apos;s state, for a bug report. No keys or chat text.
          </span>
        </div>
        {d ? (
          <Button size="xs" variant="outline" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy"}
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={load}>
            Show
          </Button>
        )}
      </div>
      {d && (
        <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          <dt>Host</dt>
          <dd className="font-mono">
            {d.version} · {d.target ?? "unknown platform"} · {d.channel}
          </dd>
          <dt>Protocol</dt>
          <dd className="font-mono">
            revision {d.protocol.revision} · clients from {d.protocol.min_client_revision}
          </dd>
          {Object.entries(d.adapters).map(([name, a]) => (
            <div key={name} className="contents">
              <dt className="capitalize">{name}</dt>
              <dd className="font-mono" data-testid={`diagnostics-adapter-${name}`}>
                {adapterText(a)}
              </dd>
            </div>
          ))}
          <dt>Updates</dt>
          <dd>
            {d.update.trial
              ? `on trial: ${d.update.trial.version}`
              : d.update.last_result
                ? `${d.update.last_result.outcome === "rolled_back" ? "rolled back from" : "updated to"} ${d.update.last_result.version}`
                : d.update.supported
                  ? "no updates applied yet"
                  : "not updated by itself"}
          </dd>
          <dt>Database</dt>
          <dd data-testid="diagnostics-database">
            {SCHEMA[d.database.schema.state]} · {d.database.migrations_known} migrations
            {d.database.applied_at_start ? ` · ${d.database.applied_at_start} applied at start` : ""}
            {` · ${d.database.snapshots} snapshot${d.database.snapshots === 1 ? "" : "s"}`}
          </dd>
        </dl>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
