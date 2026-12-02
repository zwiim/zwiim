// Settings for talking to agents: which key sends a message, what one sent
// while an agent works does, whether a long paste becomes a file, how much of
// a reply and its context shows, and how the window tells you an agent
// finished while you were elsewhere.

import { playChime } from "@/lib/chime";
import {
  alwaysShowContext,
  autoConvertLongText,
  followUpMode,
  rememberAlwaysShowContext,
  rememberAutoConvertLongText,
  rememberFollowUpMode,
  rememberSendKey,
  rememberTurnAlerts,
  sendKey,
  turnAlerts,
  type FollowUpMode,
  type SendKey,
} from "@/lib/prefs";
import { sendShortcut } from "@/lib/send-key";
import { usePref } from "@/lib/use-pref";
import type { SettingMeta } from "@/settings/registry";
import { SegmentedRow, SwitchRow } from "@/settings/rows";

const SEND_KEYS: SendKey[] = ["enter", "mod_enter"];

export function SendKeySetting({ setting }: { setting: SettingMeta }) {
  const current = usePref(sendKey);
  return (
    <SegmentedRow
      setting={setting}
      value={current}
      options={SEND_KEYS.map((key) => ({ value: key, label: sendShortcut(key) }))}
      onChange={rememberSendKey}
    />
  );
}

const FOLLOW_UP_MODES: { value: FollowUpMode; label: string }[] = [
  { value: "queue", label: "Queues" },
  { value: "steer", label: "Steers" },
];

export function FollowUpModeSetting({ setting }: { setting: SettingMeta }) {
  const current = usePref(followUpMode);
  return <SegmentedRow setting={setting} value={current} options={FOLLOW_UP_MODES} onChange={rememberFollowUpMode} />;
}

export function LongPasteToggle({ setting }: { setting: SettingMeta }) {
  const on = usePref(autoConvertLongText);
  return <SwitchRow setting={setting} testId="long-paste" checked={on} onChange={rememberAutoConvertLongText} />;
}

export function AlwaysShowContextToggle({ setting }: { setting: SettingMeta }) {
  const on = usePref(alwaysShowContext);
  return <SwitchRow setting={setting} testId="always-show-context" checked={on} onChange={rememberAlwaysShowContext} />;
}

export function TurnNotifyToggle({ setting }: { setting: SettingMeta }) {
  const notify = usePref(() => turnAlerts().notify);
  return (
    <SwitchRow
      setting={setting}
      testId="turn-notify"
      checked={notify}
      onChange={(on) => rememberTurnAlerts({ notify: on })}
    />
  );
}

export function TurnSoundToggle({ setting }: { setting: SettingMeta }) {
  const sound = usePref(() => turnAlerts().sound);
  return (
    <SwitchRow
      setting={setting}
      testId="turn-sound"
      checked={sound}
      onChange={(on) => {
        rememberTurnAlerts({ sound: on });
        // Let the user hear what they turned on.
        if (on) playChime();
      }}
    />
  );
}
