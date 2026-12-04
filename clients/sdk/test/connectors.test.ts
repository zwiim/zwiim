import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostController } from "../src/client/controller";
import { HostClient } from "../src/client/host-client";
import { FakeTransport, flush } from "./fakes";

async function live() {
  const transport = new FakeTransport();
  const client = new HostClient({ transport, random: () => 0.5 });
  const controller = new HostController(client);
  client.start();
  await flush();
  transport.channel.open();
  await flush();
  return { transport, controller };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("connector methods", () => {
  it("send each connector operation, the changing ones as mutating", async () => {
    const t = await live();
    const sent = () => t.transport.requests.at(-1);
    const connector = { connector_id: "c1", status: "active" };

    t.transport.handlers["connector.list"] = () => ({ connectors: [connector] });
    expect(await t.controller.listConnectors()).toEqual({ connectors: [connector] });
    expect(sent()).toMatchObject({ op: "connector.list", params: {} });

    const input = {
      name: "Linear",
      url: "https://mcp.linear.app/mcp",
      auth: { kind: "bearer" as const },
      label: "Work",
      secret: "k3y",
    };
    t.transport.handlers["connector.create"] = () => ({ connector, validation_error: null });
    expect((await t.controller.createConnector(input)).connector).toEqual(connector);
    expect(sent()).toMatchObject({ op: "connector.create", params: input, options: { mutating: true } });

    t.transport.handlers["connector.validate"] = () => ({
      connector,
      changes: { added: ["search"], changed: [], removed: [] },
    });
    expect((await t.controller.validateConnector("c1")).changes.added).toEqual(["search"]);
    expect(sent()).toMatchObject({ op: "connector.validate", params: { connector_id: "c1" }, options: { mutating: true } });

    t.transport.handlers["connector.set_secret"] = () => ({ connector, validation_error: null });
    await t.controller.setConnectorSecret("c1", "n3w");
    expect(sent()).toMatchObject({
      op: "connector.set_secret",
      params: { connector_id: "c1", secret: "n3w" },
      options: { mutating: true },
    });
    expect(sent()?.params).not.toHaveProperty("field");
    // One key of a local connector, by name.
    await t.controller.setConnectorSecret("c1", "n3w", "NOTES_TOKEN");
    expect(sent()).toMatchObject({
      op: "connector.set_secret",
      params: { connector_id: "c1", secret: "n3w", field: "NOTES_TOKEN" },
      options: { mutating: true },
    });

    t.transport.handlers["connector.revoke"] = () => ({ connector: { ...connector, status: "revoked" } });
    expect((await t.controller.revokeConnector("c1")).connector.status).toBe("revoked");
    expect(sent()).toMatchObject({ op: "connector.revoke", params: { connector_id: "c1" }, options: { mutating: true } });

    const grant = { grant_id: 7, workspace_id: null, agent: null, default_policy: "ask", new_tools: "deny", tools: [] };
    t.transport.handlers["connector.grant.list"] = () => ({ grants: [grant] });
    expect((await t.controller.listConnectorGrants("c1")).grants).toEqual([grant]);
    expect(sent()).toMatchObject({ op: "connector.grant.list", params: { connector_id: "c1" } });

    t.transport.handlers["connector.grant.set"] = () => ({ grant });
    await t.controller.setConnectorGrant({
      connector_id: "c1",
      agent: "codex",
      default_policy: "ask",
      new_tools: "deny",
    });
    expect(sent()).toMatchObject({
      op: "connector.grant.set",
      params: { connector_id: "c1", agent: "codex", default_policy: "ask", new_tools: "deny" },
      options: { mutating: true },
    });

    t.transport.handlers["connector.tool_policy.set"] = () => ({ grant });
    await t.controller.setConnectorToolPolicy(7, "search", "allow");
    expect(sent()).toMatchObject({
      op: "connector.tool_policy.set",
      params: { grant_id: 7, tool: "search", policy: "allow" },
      options: { mutating: true },
    });

    t.transport.handlers["connector.grant.allow_all"] = () => ({ grant });
    await t.controller.allowAllConnectorTools(7);
    expect(sent()).toMatchObject({ op: "connector.grant.allow_all", params: { grant_id: 7 }, options: { mutating: true } });

    t.transport.handlers["connector.grant.remove"] = () => ({});
    await t.controller.removeConnectorGrant(7);
    expect(sent()).toMatchObject({ op: "connector.grant.remove", params: { grant_id: 7 }, options: { mutating: true } });

    t.transport.handlers["connector.tools"] = () => ({ tools: [] });
    await t.controller.connectorTools("c1");
    expect(sent()).toMatchObject({ op: "connector.tools", params: { connector_id: "c1" } });
    expect(sent()?.options?.mutating).toBeFalsy();

    t.transport.handlers["connector.executions"] = () => ({ executions: [], next_cursor: null });
    const page = await t.controller.listConnectorExecutions({ connector_id: "c1", cursor: "e9", limit: 20 });
    expect(page.next_cursor).toBeNull();
    expect(sent()).toMatchObject({
      op: "connector.executions",
      params: { connector_id: "c1", cursor: "e9", limit: 20 },
    });
    expect(sent()?.options?.mutating).toBeFalsy();

    t.transport.handlers["connector.tool.set_enabled"] = () => ({ connector, tools: [] });
    await t.controller.setConnectorToolEnabled("c1", "search", true);
    expect(sent()).toMatchObject({
      op: "connector.tool.set_enabled",
      params: { connector_id: "c1", tool: "search", enabled: true },
      options: { mutating: true },
    });

    t.transport.handlers["connector.tool_budget.set"] = () => ({ connector });
    await t.controller.setConnectorToolBudget("c1", 6000);
    expect(sent()).toMatchObject({
      op: "connector.tool_budget.set",
      params: { connector_id: "c1", tool_budget: 6000 },
      options: { mutating: true },
    });

    t.transport.handlers["connector.set_enabled"] = () => ({ connector });
    await t.controller.setConnectorEnabled("c1", false);
    expect(sent()).toMatchObject({
      op: "connector.set_enabled",
      params: { connector_id: "c1", enabled: false },
      options: { mutating: true },
    });
  });

  it("lists the catalog, and adds a service from it by id as a mutating operation", async () => {
    const t = await live();
    const sent = () => t.transport.requests.at(-1);
    const entry = {
      catalog_id: "linear",
      name: "Linear",
      description: "Find, create and update issues and projects.",
      url: "https://mcp.linear.app/mcp",
      auth: "oauth",
      key: null,
      added: false,
    };
    t.transport.handlers["connector.catalog.list"] = () => ({ entries: [entry] });
    expect(await t.controller.listConnectorCatalog()).toEqual({ entries: [entry] });
    expect(sent()).toMatchObject({ op: "connector.catalog.list", params: {} });

    const connector = { connector_id: "c1", status: "needs_reauth" };
    t.transport.handlers["connector.create"] = () => ({ connector, validation_error: null });
    await t.controller.createConnector({ catalog_id: "linear", label: "Work" });
    expect(sent()).toMatchObject({
      op: "connector.create",
      params: { catalog_id: "linear", label: "Work" },
      options: { mutating: true },
    });
  });

  it("searches the Registry, with a cursor only when given, and adds a server from it by name and version", async () => {
    const t = await live();
    const sent = () => t.transport.requests.at(-1);
    const entry = {
      name: "ai.exa/exa",
      title: "Exa",
      description: "Search the web.",
      version: "3.5.1",
      url: "https://mcp.exa.ai/mcp",
      website_url: "https://exa.ai",
      headers: [],
      available: true,
      reason: null,
    };
    t.transport.handlers["connector.registry.search"] = () => ({ entries: [entry], next_cursor: "c2" });
    expect(await t.controller.searchConnectorRegistry("exa")).toEqual({ entries: [entry], next_cursor: "c2" });
    expect(sent()).toMatchObject({ op: "connector.registry.search", params: { query: "exa" } });
    expect(sent()?.params).toEqual({ query: "exa" });
    await t.controller.searchConnectorRegistry("exa", "c2");
    expect(sent()?.params).toEqual({ query: "exa", cursor: "c2" });

    const connector = { connector_id: "c1", status: "active" };
    t.transport.handlers["connector.create"] = () => ({ connector, validation_error: null });
    await t.controller.createConnector({ registry: { name: "ai.exa/exa", version: "3.5.1" }, label: "Work" });
    expect(sent()).toMatchObject({
      op: "connector.create",
      params: { registry: { name: "ai.exa/exa", version: "3.5.1" }, label: "Work" },
      options: { mutating: true },
    });
  });

  it("scans the agents' settings, and imports found servers by key as a mutating operation", async () => {
    const t = await live();
    const sent = () => t.transport.requests.at(-1);
    const server = {
      key: "deepwiki",
      agents: ["Claude Code"],
      name: "deepwiki",
      url: "https://mcp.deepwiki.com/mcp",
      transport: "http",
      credential: "none",
      importable: true,
      reason: null,
      added_as: null,
    };
    t.transport.handlers["connector.import.scan"] = () => ({ servers: [server], warnings: [] });
    expect(await t.controller.scanConnectorImports()).toEqual({ servers: [server], warnings: [] });
    expect(sent()).toMatchObject({ op: "connector.import.scan", params: {} });
    expect(sent()?.options?.mutating).toBeFalsy();

    const result = {
      key: "deepwiki",
      connector_id: "c1",
      error: null,
      validation_error: null,
      removed_from: ["Claude Code"],
      removal_error: null,
    };
    t.transport.handlers["connector.import.apply"] = () => ({ results: [result] });
    const imports = [{ key: "deepwiki", label: "Work", remove_from_agents: true }];
    expect(await t.controller.importConnectors(imports)).toEqual({ results: [result] });
    expect(sent()).toMatchObject({
      op: "connector.import.apply",
      params: { imports },
      options: { mutating: true },
    });
  });

  it("starts and cancels a browser sign-in as mutating operations", async () => {
    const t = await live();
    const sent = () => t.transport.requests.at(-1);
    const started = {
      authorize_url: "https://auth.example/authorize?x=1",
      issuer: "https://auth.example",
      origins: ["https://auth.example"],
      expires_at: "2026-12-03T10:00:00Z",
    };
    t.transport.handlers["connector.sign_in.start"] = () => started;
    expect(await t.controller.startConnectorSignIn({ connector_id: "c1" })).toEqual(started);
    expect(sent()).toMatchObject({
      op: "connector.sign_in.start",
      params: { connector_id: "c1" },
      options: { mutating: true },
    });

    t.transport.handlers["connector.sign_in.cancel"] = () => ({});
    await t.controller.cancelConnectorSignIn("c1");
    expect(sent()).toMatchObject({
      op: "connector.sign_in.cancel",
      params: { connector_id: "c1" },
      options: { mutating: true },
    });
  });

  it("looks packages up, approves folders, allows hosts and installs runtimes", async () => {
    const t = await live();
    const sent = () => t.transport.requests.at(-1);
    const connector = { connector_id: "c1", status: "error" };

    const resolved = {
      package: { type: "npm", name: "notes-mcp", version: "1.0.0" },
      bins: ["notes-mcp"],
      description: null,
    };
    t.transport.handlers["connector.package.resolve"] = () => resolved;
    expect(await t.controller.resolveConnectorPackage({ type: "npm", name: "notes-mcp" })).toEqual(resolved);
    expect(sent()).toMatchObject({ op: "connector.package.resolve", params: { type: "npm", name: "notes-mcp" } });
    expect(sent()?.options?.mutating).toBeFalsy();

    const input = {
      package: resolved.package as { type: "npm"; name: string; version: string },
      args: ["{folder:notes}"],
      folders: [{ name: "notes" }],
      secrets: { NOTES_TOKEN: "tok" },
    };
    t.transport.handlers["connector.create"] = () => ({ connector, validation_error: null });
    await t.controller.createConnector(input);
    expect(sent()).toMatchObject({ op: "connector.create", params: input, options: { mutating: true } });

    t.transport.handlers["connector.folders.set"] = () => ({ connector });
    await t.controller.setConnectorFolders("c1", [{ name: "notes", path: "/data/notes", write: false }]);
    expect(sent()).toMatchObject({
      op: "connector.folders.set",
      params: { connector_id: "c1", folders: [{ name: "notes", path: "/data/notes", write: false }] },
      options: { mutating: true },
    });

    t.transport.handlers["connector.endpoint.allow"] = () => ({ connector });
    await t.controller.allowConnectorEndpoint("c1", "https://api.github.com");
    expect(sent()).toMatchObject({
      op: "connector.endpoint.allow",
      params: { connector_id: "c1", origin: "https://api.github.com" },
      options: { mutating: true },
    });
    t.transport.handlers["connector.endpoint.remove"] = () => ({ connector });
    await t.controller.removeConnectorEndpoint("c1", "https://api.github.com");
    expect(sent()).toMatchObject({ op: "connector.endpoint.remove", options: { mutating: true } });

    const missing = { state: "missing", version: null, source: null, need: "Node 22.21 or later", found: null, done: null, total: null, error: null };
    t.transport.handlers["connector.runtime.status"] = () => ({ supported: true, reason: null, node: missing, uv: missing });
    expect((await t.controller.connectorRuntimeStatus()).node.need).toBe("Node 22.21 or later");
    expect(sent()).toMatchObject({ op: "connector.runtime.status", params: {} });
    expect(sent()?.options?.mutating).toBeFalsy();

    t.transport.handlers["connector.runtime.install"] = () => ({ runtime: "node", state: { ...missing, state: "installing", done: 0 } });
    expect((await t.controller.installConnectorRuntime("node")).state.state).toBe("installing");
    expect(sent()).toMatchObject({ op: "connector.runtime.install", params: { runtime: "node" }, options: { mutating: true } });
  });
});
