import { CloudClient, generateDeviceKeys, ZwiimClientError, type KeyPairingInvitation } from "@zwiim/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHostConnection } from "../src/host/open";
import { pairedHostEntries } from "../src/host/paired";
import {
  ensureIdentity,
  invitedHost,
  pairDevice,
  pairingProblem,
  pairingStep,
  problemCopy,
  readPairingCode,
  type PairingState,
} from "../src/pairing/pairing";
import { MemorySecureStore } from "../src/platform/memory-store";
import { VaultPreferences, VaultSecureStore } from "../src/platform/vault-store";
import { FakeCloud, FakeHost } from "../../sdk/test/relay-fakes";
import { FakeNetwork, MapVault, TUNING, waitFor } from "./support";

afterEach(() => {
  vi.unstubAllGlobals();
});

function pairingWorld() {
  const cloud = new FakeCloud();
  const host = new FakeHost();
  cloud.addHost(host, "u1", "Studio Mac");
  /** The phone's Cloud client: no account, asking as its device key. */
  const client = (_url: string, devicePubkey: string) =>
    new CloudClient({ url: cloud.origin, devicePubkey, fetch: cloud.fetch, WebSocket: cloud.WebSocket });
  const chosen = { host_id: host.hostId, static_pubkey: host.publicKey };
  return { cloud, host, client, chosen };
}

const pair = (
  store: MemorySecureStore,
  client: (url: string, devicePubkey: string) => CloudClient,
  invitation: KeyPairingInvitation,
  prefs = new VaultPreferences(new MapVault()),
  shown: string[] = [],
) =>
  pairDevice({
    store,
    prefs,
    cloud: client,
    fallbackCloud: "https://cloud.test",
    invitation,
    deviceName: "Pixel",
    onMatchCode: (c) => shown.push(c),
  }).then(
    () => null,
    (e: unknown) => pairingProblem(e),
  );

describe("reading a pairing QR", () => {
  it("accepts the chosen host's current code", () => {
    const { host, chosen } = pairingWorld();
    const invite = host.invite();
    expect(readPairingCode(JSON.stringify(invite), chosen)).toEqual({ invitation: invite });
  });

  it("names what is wrong with any other", () => {
    const { host, chosen } = pairingWorld();
    const other = new FakeHost("host-2");
    expect(readPairingCode("https://example.com", chosen)).toEqual({ problem: "not_a_code" });
    expect(readPairingCode(JSON.stringify({ v: 1, url: "x" }), chosen)).toEqual({ problem: "not_a_code" });
    const old = host.invite(1000, Date.now() - 5000);
    expect(readPairingCode(JSON.stringify(old), chosen)).toEqual({ problem: "expired" });
    expect(readPairingCode(JSON.stringify(other.invite()), chosen)).toEqual({ problem: "wrong_host" });
    // The chosen host's id with another key: not the host the account enrolled.
    const forged = { ...host.invite(), host_static_pubkey: other.publicKey };
    expect(readPairingCode(JSON.stringify(forged), chosen)).toEqual({ problem: "wrong_host" });
  });
});

describe("scanning without choosing a host", () => {
  it("accepts any current code, and names its host from the paired list", async () => {
    const { host } = pairingWorld();
    const invite = host.invite();
    expect(pairingStep({ step: "scan" }, { type: "scanned", text: JSON.stringify(invite) }, null)).toEqual({
      step: "confirm",
      invitation: invite,
    });
    const listed = { host_id: host.hostId, name: "Studio Mac", static_pubkey: host.publicKey, online: true, last_seen_at: 1, paired: true };
    expect(invitedHost(invite, [listed]).name).toBe("Studio Mac");
    // Not listed yet: it goes by its id and the code's key.
    expect(invitedHost(invite, [])).toEqual({
      host_id: host.hostId,
      name: null,
      static_pubkey: host.publicKey,
      online: false,
      last_seen_at: null,
      paired: false,
    });
  });
});

describe("pairing through the Cloud, without an account", () => {
  it("pairs a new device key once the Mac allows it, pins the QR's key and Cloud, and lists the Mac", async () => {
    const { host, client } = pairingWorld();
    const store = new MemorySecureStore();
    const prefs = new VaultPreferences(new MapVault());
    const shown: string[] = [];
    expect(await pair(store, client, host.invite(300_000, Date.now(), "https://own.example"), prefs, shown)).toBeNull();
    const identity = (await store.deviceIdentity())!;
    expect(identity.device_id).toMatch(/^mobile-[0-9a-f]{16}$/);
    expect(host.paired.get(identity.keys.publicKey)).toEqual({ device_id: identity.device_id, device_name: "Pixel" });
    // The phone showed the digits the Mac's owner was asked with.
    expect(shown).toEqual([host.asked[0]!.match_code]);
    expect(await store.pinnedHost(host.hostId)).toEqual({
      host_id: host.hostId,
      host_static_pubkey: host.publicKey,
      cloud_url: "https://own.example",
      name: null,
    });
    expect(await prefs.pairedHosts()).toEqual([host.hostId]);
    expect((await ensureIdentity(store)).device_id).toBe(identity.device_id);
  });

  it("pins and lists nothing when the Mac's owner denies it", async () => {
    const { host, client } = pairingWorld();
    host.approval = "deny";
    const store = new MemorySecureStore();
    const prefs = new VaultPreferences(new MapVault());
    expect(await pair(store, client, host.invite(), prefs)).toBe("denied");
    expect(await store.pinnedHost(host.hostId)).toBeNull();
    expect(await prefs.pairedHosts()).toBeNull();
  });

  it("refuses a code already used", async () => {
    const { host, client } = pairingWorld();
    const invite = host.invite();
    expect(await pair(new MemorySecureStore(), client, invite)).toBeNull();
    const store = new MemorySecureStore();
    expect(await pair(store, client, invite)).toBe("rejected");
    expect(await store.pinnedHost(host.hostId)).toBeNull();
  });

  it("refuses a code the host let expire", async () => {
    const { host, client } = pairingWorld();
    const invite = host.invite();
    host.codes.set(invite.code, Date.now() - 1);
    expect(await pair(new MemorySecureStore(), client, invite)).toBe("rejected");
  });

  it("reports a Mac its Cloud doesn't know, an offline one, old software, or an unreachable Cloud", async () => {
    const { cloud, host, client } = pairingWorld();
    expect(await pair(new MemorySecureStore(), client, new FakeHost("host-9").invite())).toBe("unknown_host");
    host.outdated = true;
    expect(await pair(new MemorySecureStore(), client, host.invite())).toBe("host_outdated");
    host.outdated = false;
    cloud.legacy = true;
    expect(await pair(new MemorySecureStore(), client, host.invite())).toBe("cloud_outdated");
    cloud.legacy = false;
    cloud.setOnline(host.hostId, false);
    expect(await pair(new MemorySecureStore(), client, host.invite())).toBe("offline");
    cloud.down = true;
    expect(await pair(new MemorySecureStore(), client, host.invite())).toBe("unreachable");
  });

  it("gives every problem words and one next action", () => {
    expect(problemCopy("expired", "Studio Mac")).toMatchObject({ title: "This code expired", action: "scan" });
    expect(problemCopy("rejected", "Studio Mac")).toEqual({
      title: "This code was already used or has expired",
      body: "On your Mac, deny any request you don't recognise, then show a new code.",
      action: "scan",
    });
    expect(problemCopy("denied", "Studio Mac").title).toBe("Your Mac didn't allow this phone");
    expect(problemCopy("host_outdated", "Studio Mac")).toMatchObject({ title: "Update Zwiim on your Mac", action: "scan" });
    expect(problemCopy("cloud_outdated", "Studio Mac")).toMatchObject({ action: "retry" });
    expect(problemCopy("wrong_host", "Studio Mac").body).not.toMatch(/account/);
    expect(problemCopy("offline", "Studio Mac")).toMatchObject({ title: "Studio Mac is offline", action: "retry" });
    expect(pairingProblem(new Error("boom"))).toBe("failed");
  });
});

describe("the pairing screen's steps", () => {
  const { host, chosen } = pairingWorld();
  const invite = host.invite();
  const step = (s: PairingState, ...events: Parameters<typeof pairingStep>[1][]) =>
    events.reduce((st, e) => pairingStep(st, e, chosen), s);

  it("goes explain → scan → confirm → pairing (the digits to compare) → done", () => {
    const scanned = step({ step: "explain" }, { type: "scan" }, { type: "scanned", text: JSON.stringify(invite) });
    expect(scanned).toEqual({ step: "confirm", invitation: invite });
    // The camera keeps reporting the code: nothing changes.
    expect(step(scanned, { type: "scanned", text: "junk" })).toBe(scanned);
    const asked = step(scanned, { type: "pair" }, { type: "match_code", code: "4821" });
    expect(asked).toEqual({ step: "pairing", invitation: invite, matchCode: "4821" });
    expect(step(asked, { type: "paired" })).toEqual({ step: "done", hostId: host.hostId });
    // Digits come only while pairing.
    expect(step(scanned, { type: "match_code", code: "4821" })).toBe(scanned);
  });

  it("fails on a bad scan, and scans again", () => {
    const failed = step({ step: "scan" }, { type: "scanned", text: "junk" });
    expect(failed).toEqual({ step: "failed", problem: "not_a_code", invitation: null });
    expect(step(failed, { type: "retry" })).toEqual({ step: "scan" });
  });

  it("retries the same code when only the network failed, and asks for a new one otherwise", () => {
    const pairing: PairingState = { step: "pairing", invitation: invite };
    const offline = step(pairing, { type: "error", error: new ZwiimClientError("host_offline", "offline") });
    expect(offline).toEqual({ step: "failed", problem: "offline", invitation: invite });
    expect(step(offline, { type: "retry" })).toEqual({ step: "confirm", invitation: invite });
    const used = step(pairing, { type: "error", error: new ZwiimClientError("pairing_rejected", "used") });
    expect(used).toMatchObject({ step: "failed", problem: "rejected" });
    expect(step(used, { type: "retry" })).toEqual({ step: "scan" });
  });
});

describe("hosts → pairing → connection, without an account", () => {
  it("pairs once and reconnects after a restart from the kept identity, pin and list", async () => {
    const cloud = new FakeCloud();
    const host = new FakeHost();
    cloud.addHost(host, "u1", "Studio Mac");
    vi.stubGlobal("fetch", cloud.fetch);
    vi.stubGlobal("WebSocket", cloud.WebSocket);

    const vault = new MapVault();
    const launch = () => ({ store: new VaultSecureStore(vault), prefs: new VaultPreferences(vault) });
    const presence = (url: string, ids: string[]) => new CloudClient({ url }).presence(ids);

    // First launch: nothing paired; pair from the QR (the Mac allows it), connect.
    const app = launch();
    expect(await pairedHostEntries(app.store, app.prefs, presence, cloud.origin)).toEqual([]);
    const read = readPairingCode(JSON.stringify(host.invite(300_000, Date.now(), cloud.origin)), null);
    if (!("invitation" in read)) throw new Error(read.problem);
    await pairDevice({
      store: app.store,
      prefs: app.prefs,
      cloud: (url, devicePubkey) => new CloudClient({ url, devicePubkey }),
      fallbackCloud: cloud.origin,
      invitation: read.invitation,
      deviceName: "Pixel",
    });
    const listed = await pairedHostEntries(app.store, app.prefs, presence, cloud.origin);
    expect(listed.map((h) => [h.name, h.online, h.paired])).toEqual([["Studio Mac", true, true]]);
    expect(cloud.http.every((r) => r.authorization === null)).toBe(true);

    const target = { hostId: host.hostId, cloudUrl: cloud.origin, lanEndpoint: null };
    const first = await openHostConnection(app.store, target, { mode: "auto", dial: null, tuning: TUNING });
    first.connect();
    await waitFor(() => first.view.status === "live");
    expect(first.view.active).toBe("relay");
    expect(await first.request("host.hello", {})).toMatchObject({ host_id: host.hostId });
    first.close();
    const codesLeft = host.codes.size;

    // Killed and relaunched: nothing but the platform storage survives.
    const again = launch();
    expect(await again.prefs.pairedHosts()).toEqual([host.hostId]);
    const second = await openHostConnection(again.store, target, { mode: "cloud", dial: null, tuning: TUNING });
    second.connect();
    await waitFor(() => second.view.status === "live");
    expect(await second.request("host.hello", {})).toMatchObject({ host_id: host.hostId });
    second.close();
    // No second pairing: no code was spent, and the host knows one device.
    expect(host.codes.size).toBe(codesLeft);
    expect(host.paired.size).toBe(1);

    // Local only has no LAN path without discovery: it says so, never the Cloud.
    const local = await openHostConnection(again.store, target, { mode: "local", dial: null, tuning: TUNING });
    const before = cloud.http.length;
    local.connect();
    await waitFor(() => local.view.error?.code === "lan_unavailable");
    expect(cloud.http.length).toBe(before);
    local.close();
  });

  it("still refuses a host that cannot prove the pinned key", async () => {
    const { cloud, host } = pairingWorld();
    vi.stubGlobal("fetch", cloud.fetch);
    vi.stubGlobal("WebSocket", cloud.WebSocket);
    const store = new MemorySecureStore();
    const keys = generateDeviceKeys();
    host.trusted.add(keys.publicKey);
    await store.setDeviceIdentity({ device_id: "mobile-1", keys });
    // Pinned at pairing; the Mac answering now has another key.
    await store.pinHost({ host_id: host.hostId, host_static_pubkey: new FakeHost("x").publicKey });
    const c = await openHostConnection(
      store,
      { hostId: host.hostId, cloudUrl: cloud.origin, lanEndpoint: null },
      { mode: "cloud", dial: null, tuning: TUNING },
    );
    const seen: string[] = [];
    c.subscribe((v) => seen.push(v.status));
    c.connect();
    // The host cannot read a handshake sealed to another key: it closes, and
    // nothing reaches it, however often the phone retries.
    await waitFor(() => cloud.relays.length >= 3);
    expect(seen).not.toContain("live");
    expect(c.view.hostId).toBeNull();
    expect(host.handshakes).toBe(0);
    expect(host.received).toEqual([]);
    c.close();
  });
});

describe("the Cloud ticket at launch", () => {
  async function paired() {
    const { cloud, host } = pairingWorld();
    vi.stubGlobal("fetch", cloud.fetch);
    vi.stubGlobal("WebSocket", cloud.WebSocket);
    const store = new MemorySecureStore();
    const keys = generateDeviceKeys();
    host.trusted.add(keys.publicKey);
    await store.setDeviceIdentity({ device_id: "mobile-1", keys });
    await store.pinHost({ host_id: host.hostId, host_static_pubkey: host.publicKey });
    const tickets = () => cloud.http.filter((r) => r.path.endsWith("/tickets")).length;
    const open = (mode: "auto" | "cloud" | "local", network: FakeNetwork | null = null) =>
      openHostConnection(
        store,
        { hostId: host.hostId, cloudUrl: cloud.origin, lanEndpoint: null },
        { mode, dial: null, tuning: TUNING, network },
      );
    return { cloud, tickets, open };
  }

  it("is asked for while the connection is set up, and used by it", async () => {
    const w = await paired();
    const c = await w.open("auto");
    await waitFor(() => w.tickets() === 1); // before connecting
    c.connect();
    await waitFor(() => c.view.status === "live");
    expect(c.view.active).toBe("relay");
    expect(w.tickets()).toBe(1);
    c.close();
  });

  it("is asked for in Cloud only on Wi-Fi too", async () => {
    const w = await paired();
    (await w.open("cloud", new FakeNetwork("wifi"))).close();
    await waitFor(() => w.tickets() === 1);
  });

  it("is not asked for in Local only, without a network, or in Automatic on Wi-Fi", async () => {
    const w = await paired();
    (await w.open("local")).close();
    (await w.open("auto", new FakeNetwork("none"))).close();
    (await w.open("cloud", new FakeNetwork("none"))).close();
    (await w.open("auto", new FakeNetwork("wifi"))).close();
    await new Promise((r) => setTimeout(r, 20));
    expect(w.tickets()).toBe(0);
  });
});

