// The app's `SecureStore`: each secret is one item in the platform's secure
// storage (`expo-secure-store`: the iOS Keychain, or on Android values
// encrypted with a key held in the Android Keystore). Values are JSON; the
// device's secret key is stored as unpadded base64url and its public key is
// derived again on read.

import { decodeKey, devicePublicKey, encodeKey, type ConnectionMode, type HostLanEndpoint } from "@zwiim/sdk";
import { normalizeHex } from "../appearance/color";
import { DEFAULT_HIGHLIGHT } from "../ui/tokens";
import type {
  AppearanceChoice,
  AppearancePrefs,
  DeviceIdentity,
  LastHost,
  LayoutPrefs,
  PinnedHost,
  Preferences,
  SecureStore,
  SessionsView,
  ThemeChoice,
} from "./capabilities";
import { APPEARANCE_KEY, COPY, SIDE_BUTTON_KEY } from "../constants";

/** The part of `expo-secure-store` this uses. */
export interface Vault {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

const IDENTITY = "device-identity";
/** Kept by builds with phone sign-in; only deleted now. */
const TOKEN = "account-token";
const SESSION = "account-session";
/** One item per pinned host; host ids are `[A-Za-z0-9_-]`, as item keys allow. */
const pinKey = (hostId: string) => `pin.${hostId}`;
const isHostId = (id: string) => /^[A-Za-z0-9_-]{1,128}$/.test(id);

function parse(raw: string | null): Record<string, unknown> | null {
  if (raw == null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** A stored LAN endpoint; anything else reads as none. */
function lanEndpoint(v: unknown): HostLanEndpoint | null {
  if (!v || typeof v !== "object") return null;
  const { addresses, port } = v as Record<string, unknown>;
  if (!Array.isArray(addresses) || !addresses.every(str) || !Number.isInteger(port)) return null;
  return { addresses, port: port as number };
}

export class VaultSecureStore implements SecureStore {
  readonly #vault: Vault;

  constructor(vault: Vault) {
    this.#vault = vault;
  }

  /** An unreadable item reads as absent. */
  async deviceIdentity(): Promise<DeviceIdentity | null> {
    const o = parse(await this.#vault.getItemAsync(IDENTITY));
    if (!o || !str(o.device_id) || !str(o.secret)) return null;
    let secret: Uint8Array;
    try {
      secret = decodeKey(o.secret);
    } catch {
      return null;
    }
    return { device_id: o.device_id, keys: { secret, publicKey: devicePublicKey(secret) } };
  }

  async setDeviceIdentity(identity: DeviceIdentity): Promise<void> {
    await this.#vault.setItemAsync(
      IDENTITY,
      JSON.stringify({ device_id: identity.device_id, secret: encodeKey(identity.keys.secret) }),
    );
  }

  async pinnedHost(hostId: string): Promise<PinnedHost | null> {
    if (!isHostId(hostId)) return null;
    const o = parse(await this.#vault.getItemAsync(pinKey(hostId)));
    if (!o || o.host_id !== hostId || !str(o.host_static_pubkey)) return null;
    return {
      host_id: hostId,
      host_static_pubkey: o.host_static_pubkey,
      lan_endpoint: lanEndpoint(o.lan_endpoint),
      cloud_url: str(o.cloud_url) ? o.cloud_url : null,
      name: str(o.name) ? o.name : null,
    };
  }

  async pinHost(host: PinnedHost): Promise<void> {
    if (!isHostId(host.host_id)) throw new Error(COPY.notAHostId);
    await this.#vault.setItemAsync(
      pinKey(host.host_id),
      JSON.stringify({
        host_id: host.host_id,
        host_static_pubkey: host.host_static_pubkey,
        lan_endpoint: host.lan_endpoint ?? null,
        cloud_url: host.cloud_url ?? null,
        name: host.name ?? null,
      }),
    );
  }

  /** Kept in the host's pin item, so it goes with the pin. */
  async setHostLanEndpoint(hostId: string, endpoint: HostLanEndpoint | null): Promise<void> {
    const pinned = await this.pinnedHost(hostId);
    if (pinned) await this.pinHost({ ...pinned, lan_endpoint: endpoint });
  }

  async forgetHost(hostId: string): Promise<void> {
    if (isHostId(hostId)) await this.#vault.deleteItemAsync(pinKey(hostId));
  }

  async forgetAccount(): Promise<void> {
    await this.#vault.deleteItemAsync(TOKEN);
    await this.#vault.deleteItemAsync(SESSION);
  }
}

const MODES = "connection-modes";
const LAST_HOST = "last-host";
const WORKSPACES = "workspaces";
const FOLDED_GROUPS = "folded-groups";
const SESSION_VIEWS = "session-views";
const PAIRED_HOSTS = "paired-hosts";
const isWorkspaceId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const isTheme = (v: unknown): v is ThemeChoice => v === "system" || v === "dark" || v === "light";
const isMode = (v: unknown): v is ConnectionMode => v === "auto" || v === "local" || v === "cloud";

/** The app's `Preferences`, one JSON item each in the same vault. */
export class VaultPreferences implements Preferences, AppearancePrefs, LayoutPrefs {
  readonly #vault: Vault;

  constructor(vault: Vault) {
    this.#vault = vault;
  }

  /** Unreadable entries read as absent. */
  async connectionModes(): Promise<Record<string, ConnectionMode>> {
    const o = parse(await this.#vault.getItemAsync(MODES)) ?? {};
    const modes: Record<string, ConnectionMode> = {};
    for (const [hostId, mode] of Object.entries(o)) if (isHostId(hostId) && isMode(mode)) modes[hostId] = mode;
    return modes;
  }

  async setConnectionMode(hostId: string, mode: ConnectionMode): Promise<void> {
    if (!isHostId(hostId)) throw new Error(COPY.notAHostId);
    const modes = await this.connectionModes();
    modes[hostId] = mode;
    await this.#vault.setItemAsync(MODES, JSON.stringify(modes));
  }

  async lastHost(): Promise<LastHost | null> {
    const o = parse(await this.#vault.getItemAsync(LAST_HOST));
    if (!o || !str(o.host_id) || !isHostId(o.host_id)) return null;
    return { host_id: o.host_id, name: typeof o.name === "string" ? o.name : null };
  }

  async setLastHost(host: LastHost | null): Promise<void> {
    if (host == null) await this.#vault.deleteItemAsync(LAST_HOST);
    else await this.#vault.setItemAsync(LAST_HOST, JSON.stringify({ host_id: host.host_id, name: host.name }));
  }

  /** Unreadable entries read as absent. */
  async workspaces(): Promise<Record<string, string>> {
    const o = parse(await this.#vault.getItemAsync(WORKSPACES)) ?? {};
    const chosen: Record<string, string> = {};
    for (const [hostId, id] of Object.entries(o)) if (isHostId(hostId) && isWorkspaceId(id)) chosen[hostId] = id;
    return chosen;
  }

  async setWorkspace(hostId: string, workspace_id: string | null): Promise<void> {
    if (!isHostId(hostId)) throw new Error(COPY.notAHostId);
    const chosen = await this.workspaces();
    if (workspace_id === null) delete chosen[hostId];
    else if (isWorkspaceId(workspace_id)) chosen[hostId] = workspace_id;
    else return;
    await this.#vault.setItemAsync(WORKSPACES, JSON.stringify(chosen));
  }

  /** Unreadable entries read as absent. */
  async foldedGroups(): Promise<Record<string, string[]>> {
    const o = parse(await this.#vault.getItemAsync(FOLDED_GROUPS)) ?? {};
    const folded: Record<string, string[]> = {};
    for (const [hostId, ids] of Object.entries(o)) {
      if (isHostId(hostId) && Array.isArray(ids)) folded[hostId] = ids.filter(isWorkspaceId);
    }
    return folded;
  }

  async setFoldedGroups(hostId: string, group_ids: readonly string[]): Promise<void> {
    if (!isHostId(hostId)) throw new Error(COPY.notAHostId);
    const folded = await this.foldedGroups();
    if (group_ids.length) folded[hostId] = group_ids.filter(isWorkspaceId);
    else delete folded[hostId];
    await this.#vault.setItemAsync(FOLDED_GROUPS, JSON.stringify(folded));
  }

  /** Only Chats is kept: Workspaces is the default. Unreadable entries read as absent. */
  async sessionViews(): Promise<Record<string, SessionsView>> {
    const o = parse(await this.#vault.getItemAsync(SESSION_VIEWS)) ?? {};
    const views: Record<string, SessionsView> = {};
    for (const [hostId, view] of Object.entries(o)) if (isHostId(hostId) && view === "chats") views[hostId] = view;
    return views;
  }

  async setSessionsView(hostId: string, view: SessionsView): Promise<void> {
    if (!isHostId(hostId)) throw new Error(COPY.notAHostId);
    const views = await this.sessionViews();
    if (view === "chats") views[hostId] = view;
    else delete views[hostId];
    await this.#vault.setItemAsync(SESSION_VIEWS, JSON.stringify(views));
  }

  /** Unreadable ids are left out; an unreadable list reads as never kept. */
  async pairedHosts(): Promise<string[] | null> {
    const raw = await this.#vault.getItemAsync(PAIRED_HOSTS);
    if (raw == null) return null;
    try {
      const v: unknown = JSON.parse(raw);
      return Array.isArray(v) ? v.filter((id): id is string => typeof id === "string" && isHostId(id)) : null;
    } catch {
      return null;
    }
  }

  async setPairedHosts(hostIds: readonly string[]): Promise<void> {
    await this.#vault.setItemAsync(PAIRED_HOSTS, JSON.stringify(hostIds.filter(isHostId)));
  }

  /** Unreadable values read as the defaults: the phone's setting and the default highlight. */
  async appearance(): Promise<AppearanceChoice> {
    const o = parse(await this.#vault.getItemAsync(APPEARANCE_KEY)) ?? {};
    return {
      theme: isTheme(o.theme) ? o.theme : "system",
      highlight: (typeof o.highlight === "string" && normalizeHex(o.highlight)) || DEFAULT_HIGHLIGHT,
    };
  }

  async setAppearance(choice: AppearanceChoice): Promise<void> {
    const highlight = normalizeHex(choice.highlight) ?? DEFAULT_HIGHLIGHT;
    await this.#vault.setItemAsync(APPEARANCE_KEY, JSON.stringify({ theme: choice.theme, highlight }));
  }

  /** A plain number of points; anything else reads as never moved. */
  async sideButton(): Promise<number | null> {
    const raw = await this.#vault.getItemAsync(SIDE_BUTTON_KEY);
    const bottom = raw == null ? NaN : Number(raw);
    return Number.isFinite(bottom) && bottom >= 0 ? bottom : null;
  }

  async setSideButton(bottom: number): Promise<void> {
    await this.#vault.setItemAsync(SIDE_BUTTON_KEY, String(bottom));
  }
}
