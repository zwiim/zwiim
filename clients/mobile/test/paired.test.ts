import type { CloudHost } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import { cloudUrlFor, forgetPaired, migratePairedHosts, pairedHostEntries, rememberPaired } from "../src/host/paired";
import { VaultPreferences, VaultSecureStore } from "../src/platform/vault-store";
import { MapVault } from "./support";

const KEY = "A".repeat(43);
const BUILD_CLOUD = "https://cloud.zwiim.dev";

function phone() {
  const vault = new MapVault();
  return { vault, store: new VaultSecureStore(vault), prefs: new VaultPreferences(vault) };
}

describe("the Macs this phone is paired with", () => {
  it("keeps the last Mac opened when the update comes, once", async () => {
    const { store, prefs } = phone();
    await store.pinHost({ host_id: "mac-1", host_static_pubkey: KEY });
    await prefs.setLastHost({ host_id: "mac-1", name: "Studio" });
    await migratePairedHosts(store, prefs);
    expect(await prefs.pairedHosts()).toEqual(["mac-1"]);
    // Removed later, it stays removed.
    await forgetPaired(store, prefs, "mac-1");
    await store.pinHost({ host_id: "mac-1", host_static_pubkey: KEY });
    await migratePairedHosts(store, prefs);
    expect(await prefs.pairedHosts()).toEqual([]);
  });

  it("keeps nothing for a last Mac without a pin", async () => {
    const { store, prefs } = phone();
    await prefs.setLastHost({ host_id: "mac-1", name: null });
    await migratePairedHosts(store, prefs);
    expect(await prefs.pairedHosts()).toEqual([]);
  });

  it("remembers a pairing, and forgets the Mac with its pin and its choices", async () => {
    const { store, prefs } = phone();
    await store.pinHost({ host_id: "mac-1", host_static_pubkey: KEY });
    await rememberPaired(prefs, "mac-1");
    await rememberPaired(prefs, "mac-2");
    await rememberPaired(prefs, "mac-1");
    expect(await prefs.pairedHosts()).toEqual(["mac-1", "mac-2"]);
    await prefs.setWorkspace("mac-1", "w-1");
    await forgetPaired(store, prefs, "mac-1");
    expect(await prefs.pairedHosts()).toEqual(["mac-2"]);
    expect(await store.pinnedHost("mac-1")).toBeNull();
    expect(await prefs.workspaces()).toEqual({});
  });

  it("asks a Mac's own Cloud, else the one the app is built with", () => {
    expect(cloudUrlFor({ host_id: "m", host_static_pubkey: KEY, cloud_url: "https://own.example" }, BUILD_CLOUD)).toBe(
      "https://own.example",
    );
    expect(cloudUrlFor({ host_id: "m", host_static_pubkey: KEY }, BUILD_CLOUD)).toBe(BUILD_CLOUD);
  });
});

describe("listing them", () => {
  const presenceOf =
    (answers: Record<string, CloudHost[] | Error>, asked: string[][] = []) =>
    async (cloudUrl: string, ids: string[]) => {
      asked.push([cloudUrl, ...ids]);
      const a = answers[cloudUrl];
      if (a instanceof Error) throw a;
      return a ?? [];
    };
  const cloudHost = (host_id: string, online: boolean, last_seen_at: number | null, name: string | null) => ({
    host_id,
    name,
    static_pubkey: KEY,
    online,
    last_seen_at,
  });

  it("shows each paired Mac with its Cloud's presence, online first, asking each Cloud once", async () => {
    const { store, prefs } = phone();
    for (const [id, cloud] of [
      ["mac-1", null],
      ["mac-2", null],
      ["mac-3", "https://own.example"],
    ] as const) {
      await store.pinHost({ host_id: id, host_static_pubkey: KEY, cloud_url: cloud });
      await rememberPaired(prefs, id);
    }
    const asked: string[][] = [];
    const presence = presenceOf(
      {
        [BUILD_CLOUD]: [cloudHost("mac-1", false, 100, "Studio"), cloudHost("mac-2", true, 200, "Laptop")],
        "https://own.example": [cloudHost("mac-3", false, 300, null)],
      },
      asked,
    );
    const hosts = await pairedHostEntries(store, prefs, presence, BUILD_CLOUD);
    expect(hosts.map((h) => [h.host_id, h.name, h.online, h.last_seen_at])).toEqual([
      ["mac-2", "Laptop", true, 200],
      ["mac-3", null, false, 300],
      ["mac-1", "Studio", false, 100],
    ]);
    expect(asked).toEqual([
      [BUILD_CLOUD, "mac-1", "mac-2"],
      ["https://own.example", "mac-3"],
    ]);
    // The name is kept for when the Cloud can't be reached.
    expect((await store.pinnedHost("mac-2"))?.name).toBe("Laptop");
  });

  it("keeps Macs it cannot ask about, offline under the name they had", async () => {
    const { store, prefs } = phone();
    await store.pinHost({ host_id: "mac-1", host_static_pubkey: KEY, name: "Studio" });
    await rememberPaired(prefs, "mac-1");
    const hosts = await pairedHostEntries(store, prefs, presenceOf({ [BUILD_CLOUD]: new Error("offline") }), BUILD_CLOUD);
    expect(hosts).toEqual([
      { host_id: "mac-1", name: "Studio", static_pubkey: KEY, online: false, last_seen_at: null, paired: true },
    ]);
  });

  it("leaves out a Mac whose pin is gone", async () => {
    const { store, prefs } = phone();
    await rememberPaired(prefs, "mac-1");
    expect(await pairedHostEntries(store, prefs, presenceOf({}), BUILD_CLOUD)).toEqual([]);
  });
});
