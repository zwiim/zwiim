import { afterEach, describe, expect, it, vi } from "vitest";
import { generateDeviceKeys } from "../src/remote/keys";
import type { ByteChannel } from "../src/remote/tunnel";
import { LanTransport, type LanDial } from "../src/transport/lan";
import { FakeLan, garbleChannel } from "./lan-fakes";
import { FakeHost } from "./relay-fakes";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const host = new FakeHost();
  const lan = new FakeLan();
  const device = generateDeviceKeys();
  host.trusted.add(device.publicKey);
  /** Dials held until released, by address. */
  const held = new Map<string, () => void>();
  const hold = (address: string) => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    held.set(address, release);
    return gate;
  };
  const gated = new Map<string, Promise<void>>();
  const behaviour = new Map<string, "hang" | "garble">();
  const dial: LanDial = async (endpoint, options) => {
    const gate = gated.get(endpoint.address);
    if (gate) await gate;
    const b = behaviour.get(endpoint.address);
    if (b === "hang") return new Promise<ByteChannel>(() => {});
    if (b === "garble") {
      lan.dials.push(`${endpoint.address}:${endpoint.port}`);
      return garbleChannel();
    }
    return lan.dial(endpoint, options);
  };
  const transport = (addresses: string[], raceBudgetMs?: number) => {
    const port = lan.advertise(host, addresses[0]).port;
    const ad = { instance: host.hostId, port, addresses, txt: { v: "1", id: host.hostId, pk: host.publicKey } };
    for (const a of addresses.slice(1)) {
      // Every address reaches the same host.
      lan.advertise(host, a, false).port = port;
    }
    return new LanTransport({
      hostId: host.hostId,
      hostStaticPubkey: host.publicKey,
      deviceSecret: device.secret,
      discover: async () => [ad],
      dial,
      ...(raceBudgetMs === undefined ? {} : { raceBudgetMs }),
    });
  };
  return { host, lan, dial, transport, held, hold, gated, behaviour };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a local attempt with a race budget", () => {
  it("dials every address at once and uses the first handshake", async () => {
    const t = setup();
    t.gated.set("192.168.1.20", t.hold("192.168.1.20"));
    const transport = t.transport(["192.168.1.20", "10.0.0.20"], 1500);
    await transport.connect();
    expect(transport.connected).toBe(true);
    // The second address answered while the first was still dialing.
    expect(t.lan.dials.map((d) => d.split(":")[0])).toEqual(["10.0.0.20"]);
    // The slow one finishes after: it is closed, not kept.
    t.held.get("192.168.1.20")!();
    await sleep(30);
    expect(t.lan.openLinks).toHaveLength(1);
    expect(await transport.request("host.hello", {})).toMatchObject({ host_id: t.host.hostId });
    transport.close();
    await sleep(10);
    expect(t.lan.openLinks).toHaveLength(0);
  });

  it("a trust failure from any address fails at once", async () => {
    const t = setup();
    t.behaviour.set("192.168.1.20", "hang");
    t.behaviour.set("10.0.0.20", "garble");
    const transport = t.transport(["192.168.1.20", "10.0.0.20"], 60_000);
    const started = Date.now();
    const err = await transport.connect().catch((e) => e);
    expect(err).toMatchObject({ code: "handshake_failed" });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("is unavailable within the budget when no address answers", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.behaviour.set("192.168.1.20", "hang");
    t.behaviour.set("10.0.0.20", "hang");
    const transport = t.transport(["192.168.1.20", "10.0.0.20"], 1500);
    let result: unknown = "pending";
    void transport.connect().then(
      () => (result = "connected"),
      (e) => (result = e),
    );
    await vi.advanceTimersByTimeAsync(1499);
    expect(result).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toMatchObject({ code: "lan_unavailable" });
  });

  it("without a budget dials one address after another, as before", async () => {
    const t = setup();
    t.behaviour.set("192.168.1.20", "garble");
    const transport = t.transport(["192.168.1.20", "10.0.0.20"]);
    // The first address fails the attempt: the second is never dialed.
    expect(await transport.connect().catch((e) => e)).toMatchObject({ code: "handshake_failed" });
    expect(t.lan.dials.map((d) => d.split(":")[0])).toEqual(["192.168.1.20"]);
  });

  it("is unavailable at once when no endpoint has an address to dial", async () => {
    vi.useFakeTimers();
    const t = setup();
    const transport = t.transport(["192.168.1.20"], 1500);
    vi.spyOn(transport as unknown as { find: () => Promise<unknown[]> }, "find").mockResolvedValue([
      { hostId: t.host.hostId, hostStaticPubkey: t.host.publicKey, addresses: [], port: 1 },
    ]);
    let result: unknown = "pending";
    void transport.connect().then(
      () => (result = "connected"),
      (e) => (result = e),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toMatchObject({ code: "lan_unavailable" });
  });
});
