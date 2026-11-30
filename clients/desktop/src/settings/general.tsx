// The General page's own settings: how finished turns read, and what this
// computer's host does while nobody has the app open.

import { useEffect, useState } from "react";
import { reachability, type KeepAwakeMode, type KeepAwakeStatus, type Reachability } from "@zwiim/sdk";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import type { HostLoginStatus, NativeBridge } from "@/lib/bridge";
import { errorMessage, useController, useHost } from "@/lib/host-context";
import { foldFinishedTurns, rememberFoldFinishedTurns } from "@/lib/prefs";
import { usePref } from "@/lib/use-pref";
import { cn } from "@/lib/utils";
import type { SettingMeta } from "@/settings/registry";
import { SettingRow, SwitchRow, useChange } from "@/settings/rows";

/** Whether a finished turn's work starts folded under its one line. */
export function FoldFinishedTurnsToggle({ setting }: { setting: SettingMeta }) {
  const on = usePref(foldFinishedTurns);
  return <SwitchRow setting={setting} testId="fold-finished-turns" checked={on} onChange={rememberFoldFinishedTurns} />;
}

/** Whether the host on this computer starts at login. Hidden where it cannot. */
export function HostLoginToggle({ bridge, setting }: { bridge: NativeBridge; setting: SettingMeta }) {
  const login = bridge.hostLogin;
  const [status, setStatus] = useState<HostLoginStatus | null>(null);
  useEffect(() => {
    login?.status().then(setStatus, () => {});
  }, [login]);
  if (!login || !status?.supported) return null;
  return (
    <SwitchRow
      setting={setting}
      testId="host-login"
      checked={status.enabled}
      onChange={(enabled) => login.set(enabled).then(setStatus)}
    />
  );
}

const MODES: { value: KeepAwakeMode; label: string }[] = [
  { value: "always", label: "Always" },
  { value: "while_working", label: "While agents work" },
  { value: "off", label: "Never" },
];

const WARNINGS: Record<KeepAwakeStatus["warnings"][number], string> = {
  lid_close_will_sleep: "Closing the lid will still sleep this Mac",
  on_battery_will_drain: "Running on battery: this drains it",
};

/** What the host is doing about sleep right now, and the dot that goes with it. */
const REACHABILITY: Record<Exclude<Reachability, "unsupported">, { text: string; dot: string }> = {
  off: { text: "This Mac sleeps as usual", dot: "bg-faint" },
  low_battery: { text: "Will sleep: battery below 10%", dot: "bg-faint" },
  on_battery: { text: "Will sleep: on battery", dot: "bg-faint" },
  thermal: { text: "Will sleep: Mac is too hot", dot: "bg-faint" },
  held: { text: "Reachable: holding awake", dot: "bg-done" },
  while_working: { text: "Reachable while agents work", dot: "bg-faint" },
  not_held: { text: "Could not keep this Mac awake", dot: "bg-faint" },
};

/**
 * This computer's host keeps the Mac awake so phones can still reach it,
 * and says plainly when it will sleep anyway. Follows the host feed while open.
 */
export function KeepReachable({ bridge, setting }: { bridge: NativeBridge; setting: SettingMeta }) {
  const controller = useController();
  const fed = useHost((s) => s.keepAwake);
  const [status, setStatus] = useState<KeepAwakeStatus | null>(fed);
  const [error, run] = useChange();
  useEffect(() => {
    if (fed) setStatus(fed);
  }, [fed]);
  useEffect(() => {
    // A Host that has not fed the status yet (or never will) is asked once.
    if (controller.store.getState().keepAwake) return;
    controller.client.request("host.keep_awake.status", {}).then(setStatus, () => {});
  }, [controller]);
  if (!status?.supported) return null;
  const send = (patch: Partial<{ mode: KeepAwakeMode; on_battery: boolean; lid_closed: boolean }>) =>
    run(() => controller.client.request("host.keep_awake.set", patch).then(setStatus));
  const now = REACHABILITY[reachability(status) as Exclude<Reachability, "unsupported">];
  return (
    <SettingRow
      setting={setting}
      error={error}
      below={
        <div className="flex flex-col gap-2 pl-3">
          <label className="flex items-center gap-3">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-ui">Also on battery</span>
              <span className="text-muted-foreground text-xs">Stops below 10%</span>
            </span>
            <Switch
              label="Also on battery"
              testId="keep-awake-battery"
              checked={status.on_battery}
              disabled={status.mode === "off"}
              onChange={(on_battery) => send({ on_battery })}
            />
          </label>
          <LidClosed
            status={status}
            bridge={bridge}
            onChange={(lid_closed) => send({ lid_closed })}
            onSetUp={() => controller.client.request("host.keep_awake.status", {}).then(setStatus, () => {})}
            onError={(e) => run(() => Promise.reject(new Error(e)))}
          />
          <p className="flex items-center gap-2 text-xs" data-testid="keep-awake-status">
            <span className={cn("size-2 shrink-0 rounded-full", now.dot)} />
            {now.text}
          </p>
          {status.warnings.map((w) => (
            <p key={w} className="text-muted-foreground text-xs">
              {WARNINGS[w]}
            </p>
          ))}
          <p className="text-muted-foreground text-xs">The screen still turns off. Lock your Mac, don&apos;t log out.</p>
        </div>
      }
    >
      <SegmentedControl label={setting.title} value={status.mode} options={MODES} onChange={(mode) => send({ mode })} />
    </SettingRow>
  );
}

/**
 * Keeping a closed laptop awake needs the power helper; until it runs, this
 * offers to set it up where the desktop app can.
 */
function LidClosed({
  status,
  bridge,
  onChange,
  onSetUp,
  onError,
}: {
  status: KeepAwakeStatus;
  bridge: NativeBridge;
  onChange: (enabled: boolean) => void;
  onSetUp: () => void;
  onError: (message: string) => void;
}) {
  const [approval, setApproval] = useState(false);
  const [busy, setBusy] = useState(false);
  const { support, enabled } = status.lid_closed;
  if (support === "available") {
    return (
      <div className="flex items-center gap-3" data-testid="keep-awake-lid">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-ui">Stay awake with the lid closed</span>
          <span className="text-muted-foreground text-xs">Don&apos;t put the Mac in a bag while this is on.</span>
        </span>
        <Switch
          label="Stay awake with the lid closed"
          checked={enabled}
          disabled={status.mode === "off"}
          onChange={onChange}
        />
      </div>
    );
  }
  const helper = bridge.lidHelper;
  if (support !== "needs_setup" || !helper) return null;
  const setUp = () => {
    setBusy(true);
    helper
      .setup()
      .then(
        (result) => {
          setApproval(result === "requires_approval");
          onSetUp();
        },
        (err) => onError(errorMessage(err)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-1" data-testid="keep-awake-lid">
      <div className="flex items-center gap-3">
        <span className="text-ui flex-1">Stay awake with the lid closed</span>
        <Button size="xs" variant="outline" disabled={busy} onClick={setUp}>
          Set up
        </Button>
      </div>
      {approval && <p className="text-muted-foreground text-xs">Allow Zwiim in System Settings → Login Items</p>}
    </div>
  );
}
