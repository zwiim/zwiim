// The app's single instances: the secure store, the host being controlled,
// the Appearance settings. Outside React state: screens call these, and
// secrets stay in the store until a call needs them. The phone has no
// account: it reaches each Mac it paired with through that Mac's Cloud.

import { CloudClient } from "@zwiim/sdk";
import { Appearance, Platform } from "react-native";
import { nativeScheme } from "./appearance/color";
import { AppearanceStore } from "./appearance/store";
import { config } from "./config";
import { CurrentHost } from "./host/current";
import { openHostConnection } from "./host/open";
import type { PresenceSource } from "./host/paired";
import { appInfo } from "./platform/app-info";
import { lanDial, network, preferences, secureStore } from "./platform/native";
import { SideButtonStore } from "./sessions/side-button";

/** Presence of paired Macs from their Cloud: no account, by host id. */
export const presence: PresenceSource = (url, ids) => new CloudClient({ url }).presence(ids);

export const currentHost = new CurrentHost({
  store: secureStore,
  prefs: preferences,
  // The direct path dials where the host last said it listens: a host is
  // first reached through the Cloud, then directly on its network.
  open: (hostId, mode) =>
    openHostConnection(
      secureStore,
      { hostId, cloudUrl: config?.cloudUrl ?? null, lanEndpoint: null },
      { mode, dial: lanDial, client: appInfo(Platform.OS), network },
    ),
});

/** The theme and needs-you highlight; `App` loads them before the first frame. */
export const appearance = new AppearanceStore(preferences);

/** Where the session's side button was left; `App` loads it with the Appearance settings. */
export const sideButton = new SideButtonStore(preferences);

// Native UI (keyboards, carets, alerts) follows the Appearance choice too.
appearance.subscribe(() => Appearance.setColorScheme(nativeScheme(appearance.state.theme)));
