import { describe, expect, it, vi } from "vitest";
import { HostController } from "../src/client/controller";
import { HostClient, type HostFeedUpdate } from "../src/client/host-client";
import { CloudClient, prefetchTicket, PREFETCHED_TICKET_MAX_AGE_MS, type TicketSource } from "../src/remote/cloud";
import { generateDeviceKeys } from "../src/remote/keys";
import type { SessionFrame } from "../src/state/session";
import {
  activeConnection,
  ConnectionManager,
  followNetwork,
  LAN_HEAD_START_MS,
  type ConnectionManagerOptions,
  type ConnectionMode,
  type ConnectionPath,
  type ConnectProgress,
} from "../src/transport/connection-manager";
import { LanTransport, parseLanAdvertisement, type LanDial } from "../src/transport/lan";
import { createTransport } from "../src/transport/select";
import type { SessionEvent } from "../src/types/protocol";
import { hello } from "./fakes";
import { FakeLan, FakeNetwork, garbleChannel } from "./lan-fakes";
import type { ByteChannel } from "../src/remote/tunnel";
import { FakeCloud, FakeHost, waitFor } from "./relay-fakes";

const BACKOFF = { baseMs: 5, maxMs: 20 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const delta = (seq: number, text: string): SessionEvent => ({
  session_id: "s1",
  seq,
  type: "agent.message_delta",
  payload: { text },
});

const snapshot = {
  status: "prompting" as const,
  live_message: null,
  tool_calls: [],
  pending_request: null,
  pending_user_message: null,
  last_error: null,
  usage: null,
  options: null,
  commands: [],
};

/** A host with `host`'s key that does not trust this device (a stale pairing on the LAN side). */
function twinOf(host: FakeHost): FakeHost {
  const twin = new FakeHost(host.hostId);
  Object.assign(twin, { secret: host.secret, publicKey: host.publicKey });
  return twin;
}

/** A connection whose far end hangs up on the first bytes, before any reply. */
function dropChannel(): ByteChannel {
  let handlers: Parameters<ByteChannel["listen"]>[0] | null = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    setTimeout(() => handlers?.onClose({ code: 1006, reason: "" }), 0);
  };
  return { send: close, close, listen: (h) => void (handlers = h) };
}

type Tuning = Partial<
  Pick<ConnectionManagerOptions, "lanHeadStartMs" | "lanRaceBudgetMs" | "probeIntervalMs" | "handoverWaitMs">
>;

interface SetupOptions {
  mode?: ConnectionMode;
  onLan?: boolean;
  withCloud?: boolean;
  trusted?: boolean;
  pinned?: string;
  lanRetry?: { baseMs: number; maxMs: number };
  network?: FakeNetwork;
  tuning?: Tuning;
  backoff?: { baseMs: number; maxMs: number };
  ticket?: ConnectionManagerOptions["ticket"];
}

function setup(opts: SetupOptions = {}) {
  const cloud = new FakeCloud();
  const host = new FakeHost();
  cloud.addHost(host);
  const lan = new FakeLan();
  const listener = opts.onLan === false ? null : lan.advertise(host);
  /** While set, LAN discovery waits for it: a slow local network. */
  let lanGate: Promise<void> | null = null;
  const holdLan = () => {
    let release = () => {};
    lanGate = new Promise<void>((r) => (release = r));
    return () => {
      lanGate = null;
      release();
    };
  };
  /** Addresses whose far end answers the handshake with garbage. */
  const garbled = new Set<string>();
  /** Addresses whose far end hangs up on the handshake without a reply. */
  const dropped = new Set<string>();
  /** Addresses whose dial waits for a gate: a slow answer. */
  const slow = new Map<string, Promise<void>>();
  const dial: LanDial = async (endpoint, options) => {
    await slow.get(endpoint.address);
    if (garbled.has(endpoint.address)) {
      lan.dials.push(`${endpoint.address}:${endpoint.port}`);
      return garbleChannel();
    }
    if (dropped.has(endpoint.address)) {
      lan.dials.push(`${endpoint.address}:${endpoint.port}`);
      return dropChannel();
    }
    return lan.dial(endpoint, options);
  };
  const device = generateDeviceKeys();
  if (opts.trusted !== false) host.trusted.add(device.publicKey);
  const cloudClient = new CloudClient({
    url: cloud.origin,
    accessToken: "token-u1",
    fetch: cloud.fetch,
    WebSocket: cloud.WebSocket,
  });
  const manager = new ConnectionManager({
    mode: opts.mode ?? "auto",
    hostId: host.hostId,
    hostStaticPubkey: opts.pinned ?? host.publicKey,
    deviceSecret: device.secret,
    lan: {
      discover: async (id, o) => {
        if (lanGate) await lanGate;
        return lan.discover(id, o);
      },
      dial,
    },
    cloud: opts.withCloud === false ? null : cloudClient,
    timeoutMs: 2000,
    lanRetry: opts.lanRetry ?? { baseMs: 60_000, maxMs: 60_000 },
    network: opts.network ?? null,
    ticket: opts.ticket ?? null,
    random: () => 0.5,
    ...opts.tuning,
  });
  const paths: (ConnectionPath | null)[] = [];
  manager.onPath((p) => paths.push(p));
  const progress: (ConnectProgress | null)[] = [];
  manager.onProgress((p) => progress.push(p));
  const client = new HostClient({
    transport: manager,
    expectedHostId: host.hostId,
    backoff: opts.backoff ?? BACKOFF,
    random: () => 0.5,
  });
  const unfollow = followNetwork(client, manager);
  const statuses: string[] = [];
  const frames: [string, SessionFrame][] = [];
  const feed: HostFeedUpdate[] = [];
  client.subscribe({
    connection: (s) => {
      if (statuses[statuses.length - 1] !== s.status) statuses.push(s.status);
    },
    session: (id, f) => frames.push([id, f]),
    feed: (u) => feed.push(u),
  });
  const shown = () => activeConnection(client.state.status, manager.path);
  return {
    cloud,
    host,
    lan,
    listener,
    device,
    cloudClient,
    manager,
    client,
    statuses,
    frames,
    feed,
    paths,
    progress,
    shown,
    holdLan,
    garbled,
    dropped,
    slow,
    unfollow,
  };
}

type T = ReturnType<typeof setup>;

const tickets = (t: T) => t.cloud.http.filter((r) => r.path.endsWith("/tickets")).length;
const snapshots = (t: T) => t.feed.filter((u) => u.type === "snapshot").length;
const events = (t: T) =>
  t.frames.flatMap(([, f]) =>
    f.type === "event" ? [f.event.seq] : f.type === "replay" ? f.events.map((e) => e.seq) : [],
  );

async function live(t: T) {
  t.client.start();
  await waitFor(() => t.client.state.status === "live" && snapshots(t) > 0);
}

describe("LAN advertisements", () => {
  const host = new FakeHost("0b6c1f7e-6a53-4e4e-9d57-1f0e8f7f2a11");
  const good = {
    instance: host.hostId,
    port: 50123,
    addresses: ["192.168.1.20", "fe80::1%en0", "192.168.1.20"],
    txt: { v: "1", id: host.hostId, pk: host.publicKey },
  };

  it("keeps the host id, key, port and addresses only", () => {
    expect(parseLanAdvertisement({ ...good, extra: "ignored" })).toEqual({
      hostId: host.hostId,
      hostStaticPubkey: host.publicKey,
      addresses: ["192.168.1.20", "fe80::1%en0"],
      port: 50123,
    });
  });

  it("rejects malformed advertisements", () => {
    const bad = [
      null,
      "text",
      { ...good, txt: undefined },
      { ...good, txt: { ...good.txt, v: "2" } },
      { ...good, instance: "someone-else" },
      { ...good, txt: { ...good.txt, id: "a b" } },
      { ...good, txt: { ...good.txt, pk: "AAAA" } },
      { ...good, txt: { ...good.txt, pk: 7 } },
      { ...good, port: 0 },
      { ...good, port: 70000 },
      { ...good, port: "50123" },
      { ...good, addresses: [] },
      { ...good, addresses: "192.168.1.20" },
      // Names are never resolved; unspecified, multicast and broadcast
      // addresses are not dialed.
      { ...good, addresses: ["host.local", "0.0.0.0", "224.0.0.251", "255.255.255.255", "::", "ff02::fb"] },
      { ...good, addresses: ["300.1.1.1"] },
    ];
    for (const ad of bad) expect(parseLanAdvertisement(ad), JSON.stringify(ad)).toBeNull();
  });
});

describe("LAN transport", () => {
  function lanTransport(t: T, overrides: { pinned?: string } = {}) {
    return new LanTransport({
      hostId: t.host.hostId,
      hostStaticPubkey: overrides.pinned ?? t.host.publicKey,
      deviceSecret: t.device.secret,
      discover: t.lan.discover,
      dial: t.lan.dial,
    });
  }

  it("dials the advertised endpoint and runs the same tunnel as the relay", async () => {
    const t = setup();
    const transport = lanTransport(t);
    expect(await transport.request("host.hello", {})).toMatchObject({ host_id: t.host.hostId });
    expect(t.lan.dials).toEqual([`192.168.1.20:${t.listener!.port}`]);
    expect(t.host.handshakes).toBe(1);
    expect(t.cloud.http).toEqual([]);
    // Only ciphertext on the wire.
    expect(t.host.received.some((m) => m.includes("host.hello"))).toBe(true);
    transport.close();
  });

  it("refuses an advertisement whose key is not the pinned one, without dialing", async () => {
    const t = setup();
    // An impostor on the network advertises its own key under the host's id.
    const impostor = new FakeHost(t.host.hostId);
    t.lan.advertise(impostor, "192.168.1.66");
    const err = await lanTransport(t).request("host.hello", {}).catch((e) => e);
    expect(err).toMatchObject({ code: "host_identity_mismatch" });
    expect(t.lan.dials).toEqual([]);
    expect(impostor.handshakes + t.host.handshakes).toBe(0);
  });

  it("does not trust a host that claims the pinned key but cannot prove it", async () => {
    const t = setup();
    t.listener!.announced = false;
    const impostor = new FakeHost(t.host.hostId);
    const l = t.lan.advertise(impostor, "192.168.1.66", false);
    t.lan.extra.push(t.lan.ad(l, { pk: t.host.publicKey }));
    const err = await lanTransport(t).request("host.hello", {}).catch((e) => e);
    // It cannot read the handshake, so it cannot answer: nothing is
    // exchanged, and the LAN path is just unavailable.
    expect(err).toMatchObject({ code: "lan_unavailable" });
    expect(t.lan.dials).toEqual([`192.168.1.66:${l.port}`]);
    expect(impostor.handshakes).toBe(0);
    expect(impostor.received).toEqual([]);
  });

  it("gets nothing from the host when the pinned key is not the host's", async () => {
    const t = setup();
    const other = new FakeHost();
    // Discovery agrees with the wrong pin: the handshake still fails.
    t.listener!.announced = false;
    t.lan.extra.push(t.lan.ad(t.listener!, { pk: other.publicKey }));
    const err = await lanTransport(t, { pinned: other.publicKey }).request("host.hello", {}).catch((e) => e);
    expect(err).toMatchObject({ code: "lan_unavailable" });
    expect(t.lan.dials).toHaveLength(1);
    expect(t.host.handshakes).toBe(0);
  });

  it("refuses unknown and revoked devices exactly as through the Cloud", async () => {
    const unknown = setup({ trusted: false });
    expect(await lanTransport(unknown).request("host.hello", {}).catch((e) => e)).toMatchObject({
      code: "device_refused",
    });

    const revoked = setup();
    const transport = lanTransport(revoked);
    await transport.request("host.hello", {});
    revoked.host.revoke(revoked.device.publicKey);
    await waitFor(() => !transport.connected);
    expect(await transport.request("host.hello", {}).catch((e) => e)).toMatchObject({ code: "device_refused" });
    // Same verdict through the relay.
    const relay = createTransport({
      kind: "relay",
      cloud: revoked.cloudClient,
      hostId: revoked.host.hostId,
      hostStaticPubkey: revoked.host.publicKey,
      deviceSecret: revoked.device.secret,
    });
    expect(await relay.request("host.hello", {}).catch((e) => e)).toMatchObject({ code: "device_refused" });
  });

  it("is unavailable when the host is not advertised, or not answering where it was", async () => {
    const t = setup({ onLan: false });
    expect(await lanTransport(t).request("host.hello", {}).catch((e) => e)).toMatchObject({
      code: "lan_unavailable",
    });
    const s = setup();
    s.lan.stale = true;
    s.lan.leave();
    expect(await lanTransport(s).request("host.hello", {}).catch((e) => e)).toMatchObject({
      code: "lan_unavailable",
    });
    expect(s.lan.dials).toHaveLength(1);
  });

  it("builds from a target like the other transports", () => {
    const t = setup();
    const target = {
      hostId: t.host.hostId,
      hostStaticPubkey: t.host.publicKey,
      deviceSecret: t.device.secret,
    };
    expect(createTransport({ kind: "lan", ...target, discover: t.lan.discover, dial: t.lan.dial })).toBeInstanceOf(
      LanTransport,
    );
    expect(createTransport({ kind: "remote", mode: "auto", ...target })).toBeInstanceOf(ConnectionManager);
  });
});

describe("automatic mode", () => {
  it("connects directly when the host is on the LAN, without the Cloud", async () => {
    const t = setup();
    await live(t);
    expect(t.manager.path).toBe("lan");
    expect(t.shown()).toBe("lan");
    expect(tickets(t)).toBe(0);
    expect(t.cloud.relays).toHaveLength(0);
    expect(await t.client.request("workspace.list", {})).toEqual([]);
    t.client.stop();
  });

  it("uses the relay when the host is not on the LAN, and does not look offline", async () => {
    const t = setup({ onLan: false });
    await live(t);
    expect(t.manager.path).toBe("relay");
    expect(t.shown()).toBe("relay");
    expect(t.lan.discoveries).toBe(1);
    expect(t.statuses).not.toContain("error");
    expect(t.client.state.error).toBeNull();
    t.client.stop();
  });

  it("uses the relay when the advertised host does not answer", async () => {
    const t = setup();
    t.lan.stale = true;
    t.lan.leave();
    await live(t);
    expect(t.manager.path).toBe("relay");
    expect(t.lan.dials).toHaveLength(1);
    t.client.stop();
  });

  it("reports an identity mismatch on the LAN instead of hiding it behind the relay", async () => {
    const t = setup();
    const impostor = new FakeHost(t.host.hostId);
    t.lan.advertise(impostor, "192.168.1.66");
    t.client.start();
    await waitFor(() => t.client.state.status === "error");
    expect(t.client.state.error?.code).toBe("host_identity_mismatch");
    expect(t.shown()).toBe("offline");
    expect(tickets(t)).toBe(0);
    await sleep(30);
    expect(t.lan.discoveries).toBe(1); // terminal: not retried
  });

  it("reports a refused device on the LAN instead of trying the relay", async () => {
    const t = setup({ trusted: false });
    t.client.start();
    await waitFor(() => t.client.state.status === "unauthenticated");
    expect(t.client.state.error?.code).toBe("device_refused");
    expect(tickets(t)).toBe(0);
  });

  it("works on the LAN alone when there is no Cloud", async () => {
    const t = setup({ withCloud: false });
    await live(t);
    expect(t.manager.path).toBe("lan");
    t.lan.leave();
    await waitFor(() => t.client.state.status === "reconnecting" && t.client.state.error?.code === "lan_unavailable");
    expect(t.cloud.http).toEqual([]);
    t.lan.join();
    await waitFor(() => t.client.state.status === "live");
    t.client.stop();
  });
});

describe("the start race", () => {
  /** Relay bytes moved: the two handshake messages only, when the tunnel never carried a request. */
  const relayUnused = (t: T) => t.cloud.relayed.length === 2;

  it("does not start the Cloud when the LAN answers within the head start", async () => {
    const t = setup();
    await live(t);
    expect(t.manager.path).toBe("lan");
    await sleep(400); // past the head start
    expect(tickets(t)).toBe(0);
    t.client.stop();
  });

  it("uses the LAN when it answers after the Cloud started, and closes the Cloud attempt", async () => {
    const t = setup({ tuning: { lanHeadStartMs: 1 } });
    const release = t.holdLan();
    t.client.start();
    await waitFor(() => tickets(t) === 1);
    release();
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("lan");
    expect(t.paths).toEqual(["lan"]);
    await waitFor(() => t.cloud.openRelays.length === 0);
    expect(t.cloud.relayed.length).toBeLessThanOrEqual(2);
    t.client.stop();
  });

  it("gives the LAN 700 ms before starting the Cloud", async () => {
    expect(LAN_HEAD_START_MS).toBe(700);
    const t = setup();
    const release = t.holdLan();
    t.client.start();
    await sleep(500);
    expect(tickets(t)).toBe(0);
    release();
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("lan");
    expect(tickets(t)).toBe(0);
    t.client.stop();
  });

  it("stops a losing Cloud attempt while it waits for its ticket", async () => {
    const t = setup({ tuning: { lanHeadStartMs: 1 } });
    t.cloud.ticketGate = new Promise(() => {});
    const release = t.holdLan();
    t.client.start();
    await waitFor(() => tickets(t) === 1);
    release();
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("lan");
    await waitFor(() => t.cloud.abortedTickets === 1);
    expect(t.cloud.sockets).toHaveLength(0);
    t.client.stop();
  });

  it("stops a losing Cloud attempt while it waits for the Mac to join", async () => {
    const t = setup({ tuning: { lanHeadStartMs: 1 } });
    t.cloud.holdReady = true;
    const release = t.holdLan();
    t.client.start();
    await waitFor(() => t.cloud.sockets.length === 1 && t.cloud.sockets[0]!.readyState === 1);
    release();
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("lan");
    // The relay socket is closed before the Mac joined: it never does.
    await waitFor(() => t.cloud.sockets[0]!.readyState === 3);
    t.cloud.holdReady = false;
    await sleep(20);
    expect(t.cloud.relays).toHaveLength(0);
    expect(t.host.tunnels).toHaveLength(1); // the LAN's only
    t.client.stop();
  });

  it("holds a Cloud connection that finishes first until the LAN answers, then uses the LAN", async () => {
    const t = setup({ tuning: { lanHeadStartMs: 1 } });
    const release = t.holdLan();
    t.client.start();
    await waitFor(() => t.cloud.relays.length === 1 && t.host.handshakes === 1);
    await sleep(20);
    // Connected through the Cloud, but nothing goes there while the LAN may still answer.
    expect(t.client.state.status).toBe("connecting");
    expect(t.manager.path).toBeNull();
    release();
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("lan");
    expect(t.paths).toEqual(["lan"]);
    await waitFor(() => t.cloud.openRelays.length === 0);
    expect(relayUnused(t)).toBe(true);
    t.client.stop();
  });

  it("uses the held Cloud connection when the LAN is unreachable", async () => {
    const t = setup({ tuning: { lanHeadStartMs: 1 } });
    t.lan.stale = true; // still advertised, not answering
    t.lan.leave();
    const release = t.holdLan();
    t.client.start();
    await waitFor(() => t.host.handshakes === 1);
    release();
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("relay");
    expect(t.lan.dials).toHaveLength(1);
    t.client.stop();
  });

  it("is unavailable on the LAN within its budget, then on the Cloud", async () => {
    const t = setup({ tuning: { lanHeadStartMs: 1, lanRaceBudgetMs: 50 } });
    t.holdLan(); // never answers
    const started = Date.now();
    await live(t);
    expect(t.manager.path).toBe("relay");
    expect(Date.now() - started).toBeLessThan(1000);
    t.client.stop();
  });

  for (const [failure, status] of [
    ["handshake_failed", "error"],
    ["device_refused", "unauthenticated"],
    ["host_identity_mismatch", "error"],
  ] as const) {
    it(`reports ${failure} on the LAN even when the Cloud connected first, and closes the Cloud unused`, async () => {
      const t = setup({ tuning: { lanHeadStartMs: 1 }, onLan: failure !== "handshake_failed" ? false : true });
      if (failure === "handshake_failed") t.garbled.add(t.listener!.address);
      if (failure === "device_refused") t.lan.advertise(twinOf(t.host));
      if (failure === "host_identity_mismatch") t.lan.advertise(new FakeHost(t.host.hostId), "192.168.1.66");
      const release = t.holdLan();
      t.client.start();
      await waitFor(() => t.host.handshakes === 1); // through the Cloud
      release();
      await waitFor(() => t.client.state.status === status);
      expect(t.client.state.error?.code).toBe(failure);
      expect(t.shown()).toBe("offline");
      await waitFor(() => t.cloud.openRelays.length === 0);
      expect(relayUnused(t)).toBe(true);
      expect(t.paths).toEqual([]);
    });
  }

  it("goes straight to the Cloud on mobile data, without looking on the LAN", async () => {
    const network = new FakeNetwork("cellular");
    const t = setup({ network });
    await live(t);
    expect(t.manager.path).toBe("relay");
    expect(t.lan.discoveries).toBe(0);
    expect(t.lan.dials).toEqual([]);
    t.client.stop();
  });

  it("goes straight to the Cloud without a network, and races on Wi-Fi", async () => {
    const network = new FakeNetwork("none");
    const t = setup({ network });
    await live(t);
    expect(t.lan.discoveries).toBe(0);
    network.kind = "wifi";
    t.client.stop();
    await live(t);
    expect(t.manager.path).toBe("lan");
    t.client.stop();
  });
});

describe("connect progress", () => {
  it("through the Cloud: reaching until the Mac joins, securing during the handshake, then done", async () => {
    const t = setup({ mode: "cloud" });
    let gate = () => {};
    t.cloud.ticketGate = new Promise<void>((r) => (gate = r));
    t.client.start();
    await waitFor(() => tickets(t) === 1);
    expect(t.manager.progress).toBe("reaching");
    t.cloud.ticketGate = null;
    gate();
    await waitFor(() => t.client.state.status === "live");
    expect(t.progress).toEqual(["reaching", "securing", null]);
    expect(t.manager.progress).toBeNull();
    t.client.stop();
  });

  it("is securing only once the relay is ready", async () => {
    const t = setup({ mode: "cloud" });
    t.cloud.holdReady = true;
    t.client.start();
    await waitFor(() => t.cloud.sockets.length === 1 && t.cloud.sockets[0]!.readyState === 1);
    await sleep(20);
    expect(t.progress).toEqual(["reaching"]);
    t.client.stop();
    expect(t.progress).toEqual(["reaching", null]);
  });

  it("on the LAN: reaching, securing, then done once the connection is open", async () => {
    const t = setup();
    const openAtEnd: boolean[] = [];
    t.manager.onProgress((p) => p === null && openAtEnd.push(t.manager.connected));
    await live(t);
    expect(t.manager.path).toBe("lan");
    expect(t.progress).toEqual(["reaching", "securing", null]);
    expect(openAtEnd).toEqual([true]);
    t.client.stop();
  });

  it("on the LAN, back to reaching when one address fails its handshake while another is still being dialed", async () => {
    const t = setup({ tuning: { lanHeadStartMs: 1 } });
    t.dropped.add(t.listener!.address);
    t.lan.advertise(t.host, "192.168.1.21");
    let answer = () => {};
    t.slow.set("192.168.1.21", new Promise<void>((r) => (answer = r)));
    t.cloud.ticketGate = new Promise<void>(() => {});
    t.client.start();
    await waitFor(() => t.progress.length === 3);
    expect(t.progress).toEqual(["reaching", "securing", "reaching"]);
    answer();
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("lan");
    expect(t.progress).toEqual(["reaching", "securing", "reaching", "securing", null]);
    t.client.stop();
  });

  it("local only: back to reaching between addresses tried in turn", async () => {
    const t = setup({ mode: "local" });
    t.dropped.add(t.listener!.address);
    t.lan.advertise(t.host, "192.168.1.21");
    await live(t);
    expect(t.progress).toEqual(["reaching", "securing", "reaching", "securing", null]);
    t.client.stop();
  });

  it("ends from securing when the handshake fails: through the Cloud and on the LAN", async () => {
    const cloud = setup({ mode: "cloud", trusted: false });
    cloud.client.start();
    await waitFor(() => cloud.client.state.status === "unauthenticated");
    expect(cloud.progress).toEqual(["reaching", "securing", null]);

    const lan = setup({ mode: "local" });
    lan.garbled.add(lan.listener!.address);
    lan.client.start();
    await waitFor(() => lan.client.state.status === "error");
    expect(lan.client.state.error?.code).toBe("handshake_failed");
    expect(lan.progress).toEqual(["reaching", "securing", null]);
    expect(lan.manager.connected).toBe(false);
  });

  it("in the race, shows the attempt furthest along: back to reaching when the LAN fails, then the Cloud", async () => {
    const t = setup({ tuning: { lanHeadStartMs: 1 } });
    t.dropped.add(t.listener!.address);
    let gate = () => {};
    t.cloud.ticketGate = new Promise<void>((r) => (gate = r));
    t.client.start();
    await waitFor(() => t.progress.length === 3);
    expect(t.progress).toEqual(["reaching", "securing", "reaching"]);
    t.cloud.ticketGate = null;
    gate();
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("relay");
    expect(t.progress).toEqual(["reaching", "securing", "reaching", "securing", null]);
    t.client.stop();
  });

  it("ends when a connect fails", async () => {
    const t = setup({ mode: "local", onLan: false });
    t.client.start();
    await waitFor(() => t.client.state.status === "reconnecting");
    expect(t.progress).toEqual(["reaching", null]);
    expect(t.manager.progress).toBeNull();
    t.client.stop();
  });

  it("says nothing while a live connection moves to the LAN", async () => {
    const t = setup();
    t.lan.leave();
    await live(t);
    t.lan.join();
    const before = [...t.progress];
    expect(await t.manager.moveToLocal()).toBe("moved");
    expect(t.progress).toEqual(before);
    expect(t.manager.progress).toBeNull();
    t.client.stop();
  });
});

describe("moving to the LAN", () => {
  /** Live through the Cloud; then the LAN comes back. */
  async function onRelay(t: T) {
    t.lan.leave();
    await live(t);
    expect(t.manager.path).toBe("relay");
    t.lan.join();
  }
  const relayTunnel = (t: T) => t.host.tunnels[0]!;
  const lanTunnel = (t: T) => t.host.tunnels[1]!;
  const channel = (t: T, i: number) => t.host.backend.channels[i]!;
  const sentOn = (t: T, i: number, op: string) => (t.host.backend.channels[i]?.sent ?? []).filter((m) => m.op === op);

  it("moves a live Cloud connection to the LAN without reconnecting or reloading", async () => {
    const t = setup();
    t.host.backend.handlers["workspace.list"] = () => [{ workspace_id: "w1", name: "a" }];
    const controller = new HostController(t.client);
    await onRelay(t);
    await waitFor(() => controller.store.getState().workspaces?.length === 1);
    await sleep(30); // the first reads are done
    const diffs = controller.store.getState().diffRevision;
    const reads = t.host.backend.requests.length;

    expect(await t.manager.moveToLocal()).toBe("moved");
    expect(t.manager.path).toBe("lan");
    expect(t.shown()).toBe("lan");
    expect(t.paths).toEqual(["relay", "lan"]);
    expect(t.statuses).toEqual(["connecting", "handshaking", "live"]);
    await waitFor(() => t.cloud.openRelays.length === 0);
    expect(t.lan.openLinks).toHaveLength(1);
    // The LAN's feed held nothing the Cloud had not delivered: no new baseline, nothing re-read.
    expect(snapshots(t)).toBe(1);
    expect(controller.store.getState().diffRevision).toEqual(diffs);
    // Only the LAN's `host.hello`, before anything else on it.
    expect(t.host.backend.requests.slice(reads).map((r) => r.op)).toEqual(["host.hello"]);
    expect(JSON.parse(lanTunnel(t).received[0]!)).toMatchObject({ op: "host.hello" });

    // Requests and the feed go on over the LAN.
    expect(await t.client.request("workspace.list", {})).toHaveLength(1);
    expect(lanTunnel(t).received.some((m) => m.includes('"workspace.list"'))).toBe(true);
    t.host.backend.feedEvent("workspace.removed", { workspace_id: "w2" });
    await waitFor(() => t.feed.some((u) => u.type === "event"));

    // A reconnect still takes a fresh baseline and reloads.
    t.lan.cut();
    await waitFor(() => t.client.state.status === "live" && snapshots(t) === 2);
    expect(controller.store.getState().diffRevision.w1).toBe((diffs.w1 ?? 0) + 1);
    controller.dispose();
    t.client.stop();
  });

  it("holds new requests during the switch and sends them on the LAN", async () => {
    const t = setup();
    await onRelay(t);
    t.host.backend.answerFeed = false;
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
    let answered = false;
    const request = t.client.request("workspace.list", {}).then((r) => {
      answered = true;
      return r;
    });
    await sleep(20);
    expect(answered).toBe(false);
    channel(t, 1).frame({ type: "host.snapshot", ...t.host.backend.snapshot() });
    expect(await moving).toBe("moved");
    expect(await request).toEqual([]);
    expect(lanTunnel(t).received.some((m) => m.includes('"workspace.list"'))).toBe(true);
    expect(relayTunnel(t).received.some((m) => m.includes('"workspace.list"'))).toBe(false);
    t.client.stop();
  });

  it("waits for a request in flight, which completes on the Cloud", async () => {
    const t = setup();
    await onRelay(t);
    let reply: (v: unknown) => void = () => {};
    t.host.backend.handlers["session.send"] = () => new Promise((r) => (reply = r));
    const send = t.client.sendMessage({ session_id: "s1", blocks: [{ type: "text", text: "hi" }] });
    await waitFor(() => t.host.backend.count("session.send") === 1);
    const moving = t.manager.moveToLocal();
    await sleep(30);
    expect(t.manager.path).toBe("relay");
    reply({ session_id: "s1" });
    await send;
    expect(await moving).toBe("moved");
    expect(t.host.backend.count("session.send")).toBe(1);
    expect(relayTunnel(t).received.some((m) => m.includes('"session.send"'))).toBe(true);
    t.client.stop();
  });

  it("stays on the Cloud when the client is still busy at the end of the wait", async () => {
    const t = setup({ tuning: { handoverWaitMs: 50 } });
    await onRelay(t);
    t.host.backend.handlers["session.send"] = () => new Promise(() => {});
    void t.client.sendMessage({ session_id: "s1", blocks: [{ type: "text", text: "hi" }] }).catch(() => {});
    await waitFor(() => t.host.backend.count("session.send") === 1);
    expect(await t.manager.moveToLocal()).toBe("stayed");
    expect(t.manager.path).toBe("relay");
    await waitFor(() => t.lan.openLinks.length === 0);
    expect(t.client.state.status).toBe("live");
    // Requests still go on.
    expect(await t.client.request("workspace.list", {})).toEqual([]);
    t.client.stop();
  });

  it("rolls back to the Cloud when the LAN channel fails during the switch", async () => {
    const t = setup();
    await onRelay(t);
    t.host.backend.answerFeed = false;
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
    // Not shown as local until the LAN's feed is live.
    expect(t.manager.path).toBe("relay");
    const request = t.client.request("workspace.list", {});
    channel(t, 1).drop();
    expect(await moving).toBe("stayed");
    expect(await request).toEqual([]);
    expect(relayTunnel(t).received.some((m) => m.includes('"workspace.list"'))).toBe(true);
    expect(t.manager.path).toBe("relay");
    expect(t.paths).toEqual(["relay"]);
    expect(t.statuses).toEqual(["connecting", "handshaking", "live"]);
    // Subscribed again on the Cloud, which never closed.
    expect(sentOn(t, 0, "host.subscribe")).toHaveLength(2);
    expect(t.cloud.openRelays).toHaveLength(1);
    await waitFor(() => t.lan.openLinks.length === 0);
    t.client.stop();
  });

  it("rolls back to the Cloud when the LAN feed does not start in time, or cannot start", async () => {
    for (const how of ["silent", "refused"] as const) {
      const t = setup({ tuning: { handoverWaitMs: 80 } });
      await onRelay(t);
      t.host.backend.answerFeed = false;
      const moving = t.manager.moveToLocal();
      await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
      if (how === "refused") {
        channel(t, 1).frame({ type: "error", subscription_id: null, error: { code: "internal", message: "no feed" } });
      }
      expect(await moving).toBe("stayed");
      await sleep(30);
      expect(t.manager.path).toBe("relay");
      expect(t.paths).toEqual(["relay"]);
      expect(t.statuses).toEqual(["connecting", "handshaking", "live"]);
      expect(sentOn(t, 0, "host.subscribe")).toHaveLength(2);
      expect(await t.client.request("workspace.list", {})).toEqual([]);
      await waitFor(() => t.lan.openLinks.length === 0);
      t.client.stop();
    }
  });

  it("shows the LAN only once the move is done", async () => {
    const t = setup();
    await onRelay(t);
    t.host.backend.answerFeed = false;
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
    expect(t.paths).toEqual(["relay"]);
    expect(t.shown()).toBe("relay");
    channel(t, 1).frame({ type: "host.snapshot", ...t.host.backend.snapshot() });
    expect(await moving).toBe("moved");
    expect(t.paths).toEqual(["relay", "lan"]);
    t.client.stop();
  });

  it("keeps a liveness check answered while the LAN feed catches up", async () => {
    const network = new FakeNetwork("wifi");
    const t = setup({ network });
    await onRelay(t);
    t.host.backend.answerFeed = false;
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
    // The LAN's snapshot is ahead of the Cloud: the LAN's frames are held.
    t.host.backend.feedSeq = 1;
    channel(t, 1).frame({ type: "host.snapshot", ...t.host.backend.snapshot() });
    network.set("unknown");
    await waitFor(() => sentOn(t, 1, "ping").length === 1);
    channel(t, 1).frame({ type: "pong" });
    await sleep(2100);
    expect(t.statuses).toEqual(["connecting", "handshaking", "live"]);
    channel(t, 0).frame({
      type: "host.event",
      epoch: "e1",
      event: { seq: 1, type: "workspace.removed", payload: { workspace_id: "w1" } },
    });
    expect(await moving).toBe("moved");
    t.client.stop();
  }, 5000);

  it("reports a different host answering on the LAN while on the Cloud, and closes the Cloud", async () => {
    const t = setup();
    await onRelay(t);
    t.host.backend.handlers["host.hello"] = () => hello({ host_id: "host-other" });
    expect(await t.manager.moveToLocal()).toBe("stayed");
    expect(t.client.state).toMatchObject({ status: "error", error: { code: "host_mismatch" } });
    await waitFor(() => t.cloud.openRelays.length === 0 && t.lan.openLinks.length === 0);
  });

  it("ends a move when the client stops while it waits for requests", async () => {
    const t = setup();
    await onRelay(t);
    t.host.backend.handlers["session.send"] = () => new Promise(() => {});
    void t.client.sendMessage({ session_id: "s1", blocks: [{ type: "text", text: "hi" }] }).catch(() => {});
    await waitFor(() => t.host.backend.count("session.send") === 1);
    const moving = t.manager.moveToLocal();
    await waitFor(() => t.host.backend.count("host.hello") === 2); // greeted on the LAN, now waiting
    t.client.stop();
    expect(await moving).toBe("stayed");
    await waitFor(() => t.cloud.openRelays.length === 0 && t.lan.openLinks.length === 0);
    // Nothing is left held: the next connect works.
    await live(t);
    t.client.stop();
  });

  it("ends a move when the client stops after the switch", async () => {
    const t = setup();
    await onRelay(t);
    t.host.backend.answerFeed = false;
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
    t.client.stop();
    expect(await moving).toBe("stayed");
    await waitFor(() => t.cloud.openRelays.length === 0 && t.lan.openLinks.length === 0);
    t.host.backend.answerFeed = true;
    await live(t);
    t.client.stop();
  });

  it("ends a move when the manager is closed", async () => {
    const t = setup();
    await onRelay(t);
    t.host.backend.answerFeed = false;
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
    t.manager.close();
    expect(await moving).toBe("stayed");
    await waitFor(() => t.cloud.openRelays.length === 0 && t.lan.openLinks.length === 0);
    t.client.stop();
  });

  it("runs one move when the network changes and the app returns at once", async () => {
    const network = new FakeNetwork("cellular");
    const t = setup({ network });
    await live(t);
    network.set("wifi");
    t.manager.foreground();
    await waitFor(() => t.manager.path === "lan");
    await sleep(30);
    expect(t.lan.dials).toHaveLength(1);
    expect(t.host.tunnels).toHaveLength(2); // the Cloud's and one on the LAN
    t.client.stop();
  });

  it("neither loses nor repeats session events across the switch", async () => {
    const t = setup();
    await onRelay(t);
    t.client.attachSession("s1");
    await waitFor(() => sentOn(t, 0, "session.subscribe").length === 1);
    const cloudCh = channel(t, 0);
    cloudCh.frame({ type: "snapshot", subscription_id: "sub-1", session_id: "s1", epoch: "e1", snapshot, event_seq: 1 });
    cloudCh.frame({ type: "event", subscription_id: "sub-1", event: delta(2, "a") });
    await waitFor(() => events(t).includes(2));

    t.host.backend.answerFeed = false;
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "session.subscribe").length === 1);
    expect(sentOn(t, 1, "session.subscribe")[0]).toMatchObject({ subscription_id: "sub-1", epoch: "e1", since_seq: 2 });
    // The old path's session events are no longer taken: the LAN replays them.
    cloudCh.frame({ type: "event", subscription_id: "sub-1", event: delta(3, "b") });
    const lanCh = channel(t, 1);
    lanCh.frame({
      type: "replay",
      subscription_id: "sub-1",
      session_id: "s1",
      epoch: "e1",
      events: [delta(2, "a"), delta(3, "b"), delta(4, "c")],
      high_water_seq: 4,
    });
    lanCh.frame({ type: "host.snapshot", ...t.host.backend.snapshot() });
    expect(await moving).toBe("moved");
    lanCh.frame({ type: "event", subscription_id: "sub-1", event: delta(5, "d") });
    await waitFor(() => events(t).includes(5));
    expect(events(t)).toEqual([2, 3, 4, 5]);
    // Never shown attaching again.
    expect(t.frames.filter(([, f]) => f.type === "attaching")).toHaveLength(1);
    t.client.stop();
  });

  it("neither loses nor repeats host feed events across the switch", async () => {
    const t = setup();
    await onRelay(t);
    t.host.backend.answerFeed = false;
    const cloudCh = channel(t, 0);
    const feedEvent = (seq: number) => ({
      type: "host.event" as const,
      epoch: "e1",
      event: { seq, type: "workspace.removed" as const, payload: { workspace_id: `w${seq}` } },
    });
    const seen = () => t.feed.map((u) => (u.type === "event" ? u.event.seq : "snap"));

    // The LAN's snapshot is ahead of the Cloud: held until the Cloud caught up.
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
    const lanCh = channel(t, 1);
    t.host.backend.feedSeq = 2;
    lanCh.frame({ type: "host.snapshot", ...t.host.backend.snapshot() });
    lanCh.frame(feedEvent(3));
    await sleep(20);
    expect(seen()).toEqual(["snap"]);
    cloudCh.frame(feedEvent(1));
    cloudCh.frame(feedEvent(2));
    expect(await moving).toBe("moved");
    await waitFor(() => seen().length === 4);
    lanCh.frame(feedEvent(4));
    await waitFor(() => seen().length === 5);
    expect(seen()).toEqual(["snap", 1, 2, 3, 4]);
    t.client.stop();
  });

  it("takes the LAN's snapshot as a new baseline when the Cloud never catches up", async () => {
    const t = setup({ tuning: { handoverWaitMs: 50 } });
    await onRelay(t);
    t.host.backend.answerFeed = false;
    const moving = t.manager.moveToLocal();
    await waitFor(() => sentOn(t, 1, "host.subscribe").length === 1);
    t.host.backend.feedSeq = 2;
    channel(t, 1).frame({ type: "host.snapshot", ...t.host.backend.snapshot() });
    expect(await moving).toBe("moved");
    await waitFor(() => snapshots(t) === 2);
    expect(t.statuses).toEqual(["connecting", "handshaking", "live"]);
    t.client.stop();
  });

  for (const failure of ["handshake_failed", "host_identity_mismatch"] as const) {
    it(`reports ${failure} on the LAN while on the Cloud, and closes the Cloud`, async () => {
      const t = setup();
      await onRelay(t);
      if (failure === "handshake_failed") t.garbled.add(t.listener!.address);
      else t.lan.advertise(new FakeHost(t.host.hostId), "192.168.1.66");
      expect(await t.manager.moveToLocal()).toBe("stayed");
      expect(t.client.state.status).toBe("error");
      expect(t.client.state.error?.code).toBe(failure);
      expect(t.shown()).toBe("offline");
      await waitFor(() => t.cloud.openRelays.length === 0);
      await sleep(30);
      expect(t.client.state.status).toBe("error"); // not retried behind the user's back
    });
  }

  it("reports a refused device on the LAN while on the Cloud", async () => {
    const t = setup({ onLan: false });
    t.lan.leave();
    await live(t);
    t.lan.join();
    t.lan.advertise(twinOf(t.host));
    expect(await t.manager.moveToLocal()).toBe("stayed");
    expect(t.client.state).toMatchObject({ status: "unauthenticated", error: { code: "device_refused" } });
    await waitFor(() => t.cloud.openRelays.length === 0);
  });

  it("stays on the Cloud, quietly, when the host is not on the LAN", async () => {
    const t = setup({ onLan: false });
    await live(t);
    expect(await t.manager.moveToLocal()).toBe("stayed");
    expect(t.manager.path).toBe("relay");
    expect(t.statuses).toEqual(["connecting", "handshaking", "live"]);
    t.client.stop();
  });

  it("does nothing on the LAN, on mobile data, or outside automatic mode", async () => {
    const onLan = setup();
    await live(onLan);
    expect(await onLan.manager.moveToLocal()).toBe("skipped");
    onLan.client.stop();

    const network = new FakeNetwork("cellular");
    const cellular = setup({ network });
    await live(cellular);
    expect(await cellular.manager.moveToLocal()).toBe("skipped");
    expect(cellular.lan.discoveries).toBe(0);
    cellular.client.stop();

    const cloudOnly = setup({ mode: "cloud" });
    await live(cloudOnly);
    expect(await cloudOnly.manager.moveToLocal()).toBe("skipped");
    cloudOnly.client.stop();
  });

  it("looks on the LAN at once when the app returns to the foreground", async () => {
    const t = setup();
    await onRelay(t);
    t.manager.foreground();
    await waitFor(() => t.manager.path === "lan");
    expect(t.client.state.status).toBe("live");
    t.client.stop();
  });

  it("looks on the LAN at once when the phone joins Wi-Fi", async () => {
    const network = new FakeNetwork("cellular");
    const t = setup({ network });
    await live(t);
    expect(t.manager.path).toBe("relay");
    network.set("wifi");
    await waitFor(() => t.manager.path === "lan");
    expect(t.statuses).toEqual(["connecting", "handshaking", "live"]);
    t.client.stop();
  });

  it("looks on the LAN periodically, less often after misses, again at once on a network change", async () => {
    vi.useFakeTimers();
    const network = new FakeNetwork("wifi");
    const t = setup({ onLan: false, network, tuning: { probeIntervalMs: 1000 }, lanRetry: { baseMs: 500, maxMs: 4000 } });
    try {
      t.client.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(t.client.state.status).toBe("live");
      expect(t.manager.path).toBe("relay");
      expect(t.lan.discoveries).toBe(1); // the start race
      const after = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms);
        return t.lan.discoveries;
      };
      // One miss: every interval; then the LAN retry backoff, never more often.
      expect(await after(800)).toBe(1);
      expect(await after(200)).toBe(2); // ~1 s
      expect(await after(1800)).toBe(2);
      expect(await after(200)).toBe(3); // ~2 s later
      expect(await after(3800)).toBe(3);
      expect(await after(200)).toBe(4); // ~4 s later, the cap
      // Not on mobile data.
      network.set("cellular");
      expect(await after(5000)).toBe(4);
      // Back on Wi-Fi: at once, and every interval again.
      network.set("wifi");
      expect(await after(0)).toBe(5);
      expect(await after(900)).toBe(5);
      expect(await after(200)).toBe(6);
      expect(t.manager.path).toBe("relay");
    } finally {
      t.client.stop();
      vi.useRealTimers();
    }
  });

  it("stops looking on the LAN once closed", async () => {
    vi.useFakeTimers();
    const t = setup({ onLan: false, tuning: { probeIntervalMs: 1000 } });
    try {
      t.client.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(t.manager.path).toBe("relay");
      t.client.stop();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(t.lan.discoveries).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not look on the LAN while on it", async () => {
    vi.useFakeTimers();
    const t = setup({ tuning: { probeIntervalMs: 1000 } });
    try {
      t.client.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(t.manager.path).toBe("lan");
      await vi.advanceTimersByTimeAsync(5000);
      expect(t.lan.discoveries).toBe(1);
    } finally {
      t.client.stop();
      vi.useRealTimers();
    }
  });
});

describe("network changes", () => {
  it("retries at once when the network changes while reconnecting, on the Cloud alone on mobile data", async () => {
    const network = new FakeNetwork("wifi");
    const t = setup({ network, backoff: { baseMs: 60_000, maxMs: 60_000 } });
    await live(t);
    t.lan.leave();
    await waitFor(() => t.client.state.status === "reconnecting");
    await sleep(30);
    expect(t.client.state.status).toBe("reconnecting");
    const [discoveries, dials] = [t.lan.discoveries, t.lan.dials.length];
    network.set("cellular");
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("relay");
    expect([t.lan.discoveries, t.lan.dials.length]).toEqual([discoveries, dials]);
    t.client.stop();
  });

  it("skips the backoff when the network comes back", async () => {
    const network = new FakeNetwork("wifi");
    const t = setup({ network, backoff: { baseMs: 60_000, maxMs: 60_000 } });
    await live(t);
    t.cloud.down = true;
    t.lan.leave();
    await waitFor(() => t.client.state.status === "reconnecting");
    await sleep(30);
    expect(t.client.state.status).toBe("reconnecting");
    t.cloud.down = false;
    t.lan.join();
    network.set("unknown");
    await waitFor(() => t.client.state.status === "live");
    expect(t.manager.path).toBe("lan");
    t.client.stop();
  });

  it("checks the LAN connection when leaving Wi-Fi, and lands on the Cloud without trying the LAN", async () => {
    vi.useFakeTimers();
    const network = new FakeNetwork("wifi");
    const t = setup({ network });
    try {
      t.client.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(t.manager.path).toBe("lan");
      const [discoveries, dials] = [t.lan.discoveries, t.lan.dials.length];
      // The phone left Wi-Fi: the LAN socket is dead but has not closed (the host never answers the ping).
      network.set("cellular");
      await vi.advanceTimersByTimeAsync(1999);
      expect(t.client.state.status).toBe("live");
      await vi.advanceTimersByTimeAsync(100);
      expect(t.client.state.status).toBe("live");
      expect(t.manager.path).toBe("relay");
      expect(t.statuses).toEqual(["connecting", "handshaking", "live", "reconnecting", "handshaking", "live"]);
      expect([t.lan.discoveries, t.lan.dials.length]).toEqual([discoveries, dials]);
      expect(t.lan.openLinks).toHaveLength(0);
    } finally {
      t.client.stop();
      vi.useRealTimers();
    }
  });

  it("checks a Cloud connection too when the network changes", async () => {
    vi.useFakeTimers();
    const network = new FakeNetwork("wifi");
    const t = setup({ network, onLan: false });
    try {
      t.client.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(t.manager.path).toBe("relay");
      // Off Wi-Fi: the Cloud socket it carried may be dead (the host never answers the ping).
      network.set("cellular");
      await vi.advanceTimersByTimeAsync(10);
      expect(t.host.backend.channels[0]!.sent).toContainEqual({ op: "ping" });
      await vi.advanceTimersByTimeAsync(2100);
      expect(t.statuses).toEqual(["connecting", "handshaking", "live", "reconnecting", "handshaking", "live"]);
      expect(t.manager.path).toBe("relay");
    } finally {
      t.client.stop();
      vi.useRealTimers();
    }
  });

  it("stops following the network once stopped", async () => {
    const network = new FakeNetwork("wifi");
    const t = setup({ network });
    await live(t);
    expect(network.watched).toBe(1);
    t.client.stop();
    expect(network.watched).toBe(0);
  });
});

describe("local-only mode", () => {
  it("connects directly and never calls the Cloud", async () => {
    const t = setup({ mode: "local" });
    await live(t);
    expect(t.manager.path).toBe("lan");
    t.lan.cut();
    await waitFor(() => t.client.state.status === "live" && t.lan.openLinks.length === 1);
    expect(t.cloud.http).toEqual([]);
    t.client.stop();
  });

  it("fails clearly when the host is not reachable locally, and keeps trying locally", async () => {
    const t = setup({ mode: "local", onLan: false });
    t.client.start();
    await waitFor(() => t.client.state.status === "reconnecting");
    expect(t.client.state.error?.code).toBe("lan_unavailable");
    expect(t.shown()).toBe("reconnecting");
    await waitFor(() => t.lan.discoveries >= 3);
    expect(t.cloud.http).toEqual([]);
    expect(t.cloud.relays).toHaveLength(0);
    // The host turns LAN access on: connected, still without the Cloud.
    t.lan.advertise(t.host);
    await waitFor(() => t.client.state.status === "live");
    expect(t.cloud.http).toEqual([]);
    t.client.stop();
  });
});

describe("a ticket asked for ahead of time", () => {
  it("is handed out once, and only while young", async () => {
    const t = setup({ mode: "cloud" });
    let now = 1_000;
    const fresh = prefetchTicket(t.cloudClient, t.host.hostId, () => now);
    await waitFor(() => tickets(t) === 1); // asked at once
    now += PREFETCHED_TICKET_MAX_AGE_MS - 1;
    expect(await fresh()).toMatchObject({ ticket: "ticket-1" });
    expect(fresh()).toBeNull();
    const stale = prefetchTicket(t.cloudClient, t.host.hostId, () => now);
    now += PREFETCHED_TICKET_MAX_AGE_MS;
    expect(stale()).toBeNull();
  });

  it("is used by the first relay connection only", async () => {
    let provider: TicketSource | null = null;
    const t = setup({ mode: "cloud", ticket: () => provider?.() ?? null });
    provider = prefetchTicket(t.cloudClient, t.host.hostId);
    await waitFor(() => tickets(t) === 1);
    await live(t);
    expect(tickets(t)).toBe(1); // the prefetched one
    t.cloud.cut();
    await waitFor(() => t.client.state.status === "live" && tickets(t) === 2);
    t.client.stop();
  });

  it("a prefetch that failed: the relay asks for its own", async () => {
    const t = setup({ mode: "cloud", ticket: () => Promise.reject(new Error("offline then")) });
    await live(t);
    expect(tickets(t)).toBe(1);
    t.client.stop();
  });
});

describe("stopping a connect through the Cloud", () => {
  const cases: [string, SetupOptions][] = [
    ["Cloud only", { mode: "cloud" }],
    ["Automatic on mobile data", { network: new FakeNetwork("cellular") }],
    ["Automatic, racing the LAN", { tuning: { lanHeadStartMs: 1 } }],
  ];
  for (const [name, opts] of cases) {
    it(`${name}: closes the relay socket before the Mac joins`, async () => {
      const t = setup(opts);
      t.holdLan();
      t.cloud.holdReady = true;
      t.client.start();
      await waitFor(() => t.cloud.sockets.length === 1 && t.cloud.sockets[0]!.readyState === 1);
      t.client.stop();
      await waitFor(() => t.cloud.sockets[0]!.readyState === 3);
      t.cloud.holdReady = false;
      await sleep(20);
      expect(t.cloud.relays).toHaveLength(0);
      expect(t.host.tunnels).toHaveLength(0);
    });
  }
});

describe("cloud-only mode", () => {
  it("uses the relay and never looks on the LAN", async () => {
    const t = setup({ mode: "cloud" });
    await live(t);
    expect(t.manager.path).toBe("relay");
    expect(t.shown()).toBe("relay");
    t.cloud.cut();
    await waitFor(() => t.client.state.status === "live" && tickets(t) === 2);
    expect(t.lan.discoveries).toBe(0);
    expect(t.lan.dials).toEqual([]);
    t.client.stop();
  });
});

describe("path changes", () => {
  it("falls back to the relay when the LAN goes away (Wi-Fi to cellular)", async () => {
    const t = setup();
    await live(t);
    t.client.attachSession("s1");
    await waitFor(() => t.host.backend.channel.sent.some((m) => m.op === "session.subscribe"));
    let ch = t.host.backend.channel;
    ch.frame({ type: "snapshot", subscription_id: "sub-1", session_id: "s1", epoch: "e1", snapshot, event_seq: 1 });
    ch.frame({ type: "event", subscription_id: "sub-1", event: delta(2, "a") });
    await waitFor(() => events(t).includes(2));

    t.lan.stale = true; // the old advertisement lingers in the cache
    t.lan.leave();
    await waitFor(() => t.client.state.status === "live" && t.manager.path === "relay");
    expect(t.paths).toEqual(["lan", "relay"]);
    // The LAN was tried first, then the relay; the old path is closed.
    expect(t.lan.discoveries).toBe(2);
    expect(t.lan.openLinks).toHaveLength(0);
    expect(t.cloud.openRelays).toHaveLength(1);
    // A fresh baseline on the new path; the session resumes from its cursor.
    await waitFor(() => snapshots(t) === 2);
    await waitFor(() => t.host.backend.channel.sent.some((m) => m.op === "session.subscribe"));
    ch = t.host.backend.channel;
    expect(ch.sent.find((m) => m.op === "session.subscribe")).toMatchObject({ epoch: "e1", since_seq: 2 });
    ch.frame({ type: "replay", subscription_id: "sub-1", session_id: "s1", epoch: "e1", events: [delta(2, "a"), delta(3, "b")], high_water_seq: 3 });
    await waitFor(() => events(t).includes(3));
    expect(events(t)).toEqual([2, 3]);
    t.client.stop();
  });

  it("prefers the LAN after a relay reconnect", async () => {
    const t = setup({ lanRetry: { baseMs: 1, maxMs: 1 } });
    t.lan.leave();
    await live(t);
    expect(t.manager.path).toBe("relay");

    t.lan.join(); // back on the same Wi-Fi
    t.cloud.cut();
    await waitFor(() => t.client.state.status === "live" && t.manager.path === "lan");
    expect(t.paths).toEqual(["relay", "lan"]);
    expect(t.cloud.openRelays).toHaveLength(0);
    t.client.stop();
  });

  it("looks on the LAN at every relay reconnect, alongside the Cloud", async () => {
    const t = setup({ onLan: false, lanRetry: { baseMs: 60_000, maxMs: 60_000 } });
    await live(t);
    for (let i = 0; i < 3; i++) {
      const before = tickets(t);
      t.cloud.cut();
      await waitFor(() => t.client.state.status === "live" && tickets(t) === before + 1);
    }
    expect(t.lan.discoveries).toBe(4);
    expect(t.manager.path).toBe("relay");
    t.client.stop();
  });

  it("retries the LAN first after a LAN drop", async () => {
    const t = setup();
    await live(t);
    t.lan.cut();
    await waitFor(() => t.client.state.status === "live" && t.lan.links.length === 2);
    expect(t.manager.path).toBe("lan");
    expect(tickets(t)).toBe(0);
    t.client.stop();
  });

  it("recovers a host restart over the LAN through a new epoch, without duplicates", async () => {
    const t = setup();
    await live(t);
    t.host.backend.feedEvent("workspace.removed", { workspace_id: "w2" });
    await waitFor(() => t.feed.some((u) => u.type === "event"));

    t.host.restart("e2");
    await waitFor(() => t.client.state.status === "live" && snapshots(t) === 2);
    expect(t.manager.path).toBe("lan");
    const seen = t.feed.map((u) => (u.type === "event" ? `${u.event.seq}` : `snap:${u.snapshot.epoch}`));
    expect(seen).toEqual(["snap:e1", "1", "snap:e2"]);
    t.client.stop();
  });

  it("never resends a mutation interrupted on the LAN", async () => {
    const t = setup();
    await live(t);
    t.host.backend.handlers["session.send"] = () => new Promise(() => {});
    const send = t.client
      .sendMessage({ session_id: "s1", blocks: [{ type: "text", text: "hi" }] })
      .catch((e) => e);
    await waitFor(() => t.host.backend.count("session.send") === 1);
    t.lan.leave();
    expect(await send).toMatchObject({ code: "unknown_outcome" });
    await waitFor(() => t.client.state.status === "live" && t.manager.path === "relay");
    await sleep(30);
    expect(t.host.backend.count("session.send")).toBe(1);
    t.client.stop();
  });
});

describe("isolation", () => {
  it("connects only to the selected host among several on the LAN", async () => {
    const t = setup();
    const other = new FakeHost("host-2");
    other.trusted.add(t.device.publicKey);
    t.lan.advertise(other, "192.168.1.30");
    await live(t);
    expect(t.lan.dials).toEqual([`192.168.1.20:${t.listener!.port}`]);
    expect(other.handshakes).toBe(0);
    t.client.stop();
  });

  it("switching hosts closes the old connection; nothing carries over", async () => {
    const t = setup();
    const b = new FakeHost("host-2");
    b.trusted.add(t.device.publicKey);
    b.backend.handlers["workspace.list"] = () => [{ workspace_id: "wb", name: "b" }];
    t.lan.advertise(b, "192.168.1.30");
    const controllerA = new HostController(t.client);
    await live(t);
    t.host.backend.handlers["workspace.list"] = () => [{ workspace_id: "wa", name: "a" }];

    // Switch: stop A, then a new client and manager for B.
    controllerA.dispose();
    t.client.stop();
    expect(t.lan.openLinks).toHaveLength(0);
    const managerB = new ConnectionManager({
      mode: "auto",
      hostId: b.hostId,
      hostStaticPubkey: b.publicKey,
      deviceSecret: t.device.secret,
      lan: { discover: t.lan.discover, dial: t.lan.dial },
    });
    const clientB = new HostClient({ transport: managerB, expectedHostId: b.hostId, backoff: BACKOFF });
    const controllerB = new HostController(clientB);
    clientB.start();
    await waitFor(() => controllerB.store.getState().workspaces?.length === 1);
    expect(controllerB.store.getState().workspaces).toEqual([{ workspace_id: "wb", name: "b" }]);
    expect(t.lan.openLinks).toHaveLength(1);
    controllerB.dispose();
    clientB.stop();
  });

  it("drops a connection chosen after close()", async () => {
    const t = setup();
    const pending = t.manager.request("host.hello", {}).catch((e) => e);
    t.manager.close();
    expect(await pending).toMatchObject({ code: "network" });
    await sleep(10);
    expect(t.lan.openLinks).toHaveLength(0);
    expect(t.manager.path).toBeNull();
  });
});

describe("active connection", () => {
  it("shows the path only while live", () => {
    expect(activeConnection("live", "lan")).toBe("lan");
    expect(activeConnection("live", "relay")).toBe("relay");
    expect(activeConnection("connecting", "lan")).toBe("connecting");
    expect(activeConnection("handshaking", null)).toBe("connecting");
    expect(activeConnection("reconnecting", "relay")).toBe("reconnecting");
    for (const s of ["disconnected", "unauthenticated", "error"] as const) {
      expect(activeConnection(s, "lan")).toBe("offline");
    }
  });
});
