import { generateDeviceKeys } from "@zwiim/sdk";
import { describe, expect, it } from "vitest";
import { VaultPreferences, VaultSecureStore } from "../src/platform/vault-store";
import { MapVault } from "./support";

describe("VaultSecureStore", () => {
  it("keeps the identity and pins across app restarts", async () => {
    const vault = new MapVault();
    const before = new VaultSecureStore(vault);
    const keys = generateDeviceKeys();
    await before.setDeviceIdentity({ device_id: "mobile-1", keys });
    await before.pinHost({ host_id: "host-1", host_static_pubkey: "pk-1" });
    await before.pinHost({ host_id: "host-2", host_static_pubkey: "pk-2", cloud_url: "https://own.example", name: "Mac" });

    // A new process: a new store over the same platform storage.
    const after = new VaultSecureStore(vault);
    const identity = await after.deviceIdentity();
    expect(identity?.device_id).toBe("mobile-1");
    expect([...identity!.keys.secret]).toEqual([...keys.secret]);
    expect(identity!.keys.publicKey).toBe(keys.publicKey);
    expect(await after.pinnedHost("host-1")).toEqual({
      host_id: "host-1",
      host_static_pubkey: "pk-1",
      lan_endpoint: null,
      cloud_url: null,
      name: null,
    });
    expect(await after.pinnedHost("host-2")).toMatchObject({ cloud_url: "https://own.example", name: "Mac" });
    expect(await after.pinnedHost("host-3")).toBeNull();
  });

  it("stores the secret key once, never the public key, one item per host", async () => {
    const vault = new MapVault();
    const store = new VaultSecureStore(vault);
    const keys = generateDeviceKeys();
    await store.setDeviceIdentity({ device_id: "mobile-1", keys });
    await store.pinHost({ host_id: "host-1", host_static_pubkey: "pk-1" });
    await store.pinHost({ host_id: "host-2", host_static_pubkey: "pk-2" });
    expect([...vault.items.keys()].sort()).toEqual(["device-identity", "pin.host-1", "pin.host-2"]);
    expect(JSON.parse(vault.items.get("device-identity")!)).toEqual({
      device_id: "mobile-1",
      secret: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
  });

  it("deletes a sign-in an older build kept, keeping the device and its pairings", async () => {
    const vault = new MapVault();
    const store = new VaultSecureStore(vault);
    await store.setDeviceIdentity({ device_id: "mobile-1", keys: generateDeviceKeys() });
    await store.pinHost({ host_id: "host-1", host_static_pubkey: "pk-1" });
    vault.items.set("account-token", "access-1");
    vault.items.set("account-session", JSON.stringify({ user_id: "u1", refresh_token: "r" }));
    await store.forgetAccount();
    expect([...vault.items.keys()].sort()).toEqual(["device-identity", "pin.host-1"]);
  });

  it("keeps a host's LAN endpoint with its pin, until the pin goes or is replaced", async () => {
    const vault = new MapVault();
    const store = new VaultSecureStore(vault);
    const endpoint = { addresses: ["192.168.1.20"], port: 7000 };
    // Not pinned: nothing kept.
    await store.setHostLanEndpoint("host-1", endpoint);
    expect(vault.items.size).toBe(0);

    await store.pinHost({ host_id: "host-1", host_static_pubkey: "pk-1" });
    await store.setHostLanEndpoint("host-1", endpoint);
    expect(await new VaultSecureStore(vault).pinnedHost("host-1")).toMatchObject({ host_id: "host-1", host_static_pubkey: "pk-1", lan_endpoint: endpoint });
    await store.setHostLanEndpoint("host-1", null);
    expect((await store.pinnedHost("host-1"))?.lan_endpoint).toBeNull();

    // Pairing again starts over.
    await store.setHostLanEndpoint("host-1", endpoint);
    await store.pinHost({ host_id: "host-1", host_static_pubkey: "pk-2" });
    expect((await store.pinnedHost("host-1"))?.lan_endpoint).toBeNull();
    // A damaged endpoint reads as none; the pin still reads.
    vault.items.set("pin.host-1", JSON.stringify({ host_id: "host-1", host_static_pubkey: "pk-2", lan_endpoint: { addresses: "x", port: 1 } }));
    expect(await store.pinnedHost("host-1")).toMatchObject({ host_id: "host-1", host_static_pubkey: "pk-2", lan_endpoint: null });
  });

  it("forgets one host's pin, keeping the rest", async () => {
    const store = new VaultSecureStore(new MapVault());
    await store.pinHost({ host_id: "host-1", host_static_pubkey: "pk-1" });
    await store.pinHost({ host_id: "host-2", host_static_pubkey: "pk-2" });
    await store.forgetHost("host-1");
    await store.forgetHost("../x");
    expect(await store.pinnedHost("host-1")).toBeNull();
    expect(await store.pinnedHost("host-2")).not.toBeNull();
  });

  it("reads damaged items as absent", async () => {
    const vault = new MapVault();
    const store = new VaultSecureStore(vault);
    vault.items.set("device-identity", "{not json");
    vault.items.set("pin.host-1", JSON.stringify({ host_id: "host-2", host_static_pubkey: "pk" }));
    expect(await store.deviceIdentity()).toBeNull();
    expect(await store.pinnedHost("host-1")).toBeNull();
    vault.items.set("device-identity", JSON.stringify({ device_id: "d", secret: "!!" }));
    expect(await store.deviceIdentity()).toBeNull();
  });

  it("refuses host ids the platform could not key", async () => {
    const store = new VaultSecureStore(new MapVault());
    await expect(store.pinHost({ host_id: "../x", host_static_pubkey: "pk" })).rejects.toThrow("Not a host id");
    expect(await store.pinnedHost("a b")).toBeNull();
  });
});

describe("VaultPreferences", () => {
  it("keeps each host's connection mode and the last host across app restarts", async () => {
    const vault = new MapVault();
    const before = new VaultPreferences(vault);
    expect(await before.connectionModes()).toEqual({});
    expect(await before.lastHost()).toBeNull();
    await before.setConnectionMode("host-1", "cloud");
    await before.setConnectionMode("host-2", "local");
    await before.setConnectionMode("host-1", "auto");
    await before.setLastHost({ host_id: "host-2", name: "Studio Mac" });

    const after = new VaultPreferences(vault);
    expect(await after.connectionModes()).toEqual({ "host-1": "auto", "host-2": "local" });
    expect(await after.lastHost()).toEqual({ host_id: "host-2", name: "Studio Mac" });
    await after.setLastHost(null);
    expect(await after.lastHost()).toBeNull();
    // One item for all modes; nothing else is written.
    expect([...vault.items.keys()].sort()).toEqual(["connection-modes"]);
  });

  it("keeps the worktree chosen on each host", async () => {
    const vault = new MapVault();
    const before = new VaultPreferences(vault);
    expect(await before.workspaces()).toEqual({});
    await before.setWorkspace("host-1", "3f9e1a2c-0000-4000-8000-000000000001");
    await before.setWorkspace("host-2", "w2");
    await before.setWorkspace("host-2", null);
    const after = new VaultPreferences(vault);
    expect(await after.workspaces()).toEqual({ "host-1": "3f9e1a2c-0000-4000-8000-000000000001" });
    vault.items.set("workspaces", JSON.stringify({ "host-1": "w1", "host-2": 7, "bad id": "w3", "host-3": "../x" }));
    expect(await after.workspaces()).toEqual({ "host-1": "w1" });
    await expect(after.setWorkspace("bad id", "w1")).rejects.toThrow("Not a host id");
  });

  it("keeps the groups folded on each host", async () => {
    const vault = new MapVault();
    const before = new VaultPreferences(vault);
    expect(await before.foldedGroups()).toEqual({});
    await before.setFoldedGroups("host-1", ["g1", "g2"]);
    await before.setFoldedGroups("host-2", ["g3"]);
    await before.setFoldedGroups("host-2", []);
    const after = new VaultPreferences(vault);
    expect(await after.foldedGroups()).toEqual({ "host-1": ["g1", "g2"] });
    vault.items.set("folded-groups", JSON.stringify({ "host-1": ["g1", 7, "../x"], "host-2": "g2", "bad id": ["g3"] }));
    expect(await after.foldedGroups()).toEqual({ "host-1": ["g1"] });
    await expect(after.setFoldedGroups("bad id", [])).rejects.toThrow("Not a host id");
  });

  it("keeps the Sessions tab's view on each host, Chats only", async () => {
    const vault = new MapVault();
    const before = new VaultPreferences(vault);
    expect(await before.sessionViews()).toEqual({});
    await before.setSessionsView("host-1", "chats");
    await before.setSessionsView("host-2", "chats");
    await before.setSessionsView("host-2", "workspaces");
    const after = new VaultPreferences(vault);
    expect(await after.sessionViews()).toEqual({ "host-1": "chats" });
    vault.items.set("session-views", JSON.stringify({ "host-1": "chats", "host-2": "sideways", "bad id": "chats" }));
    expect(await after.sessionViews()).toEqual({ "host-1": "chats" });
    await expect(after.setSessionsView("bad id", "chats")).rejects.toThrow("Not a host id");
  });

  it("reads damaged entries as absent", async () => {
    const vault = new MapVault();
    const prefs = new VaultPreferences(vault);
    vault.items.set("connection-modes", JSON.stringify({ "host-1": "cloud", "host-2": "sideways", "bad id": "auto" }));
    vault.items.set("last-host", "{");
    expect(await prefs.connectionModes()).toEqual({ "host-1": "cloud" });
    expect(await prefs.lastHost()).toBeNull();
    vault.items.set("connection-modes", "[]");
    expect(await prefs.connectionModes()).toEqual({});
    await expect(prefs.setConnectionMode("bad id", "auto")).rejects.toThrow("Not a host id");
  });
});

describe("VaultPreferences appearance", () => {
  it("reads the defaults from an empty vault", async () => {
    const prefs = new VaultPreferences(new MapVault());
    expect(await prefs.appearance()).toEqual({ theme: "system", highlight: "#39b5ef" });
  });

  it("keeps the theme and highlight across instances, highlight lowercased", async () => {
    const vault = new MapVault();
    await new VaultPreferences(vault).setAppearance({ theme: "light", highlight: "#FF7A1F" });
    expect(await new VaultPreferences(vault).appearance()).toEqual({ theme: "light", highlight: "#ff7a1f" });
  });

  it("reads garbage as the defaults", async () => {
    for (const raw of ["{not json", JSON.stringify({ theme: "blue", highlight: "red" })]) {
      const vault = new MapVault();
      await vault.setItemAsync("appearance", raw);
      expect(await new VaultPreferences(vault).appearance()).toEqual({ theme: "system", highlight: "#39b5ef" });
    }
  });
});

describe("VaultPreferences side button", () => {
  it("reads nothing kept as null and keeps a spot across instances", async () => {
    const vault = new MapVault();
    expect(await new VaultPreferences(vault).sideButton()).toBeNull();
    await new VaultPreferences(vault).setSideButton(120);
    expect(await new VaultPreferences(vault).sideButton()).toBe(120);
  });

  it("reads garbage as null", async () => {
    for (const raw of ["abc", "-5", "NaN", "{}"]) {
      const vault = new MapVault();
      await vault.setItemAsync("side-button", raw);
      expect(await new VaultPreferences(vault).sideButton()).toBeNull();
    }
  });
});
