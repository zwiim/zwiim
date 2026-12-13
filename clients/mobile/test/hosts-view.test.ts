import { describe, expect, it } from "vitest";
import { appConfig } from "../src/config";
import { byLastUsed, hostMeta, hostName, type HostEntry } from "../src/host/paired";

describe("configuration", () => {
  it("needs only a default Cloud, over HTTPS or loopback", () => {
    expect(appConfig({ EXPO_PUBLIC_ZWIIM_CLOUD_URL: "https://cloud.example.com/" })).toEqual({
      cloudUrl: "https://cloud.example.com",
    });
    expect(appConfig({ EXPO_PUBLIC_ZWIIM_CLOUD_URL: "http://127.0.0.1:8443" })).toEqual({ cloudUrl: "http://127.0.0.1:8443" });
    expect(appConfig({ EXPO_PUBLIC_ZWIIM_CLOUD_URL: "http://cloud.example.com" })).toBeNull();
    expect(appConfig({})).toBeNull();
  });
});

describe("a paired Mac's row", () => {
  it("describes each host in its row", () => {
    const now = 100_000;
    const h = (over: Partial<HostEntry>): HostEntry => ({
      host_id: "0123456789abcdef",
      name: null,
      static_pubkey: "pk",
      online: true,
      last_seen_at: now,
      paired: true,
      ...over,
    });
    expect(hostName(h({}))).toBe("Host 01234567");
    expect(hostName(h({ name: " Studio Mac " }))).toBe("Studio Mac");
    // The Mac removed this phone.
    expect(hostMeta(h({ paired: false }), now)).toBe("not paired on this phone");
    expect(hostMeta(h({ paired: false }), now, { active: "lan" })).toBe("not paired on this phone");
    // Online by its Cloud's presence: reached through it, unless Local only.
    expect(hostMeta(h({}), now)).toBe("☁︎ via Zwiim Cloud · paired");
    expect(hostMeta(h({}), now, { mode: "local" })).toBe("online · paired");
    // Only this phone's own live LAN connection says "same network".
    expect(hostMeta(h({}), now, { active: "lan" })).toBe("⌂ same network · paired");
    expect(hostMeta(h({}), now, { mode: "cloud", active: "relay" })).toBe("☁︎ via Zwiim Cloud · paired");
    expect(hostMeta(h({}), now, { active: "connecting" })).toBe("connecting…");
    expect(hostMeta(h({}), now, { active: "reconnecting" })).toBe("reconnecting…");
    expect(hostMeta(h({ online: false, last_seen_at: now - 7300 }), now)).toBe("offline · last seen 2h ago");
    expect(hostMeta(h({ online: false, last_seen_at: null }), now)).toBe("offline");
  });

  it("puts the last host opened first", () => {
    const row = (host_id: string): HostEntry => ({
      host_id,
      name: null,
      static_pubkey: "pk",
      online: true,
      last_seen_at: 1,
      paired: true,
    });
    const hosts = [row("a"), row("b"), row("c")];
    expect(byLastUsed(hosts, "c").map((h) => h.host_id)).toEqual(["c", "a", "b"]);
    expect(byLastUsed(hosts, "gone").map((h) => h.host_id)).toEqual(["a", "b", "c"]);
    expect(byLastUsed(hosts, null)).toBe(hosts);
  });
});
