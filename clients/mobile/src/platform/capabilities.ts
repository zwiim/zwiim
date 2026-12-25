// What the app needs from the phone, as interfaces: the SDK and the screens
// depend on these, never on a native module directly, so each platform's
// implementation can be swapped (or faked in tests) behind them.

import type { ConnectionMode, DeviceKeys, HostLanEndpoint, LanDial, LanDiscover } from "@zwiim/sdk";

/** A host this device is paired with: its key, pinned at pairing. */
export interface PinnedHost {
  host_id: string;
  host_static_pubkey: string;
  /** Where the host last said it can be dialed on its network; pairing again forgets it. */
  lan_endpoint?: HostLanEndpoint | null;
  /** The Cloud its QR named; none means the one the app is built with. */
  cloud_url?: string | null;
  /** What its Cloud last called it, for when the Cloud can't be reached. */
  name?: string | null;
}

/** This device's identity: its id and tunnel keypair. */
export interface DeviceIdentity {
  device_id: string;
  keys: DeviceKeys;
}

/**
 * Where this device's secrets live: its private key and the host keys it
 * pinned at pairing. On a phone, the iOS
 * Keychain / Android Keystore. Never AsyncStorage, plain files, app state or
 * logs: callers read a secret when they need it and do not keep it.
 */
export interface SecureStore {
  deviceIdentity(): Promise<DeviceIdentity | null>;
  setDeviceIdentity(identity: DeviceIdentity): Promise<void>;
  pinnedHost(hostId: string): Promise<PinnedHost | null>;
  pinHost(host: PinnedHost): Promise<void>;
  /** Keep where a pinned host can be dialed on its network; nothing for a host not pinned. */
  setHostLanEndpoint(hostId: string, endpoint: HostLanEndpoint | null): Promise<void>;
  /** Drop a host's pinned key: the host no longer trusts this device. */
  forgetHost(hostId: string): Promise<void>;
  /** Delete what a build with phone sign-in kept: its account token and session. */
  forgetAccount(): Promise<void>;
}

/** The host this phone opened last, to open again on launch. */
export interface LastHost {
  host_id: string;
  name: string | null;
}

/** What the Sessions tab lists: sessions in workspaces, or chats (sessions with no workspace). */
export type SessionsView = "workspaces" | "chats";

/**
 * Choices kept across launches. Not secrets, but kept in the same platform
 * storage as them, so the app writes nothing anywhere else.
 */
export interface Preferences {
  /** The connection mode chosen for each host; absent means Automatic. */
  connectionModes(): Promise<Record<string, ConnectionMode>>;
  setConnectionMode(hostId: string, mode: ConnectionMode): Promise<void>;
  lastHost(): Promise<LastHost | null>;
  setLastHost(host: LastHost | null): Promise<void>;
  /** The worktree last opened from Workspaces on each host; absent means its default. */
  workspaces(): Promise<Record<string, string>>;
  setWorkspace(hostId: string, workspace_id: string | null): Promise<void>;
  /** The workspace groups folded on this phone, for each host. */
  foldedGroups(): Promise<Record<string, string[]>>;
  setFoldedGroups(hostId: string, group_ids: readonly string[]): Promise<void>;
  /** The Sessions tab's view on each host, when it is Chats; absent means Workspaces. */
  sessionViews(): Promise<Record<string, SessionsView>>;
  setSessionsView(hostId: string, view: SessionsView): Promise<void>;
  /** The hosts this phone paired with, in pairing order; null before the list was first kept. */
  pairedHosts(): Promise<string[] | null>;
  setPairedHosts(hostIds: readonly string[]): Promise<void>;
}

/** How this phone draws the app: Dark, Light or the phone's own setting. */
export type ThemeChoice = "system" | "dark" | "light";

/** The Appearance settings (Host tab): the theme and the needs-you highlight. */
export interface AppearanceChoice {
  theme: ThemeChoice;
  /** `#rrggbb`, lowercase. */
  highlight: string;
}

/**
 * The Appearance settings, kept across launches. Apart from `Preferences`
 * so the fakes that stand in for it stay as they are.
 */
export interface AppearancePrefs {
  /** Missing or unreadable values read as the defaults. */
  appearance(): Promise<AppearanceChoice>;
  setAppearance(choice: AppearanceChoice): Promise<void>;
}

/** Where this phone keeps things placed by hand: the session's side button. */
export interface LayoutPrefs {
  /** Points above the bottom of the transcript; null when never moved or unreadable. */
  sideButton(): Promise<number | null>;
  setSideButton(bottom: number): Promise<void>;
}

/** Finding hosts on the local network and dialing them: the SDK's LAN inputs. */
export interface LanAccess {
  discover: LanDiscover;
  dial: LanDial;
}
