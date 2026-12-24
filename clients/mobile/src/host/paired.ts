// The Macs this phone is paired with. The phone has no account: it knows a
// Mac because it scanned its code, so the list is kept here, in pairing
// order, next to each Mac's pinned key. Presence comes from each Mac's own
// Cloud (`POST /v1/presence`), asked once per Cloud; a Mac it cannot ask
// about stays in the list, offline.

import type { ActiveConnection, CloudHost, ConnectionMode } from "@zwiim/sdk";
import type { PinnedHost, Preferences, SecureStore } from "../platform/capabilities";
import { COPY, SECONDS_PER_DAY, SECONDS_PER_HOUR, SECONDS_PER_MINUTE } from "../constants";

export interface HostEntry {
  host_id: string;
  name: string | null;
  /** The key pinned at pairing. */
  static_pubkey: string;
  online: boolean;
  /** Unix seconds. */
  last_seen_at: number | null;
  /** False once the Mac refused this phone (it was removed there). */
  paired: boolean;
}

/** Presence of `ids` from the Cloud at `cloudUrl`. */
export type PresenceSource = (cloudUrl: string, ids: string[]) => Promise<CloudHost[]>;

/** The Cloud to ask about a Mac: the one its code named, else the app's. */
export function cloudUrlFor(pin: PinnedHost, fallback: string): string {
  return pin.cloud_url || fallback;
}

/** Add a Mac this phone just paired with. */
export async function rememberPaired(prefs: Preferences, hostId: string): Promise<void> {
  const ids = (await prefs.pairedHosts()) ?? [];
  if (!ids.includes(hostId)) await prefs.setPairedHosts([...ids, hostId]);
}

/** Forget a Mac on this phone: its key, its place in the list, and what was chosen for it. */
export async function forgetPaired(store: SecureStore, prefs: Preferences, hostId: string): Promise<void> {
  await store.forgetHost(hostId);
  const ids = (await prefs.pairedHosts()) ?? [];
  await prefs.setPairedHosts(ids.filter((id) => id !== hostId));
  await prefs.setWorkspace(hostId, null).catch(() => {});
  await prefs.setFoldedGroups(hostId, []).catch(() => {});
  await prefs.setSessionsView(hostId, "workspaces").catch(() => {});
}

/**
 * Before the list was kept, the phone learned its Macs from the account. The
 * secure store can't list its pins, so the Mac opened last carries over and
 * any other is scanned again. Runs once: afterwards the list exists.
 */
export async function migratePairedHosts(store: SecureStore, prefs: Preferences): Promise<void> {
  if ((await prefs.pairedHosts()) !== null) return;
  // The phone has no account now: its old sign-in goes.
  await store.forgetAccount();
  const last = await prefs.lastHost();
  const kept = last && (await store.pinnedHost(last.host_id)) ? [last.host_id] : [];
  await prefs.setPairedHosts(kept);
}

/**
 * The paired Macs, online first, then by most recently seen. A name the
 * Cloud reports is kept with the pin, for when it can't be reached.
 */
export async function pairedHostEntries(
  store: SecureStore,
  prefs: Preferences,
  presence: PresenceSource,
  fallbackCloud: string,
): Promise<HostEntry[]> {
  const pins = (await Promise.all(((await prefs.pairedHosts()) ?? []).map((id) => store.pinnedHost(id)))).filter(
    (p): p is PinnedHost => p !== null,
  );
  const byCloud = new Map<string, string[]>();
  for (const pin of pins) {
    const url = cloudUrlFor(pin, fallbackCloud);
    byCloud.set(url, [...(byCloud.get(url) ?? []), pin.host_id]);
  }
  const seen = new Map<string, CloudHost>();
  await Promise.all(
    [...byCloud].map(([url, ids]) =>
      presence(url, ids).then(
        (hosts) => hosts.forEach((h) => seen.set(h.host_id, h)),
        () => {},
      ),
    ),
  );
  const entries = await Promise.all(
    pins.map(async (pin) => {
      const h = seen.get(pin.host_id);
      const name = h?.name ?? pin.name ?? null;
      if (h?.name && h.name !== pin.name) await store.pinHost({ ...pin, name: h.name });
      return {
        host_id: pin.host_id,
        name,
        static_pubkey: pin.host_static_pubkey,
        online: h?.online ?? false,
        last_seen_at: h?.last_seen_at ?? null,
        paired: true,
      };
    }),
  );
  return entries.sort((a, b) => Number(b.online) - Number(a.online) || (b.last_seen_at ?? 0) - (a.last_seen_at ?? 0));
}

/** What a host is called on screen. */
export function hostName(host: { host_id: string; name: string | null }): string {
  return host.name?.trim() || `Host ${host.host_id.slice(0, 8)}`;
}

/** "5m ago", "2h ago", "3d ago". */
export function ago(seconds: number, now: number): string {
  const d = Math.max(0, now - seconds);
  if (d < SECONDS_PER_MINUTE) return "just now";
  if (d < SECONDS_PER_HOUR) return `${Math.floor(d / SECONDS_PER_MINUTE)}m ago`;
  if (d < SECONDS_PER_DAY) return `${Math.floor(d / SECONDS_PER_HOUR)}h ago`;
  return `${Math.floor(d / SECONDS_PER_DAY)}d ago`;
}

/** The last host opened first; the rest keep their order. */
export function byLastUsed(hosts: HostEntry[], lastHostId: string | null): HostEntry[] {
  const last = hosts.find((h) => h.host_id === lastHostId);
  return last ? [last, ...hosts.filter((h) => h !== last)] : hosts;
}

/**
 * A host row's mono meta line. `now` in Unix seconds. `active` is this
 * phone's connection to the host, if it has one open: only a live LAN
 * connection says "same network"; nothing else guesses it.
 */
export function hostMeta(
  host: HostEntry,
  now: number,
  { mode = "auto", active = null }: { mode?: ConnectionMode; active?: ActiveConnection | null } = {},
): string {
  if (!host.paired) return "not paired on this phone";
  switch (active) {
    case "lan":
      return "⌂ same network · paired";
    case "relay":
      return COPY.viaCloudPaired;
    case "connecting":
      return "connecting…";
    case "reconnecting":
      return "reconnecting…";
  }
  if (host.online) return mode === "local" ? "online · paired" : COPY.viaCloudPaired;
  return host.last_seen_at ? `offline · last seen ${ago(host.last_seen_at, now)}` : "offline";
}
