import { describe, expect, it } from "vitest";
import { HostController } from "../src/client/controller";
import { HostClient } from "../src/client/host-client";
import type { AgentSummary } from "../src/types/protocol";
import { FakeTransport } from "./fakes";

function setup() {
  const transport = new FakeTransport();
  const client = new HostClient({ transport, random: () => 0.5 });
  const controller = new HostController(client);
  return { transport, controller };
}

const mine = { agent: "custom:mine", name: "Mine", custom: true, source: "manual" } as AgentSummary;

describe("the Agents library", () => {
  it("reads the registry through the Host, fetching again only when asked", async () => {
    const t = setup();
    t.transport.handlers["agent.registry"] = () => ({ agents: [], fetched_at: "2026-12-01T00:00:00Z", stale: null });
    await t.controller.agentRegistry();
    await t.controller.agentRegistry(true);
    expect(t.transport.requests.map((r) => r.params)).toEqual([{}, { refresh: true }]);
  });

  it("adds, changes and removes agents as mutating requests, re-reading the list each time", async () => {
    const t = setup();
    let agents: AgentSummary[] = [];
    t.transport.handlers["agent.list"] = () => agents;
    t.transport.handlers["agent.save_custom"] = () => {
      agents = [mine];
      return { agent: "custom:mine" };
    };
    t.transport.handlers["agent.add_from_registry"] = () => ({ agent: "custom:goose" });
    t.transport.handlers["agent.remove_custom"] = () => {
      agents = [];
      return {};
    };

    const saved = await t.controller.saveCustomAgent({
      name: "Mine",
      command: "my-agent",
      args: ["--acp"],
      env: { API_KEY: "v", KEPT: null },
    });
    expect(saved).toBe("custom:mine");
    expect(t.controller.store.getState().agents).toEqual([mine]);
    expect(await t.controller.addAgentFromRegistry("goose")).toBe("custom:goose");
    await t.controller.removeCustomAgent("mine");
    expect(t.controller.store.getState().agents).toEqual([]);

    const writes = t.transport.requests.filter((r) => r.op !== "agent.list");
    expect(writes.map((r) => [r.op, r.options])).toEqual([
      ["agent.save_custom", { mutating: true }],
      ["agent.add_from_registry", { mutating: true }],
      ["agent.remove_custom", { mutating: true }],
    ]);
    expect(writes[0]!.params).toEqual({
      name: "Mine",
      command: "my-agent",
      args: ["--acp"],
      env: { API_KEY: "v", KEPT: null },
    });
  });

  it("cancels and removes a download, re-reading the list each time", async () => {
    const t = setup();
    let reads = 0;
    t.transport.handlers["agent.list"] = () => {
      reads += 1;
      return [];
    };
    const idle = { installed: false, setup: { state: "idle" } };
    t.transport.handlers["agent.cancel_setup"] = () => idle;
    t.transport.handlers["agent.remove_download"] = () => idle;
    expect(await t.controller.cancelAgentSetup("codex")).toEqual(idle);
    expect(await t.controller.removeAgentDownload("codex")).toEqual(idle);
    expect(reads).toBe(2);
    const writes = t.transport.requests.filter((r) => r.op !== "agent.list");
    expect(writes.map((r) => [r.op, r.params, r.options])).toEqual([
      ["agent.cancel_setup", { agent: "codex" }, { mutating: false }],
      ["agent.remove_download", { agent: "codex" }, { mutating: true }],
    ]);
  });

  it("lists recent projects", async () => {
    const t = setup();
    const project = { path: "/Users/me/app", name: "app", last_used_at: "2026-12-01T00:00:00Z", agents: ["codex"] };
    t.transport.handlers["host.recent_projects"] = () => ({ projects: [project] });
    expect(await t.controller.recentProjects()).toEqual([project]);
  });
});
