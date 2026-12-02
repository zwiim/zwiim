import { useCallback, useEffect, useState } from "react";
import { Check, Link, Loader2, Plus, Share } from "lucide-react";
import { renderSVG } from "uqr";
import { pairingLink, type BrowserAccess, type CloudStatus, type DeviceInfo, type KeyPairingInvitation, type LanStatus } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { NativeBridge } from "@/lib/bridge";
import { errorMessage, useController, useOnline } from "@/lib/host-context";
import { zoom } from "@/lib/prefs";
import { enableRemoteAccess } from "@/lib/remote";
import { cn } from "@/lib/utils";
import { FieldError, SettingGroup, SwitchRow, useChange } from "@/settings/rows";

/** While a pairing code shows, how often to look for the device it paired. */
const POLL_MS = 2000;
/** How long Copy says "Copied". */
const COPIED_MS = 1500;

/** What a device may do with this Mac's browser (browser design 7.6). */
const BROWSER_ACCESS: { value: BrowserAccess; label: string }[] = [
  { value: "none", label: "Browser: off" },
  { value: "view", label: "Browser: watch" },
  { value: "control", label: "Browser: watch and steer" },
];

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

/**
 * This computer's host: its link to Zwiim Cloud and its local network
 * access, the devices it trusts, and pairing another one with an inline QR and
 * its countdown. Local authority only — a remote window never shows it.
 */
export function DevicesSettings({ bridge }: { bridge: NativeBridge }) {
  const controller = useController();
  const online = useOnline();
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [invite, setInvite] = useState<KeyPairingInvitation | null>(null);
  const [paired, setPaired] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const { devices } = await controller.client.request("device.list", {});
    setDevices(devices);
    return devices;
  }, [controller]);

  useEffect(() => {
    refresh().catch((e) => setError(errorMessage(e)));
  }, [refresh]);

  // A code is showing: watch for the device that uses it.
  useEffect(() => {
    if (!invite) return;
    const before = new Set((devices ?? []).filter((d) => d.status === "trusted").map((d) => d.device_id));
    const t = setInterval(() => {
      refresh().then(
        (now) => {
          const fresh = now.find((d) => d.status === "trusted" && !before.has(d.device_id));
          if (fresh) {
            setPaired(fresh.device_name);
            setInvite(null);
          }
        },
        () => {},
      );
    }, POLL_MS);
    return () => clearInterval(t);
    // Only a new invitation restarts the watch.
  }, [invite, refresh]);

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

  const pairDevice = () =>
    run("invite", async () => {
      setPaired(null);
      setInvite(await controller.client.request("device.pair_invite", {}));
    });

  /** Resolves once the Host took it, or rejects with why, which the device's own row shows. */
  const setBrowserAccess = async (d: DeviceInfo, browser_access: BrowserAccess) => {
    setBusy(`browser:${d.device_id}`);
    try {
      await controller.client.request("device.update", { device_id: d.device_id, browser_access });
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const revoke = (d: DeviceInfo) =>
    run(`revoke:${d.device_id}`, async () => {
      await controller.client.request("device.revoke", { device_id: d.device_id });
      await refresh();
    });

  return (
    <>
      <SettingGroup title="How your devices reach this Mac" />
      <RemoteAccess bridge={bridge} />
      <LanAccess />
      <SettingGroup title="Paired devices" />
      {invite && (
        <PairingCode
          invite={invite}
          share={bridge.pairLinks?.share}
          onExpired={() => setInvite(null)}
          onCancel={() => setInvite(null)}
        />
      )}
      {paired && (
        <p className="text-done py-2 text-xs" role="status">
          Paired {paired}.
        </p>
      )}
      <section className="flex flex-col" data-setting-id="paired-devices" tabIndex={-1}>
        {devices === null ? (
          // A list that failed to load says so below, with Try again, instead of spinning.
          !error && <Loader2 className="text-muted-foreground my-3 size-4 animate-spin" />
        ) : devices.length === 0 ? (
          <p className="text-muted-foreground py-3 text-xs">
            No devices yet. Pair one to reach this Mac from your phone or another computer.
          </p>
        ) : (
          <ul className="flex flex-col" data-testid="devices">
            {devices.map((d) => (
              <DeviceRow
                key={d.device_id}
                device={d}
                disabled={!online || busy !== null}
                revoking={busy === `revoke:${d.device_id}`}
                onAccess={(v) => setBrowserAccess(d, v)}
                onRevoke={() => void revoke(d)}
              />
            ))}
          </ul>
        )}
      </section>
      {!invite && (
        <div className="py-2" data-setting-id="pair-device" tabIndex={-1}>
          <Button size="sm" variant="ghost" disabled={!online || busy !== null} onClick={() => void pairDevice()}>
            {busy === "invite" ? <Loader2 className="animate-spin" /> : <Plus />}
            Pair a device
          </Button>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2">
          <FieldError error={error} className="min-w-0 flex-1" />
          {devices === null && (
            <Button
              size="xs"
              variant="ghost"
              disabled={!online}
              onClick={() => {
                setError(null);
                refresh().catch((e) => setError(errorMessage(e)));
              }}
            >
              Try again
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** One paired device: its browser access (saved as chosen, a refusal said under it) and Revoke. */
function DeviceRow({
  device: d,
  disabled,
  revoking,
  onAccess,
  onRevoke,
}: {
  device: DeviceInfo;
  disabled: boolean;
  revoking: boolean;
  onAccess(access: BrowserAccess): Promise<void>;
  onRevoke(): void;
}) {
  const [error, run] = useChange();
  return (
    <li className="flex flex-col gap-1 border-b py-3 last:border-b-0" data-testid={`device-${d.device_id}`}>
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-ui truncate">{d.device_name}</span>
          <span className="text-muted-foreground truncate text-xs">
            {d.status === "revoked"
              ? `Revoked ${when(d.revoked_at)}`
              : `Paired ${when(d.paired_at)} · last seen ${when(d.last_seen_at)}`}
          </span>
        </div>
        {d.status === "trusted" && (
          <div className="w-48 shrink-0" title="Its sessions' tabs only; your own tabs stay on this Mac">
            <Select
              label={`What ${d.device_name} may do with this Mac's browser`}
              value={d.browser_access}
              disabled={disabled}
              options={BROWSER_ACCESS}
              onChange={(v) => run(() => onAccess(v))}
            />
          </div>
        )}
        {d.status === "trusted" && (
          <Button
            size="sm"
            variant="destructive"
            disabled={disabled}
            title="The device is disconnected now and cannot reconnect until paired again"
            onClick={onRevoke}
          >
            {revoking && <Loader2 className="animate-spin" />}
            {revoking ? "Revoking…" : "Revoke"}
          </Button>
        )}
      </div>
      <FieldError error={error} className="text-right" />
    </li>
  );
}

/**
 * The host's pairing QR: its id, its static key and a one-time code — no
 * address, nothing reusable. A phone scans it; another computer gets the same
 * invitation as a `zwiim://` link (copied, or shared through AirDrop or a
 * message), which opens Zwiim there and pairs.
 */
function PairingCode({
  invite,
  share,
  onExpired,
  onCancel,
}: {
  invite: KeyPairingInvitation;
  /** The system share sheet, where there is one. */
  share?: NonNullable<NativeBridge["pairLinks"]>["share"];
  onExpired(): void;
  onCancel(): void;
}) {
  const text = JSON.stringify(invite);
  const link = pairingLink(invite);
  const [shareError, setShareError] = useState<string | null>(null);
  const expires = Date.parse(invite.expires_at);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied]);
  const left = Math.max(0, Math.ceil((expires - now) / 1000));
  useEffect(() => {
    if (left === 0) onExpired();
  }, [left, onExpired]);
  return (
    <div
      className="flex items-start gap-4 border-b py-3"
      data-testid="pairing-code"
      data-setting-id="pair-device"
      tabIndex={-1}
    >
      <div
        className="size-36 shrink-0 rounded-control bg-white p-1 [&_svg]:size-full"
        role="img"
        aria-label="Pairing QR code"
        dangerouslySetInnerHTML={{ __html: renderSVG(text, { border: 1 }) }}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="text-ui font-medium">Scan with the Zwiim app on your phone</span>
        <span className="text-muted-foreground text-xs">
          In Zwiim, tap Scan pairing code. Expires in{" "}
          <span className="font-mono tabular-nums" aria-hidden>
            {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
          </span>
          <span className="sr-only">{spokenLeft(left)}</span>.
        </span>
        {/* Said once a minute, not every second. */}
        <span className="sr-only" aria-live="polite" data-testid="pairing-announce">
          {`Pairing code expires in ${spokenLeft(left)}.`}
        </span>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title="On another computer, open the link, or paste it into Pair a Mac."
            onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}
          >
            {copied ? <Check /> : <Link />} {copied ? "Copied" : "Copy link"}
          </Button>
          {share && (
            <Button
              size="sm"
              variant="ghost"
              title="Send the link to another computer with AirDrop, Messages or Mail."
              onClick={(e) => {
                // The sheet opens below the button, in the window's points.
                const r = e.currentTarget.getBoundingClientRect();
                const z = zoom();
                setShareError(null);
                share(link, { x: r.x * z, y: r.y * z, width: r.width * z, height: r.height * z }).catch((err) =>
                  setShareError(errorMessage(err)),
                );
              }}
            >
              <Share /> Share
            </Button>
          )}
        </div>
        <span className="text-muted-foreground text-xs">
          On another computer, the link opens Zwiim and pairs. It works once, before the time above runs out.
        </span>
        <FieldError error={shareError} />
        <code hidden data-testid="pairing-text">
          {text}
        </code>
      </div>
    </div>
  );
}

/** What is left before a code expires, as said aloud: in minutes, then the last half minute. */
export function spokenLeft(seconds: number): string {
  if (seconds > 60) return `${Math.ceil(seconds / 60)} minutes`;
  if (seconds > 30) return "1 minute";
  return "less than 30 seconds";
}

/** Whether other devices can reach this host through Zwiim Cloud, and turning it on. */
function RemoteAccess({ bridge }: { bridge: NativeBridge }) {
  const controller = useController();
  const online = useOnline();
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [account, setAccount] = useState<{ signedIn: boolean; cloudUrl: string | null } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    controller.client.request("cloud.status", {}).then(setStatus, (e) => setError(errorMessage(e)));
    bridge.accountStatus().then(
      (s) => setAccount({ signedIn: Boolean(s.account), cloudUrl: (bridge.remote && s.cloud_url) || null }),
      () => setAccount({ signedIn: false, cloudUrl: null }),
    );
  }, [controller, bridge]);

  async function enable() {
    const remote = bridge.remote;
    if (!remote || !account?.cloudUrl) return;
    setPending(true);
    setError(null);
    try {
      setStatus(await enableRemoteAccess(remote, account.cloudUrl, controller.client));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }

  if (!status || !account) return null;
  if (!status.enrolled && !account.cloudUrl) return null;
  // Enabled on another Cloud than this app uses (e.g. its URL changed).
  const elsewhere = status.enrolled && account.signedIn && account.cloudUrl && status.cloud_url !== account.cloudUrl;
  const connection = {
    not_enrolled: "Off",
    connecting: "Connecting",
    online: "On",
    offline: "Offline — reconnecting",
  }[status.connection];
  return (
    <div className="flex flex-col gap-1.5 border-b py-3" data-testid="remote-access" data-setting-id="remote-access" tabIndex={-1}>
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-ui">Remote access</span>
          <span className="text-muted-foreground text-xs">Through Zwiim Cloud&apos;s encrypted relay, from anywhere.</span>
        </div>
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <span
            className={cn("size-2 rounded-full", status.connection === "online" ? "bg-done" : "bg-faint")}
            aria-hidden
          />
          {connection}
        </span>
        {!status.enrolled && account.signedIn && (
          <Button size="sm" variant="outline" disabled={pending || !online} onClick={() => void enable()}>
            {pending && <Loader2 className="animate-spin" />}
            {pending ? "Enabling…" : "Enable"}
          </Button>
        )}
        {elsewhere && (
          <Button size="sm" variant="outline" disabled={pending || !online} onClick={() => void enable()}>
            {pending && <Loader2 className="animate-spin" />}
            {pending ? "Moving…" : "Move to this Cloud"}
          </Button>
        )}
      </div>
      {elsewhere && (
        <p className="text-muted-foreground text-xs break-words">
          Enabled on {status.cloud_url}; this app uses {account.cloudUrl}.
        </p>
      )}
      {!status.enrolled && !account.signedIn && (
        <p className="text-muted-foreground text-xs">Sign in to let your other devices reach this Mac.</p>
      )}
      {status.enrolled && status.last_error && status.connection !== "online" && (
        <p className="text-muted-foreground text-xs break-words">{status.last_error}</p>
      )}
      <FieldError error={error} />
    </div>
  );
}

/**
 * Whether paired devices on this network can connect to this host directly,
 * without Zwiim Cloud. They are the same devices, with the same pairing, as
 * through the Cloud; nothing else is accepted.
 */
function LanAccess() {
  const controller = useController();
  const online = useOnline();
  const [status, setStatus] = useState<LanStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // A host without local network access says nothing here.
    controller.client.request("lan.status", {}).then(setStatus, () => setStatus(null));
  }, [controller]);

  async function set(enabled: boolean) {
    setPending(true);
    setError(null);
    try {
      setStatus(await controller.client.request("lan.set", { enabled }));
    } catch (e) {
      setError(errorMessage(e));
      throw e;
    } finally {
      setPending(false);
    }
  }

  if (!status) return null;
  const state = !status.enabled ? "Off" : status.listening ? `On · port ${status.port}` : "Not listening";
  return (
    <div data-testid="lan-access">
      <SwitchRow
        setting={{
          id: "lan-access",
          title: "Local network",
          description: `Paired devices on this network connect directly, without Zwiim Cloud. ${state}.`,
        }}
        checked={status.enabled}
        disabled={pending || !online}
        error={error}
        below={
          status.enabled && status.last_error ? (
            <p className="text-muted-foreground text-xs break-words">{status.last_error}</p>
          ) : undefined
        }
        onChange={(enabled) => set(enabled)}
      />
    </div>
  );
}
