// The app's single instances: the secure store, the account, the account's
// Cloud, the host being controlled, the Appearance settings. Outside React state: screens call these, and secrets stay in the
// store until a call needs them.

import * as WebBrowser from "expo-web-browser";
import { Appearance, Platform } from "react-native";
import { AccountAuth } from "./account/auth";
import { nativeScheme } from "./appearance/color";
import { AppearanceStore } from "./appearance/store";
import { config } from "./config";
import { CurrentHost } from "./host/current";
import { cloudFor, openHostConnection } from "./host/open";
import { appInfo } from "./platform/app-info";
import { lanDial, network, preferences, secureStore } from "./platform/native";
import { SideButtonStore } from "./sessions/side-button";

export const auth = config
  ? new AccountAuth({
      config: config.auth,
      store: secureStore,
      openAuthSession: (url, redirect) => WebBrowser.openAuthSessionAsync(url, redirect),
    })
  : null;

export const accessToken = async (): Promise<string> => {
  if (!auth) throw new Error("Sign-in is not set up in this build");
  return auth.accessToken();
};

export const cloud = config ? cloudFor(config.cloudUrl, accessToken) : null;

export const currentHost = new CurrentHost({
  store: secureStore,
  prefs: preferences,
  // The direct path dials where the host last said it listens: a host is
  // first reached through the Cloud, then directly on its network.
  open: (hostId, mode) =>
    openHostConnection(
      secureStore,
      { hostId, cloudUrl: config?.cloudUrl ?? null, lanEndpoint: null },
      { mode, dial: lanDial, accessToken, client: appInfo(Platform.OS), network },
    ),
});

/** The theme and needs-you highlight; `App` loads them before the first frame. */
export const appearance = new AppearanceStore(preferences);

/** Where the session's side button was left; `App` loads it with the Appearance settings. */
export const sideButton = new SideButtonStore(preferences);

// Native UI (keyboards, carets, alerts) follows the Appearance choice too.
appearance.subscribe(() => Appearance.setColorScheme(nativeScheme(appearance.state.theme)));
