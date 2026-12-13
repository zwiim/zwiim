import { CloudClient, prefetchTicket, ZwiimClientError, type ConnectionMode, type LanDial } from "@zwiim/sdk";
import type { SecureStore } from "../platform/capabilities";
import { ReportedEndpoint } from "../platform/lan";
import { HostConnection, type HostConnectionConfig } from "./connection";
import { relayUsage } from "./usage";

/** A paired host, and the ways this app may reach it. */
export interface HostTarget {
  hostId: string;
  /** The Cloud the app is built with, for a host whose code named none. */
  cloudUrl: string | null;
  /** Where the host listens on the local network, if known before it says (dev provisioning). */
  lanEndpoint: { address: string; port: number } | null;
}

/**
 * A host's Cloud, asked as this device: the host itself says whether this
 * device's key may have a ticket. Each ticket brings the host owner's usage,
 * kept for the limit sheets.
 */
export function cloudFor(url: string, devicePubkey: string, hostId?: string): CloudClient {
  const cloud = new CloudClient({ url, devicePubkey });
  if (!hostId) return cloud;
  const ticket = cloud.ticket.bind(cloud);
  cloud.ticket = async (...args) => {
    const t = await ticket(...args);
    if (t.usage) relayUsage.set(hostId, t.usage);
    return t;
  };
  return cloud;
}

/**
 * A connection to a paired host as this device, with its pinned key. Not
 * yet connected.
 */
export async function openHostConnection(
  store: SecureStore,
  target: HostTarget,
  options: {
    mode: ConnectionMode;
    dial: LanDial | null;
  } & Pick<HostConnectionConfig, "network" | "tuning" | "client">,
): Promise<HostConnection> {
  const pinned = await store.pinnedHost(target.hostId);
  const identity = await store.deviceIdentity();
  if (!pinned || !identity) throw new ZwiimClientError("device_refused", "This device is not paired with that host");
  // The Cloud the host's code named, else the app's.
  const cloudUrl = pinned.cloud_url || target.cloudUrl;
  const cloud = cloudUrl ? cloudFor(cloudUrl, identity.keys.publicKey, pinned.host_id) : null;
  // The relay's ticket is asked for now, while the rest is set up: one round
  // trip less when the connection goes through the Cloud. Not where it
  // cannot: Local only, or no network; nor in Automatic on Wi-Fi, where the
  // Mac usually answers directly and the Cloud is not contacted at all.
  const network = options.network?.current() ?? "unknown";
  const ticket =
    cloud && options.mode !== "local" && network !== "none" && !(options.mode === "auto" && network === "wifi")
      ? prefetchTicket(cloud, target.hostId)
      : null;
  const given = target.lanEndpoint && { addresses: [target.lanEndpoint.address], port: target.lanEndpoint.port };
  const lanEndpoint = new ReportedEndpoint({ ...pinned, lan_endpoint: pinned.lan_endpoint ?? given }, (endpoint) =>
    store.setHostLanEndpoint(pinned.host_id, endpoint),
  );
  return new HostConnection({
    hostId: pinned.host_id,
    hostStaticPubkey: pinned.host_static_pubkey,
    deviceSecret: identity.keys.secret,
    cloud,
    ticket,
    lan: options.dial ? { discover: lanEndpoint.discover, dial: options.dial } : null,
    lanEndpoint,
    mode: options.mode,
    network: options.network,
    tuning: options.tuning,
    client: options.client,
  });
}
