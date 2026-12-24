import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostClient,
  CLIENT_CAPABILITIES,
  HostController,
  ZwiimClientError,
  type CatalogEntry,
  type RegistryEntry,
  type ImportCandidate,
  type Connector,
  type LocalConnector,
  type RuntimeState,
  type ConnectorGrant,
  type ConnectorExecution,
  type ConnectorTool,
  type WorkspaceInfo,
} from "@zwiim/sdk";
import { openLink, pickFolder } from "@/lib/bridge";
import { HostProvider, RemoteHostContext } from "@/lib/host-context";
import {
  allowedHere,
  byWeight,
  callOutcome,
  customLimit,
  guessName,
  heavy,
  isLocalUrl,
  limitThatFits,
  notInChatsLine,
  rootOf,
  sessionCost,
  shownGrant,
  toolChoice,
  toolGroup,
} from "@/lib/connectors";
import { ConnectorsButton } from "@/panels/connectors/ConnectorsButton";
import { ConnectorsDialog } from "@/panels/connectors/ConnectorsDialog";
import { FakeTransport, hostHello, tick } from "./fakes";

vi.mock("@/lib/bridge", async (actual) => ({
  ...(await actual<typeof import("@/lib/bridge")>()),
  openLink: vi.fn(async () => {}),
  pickFolder: vi.fn(async () => null as string | null),
}));

afterEach(() => {
  cleanup();
  vi.mocked(openLink).mockClear();
  vi.mocked(pickFolder).mockReset();
  vi.mocked(pickFolder).mockResolvedValue(null);
});

const workspace = (id: string, parent: string | null = null): WorkspaceInfo => ({
  workspace_id: id,
  name: id === "w1" ? "zwiim" : id,
  alias: null,
  kind: parent ? "worktree" : "root",
  parent_workspace_id: parent,
  is_git_repo: true,
  branch: "main",
  base_branch: null,
  base_commit: null,
  removed: false,
  display_path: null,
} as WorkspaceInfo);

const tool = (name: string, extra: Partial<ConnectorTool> = {}): ConnectorTool => ({
  name,
  title: null,
  description: `What ${name} does.`,
  input_schema: {},
  output_schema: null,
  annotations: null,
  enabled: true,
  estimate: 200,
  ...extra,
});

const connector = (extra: Partial<Connector> = {}): Connector => ({
  connector_id: "c1",
  name: "Linear",
  label: "Default",
  slug: "linear",
  url: "https://mcp.linear.app/mcp",
  status: "active",
  error: null,
  last_validated_at: null,
  created_at: "2026-11-27T00:00:00Z",
  credentials: "keychain",
  endpoints: [],
  tool_count: 3,
  tool_budget: 1000,
  tools_used: 600,
  enabled: true,
  ...extra,
});

const grant = (extra: Partial<ConnectorGrant> = {}): ConnectorGrant => ({
  grant_id: 1,
  workspace_id: "w1",
  agent: null,
  default_policy: "ask",
  new_tools: "ask",
  created_at: "2026-11-27T00:00:00Z",
  tools: [],
  ...extra,
});

describe("connector helpers", () => {
  it("shows Off for a tool that is off or denied, Allow only for a current allow", () => {
    const g = grant({
      tools: [
        { name: "a", policy: "allow", changed: false },
        { name: "b", policy: "allow", changed: true },
        { name: "c", policy: "deny", changed: false },
      ],
    });
    expect(toolChoice(tool("a"), g)).toBe("allow");
    expect(toolChoice(tool("b"), g)).toBe("ask");
    expect(toolChoice(tool("c"), g)).toBe("off");
    expect(toolChoice(tool("d"), g)).toBe("ask");
    expect(toolChoice(tool("a", { enabled: false }), g)).toBe("off");
    expect(toolChoice(tool("d"), null)).toBe("ask");
  });

  it("shows this workspace's grant before every workspace's, and never one for an agent", () => {
    const mine = grant({ grant_id: 1, workspace_id: "w1" });
    const all = grant({ grant_id: 2, workspace_id: null });
    const agent = grant({ grant_id: 3, workspace_id: "w1", agent: "codex" });
    expect(shownGrant([all, agent, mine], "w1")).toBe(mine);
    expect(shownGrant([all, agent], "w1")).toBe(all);
    expect(shownGrant([agent], "w1")).toBeNull();
    expect(rootOf([workspace("w1"), workspace("w2", "w1")], "w2")).toBe("w1");
  });

  it("groups by the server's hints, and finds the smallest limit that fits", () => {
    expect(toolGroup(tool("a", { annotations: { readOnlyHint: true } }))).toBe("read");
    expect(toolGroup(tool("a", { annotations: { destructiveHint: true } }))).toBe("destructive");
    expect(toolGroup(tool("a"))).toBe("write");
    expect(limitThatFits(1240, 3120)).toBe(4500);
    expect(limitThatFits(100, 200)).toBe(1000);
    // Past the presets, up to the 100,000 ceiling.
    expect(limitThatFits(2000, 9000)).toBe(11000);
    expect(limitThatFits(99000, 2000)).toBeNull();
  });

  it("reads a custom limit, marks heavy tools and puts the heaviest first", () => {
    expect(customLimit("25,000")).toBe(25000);
    expect(customLimit(" 1000 ")).toBe(1000);
    expect(customLimit("100000")).toBe(100000);
    for (const bad of ["999", "100001", "1.5", "lots", ""]) expect(customLimit(bad)).toBeNull();
    expect(heavy(tool("a", { estimate: 2000 }))).toBe(false);
    expect(heavy(tool("a", { estimate: 2001 }))).toBe(true);
    const sorted = [tool("b", { estimate: 300 }), tool("a", { estimate: 300 }), tool("c", { estimate: 9000 })].sort(byWeight);
    expect(sorted.map((t) => t.name)).toEqual(["c", "a", "b"]);
  });

  it("adds up the tools that are on across the active connectors allowed here", () => {
    const connectors = [
      connector({ connector_id: "a", tools_used: 5000 }),
      connector({ connector_id: "b", tools_used: 4000 }),
      connector({ connector_id: "c", tools_used: 3000, status: "error" }),
      connector({ connector_id: "d", tools_used: 2000 }),
      connector({ connector_id: "e", tools_used: 1000, enabled: false }),
    ];
    const grants = {
      a: [grant({ workspace_id: "w1" })],
      b: [grant({ workspace_id: null })],
      c: [grant({ workspace_id: "w1" })],
      d: [grant({ workspace_id: "other" })],
      e: [grant({ workspace_id: null })],
    };
    expect(sessionCost(connectors, grants, "w1")).toBe(9000);
  });

  it("reads a chat against every-workspace grants only", () => {
    expect(rootOf([workspace("w1"), workspace("w2", "w1")], null)).toBeNull();
    const own = grant({ workspace_id: "w1" });
    const all = grant({ grant_id: 2, workspace_id: null });
    expect(allowedHere([own], null)).toBe(false);
    expect(allowedHere([own, all], null)).toBe(true);
    expect(shownGrant([own], null)).toBeNull();
    expect(shownGrant([own, all], null)).toBe(all);
    expect(shownGrant([own, all], "w1")).toBe(own);
    expect(sessionCost([connector({ connector_id: "a", tools_used: 700 })], { a: [own] }, null)).toBe(0);
    expect(sessionCost([connector({ connector_id: "a", tools_used: 700 })], { a: [all] }, null)).toBe(700);
  });

  it("says why a connector is not on in a chat", () => {
    const spaces = [workspace("w1"), workspace("w3")];
    expect(notInChatsLine([], spaces)).toBe("Not allowed anywhere yet");
    expect(notInChatsLine([grant({ workspace_id: "w1" }), grant({ workspace_id: "w3" })], spaces)).toBe("Only in zwiim, w3");
    expect(notInChatsLine([grant({ workspace_id: "gone" })], spaces)).toBe("Only in some workspaces");
  });

  it("guesses a name from the address, and knows a local server", () => {
    expect(guessName("https://mcp.linear.app/mcp")).toBe("Linear");
    expect(guessName("nonsense")).toBe("");
    expect(guessName("http://127.0.0.1:3000/mcp")).toBe("");
    expect(guessName("http://[::1]:3000/mcp")).toBe("");
    expect(guessName("http://localhost:3000/mcp")).toBe("");
    expect(isLocalUrl("http://localhost:3000/mcp")).toBe(true);
    expect(isLocalUrl("http://192.168.1.4/mcp")).toBe(true);
    expect(isLocalUrl("https://mcp.linear.app/mcp")).toBe(false);
  });
});

const execution = (id: string, extra: Partial<ConnectorExecution> = {}): ConnectorExecution => ({
  execution_id: id,
  tool: "list_issues",
  state: "succeeded",
  reason: null,
  detail: null,
  arg_keys: ["team"],
  received_at: "2026-11-27T10:00:00Z",
  dispatched_at: "2026-11-27T10:00:00Z",
  finished_at: "2026-11-27T10:00:01Z",
  upstream_ms: 465,
  overhead_ms: 2,
  ...extra,
});

describe("callOutcome", () => {
  it("says how a call ended in a few words", () => {
    expect(callOutcome(execution("e"))).toEqual({ text: "ran", tone: "ok" });
    expect(callOutcome(execution("e", { state: "awaiting_approval" }))).toEqual({ text: "waiting for you", tone: "brand" });
    expect(callOutcome(execution("e", { state: "rejected", reason: "not_exposed" })).text).toBe("tool off");
    expect(callOutcome(execution("e", { state: "rejected", reason: "denied" })).text).toBe("not allowed");
    expect(callOutcome(execution("e", { state: "rejected", reason: "paused" })).text).toBe(
      "paused: service kept failing",
    );
    expect(callOutcome(execution("e", { state: "approval_denied" })).text).toBe("you denied");
    expect(callOutcome(execution("e", { state: "outcome_unknown" }))).toEqual({ text: "may have run", tone: "brand" });
    expect(callOutcome(execution("e", { state: "tool_error" })).tone).toBe("bad");
  });
});

const service = (extra: Partial<CatalogEntry>): CatalogEntry => ({
  catalog_id: "linear",
  name: "Linear",
  description: "Find, create and update issues and projects.",
  url: "https://mcp.linear.app/mcp",
  auth: "oauth",
  key: null,
  added: false,
  ...extra,
});

/** What the Host's catalog lists: a key, a sign-in and an open service. */
const SERVICES: CatalogEntry[] = [
  service({
    catalog_id: "github",
    name: "GitHub",
    description: "Read and change repositories, issues and pull requests.",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "key",
    key: {
      header: "Authorization",
      format: "Bearer {}",
      hint: "A personal access token from GitHub's developer settings",
      hint_url: "https://github.com/settings/personal-access-tokens",
    },
  }),
  service({ added: true }),
  service({
    catalog_id: "exa",
    name: "Exa",
    description: "Search the web and fetch pages.",
    url: "https://mcp.exa.ai/mcp",
    auth: "none",
  }),
];

const found = (extra: Partial<RegistryEntry>): RegistryEntry => ({
  name: "ai.exa/exa",
  title: "Exa Search",
  description: "Web search for agents.",
  version: "3.5.1",
  url: "https://mcp.exa.ai/mcp",
  website_url: "https://exa.ai",
  headers: [],
  available: true,
  reason: null,
  ...extra,
});

/** A Host with connectors that answers the way the real one does. */
function connectorHost(
  init: { connectors?: Connector[]; grants?: ConnectorGrant[]; tools?: ConnectorTool[] } = {},
) {
  const t = new FakeTransport();
  const state = {
    connectors: init.connectors ?? [connector()],
    grants: init.grants ?? [grant()],
    tools: init.tools ?? [
      tool("list_issues", { annotations: { readOnlyHint: true } }),
      tool("create_issue"),
      tool("delete_comment", { annotations: { destructiveHint: true }, enabled: false, estimate: 700 }),
    ],
    nextGrant: 10,
  };
  const c = () => state.connectors[0]!;
  const used = () => state.tools.filter((x) => x.enabled).reduce((n, x) => n + x.estimate, 0);
  const sync = () => {
    if (state.connectors[0]) state.connectors[0] = { ...c(), tools_used: used() };
  };
  sync();
  t.handlers["workspace.list"] = () => [workspace("w1"), workspace("w2", "w1")];
  t.handlers["connector.list"] = () => ({ connectors: state.connectors });
  t.handlers["connector.catalog.list"] = () => ({ entries: SERVICES });
  t.handlers["connector.registry.search"] = () => ({ entries: [], next_cursor: null });
  t.handlers["connector.grant.list"] = () => ({ grants: state.grants });
  t.handlers["connector.tools"] = () => ({ tools: state.tools });
  t.handlers["connector.executions"] = () => ({ executions: [], next_cursor: null });
  t.handlers["connector.tool.set_enabled"] = (p: { tool: string; enabled: boolean }) => {
    const target = state.tools.find((x) => x.name === p.tool)!;
    if (p.enabled && !target.enabled && used() + target.estimate > c().tool_budget) {
      throw new ZwiimClientError("over_budget", "Over the limit", 409, {
        needs: target.estimate,
        left: c().tool_budget - used(),
        tool_budget: c().tool_budget,
      });
    }
    state.tools = state.tools.map((x) => (x.name === p.tool ? { ...x, enabled: p.enabled } : x));
    sync();
    return { connector: c(), tools: state.tools };
  };
  t.handlers["connector.set_enabled"] = (p: { enabled: boolean }) => {
    state.connectors[0] = { ...c(), enabled: p.enabled };
    return { connector: c() };
  };
  t.handlers["connector.tool_budget.set"] = (p: { tool_budget: number }) => {
    state.connectors[0] = { ...c(), tool_budget: p.tool_budget };
    return { connector: c() };
  };
  t.handlers["connector.tool_policy.set"] = (p: { grant_id: number; tool: string; policy: "allow" | "ask" | "deny" }) => {
    state.grants = state.grants.map((g) =>
      g.grant_id === p.grant_id
        ? { ...g, tools: [...g.tools.filter((r) => r.name !== p.tool), { name: p.tool, policy: p.policy, changed: false }] }
        : g,
    );
    return { grant: state.grants.find((g) => g.grant_id === p.grant_id)! };
  };
  t.handlers["connector.grant.set"] = (p: { workspace_id?: string }) => {
    const scope = p.workspace_id ?? null;
    const found = state.grants.find((g) => g.workspace_id === scope && g.agent === null);
    if (found) return { grant: found };
    const made = grant({ grant_id: state.nextGrant++, workspace_id: scope });
    state.grants = [...state.grants, made];
    return { grant: made };
  };
  t.handlers["connector.grant.remove"] = (p: { grant_id: number }) => {
    state.grants = state.grants.filter((g) => g.grant_id !== p.grant_id);
    return {};
  };
  return { t, state };
}

/** The Read, Write and Destructive headers, which fold their group away. */
const groupHeaders = () => screen.queryAllByRole("button", { name: /^(Read|Write|Destructive) \d+ of / });

async function mount(
  t: FakeTransport,
  ui: "dialog" | "button" = "dialog",
  groups: "open" | "closed" = "open",
  remote = false,
  workspaceId: string | null = "w2",
) {
  const client = new HostClient({ transport: t });
  const controller = new HostController(client);
  client.start();
  await tick();
  render(
    <HostProvider value={controller}>
      <RemoteHostContext.Provider value={remote}>
        {ui === "dialog" ? (
          <ConnectorsDialog workspaceId={workspaceId} onClose={() => {}} />
        ) : (
          <ConnectorsButton workspaceId={workspaceId} />
        )}
      </RemoteHostContext.Provider>
    </HostProvider>,
  );
  await tick();
  if (ui === "dialog" && groups === "open") await openTools();
}

/** The Tools tab, its groups opened. */
async function openTools() {
  fireEvent.click(screen.getByRole("tab", { name: /^Tools/ }));
  await tick();
  for (const header of groupHeaders()) if (header.getAttribute("aria-expanded") === "false") fireEvent.click(header);
}
const overview = () => fireEvent.click(screen.getByRole("tab", { name: "Reach" }));

/** From the search, to the setup for an address. */
async function byAddress() {
  await tick();
  fireEvent.click(screen.getByRole("button", { name: "Paste its address" }));
}

/** Folds the open setup step and opens the next. */
const next = () => fireEvent.click(screen.getByRole("button", { name: "Continue" }));

const ops = (t: FakeTransport, op: string) => t.calls.filter((c) => c.op === op).map((c) => c.params);
const row = (name: string) => within(screen.getByTestId(`tool-${name}`));
const pick = async (name: string, choice: "Off" | "Ask" | "Allow") => {
  fireEvent.click(row(name).getByRole("radio", { name: choice }));
  await tick();
};
const checked = (name: string) => row(name).getByRole("radio", { checked: true }).textContent;

describe("ConnectorsDialog", () => {
  it("lists the connector under the worktree's root and shows its tools by group", async () => {
    const { t } = connectorHost();
    await mount(t, "dialog", "closed");
    expect(screen.getByRole("heading", { name: /^In zwiim\s*1$/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "zwiim", checked: true })).toBeTruthy();
    await openTools();
    expect(checked("list_issues")).toBe("Ask");
    expect(checked("delete_comment")).toBe("Off");
    expect(screen.getByRole("button", { name: "Read 1 of 1 on, about 200" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Destructive 0 of 1 on" })).toBeTruthy();
    expect(screen.getByTestId("connector-c1").textContent).toContain("3 tools");
  });

  it("lets the search box show the focus ring", async () => {
    const { t } = connectorHost();
    await mount(t, "dialog", "closed");
    expect(screen.getByLabelText("Search connectors").className).not.toContain("outline-none");
  });

  it("groups start open as headings that say what is on in each, and fold away on a click", async () => {
    const { t } = connectorHost();
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("tab", { name: /^Tools/ }));
    expect(screen.getAllByTestId(/^tool-/)).toHaveLength(3);
    expect(screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual([
      "2 of 3 tools on",
      "Read 1 of 1 on, about 200",
      "Write 1 of 1 on, about 200",
      "Destructive 0 of 1 on",
    ]);
    expect(groupHeaders().every((h) => h.getAttribute("aria-expanded") === "true")).toBe(true);

    const write = () => screen.getByRole("button", { name: /^Write / });
    fireEvent.click(write());
    expect(write().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("tool-create_issue")).toBeNull();

    // A search shows every match, folded or not; with none, it says so.
    const search = screen.getByRole("textbox", { name: "Search tools" });
    fireEvent.change(search, { target: { value: "issue" } });
    expect(screen.getAllByTestId(/^tool-/).map((r) => r.dataset.testid)).toEqual(["tool-list_issues", "tool-create_issue"]);
    fireEvent.change(search, { target: { value: "zebra" } });
    expect(screen.getByText("No tools match “zebra”.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect((search as HTMLInputElement).value).toBe("");
    fireEvent.click(write());
    expect(screen.getAllByTestId(/^tool-/)).toHaveLength(3);
  });

  it("puts the heaviest tools first in each group and marks the heavy ones", async () => {
    const { t } = connectorHost({
      connectors: [connector({ tool_budget: 20000 })],
      tools: [
        tool("small_write", { estimate: 150 }),
        tool("huge_write", { estimate: 12400 }),
        tool("big_write", { estimate: 2500 }),
        tool("list_issues", { annotations: { readOnlyHint: true } }),
      ],
    });
    await mount(t);
    const writes = screen.getAllByTestId(/^tool-/).map((r) => r.dataset.testid);
    expect(writes).toEqual(["tool-list_issues", "tool-huge_write", "tool-big_write", "tool-small_write"]);
    expect(row("huge_write").getByText(/^Heavy/)).toBeTruthy();
    expect(row("big_write").getByText(/^Heavy/)).toBeTruthy();
    expect(row("small_write").queryByText(/^Heavy/)).toBeNull();
    // What heavy means is said where it shows: on the tag, read out with it, and on the opened tool.
    expect(row("big_write").getByText(/^Heavy/).getAttribute("title")).toBe("It takes more than 2,000 on its own");
    fireEvent.click(row("big_write").getByRole("button", { name: /^big_write Heavy, more than 2,000 on its own / }));
    expect(row("big_write").getByText(/That makes it heavy: more than 2,000 on its own\. Turn it off if agents don't need it\.$/)).toBeTruthy();
  });

  it("says how many tools are on and what they take, counted from the tools the groups show", async () => {
    const { t, state } = connectorHost({ connectors: [connector({ tool_budget: 4000 })] });
    // A count from before the list changed: the page still agrees with itself.
    state.connectors[0] = { ...state.connectors[0]!, tools_used: 0 };
    await mount(t);
    expect(screen.getByRole("heading", { name: "2 of 3 tools on" })).toBeTruthy();
    const meter = screen.getByRole("meter", { name: "Context its tools take" });
    expect([meter.getAttribute("aria-valuenow"), meter.getAttribute("aria-valuemax")]).toEqual(["400", "4000"]);
    expect(screen.getByText("About 400 of 4,000")).toBeTruthy();
    expect(screen.getByText("Agents read every tool that's on, so each one takes room in their context.")).toBeTruthy();
  });

  it("offers a few amounts beside the search, none below what the tools on take", async () => {
    const { t } = connectorHost({
      connectors: [connector({ tool_budget: 4000 })],
      tools: [tool("big", { estimate: 2500 }), tool("small")],
    });
    await mount(t);
    const limit = () => screen.getByRole("combobox", { name: "Up to" }) as HTMLSelectElement;
    expect(limit().value).toBe("4000");
    expect(limit().getAttribute("aria-describedby")).toBeTruthy();
    const options = [...limit().options].map((o) => [o.textContent, o.disabled]);
    expect(options).toEqual([
      ["2,000 (the tools on take about 2,700)", true],
      ["4,000", false],
      ["8,000", false],
      ["16,000", false],
      ["Custom…", false],
    ]);

    fireEvent.change(limit(), { target: { value: "8000" } });
    await tick();
    expect(ops(t, "connector.tool_budget.set")).toEqual([{ connector_id: "c1", tool_budget: 8000 }]);
    expect(limit().value).toBe("8000");
  });

  it("Custom… sets any amount in range, and the menu then shows it", async () => {
    const { t } = connectorHost();
    await mount(t);
    const limit = () => screen.getByRole("combobox", { name: "Up to" }) as HTMLSelectElement;
    // 1,000 isn't one of the amounts offered, so it is listed as well.
    expect(limit().value).toBe("1000");
    fireEvent.change(limit(), { target: { value: "custom" } });
    const field = screen.getByRole("textbox", { name: "Up to" });
    expect((field as HTMLInputElement).value).toBe("1000");

    // Out of range, or below what is on: not sent, and the hint says why.
    fireEvent.change(field, { target: { value: "200000" } });
    expect((screen.getByRole("button", { name: "Set" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Any amount from 1,000 to 100,000")).toBeTruthy();
    fireEvent.change(field, { target: { value: "300" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(ops(t, "connector.tool_budget.set")).toEqual([]);

    fireEvent.change(field, { target: { value: "25,000" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await tick();
    expect(ops(t, "connector.tool_budget.set")).toEqual([{ connector_id: "c1", tool_budget: 25000 }]);
    expect(screen.queryByRole("textbox", { name: "Up to" })).toBeNull();
    expect(limit().value).toBe("25000");
    expect([...limit().options].map((o) => o.textContent)).toEqual(["2,000", "4,000", "8,000", "16,000", "25,000", "Custom…"]);

    // Escape closes only the field.
    fireEvent.change(limit(), { target: { value: "custom" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Up to" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Up to" })).toBeNull();
    expect(limit()).toBeTruthy();
  });

  it("a custom amount below what the tools on take says the least it can be", async () => {
    const { t } = connectorHost({ connectors: [connector({ tool_budget: 4000 })], tools: [tool("big", { estimate: 1800 })] });
    await mount(t);
    fireEvent.change(screen.getByRole("combobox", { name: "Up to" }), { target: { value: "custom" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Up to" }), { target: { value: "1500" } });
    expect(screen.getByText("At least 1,800, what the tools on take now")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Set" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a tool allowed before it changed says it asks again, and shows Ask", async () => {
    const { t } = connectorHost({
      grants: [grant({ tools: [{ name: "create_issue", policy: "allow", changed: true }] })],
    });
    await mount(t);
    expect(row("create_issue").getByText("Changed, asks again")).toBeTruthy();
    expect(checked("create_issue")).toBe("Ask");
    expect(row("list_issues").queryByText("Changed, asks again")).toBeNull();
  });

  it("Off turns the tool's switch off; Allow sets this workspace's row", async () => {
    const { t } = connectorHost();
    await mount(t);
    await pick("create_issue", "Off");
    expect(ops(t, "connector.tool.set_enabled")).toEqual([{ connector_id: "c1", tool: "create_issue", enabled: false }]);
    expect(checked("create_issue")).toBe("Off");

    await pick("list_issues", "Allow");
    expect(ops(t, "connector.tool_policy.set")).toEqual([{ grant_id: 1, tool: "list_issues", policy: "allow" }]);
    expect(checked("list_issues")).toBe("Allow");
  });

  it("turns a whole connector off and on, keeping its settings", async () => {
    const { t } = connectorHost();
    await mount(t, "dialog", "closed");
    const enabled = () => screen.getByRole("switch", { name: "Turned on" });
    expect(enabled().getAttribute("aria-checked")).toBe("true");

    fireEvent.click(enabled());
    await tick();
    expect(ops(t, "connector.set_enabled")).toEqual([{ connector_id: "c1", enabled: false }]);
    expect(enabled().getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Its keys and settings are kept")).toBeTruthy();
    expect(screen.getByTestId("blocker").textContent).toBe("Turn it on to give agents its tools again.Turn on");
    expect(screen.getAllByText("Turned off").length).toBeGreaterThan(0);
    expect(screen.getByTestId("connector-state").textContent).toBe("Turned off. Agents get none of its tools.");
    await openTools();
    expect(checked("list_issues")).not.toBe("Off");

    overview();
    fireEvent.click(enabled());
    await tick();
    expect(ops(t, "connector.set_enabled")).toEqual([
      { connector_id: "c1", enabled: false },
      { connector_id: "c1", enabled: true },
    ]);
    expect(enabled().getAttribute("aria-checked")).toBe("true");
  });

  it("a tool that doesn't fit offers a higher limit, then turns on", async () => {
    const { t } = connectorHost();
    await mount(t);
    await pick("delete_comment", "Ask");
    const prompt = row("delete_comment").getByRole("alert");
    expect(prompt.textContent).toBe("delete_comment needs about 700, and 600 of the 1,000 is left.Raise to 1,500Cancel");
    expect(checked("delete_comment")).toBe("Off");

    fireEvent.click(within(prompt).getByRole("button", { name: "Raise to 1,500" }));
    await tick();
    expect(ops(t, "connector.tool_budget.set")).toEqual([{ connector_id: "c1", tool_budget: 1500 }]);
    expect(checked("delete_comment")).toBe("Ask");
    expect(row("delete_comment").queryByRole("alert")).toBeNull();
    const meter = screen.getByRole("meter", { name: "Context its tools take" });
    expect([meter.getAttribute("aria-valuenow"), meter.getAttribute("aria-valuemax")]).toEqual(["1100", "1500"]);
  });

  it("moving to every workspace keeps each tool's row", async () => {
    const { t, state } = connectorHost({
      grants: [grant({ tools: [{ name: "list_issues", policy: "allow", changed: false }] })],
    });
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("radio", { name: "All workspaces" }));
    await tick();
    expect(state.grants).toHaveLength(1);
    expect(state.grants[0]!.workspace_id).toBeNull();
    expect(state.grants[0]!.tools).toEqual([{ name: "list_issues", policy: "allow", changed: false }]);
    expect(screen.getByRole("radio", { name: "All workspaces", checked: true })).toBeTruthy();
    await openTools();
    expect(checked("list_issues")).toBe("Allow");

    overview();
    fireEvent.click(screen.getByRole("radio", { name: "Nowhere" }));
    await tick();
    expect(state.grants).toEqual([]);
    expect(screen.getByRole("heading", { name: /^Other workspaces\s*1$/ })).toBeTruthy();
    await openTools();
    expect((row("list_issues").getByRole("radio", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Allow all read allows only read tools that are on", async () => {
    const { t } = connectorHost({
      tools: [
        tool("list_issues", { annotations: { readOnlyHint: true } }),
        tool("get_issue", { annotations: { readOnlyHint: true }, enabled: false }),
        tool("create_issue"),
      ],
    });
    await mount(t);
    fireEvent.click(screen.getByRole("button", { name: "Allow all read" }));
    await tick();
    expect(ops(t, "connector.tool_policy.set")).toEqual([{ grant_id: 1, tool: "list_issues", policy: "allow" }]);
  });

  it("has no Allow all read when no tool says it only reads", async () => {
    const { t } = connectorHost({ tools: [tool("ask_question"), tool("read_contents")] });
    await mount(t);
    expect(screen.queryByRole("button", { name: "Allow all read" })).toBeNull();
  });

  it("Activity lists the calls, adds new ones as they come, and opens one", async () => {
    const { t } = connectorHost();
    t.handlers["connector.executions"] = () => ({
      executions: [execution("e1", { state: "approval_denied", detail: "The user denied this call; nothing was sent.", upstream_ms: null })],
      next_cursor: null,
    });
    await mount(t);
    fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
    await tick();
    expect(ops(t, "connector.executions").at(-1)).toEqual({ connector_id: "c1", limit: 50 });
    const first = within(screen.getByTestId("call-e1"));
    expect(first.getByText("you denied")).toBeTruthy();

    act(() => {
      t.feedEvent("connector.execution", { connector_id: "c1", execution: execution("e2", { tool: "create_issue", received_at: "2026-11-27T10:05:00Z" }) });
      t.feedEvent("connector.execution", { connector_id: "other", execution: execution("e3") });
    });
    await tick();
    const calls = screen.getAllByTestId(/^call-/).map((e) => e.dataset.testid);
    expect(calls).toEqual(["call-e2", "call-e1"]);
    expect(within(screen.getByTestId("call-e2")).getByText("465 ms")).toBeTruthy();

    fireEvent.click(first.getByRole("button", { name: /list_issues/ }));
    expect(screen.getByText("The user denied this call; nothing was sent.")).toBeTruthy();
    expect(screen.getByText("team")).toBeTruthy();

    // Back on Tools, its groups are as they were.
    fireEvent.click(screen.getByRole("tab", { name: /^Tools/ }));
    expect(screen.getByTestId("tool-list_issues")).toBeTruthy();
  });

  it("warns when the connectors allowed here take more than 12,000 together", async () => {
    const { t } = connectorHost();
    await mount(t);
    expect(screen.queryByRole("note")).toBeNull();
    cleanup();

    const big = connectorHost({
      connectors: [
        connector(),
        connector({ connector_id: "c2", name: "GitHub", slug: "github", tool_budget: 10000, tools_used: 6000 }),
        connector({ connector_id: "c3", name: "Notion", slug: "notion", tool_budget: 10000, tools_used: 6000 }),
      ],
    });
    await mount(big.t);
    expect(screen.getByRole("note").textContent).toContain("about 12,400 of an agent's context, over 12,000");
    // A warning: amber text, like the others.
    expect(screen.getByRole("note").className).toContain("text-warn-text");
  });

  it("asks for a new key when the server refused the one it has", async () => {
    const { t } = connectorHost({
      connectors: [connector({ status: "needs_reauth", error: "the service refused the key" })],
    });
    await mount(t, "dialog", "closed");
    expect(screen.getByTestId("connector-state").textContent).toBe("Linear refused its key.");
    expect(screen.getByTestId("blocker").textContent).toContain("Paste a new key to connect again.");
    expect(within(screen.getByTestId("blocker")).getByLabelText("New key")).toBeTruthy();
    // The key's own row doesn't offer a second field.
    expect(within(screen.getByTestId("lane-keys")).queryByRole("button", { name: /Replace key/ })).toBeNull();
    expect(screen.getByTestId("connector-c1").textContent).toContain("Needs a key");
  });

  it("Enter saves a new key; a refused one is said once", async () => {
    const { t, state } = connectorHost();
    t.handlers["connector.set_secret"] = () => {
      const refused = connector({ status: "needs_reauth", error: "the service refused the key" });
      state.connectors = [refused];
      return { connector: refused, validation_error: { code: "key_refused", message: "The server refused the key" } };
    };
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: /^Replace key/ }));
    const field = screen.getByLabelText("New key");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "wrong" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await tick();
    expect(ops(t, "connector.set_secret")).toEqual([{ connector_id: "c1", secret: "wrong" }]);
    expect(screen.getByTestId("blocker").textContent).toContain("Paste a new key to connect again.");
    expect(screen.queryByText("The server refused the key")).toBeNull();
  });

  it("shows why a connector can't connect, without asking for a key", async () => {
    const reason = "could not reach the service";
    const { t } = connectorHost({ connectors: [connector({ status: "error", error: reason, credentials: null })] });
    await mount(t);
    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.queryByLabelText("New key")).toBeNull();
    expect(screen.getByTestId("connector-c1").textContent).toContain("Can't connect");
    expect(screen.getByTestId("connector-state").textContent).toBe("Can't connect.");
  });

  it("lists the addresses a connector may reach and which one gets its key", async () => {
    const { t } = connectorHost({
      connectors: [
        connector({
          endpoints: [
            { origin: "https://mcp.linear.app", credentials: true },
            { origin: "https://linear.app", credentials: false },
          ],
        }),
      ],
    });
    await mount(t, "dialog", "closed");
    const sites = within(screen.getByRole("region", { name: "Sites" }));
    expect(sites.getByText("mcp.linear.app").closest("[class*=min-h-11]")!.textContent).toBe("mcp.linear.appGets the key");
    expect(sites.getByText("linear.app").closest("[class*=min-h-11]")!.textContent).toBe("linear.app");
    expect(sites.getByText("https://mcp.linear.app/mcp")).toBeTruthy();
  });

  it("lists the sites its apps load from, with nothing to allow", async () => {
    const { t } = connectorHost({
      connectors: [connector({ app_sites: ["https://esm.sh", "https://live.example", "wss://live.example"] })],
    });
    await mount(t, "dialog", "closed");
    const apps = within(screen.getByRole("region", { name: "App sites" }));
    expect(apps.getByText("esm.sh")).toBeTruthy();
    expect(apps.getAllByText("live.example")).toHaveLength(1);
    expect(apps.queryByRole("button")).toBeNull();
    cleanup();

    const none = connectorHost();
    await mount(none.t, "dialog", "closed");
    expect(screen.queryByRole("region", { name: "App sites" })).toBeNull();
  });

  it("says where the key is kept, and when that is unencrypted on disk", async () => {
    const keychain = connectorHost();
    await mount(keychain.t);
    expect(within(screen.getByTestId("key-key")).getByText("In the Host's keychain")).toBeTruthy();
    expect(screen.getByText("Keys stay in the system keychain")).toBeTruthy();
    cleanup();

    const file = connectorHost({ connectors: [connector({ credentials: "file" })] });
    await mount(file.t);
    expect(within(screen.getByTestId("key-key")).getByText("Stored unencrypted on the Host's disk")).toBeTruthy();
    expect(screen.getByText("Some keys are stored unencrypted on the Host's disk")).toBeTruthy();
  });

  it("counts one tool as a tool", async () => {
    const { t } = connectorHost({ connectors: [connector({ tool_count: 1 })] });
    await mount(t);
    expect(screen.getByTestId("connector-c1").textContent).toContain("1 tool");
    expect(screen.getByPlaceholderText("Search 1 tool")).toBeTruthy();
  });

  it("says a connector new to a chat reaches only new chats", async () => {
    const { t } = connectorHost();
    await mount(t);
    expect(screen.getByText(/added, turned on or allowed after a chat started reaches only new chats/)).toBeTruthy();
  });

  it("search narrows the tools; a name opens its description", async () => {
    const { t } = connectorHost();
    await mount(t);
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "issue" } });
    expect(screen.queryByTestId("tool-delete_comment")).toBeNull();
    fireEvent.click(row("create_issue").getByRole("button", { name: /^create_issue / }));
    expect(screen.getByText(/^What create_issue does\. Agents read its name, description and inputs, about 200 of their context\.$/)).toBeTruthy();
  });

  it("adds a connector and allows it in this workspace", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = (p) => {
      const made = connector({ connector_id: "c2", name: p.name, url: p.url });
      state.connectors = [made];
      return { connector: made, validation_error: null };
    };
    await mount(t, "dialog", "closed");
    expect(screen.getByText("Give your agents more reach")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    expect(screen.getByText("Add a connector")).toBeTruthy();
    await byAddress();
    fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "https://mcp.figma.com/mcp" } });
    next();
    fireEvent.change(screen.getByLabelText("Sign-in"), { target: { value: "bearer" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "figd_secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Figma" }));
    await tick();
    expect(ops(t, "connector.create")).toEqual([
      {
        name: "Figma",
        url: "https://mcp.figma.com/mcp",
        label: "Default",
        network: "public",
        auth: { kind: "bearer" },
        secret: "figd_secret",
      },
    ]);
    expect(ops(t, "connector.grant.set")).toEqual([
      { connector_id: "c2", workspace_id: "w1", default_policy: "ask", new_tools: "ask" },
    ]);
    expect(screen.getByTestId("connector-c2").getAttribute("aria-current")).toBe("true");
  });

  it("starts at No key, and a key option waits for its key", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = (p) => {
      const made = connector({ connector_id: "c2", name: p.name, url: p.url });
      state.connectors = [made];
      return { connector: made, validation_error: null };
    };
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await byAddress();
    fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "https://mcp.example.com/mcp" } });
    next();
    expect((screen.getByLabelText("Sign-in") as HTMLSelectElement).value).toBe("none");
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.getByText("Nothing to enter. If its service asks you to sign in, Sign in shows once it's added.")).toBeTruthy();
    const add = screen.getByRole("button", { name: "Add Example" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Sign-in"), { target: { value: "bearer" } });
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "k3y" } });
    expect(add.disabled).toBe(false);
    // Back to No key: the typed key is not sent.
    fireEvent.change(screen.getByLabelText("Sign-in"), { target: { value: "none" } });
    fireEvent.click(add);
    await tick();
    expect(ops(t, "connector.create")).toEqual([
      { name: "Example", url: "https://mcp.example.com/mcp", label: "Default", network: "public", auth: { kind: "none" } },
    ]);
  });

  it("sends the key in the header picked, or a custom one", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = (p) => {
      const made = connector({ connector_id: "c2", name: p.name, url: p.url });
      state.connectors = [made];
      return { connector: made, validation_error: null };
    };
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await byAddress();
    fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "https://mcp.example.com/mcp" } });
    next();
    fireEvent.change(screen.getByLabelText("Sign-in"), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "Token k3y" } });
    const add = screen.getByRole("button", { name: "Add Example" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Header name"), { target: { value: " Authorization " } });
    expect(screen.getByText(/The header's whole value/)).toBeTruthy();
    fireEvent.click(add);
    await tick();
    expect(ops(t, "connector.create")[0]).toMatchObject({
      auth: { kind: "header", header: "Authorization" },
      secret: "Token k3y",
    });
  });

  it("X-API-Key sends the key in that header", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = (p) => {
      const made = connector({ connector_id: "c2", name: p.name, url: p.url });
      state.connectors = [made];
      return { connector: made, validation_error: null };
    };
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await byAddress();
    fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "https://mcp.example.com/mcp" } });
    next();
    fireEvent.change(screen.getByLabelText("Sign-in"), { target: { value: "x-api-key" } });
    expect(screen.queryByLabelText("Header name")).toBeNull();
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "k3y" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Example" }));
    await tick();
    expect(ops(t, "connector.create")[0]).toMatchObject({ auth: { kind: "header", header: "X-API-Key" }, secret: "k3y" });
  });

  it("setup opens one step at a time: Continue folds it to a line, Change opens it again", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await byAddress();
    expect(screen.getByTestId("step-address").getAttribute("aria-current")).toBe("step");
    // The next step waits, closed, until this one is done.
    expect(screen.queryByLabelText("API key")).toBeNull();
    const go = screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "https://mcp.example.com/mcp" } });
    next();
    expect(screen.queryByLabelText("Server URL")).toBeNull();
    expect(screen.getByTestId("step-address").textContent).toContain("https://mcp.example.com/mcp");
    expect(screen.getByTestId("step-auth").getAttribute("aria-current")).toBe("step");
    // The last step has no Continue: the sheet's own button finishes it.
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change: Its address" }));
    expect((screen.getByLabelText("Server URL") as HTMLInputElement).value).toBe("https://mcp.example.com/mcp");
  });

  it("Turn on under the header gives a connector that is off back to agents", async () => {
    const { t } = connectorHost({ connectors: [connector({ enabled: false })] });
    await mount(t, "dialog", "closed");
    fireEvent.click(within(screen.getByTestId("blocker")).getByRole("button", { name: "Turn on" }));
    await tick();
    expect(ops(t, "connector.set_enabled")).toEqual([{ connector_id: "c1", enabled: true }]);
    expect(screen.queryByTestId("blocker")).toBeNull();
    expect(screen.getByTestId("connector-state").textContent).toBe("Ready for agents in zwiim.");
  });

  it("disconnects from the ⋯ menu only after a yes, with focus back on ⋯ after Cancel", async () => {
    const { t, state } = connectorHost();
    t.handlers["connector.revoke"] = () => {
      const gone = { ...state.connectors[0]!, status: "revoked" as const };
      state.connectors = [gone];
      return { connector: gone };
    };
    await mount(t, "dialog", "closed");
    const more = screen.getByRole("button", { name: "More" });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect…" }));
    const confirm = screen.getByRole("alertdialog", { name: "Disconnect Linear?" });
    expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(ops(t, "connector.revoke")).toEqual([]);

    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await tick();
    expect(ops(t, "connector.revoke")).toEqual([{ connector_id: "c1" }]);
    // Nothing left: the empty state, and focus on +.
    expect(screen.getByText("Give your agents more reach")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add connector", pressed: false }));
  });

  it("checks a connector again from its header or the ⋯ menu, and opens Activity from the menu", async () => {
    const { t, state } = connectorHost();
    t.handlers["connector.validate"] = () => ({ connector: state.connectors[0], changes: { added: [], removed: [], changed: [] } });
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Check again" }));
    await tick();
    expect(ops(t, "connector.validate")).toEqual([{ connector_id: "c1" }, { connector_id: "c1" }]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Activity" }));
    await tick();
    expect(screen.getByRole("tab", { name: "Activity", selected: true })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More" }));
  });

  it("moves between Reach, Tools and Activity with the arrow keys", async () => {
    const { t } = connectorHost();
    await mount(t, "dialog", "closed");
    const first = screen.getByRole("tab", { name: "Reach", selected: true });
    expect(screen.getByRole("tab", { name: /^Tools/ }).textContent).toBe("Tools3");
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /^Tools/, selected: true }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Reach", selected: true }));
    expect(screen.getByRole("tabpanel")).toBeTruthy();
  });

  it("closes on Esc, giving focus back to the composer's plug", async () => {
    const { t } = connectorHost();
    await mount(t, "button");
    const plug = screen.getByRole("button", { name: /^Connectors/ });
    plug.focus();
    fireEvent.click(plug);
    await tick();
    expect(screen.getByRole("dialog", { name: "Connectors" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await tick();
    expect(screen.queryByRole("dialog", { name: "Connectors" })).toBeNull();
    expect(document.activeElement).toBe(plug);
  });

  it("the composer's plug counts the connectors agents here can use, on its corner and in its name", async () => {
    const { t } = connectorHost();
    await mount(t, "button");
    const button = screen.getByRole("button", { name: "Connectors, 1 on" });
    // Icon only: the count is a badge on the icon's corner, a number, not just a color.
    const icon = within(button).getByTestId("connectors-icon");
    const badge = within(icon).getByTestId("connectors-badge");
    expect(icon.querySelector(".lucide-plug")).toBeTruthy();
    expect(badge.textContent).toBe("1");
    expect(badge.className).toContain("rounded-full");
    expect(badge.className).toContain("text-2xs");
    expect(badge.className).toContain("-right-2");
    expect(badge.getAttribute("aria-hidden")).toBe("true");
    // The tooltip says it too.
    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(button.parentElement!);
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByRole("tooltip").textContent).toBe("Connectors, 1 on here");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the plug in a chat counts only the connectors on for every workspace", async () => {
    const { t } = connectorHost({
      connectors: [connector(), connector({ connector_id: "c2", name: "Sentry" })],
      grants: [grant()],
    });
    t.handlers["connector.grant.list"] = (p: { connector_id: string }) => ({
      grants: p.connector_id === "c1" ? [grant()] : [grant({ grant_id: 2, workspace_id: null })],
    });
    await mount(t, "button", "open", false, null);
    expect(screen.getByRole("button", { name: "Connectors, 1 on" })).toBeTruthy();
    expect(screen.getByTestId("connectors-badge").textContent).toBe("1");
  });

  it("the plug is hidden for a Host from before connectors", async () => {
    const t = new FakeTransport();
    t.handlers["connector.list"] = () => {
      throw new ZwiimClientError("unknown_operation", "unknown op", 404);
    };
    await mount(t, "button");
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /Connectors/ })).toBeNull();
  });
});

describe("ConnectorsDialog in a chat", () => {
  const two = () =>
    connectorHost({
      connectors: [connector(), connector({ connector_id: "c2", name: "Sentry", slug: "sentry" })],
      grants: [],
    });
  /** c1 is limited to a workspace, c2 is on for every workspace. */
  const grantsFor = (t: FakeTransport) => {
    t.handlers["connector.grant.list"] = (p: { connector_id: string }) => ({
      grants: [p.connector_id === "c1" ? grant({ workspace_id: "w1" }) : grant({ grant_id: 2, workspace_id: null })],
    });
  };

  it("lists what is on for every workspace under In chats, and the rest under Not on in chats, with why", async () => {
    const { t } = two();
    grantsFor(t);
    await mount(t, "dialog", "closed", false, null);
    expect(screen.getByRole("heading", { name: /^In chats\s*1$/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /^Not on in chats\s*1$/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Other workspaces/ })).toBeNull();
    expect(screen.getByTestId("connector-c1").textContent).toContain("Only in zwiim");
    expect(screen.getByTestId("connector-c2").textContent).toContain("3 tools");
  });

  it("says a connector allowed nowhere is not allowed anywhere yet", async () => {
    const { t } = two();
    t.handlers["connector.grant.list"] = () => ({ grants: [] });
    await mount(t, "dialog", "closed", false, null);
    expect(screen.getByRole("heading", { name: /^Not on in chats\s*2$/ })).toBeTruthy();
    expect(screen.getByTestId("connector-c1").textContent).toContain("Not allowed anywhere yet");
  });

  it("Reach offers only every workspace and nowhere, and says what a chat gets", async () => {
    const { t, state } = connectorHost({ grants: [grant({ workspace_id: "w1" })] });
    await mount(t, "dialog", "closed", false, null);
    const group = screen.getByRole("radiogroup", { name: "Allowed in" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Nowhere", "All workspaces and chats"]);
    expect(screen.getByRole("radio", { name: "Nowhere", checked: true })).toBeTruthy();
    expect(screen.getByText("Chats use the connectors that are on for every workspace.")).toBeTruthy();
    expect(screen.getByText("Ready, but chats can't use it yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "All workspaces and chats" }));
    await tick();
    expect(ops(t, "connector.grant.set")).toEqual([{ connector_id: "c1", default_policy: "ask", new_tools: "ask" }]);
    expect(state.grants.map((g) => g.workspace_id).sort()).toEqual([null, "w1"]);
    expect(screen.getByText("Ready for agents in chats and every workspace.")).toBeTruthy();
  });

  it("adds a connector with no workspace, so it is on for every workspace", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = () => {
      const made = connector({ connector_id: "c2", name: "Exa" });
      state.connectors = [made];
      return { connector: made, validation_error: null };
    };
    await mount(t, "dialog", "closed", false, null);
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: /^Exa/ }));
    expect(screen.getByText("Agents in chats and every workspace can use it once it's added")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Exa" }));
    await tick();
    expect(ops(t, "connector.grant.set")).toEqual([{ connector_id: "c2", default_policy: "ask", new_tools: "ask" }]);
  });
});

describe("Reach in a workspace and chats", () => {
  it("says every workspace also covers chats, on a Host that has them", async () => {
    const { t } = connectorHost();
    await mount(t, "dialog", "closed");
    expect(screen.getByText("Chats use the connectors that are on for every workspace.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "All workspaces" })).toBeTruthy();
  });

  it("says nothing of chats on a Host without them", async () => {
    const { t } = connectorHost();
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "session.free") });
    await mount(t, "dialog", "closed");
    expect(screen.queryByText(/^Chats use/)).toBeNull();
  });
});

describe("signing in", () => {
  const waiting = (extra: Partial<Connector> = {}) =>
    connector({
      auth: "oauth",
      issuer: null,
      status: "needs_reauth",
      error: "Sign in to finish adding",
      credentials: null,
      tool_count: 0,
      tools_used: 0,
      ...extra,
    });
  const started = {
    authorize_url: "https://auth.linear.app/authorize?state=s",
    issuer: "https://auth.linear.app",
    origins: ["https://auth.linear.app", "https://mcp.linear.app"],
    expires_at: "2026-12-03T10:10:00Z",
  };

  it("adds a connector that signs in, with no key", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = (p) => {
      const made = waiting({ connector_id: "c2", name: p.name, url: p.url });
      state.connectors = [made];
      return { connector: made, validation_error: null };
    };
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await byAddress();
    fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "https://mcp.linear.app/mcp" } });
    next();
    fireEvent.change(screen.getByLabelText("Sign-in"), { target: { value: "oauth" } });
    expect(screen.queryByLabelText("API key")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add Linear" }));
    await tick();
    expect(ops(t, "connector.create")).toEqual([
      { name: "Linear", url: "https://mcp.linear.app/mcp", label: "Default", network: "public", auth: { kind: "oauth" } },
    ]);
    // The new connector waits for its sign-in.
    expect(screen.getByTestId("connector-state").textContent).toBe("Waiting for you to sign in.");
    expect(screen.getByText("Linear signs in with your browser. Agents never see the sign-in.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByTestId("connector-c2").textContent).toContain("Needs a sign-in");
  });

  it("shows where it signs in before the browser opens, then waits until the Host says it is done", async () => {
    const { t, state } = connectorHost({ connectors: [waiting()] });
    t.handlers["connector.sign_in.start"] = () => started;
    t.handlers["connector.sign_in.cancel"] = () => ({});
    await mount(t, "dialog", "closed");
    expect(screen.queryByLabelText("New key")).toBeNull();
    expect(screen.queryByText(/Enter a new key|refused the key/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await tick();
    expect(ops(t, "connector.sign_in.start")).toEqual([{ connector_id: "c1" }]);
    expect(screen.getByText("https://auth.linear.app, https://mcp.linear.app")).toBeTruthy();
    expect(openLink).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Open browser" }));
    expect(openLink).toHaveBeenCalledWith(started.authorize_url);
    expect(screen.getByText("Waiting for the browser…")).toBeTruthy();

    const signedIn = connector({ auth: "oauth", issuer: started.issuer, credentials: null });
    state.connectors = [signedIn];
    await t.feedEvent("connector.updated", { connector: signedIn });
    await tick();
    expect(screen.queryByText("Waiting for the browser…")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("connector-c1").textContent).toContain("3 tools");
    expect(screen.getByText(/^Signed in at auth\.linear\.app\./)).toBeTruthy();
    expect(screen.queryByLabelText("Key saved")).toBeNull();
  });

  it("Cancel ends the sign-in on the Host", async () => {
    const { t } = connectorHost({ connectors: [waiting()] });
    t.handlers["connector.sign_in.start"] = () => started;
    t.handlers["connector.sign_in.cancel"] = () => ({});
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Open browser" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await tick();
    expect(ops(t, "connector.sign_in.cancel")).toEqual([{ connector_id: "c1" }]);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("says why a sign-in failed and offers it again", async () => {
    const { t } = connectorHost({ connectors: [waiting()] });
    t.handlers["connector.sign_in.start"] = () => started;
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Open browser" }));
    await t.feedEvent("connector.updated", { connector: waiting({ error: "The sign-in was denied" }) });
    await tick();
    expect(screen.queryByText("Waiting for the browser…")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("The sign-in was denied");
    // Never signed in, so it is still Sign in.
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByLabelText("New key")).toBeNull();
  });

  it("an ended sign-in says to sign in again, never to enter a key", async () => {
    const { t } = connectorHost({
      connectors: [waiting({ issuer: "https://auth.linear.app", error: "Sign in again" })],
    });
    await mount(t, "dialog", "closed");
    expect(screen.getByText("Linear needs you to sign in again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByLabelText("New key")).toBeNull();
    expect(screen.getByTestId("connector-c1").textContent).toContain("Needs a sign-in");
  });

  it("asks for a client ID when the service registers none, then signs in with it", async () => {
    const { t } = connectorHost({ connectors: [waiting()] });
    let tries = 0;
    t.handlers["connector.sign_in.start"] = () => {
      if (tries++ === 0) {
        throw new ZwiimClientError("oauth_client_needed", "This sign-in server doesn't register apps by itself", 409);
      }
      return started;
    };
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await tick();
    const id = screen.getByLabelText("Client ID");
    expect((screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(id, { target: { value: "zwiim-app" } });
    fireEvent.change(screen.getByLabelText("Client secret"), { target: { value: "shh" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await tick();
    expect(ops(t, "connector.sign_in.start")).toEqual([
      { connector_id: "c1" },
      { connector_id: "c1", client: { client_id: "zwiim-app", client_secret: "shh" } },
    ]);
    expect(screen.getByRole("button", { name: "Open browser" })).toBeTruthy();
  });

  it("shows another failure's message and keeps the button", async () => {
    const { t } = connectorHost({ connectors: [waiting()] });
    t.handlers["connector.sign_in.start"] = () => {
      throw new ZwiimClientError("oauth_no_s256", "The sign-in server doesn't support PKCE", 400);
    };
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await tick();
    expect(screen.getByRole("alert").textContent).toBe("The sign-in server doesn't support PKCE");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("signs a keyless connector whose service wants a sign-in in place, with no key to enter", async () => {
    const keyless = connector({
      auth: "none",
      issuer: null,
      credentials: null,
      status: "needs_reauth",
      error: "The service needs a sign-in",
    });
    const { t, state } = connectorHost({ connectors: [keyless] });
    t.handlers["connector.sign_in.start"] = () => started;
    await mount(t, "dialog", "closed");
    expect(screen.getByText("Its service asked for a sign-in.")).toBeTruthy();
    expect(screen.getByTestId("connector-c1").textContent).toContain("Needs a sign-in");
    expect(screen.queryByLabelText("New key")).toBeNull();
    expect(screen.queryByText(/refused the key/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await tick();
    // The same connector: nothing revoked, created or granted again.
    expect(ops(t, "connector.sign_in.start")).toEqual([{ connector_id: "c1" }]);
    expect(ops(t, "connector.revoke")).toEqual([]);
    expect(ops(t, "connector.create")).toEqual([]);
    expect(ops(t, "connector.grant.set")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Open browser" }));

    // The Host switched it to signing in once the browser answered.
    const signedIn = connector({ auth: "oauth", issuer: started.issuer, credentials: null });
    state.connectors = [signedIn];
    await t.feedEvent("connector.updated", { connector: signedIn });
    await tick();
    expect(screen.queryByText("Its service asked for a sign-in.")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText(/^Signed in at auth\.linear\.app\./)).toBeTruthy();
  });

  it("decides what a connector needs from its fields, not from what the Host wrote", async () => {
    const odd = (extra: Partial<Connector>) =>
      connector({ credentials: null, status: "needs_reauth", error: "Something else entirely", ...extra });
    const { t } = connectorHost({
      connectors: [
        odd({ connector_id: "a", slug: "a", name: "A", auth: "oauth", issuer: null }),
        odd({ connector_id: "b", slug: "b", name: "B", auth: "oauth", issuer: "https://auth.b.example" }),
        odd({ connector_id: "c", slug: "c", name: "C", auth: "none", issuer: null }),
      ],
    });
    await mount(t, "dialog", "closed");
    expect(screen.getByText("A signs in with your browser. Agents never see the sign-in.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("connector-b"));
    expect(screen.getByText("B needs you to sign in again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("connector-c"));
    expect(screen.getByText("Its service asked for a sign-in.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("a connector with a key that errors is left alone", async () => {
    const { t } = connectorHost({
      connectors: [connector({ auth: "key", status: "error", error: "the service needs a sign-in" })],
    });
    await mount(t, "dialog", "closed");
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
  });

  it("off the Host's computer, says to sign in there and offers no button", async () => {
    const { t } = connectorHost({ connectors: [waiting()] });
    await mount(t, "dialog", "closed", true);
    expect(screen.getByText("Sign in on the Host's computer. This device can't open its browser.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(ops(t, "connector.sign_in.start")).toEqual([]);
  });
});

describe("popular services", () => {
  const openAdd = async (t: FakeTransport) => {
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await tick();
  };
  const added = (state: { connectors: Connector[] }, extra: Partial<Connector>) => (p: { catalog_id: string }) => {
    const made = connector({ connector_id: "c2", name: p.catalog_id, ...extra });
    state.connectors = [made];
    return { connector: made, validation_error: null };
  };

  it("lists the Host's services, filters them, and marks one already added", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    await openAdd(t);
    expect(screen.getByRole("heading", { name: "Add a connector" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Search connectors to add"));
    expect(screen.getByRole("region", { name: "Popular" })).toBeTruthy();
    expect(screen.getByTestId("service-github").textContent).toContain("Read and change repositories");
    expect(screen.getByTestId("service-linear").textContent).toContain("Added");
    expect(screen.getByTestId("service-github").textContent).not.toContain("Added");
    // The address and the package are ways out at the end, not buttons in a footer.
    expect(screen.queryByLabelText("Server URL")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add by address" })).toBeNull();
    expect(screen.getByRole("button", { name: "Paste its address" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "enter a package name" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "search the web" } });
    expect(screen.queryByTestId("service-github")).toBeNull();
    expect(screen.getByTestId("service-exa")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "zzz" } });
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(screen.getByRole("status").textContent).toBe("Nothing matches “zzz”. Paste its address or enter a package name.");
  });

  it("arrow keys move from the search through the results and back", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    await openAdd(t);
    const box = screen.getByLabelText("Search connectors to add");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("service-github"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("service-linear"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(box);
  });

  it("Paste its address opens the setup, and Back to search returns to the list", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    await openAdd(t);
    fireEvent.click(screen.getByRole("button", { name: "Paste its address" }));
    expect(screen.getByLabelText("Server URL")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to search" }));
    await tick();
    expect(screen.getByTestId("service-github")).toBeTruthy();
  });

  it("an address typed in the search carries into its setup", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    await openAdd(t);
    fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "https://mcp.figma.com/mcp" } });
    fireEvent.click(screen.getByRole("button", { name: "Paste its address" }));
    expect((screen.getByLabelText("Server URL") as HTMLInputElement).value).toBe("https://mcp.figma.com/mcp");
    expect(screen.getByRole("button", { name: "Add Figma" })).toBeTruthy();
  });

  it("a service that takes a key asks for it, links to where to get one, and adds it by id", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = added(state, { name: "GitHub" });
    await openAdd(t);
    fireEvent.click(screen.getByTestId("service-github"));
    const add = screen.getByRole("button", { name: "Add GitHub" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "A personal access token from GitHub's developer settings" }));
    expect(openLink).toHaveBeenCalledWith("https://github.com/settings/personal-access-tokens");
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "github_pat_secret" } });
    fireEvent.click(add);
    await tick();
    expect(ops(t, "connector.create")).toEqual([
      { catalog_id: "github", label: "Default", secret: "github_pat_secret" },
    ]);
    expect(ops(t, "connector.grant.set")).toEqual([
      { connector_id: "c2", workspace_id: "w1", default_policy: "ask", new_tools: "ask" },
    ]);
    expect(screen.getByTestId("connector-c2").getAttribute("aria-current")).toBe("true");
  });

  it("a service that signs in is added with no key, then goes to Sign in", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = added(state, {
      name: "Linear",
      auth: "oauth",
      issuer: null,
      status: "needs_reauth",
      error: "Sign in to finish adding",
      credentials: null,
      tool_count: 0,
      tools_used: 0,
    });
    await openAdd(t);
    fireEvent.click(screen.getByTestId("service-linear"));
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.getByText(/You sign in with your browser/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Linear" }));
    await tick();
    expect(ops(t, "connector.create")).toEqual([{ catalog_id: "linear", label: "Default" }]);
    expect(screen.getByText("Linear signs in with your browser. Agents never see the sign-in.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("a service that needs nothing is just added, under a label of the person's choosing", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = added(state, { name: "Exa", credentials: null });
    await openAdd(t);
    fireEvent.click(screen.getByTestId("service-exa"));
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.queryByLabelText("Label")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Work" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Exa" }));
    await tick();
    expect(ops(t, "connector.create")).toEqual([{ catalog_id: "exa", label: "Work" }]);
  });

  it("says why the Host refused, and keeps the key typed", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.create"] = () => {
      throw new ZwiimClientError("invalid_input", "Enter the server's key", 400);
    };
    await openAdd(t);
    fireEvent.click(screen.getByTestId("service-github"));
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "k" } });
    fireEvent.click(screen.getByRole("button", { name: "Add GitHub" }));
    await tick();
    expect(screen.getByRole("alert").textContent).toBe("Enter the server's key");
    expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("k");
  });

  it("a Host without the catalog lists no services; one with nothing to search goes straight to the address", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "connector.catalog") });
    await openAdd(t);
    expect(screen.queryByRole("region", { name: "Popular" })).toBeNull();
    expect(screen.getByRole("button", { name: "Paste its address" })).toBeTruthy();
    expect(ops(t, "connector.catalog.list")).toEqual([]);
    cleanup();

    const bare = connectorHost({ connectors: [], grants: [] });
    bare.t.handlers["host.hello"] = () =>
      hostHello({
        capabilities: CLIENT_CAPABILITIES.filter(
          (c) => !["connector.catalog", "connector.registry", "connector.import"].includes(c),
        ),
      });
    await openAdd(bare.t);
    expect(screen.getByLabelText("Server URL")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to search" })).toBeNull();
  });

  it("a list the Host can't give leaves the rest of the search", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.catalog.list"] = () => {
      throw new ZwiimClientError("internal", "Something went wrong", 500);
    };
    await openAdd(t);
    expect(screen.queryByRole("region", { name: "Popular" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Paste its address" }));
    expect(screen.getByLabelText("Server URL")).toBeTruthy();
  });
});

describe("the MCP Registry", () => {
  const openRegistry = async (t: FakeTransport) => {
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await tick();
  };
  const typed = async (text: string) => {
    fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: text } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
  };
  const withTimers = async (run: () => Promise<void>) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await run();
    } finally {
      vi.useRealTimers();
    }
  };

  it("searches after typing pauses, lists what can be added and says why the rest can't", async () => {
    await withTimers(async () => {
      const { t } = connectorHost({ connectors: [], grants: [] });
      t.handlers["connector.registry.search"] = () => ({
        entries: [
          found({}),
          found({
            name: "com.example/old",
            title: null,
            description: "An old server.",
            url: null,
            available: false,
            reason: "It only speaks an older connection style (SSE) that Zwiim doesn't support yet",
          }),
        ],
        next_cursor: "c2",
      });
      await openRegistry(t);
      // Nothing is asked of the Registry until something is typed.
      expect(screen.queryByRole("region", { name: "MCP Registry" })).toBeNull();
      fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "e" } });
      fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "exa" } });
      expect(ops(t, "connector.registry.search")).toEqual([]);
      await typed("exa");
      // One search, for what was typed last.
      expect(ops(t, "connector.registry.search")).toEqual([{ query: "exa" }]);
      expect(screen.getByTestId("registry-ai.exa/exa").tagName).toBe("BUTTON");
      expect(screen.getByTestId("registry-ai.exa/exa").textContent).toContain("Exa Search");
      const old = screen.getByTestId("registry-com.example/old");
      expect(old.tagName).toBe("DIV");
      expect(old.textContent).toContain("com.example/old");
      expect(old.textContent).toContain("older connection style (SSE)");

      t.handlers["connector.registry.search"] = () => ({ entries: [found({ name: "ai.exa/more" })], next_cursor: null });
      fireEvent.click(screen.getByRole("button", { name: "Show more" }));
      await tick();
      expect(ops(t, "connector.registry.search").at(-1)).toEqual({ query: "exa", cursor: "c2" });
      expect(screen.getByTestId("registry-ai.exa/more")).toBeTruthy();
      expect(screen.getByTestId("registry-ai.exa/exa")).toBeTruthy();
    });
  });

  it("says when the Registry can't be reached or has nothing", async () => {
    await withTimers(async () => {
      const { t } = connectorHost({ connectors: [], grants: [] });
      t.handlers["connector.registry.search"] = () => {
        throw new ZwiimClientError("registry_unavailable", "Can't search the MCP Registry right now", 502);
      };
      await openRegistry(t);
      await typed("exa");
      expect(screen.getByRole("alert").textContent).toBe("Can't search the MCP Registry right now");
      t.handlers["connector.registry.search"] = () => ({ entries: [], next_cursor: null });
      await typed("zzz");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("region", { name: "MCP Registry" })).toBeNull();
      expect(screen.getByRole("status").textContent).toContain("Nothing matches “zzz”.");
    });
  });

  it("adds a server that needs nothing by its name and version, then allows it here", async () => {
    await withTimers(async () => {
      const { t, state } = connectorHost({ connectors: [], grants: [] });
      t.handlers["connector.registry.search"] = () => ({ entries: [found({})], next_cursor: null });
      t.handlers["connector.create"] = () => {
        const made = connector({ connector_id: "c2", name: "Exa Search" });
        state.connectors = [made];
        return { connector: made, validation_error: null };
      };
      await openRegistry(t);
      await typed("exa");
      fireEvent.click(screen.getByTestId("registry-ai.exa/exa"));
      expect(screen.queryByLabelText("API key")).toBeNull();
      expect(screen.getByText(/Zwiim hasn't checked it/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Add Exa Search" }));
      await tick();
      expect(ops(t, "connector.create")).toEqual([
        { registry: { name: "ai.exa/exa", version: "3.5.1" }, label: "Default" },
      ]);
      expect(ops(t, "connector.grant.set")).toEqual([
        { connector_id: "c2", workspace_id: "w1", default_policy: "ask", new_tools: "ask" },
      ]);
      expect(screen.getByTestId("connector-c2").getAttribute("aria-current")).toBe("true");
    });
  });

  it("a server with a secret header asks for the key first, and keeps it when the Host refuses", async () => {
    await withTimers(async () => {
      const { t } = connectorHost({ connectors: [], grants: [] });
      t.handlers["connector.registry.search"] = () => ({
        entries: [
          found({
            name: "com.example/keyed",
            title: "Keyed",
            headers: [{ name: "Authorization", required: true, secret: true }],
          }),
        ],
        next_cursor: null,
      });
      t.handlers["connector.create"] = () => {
        throw new ZwiimClientError("invalid_input", "The server turned the key down", 400);
      };
      await openRegistry(t);
      await typed("keyed");
      fireEvent.click(screen.getByTestId("registry-com.example/keyed"));
      const add = screen.getByRole("button", { name: "Add Keyed" }) as HTMLButtonElement;
      expect(add.disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-secret" } });
      fireEvent.click(add);
      await tick();
      expect(ops(t, "connector.create")).toEqual([
        { registry: { name: "com.example/keyed", version: "3.5.1" }, label: "Default", secret: "sk-secret" },
      ]);
      expect(screen.getByRole("alert").textContent).toBe("The server turned the key down");
      expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("sk-secret");
    });
  });

  it("goes back to the search as it was", async () => {
    await withTimers(async () => {
      const { t } = connectorHost({ connectors: [], grants: [] });
      t.handlers["connector.registry.search"] = () => ({ entries: [found({})], next_cursor: null });
      await openRegistry(t);
      await typed("exa");
      fireEvent.click(screen.getByTestId("registry-ai.exa/exa"));
      fireEvent.click(screen.getByRole("button", { name: "Back to search" }));
      expect((screen.getByLabelText("Search connectors to add") as HTMLInputElement).value).toBe("exa");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(screen.getByTestId("registry-ai.exa/exa")).toBeTruthy();
      expect(screen.getByTestId("service-exa")).toBeTruthy();
    });
  });

  it("is not offered by a Host without the capability", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "connector.registry") });
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await tick();
    expect(screen.getByTestId("service-github")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "exa" } });
    await act(async () => new Promise((r) => setTimeout(r, 400)));
    expect(ops(t, "connector.registry.search")).toEqual([]);
    expect(screen.queryByRole("region", { name: "MCP Registry" })).toBeNull();
    expect(screen.getByRole("button", { name: "Paste its address" })).toBeTruthy();
  });
});

describe("Import from your agents", () => {
  const server = (extra: Partial<ImportCandidate>): ImportCandidate => ({
    key: "deepwiki",
    agents: ["Claude Code", "Codex"],
    name: "deepwiki",
    url: "https://mcp.deepwiki.com/mcp",
    transport: "http",
    credential: "none",
    importable: true,
    reason: null,
    added_as: null,
    ...extra,
  });
  const SCAN = {
    servers: [
      server({}),
      server({ key: "github", name: "github", agents: ["Claude Code"], url: "https://api.githubcopilot.com/mcp", credential: "key" }),
      server({ key: "linear", name: "linear", url: "https://mcp.linear.app/mcp", importable: false, added_as: "Linear", reason: "Already added as Linear" }),
      server({ key: "fs", name: "fs", url: null, transport: "stdio", importable: false, reason: "It runs a program on this computer, which needs local servers, coming later" }),
    ],
    warnings: [{ agent: "Codex", message: "invalid TOML at ~/.codex/config.toml: TOML parse error at line 3" }],
  };
  const result = (key: string, extra: object = {}) => ({
    key,
    connector_id: `c-${key}`,
    error: null,
    validation_error: null,
    removed_from: null,
    removal_error: null,
    ...extra,
  });

  it("is reached from the empty state, and groups what it found with the reasons", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.import.scan"] = () => SCAN;
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Import from your agents" }));
    await tick();
    expect(ops(t, "connector.import.scan")).toEqual([{}]);
    const can = within(screen.getByRole("region", { name: "Can import" }));
    expect(can.getByTestId("import-deepwiki").textContent).toContain("mcp.deepwiki.com, in Claude Code and Codex");
    expect(can.getByTestId("import-github").textContent).toContain("with its key");
    expect(screen.queryByTestId("import-linear")?.closest("section")?.getAttribute("aria-label")).toBe("Already added");
    expect(screen.getByTestId("import-linear").textContent).toContain("Added as Linear");
    const later = within(screen.getByRole("region", { name: "Not yet possible" }));
    expect(later.getByTestId("import-fs").textContent).toContain("local servers");
    expect(screen.getByRole("note").textContent).toContain("Couldn't read Codex's settings");
    // Only what can be imported has a checkbox, and Import all starts with all of them ticked.
    expect(screen.queryByRole("checkbox", { name: "Import linear" })).toBeNull();
    expect((screen.getByRole("checkbox", { name: "Import deepwiki" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Import 2" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Select none" }));
    expect(screen.getByRole("button", { name: "Import" }).hasAttribute("disabled")).toBe(true);
  });

  it("leads the Add search, with Import all; one that can't be imported says why", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.import.scan"] = () => SCAN;
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await tick();
    const agents = screen.getByRole("region", { name: "In your agents" });
    const groups = screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));
    expect(groups.indexOf("In your agents")).toBeLessThan(groups.indexOf("Popular"));
    expect(within(agents).getByTestId("import-deepwiki").tagName).toBe("BUTTON");
    // Already added: in the list on the left, not here.
    expect(within(agents).queryByTestId("import-linear")).toBeNull();
    expect(within(agents).getByTestId("import-fs").tagName).toBe("DIV");
    expect(within(agents).getByTestId("import-fs").textContent).toContain("local servers");
    fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "deep" } });
    expect(within(agents).queryByTestId("import-github")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "" } });
    fireEvent.click(within(agents).getByRole("button", { name: "Import all" }));
    await tick();
    expect(screen.getByRole("heading", { name: "Import from your agents" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Import deepwiki" })).toBeTruthy();
  });

  it("imports one picked in the search from its own setup, then shows it", async () => {
    const { t, state } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.import.scan"] = () => SCAN;
    t.handlers["connector.import.apply"] = (p: { imports: { key: string }[] }) => {
      state.connectors = [connector({ connector_id: "c-deepwiki", name: "deepwiki" })];
      return { results: p.imports.map((i) => result(i.key)) };
    };
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await tick();
    fireEvent.click(screen.getByTestId("import-deepwiki"));
    expect(screen.getByText("From Claude Code and Codex's settings")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Also remove deepwiki from Claude Code and Codex's settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Import deepwiki" }));
    await tick();
    expect(ops(t, "connector.import.apply")).toEqual([{ imports: [{ key: "deepwiki", remove_from_agents: true }] }]);
    expect(ops(t, "connector.grant.set")).toEqual([
      { connector_id: "c-deepwiki", workspace_id: "w1", default_policy: "ask", new_tools: "ask" },
    ]);
    expect(screen.getByTestId("connector-c-deepwiki").getAttribute("aria-current")).toBe("true");
  });

  it("offers removal from the agents only once a server is ticked, off by default, with why", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.import.scan"] = () => SCAN;
    t.handlers["connector.import.apply"] = (p: { imports: { key: string }[] }) => ({
      results: p.imports.map((i) => result(i.key)),
    });
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Import from your agents" }));
    await tick();
    const remove = screen.getByRole("checkbox", { name: "Also remove deepwiki from Claude Code and Codex's settings" });
    expect((remove as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("Without this, it shows up twice in Claude Code and Codex.")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Import github" }));
    expect(screen.queryByRole("checkbox", { name: /Also remove github/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Import 1" }));
    await tick();
    // Nothing is removed unless it was ticked for that server.
    expect(ops(t, "connector.import.apply")).toEqual([{ imports: [{ key: "deepwiki", remove_from_agents: false }] }]);
  });

  it("imports the ticked ones, allows each in this workspace and says how each went", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.import.scan"] = () => SCAN;
    t.handlers["connector.import.apply"] = () => ({
      results: [
        result("deepwiki", { removed_from: ["Claude Code", "Codex"] }),
        result("github", {
          removed_from: [],
          removal_error: "Claude Code: Permission denied",
          validation_error: { code: "connection_failed", message: "The server refused the key" },
        }),
      ],
    });
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Import from your agents" }));
    await tick();
    fireEvent.click(screen.getByRole("checkbox", { name: "Also remove deepwiki from Claude Code and Codex's settings" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Also remove github from Claude Code's settings" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Also remove github from Claude Code's settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Import 2" }));
    await tick();
    expect(ops(t, "connector.import.apply")).toEqual([
      {
        imports: [
          { key: "deepwiki", remove_from_agents: true },
          { key: "github", remove_from_agents: false },
        ],
      },
    ]);
    // Each is allowed in the workspace's root, as adding by address does.
    expect(ops(t, "connector.grant.set")).toEqual([
      { connector_id: "c-deepwiki", workspace_id: "w1", default_policy: "ask", new_tools: "ask" },
      { connector_id: "c-github", workspace_id: "w1", default_policy: "ask", new_tools: "ask" },
    ]);
    const deepwiki = screen.getByTestId("import-deepwiki").textContent ?? "";
    expect(deepwiki).toContain("Imported");
    expect(deepwiki).toContain("Removed from Claude Code and Codex's settings");
    const github = screen.getByTestId("import-github").textContent ?? "";
    expect(github).toContain("Imported, but it didn't connect: The server refused the key");
    expect(github).toContain("Couldn't remove it: Claude Code: Permission denied");
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("shows a failed import on its row and keeps the others", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.import.scan"] = () => SCAN;
    t.handlers["connector.import.apply"] = () => ({
      results: [
        result("deepwiki", { connector_id: null, error: { code: "not_found", message: "That server isn't in your agents' settings any more" } }),
        result("github"),
      ],
    });
    await mount(t, "dialog", "closed");
    fireEvent.click(screen.getByRole("button", { name: "Import from your agents" }));
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Import 2" }));
    await tick();
    expect(screen.getByTestId("import-deepwiki").textContent).toContain("Couldn't import it: That server isn't in your agents' settings any more");
    expect(screen.getByTestId("import-github").textContent).toContain("Imported");
    expect(ops(t, "connector.grant.set")).toHaveLength(1);
  });

  it("says to import on the Host's computer from a remote device, and asks nothing", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["connector.import.scan"] = () => SCAN;
    await mount(t, "dialog", "closed", true);
    fireEvent.click(screen.getByRole("button", { name: "Import from your agents" }));
    await tick();
    expect(screen.getByText(/^Import on the Host's computer/)).toBeTruthy();
    expect(ops(t, "connector.import.scan")).toEqual([]);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("is not offered by a Host without the capability", async () => {
    const { t } = connectorHost({ connectors: [], grants: [] });
    t.handlers["host.hello"] = () =>
      hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "connector.import") });
    await mount(t, "dialog", "closed");
    expect(screen.queryByRole("button", { name: "Import from your agents" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
    await tick();
    expect(screen.queryByRole("button", { name: "Import from your agents" })).toBeNull();
  });
});

describe("local connectors", () => {
  const local = (extra: Partial<LocalConnector> = {}): LocalConnector => ({
    package: { type: "npm", name: "@modelcontextprotocol/server-memory", version: "2025.8.4" },
    bin: null,
    state_scope: "session",
    install: "installed",
    install_error: null,
    folders: [],
    blocked_hosts: [],
    allowed_hosts: [],
    runtime_needed: null,
    ...extra,
  });
  const localConnector = (extra: Partial<Connector> = {}, inner: Partial<LocalConnector> = {}) =>
    connector({
      connector_id: "c9",
      name: "Memory",
      slug: "memory",
      url: "",
      credentials: null,
      local: local(inner),
      ...extra,
    });
  const runtime = (extra: Partial<RuntimeState> = {}): RuntimeState => ({
    state: "ready",
    version: "22.21.0",
    source: "user",
    need: null,
    found: null,
    done: null,
    total: null,
    error: null,
    ...extra,
  });
  const missingNode = runtime({ state: "missing", version: null, source: null, need: "Node 22.21 or later", found: "20.11.0" });
  /** A Host with one local connector and the runtimes as given. */
  function localHost(
    inner: Partial<LocalConnector> = {},
    extra: Partial<Connector> = {},
    runtimes: { node?: RuntimeState; uv?: RuntimeState } = {},
  ) {
    const host = connectorHost({ connectors: [localConnector(extra, inner)] });
    const status = { supported: true, reason: null, node: runtimes.node ?? runtime(), uv: runtimes.uv ?? runtime() };
    host.t.handlers["connector.runtime.status"] = () => ({ ...status });
    return { ...host, status };
  }

  it("says what package it runs and where, with Folders and Sites in its Reach instead of an address", async () => {
    const { t } = localHost();
    await mount(t, "dialog", "closed");
    expect(screen.getByText("@modelcontextprotocol/server-memory 2025.8.4 from npm").closest("p")!.textContent).toBe(
      "Runs @modelcontextprotocol/server-memory 2025.8.4 from npm in Zwiim's sandbox on the Host's computer.",
    );
    expect(screen.getByRole("region", { name: "Sites" })).toBeTruthy();
    expect(screen.queryByText("Its MCP server, reached through the Host")).toBeNull();
    expect(screen.queryByRole("region", { name: "Keys" })).toBeNull();
  });

  it("lists its keys by name, never their values, and replaces one by its name", async () => {
    const { t, state } = localHost({ keys: ["GITHUB_TOKEN", "REGION"] }, { credentials: "keychain" });
    t.handlers["connector.set_secret"] = () => ({ connector: state.connectors[0], validation_error: null });
    await mount(t, "dialog", "closed");
    const keys = within(screen.getByRole("region", { name: "Keys" }));
    expect(keys.getByText("GITHUB_TOKEN")).toBeTruthy();
    expect(keys.getByText("REGION")).toBeTruthy();
    fireEvent.click(keys.getByRole("button", { name: "Replace key REGION" }));
    fireEvent.change(screen.getByLabelText("New value for REGION"), { target: { value: "eu" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await tick();
    expect(ops(t, "connector.set_secret")).toEqual([{ connector_id: "c9", secret: "eu", field: "REGION" }]);
    expect(screen.queryByLabelText("New value for REGION")).toBeNull();
  });

  it("says what it waits for in the list", async () => {
    const { t } = localHost(
      { runtime_needed: { runtime: "node", need: "Node 22.21 or later", found: "20.11.0" } },
      { status: "error", error: "Node 22.21 or later is needed" },
    );
    await mount(t, "dialog", "closed");
    expect(screen.getByTestId("connector-c9").textContent).toContain("Needs Node");
    expect(screen.getByTestId("connector-state").textContent).toBe("Waiting for Node.");
  });

  it("shows what Node needs and what was found, and has Zwiim install its own", async () => {
    const { t, status } = localHost(
      { runtime_needed: { runtime: "node", need: "Node 22.21 or later", found: "20.11.0" } },
      { status: "error", error: "Node 22.21 or later is needed" },
      { node: missingNode },
    );
    t.handlers["connector.runtime.install"] = () => ({ runtime: "node", state: runtime({ state: "installing", done: 0, total: 50_000_000 }) });
    await mount(t, "dialog", "closed");
    expect(screen.getByText("Needs Node 22.21 or later (found 20.11)")).toBeTruthy();
    // The page says it once, on the card: the Host's own error line isn't repeated above it.
    expect(screen.queryByText("Node 22.21 or later is needed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Install Node for Zwiim" }));
    await tick();
    expect(ops(t, "connector.runtime.install")).toEqual([{ runtime: "node" }]);
    expect(screen.getByText("Getting Node for Zwiim…")).toBeTruthy();

    await t.feedEvent("connector.runtime.updated", {
      runtime: "node",
      state: runtime({ state: "installing", done: 23_000_000, total: 50_000_000 }),
    });
    expect(screen.getByText("23 of 50 MB")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("46");

    // A stopped download says how far it got and carries on from there.
    await t.feedEvent("connector.runtime.updated", {
      runtime: "node",
      state: runtime({ state: "paused", done: 23_000_000, total: 50_000_000 }),
    });
    expect(screen.getByText("The Node download stopped at 23 of 50 MB.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await tick();
    expect(ops(t, "connector.runtime.install")).toEqual([{ runtime: "node" }, { runtime: "node" }]);
    expect(status.node.state).toBe("missing");
  });

  it("a failed download says why and offers Try again", async () => {
    const { t } = localHost(
      { runtime_needed: { runtime: "uv", need: "uv 0.5 or later", found: null }, package: { type: "pypi", name: "mcp-server-fetch", version: "2025.4.7" } },
      { status: "error", error: "uv is needed" },
      { uv: runtime({ state: "missing", version: null, source: null, need: "uv 0.5 or later", error: "The download kept failing" }) },
    );
    await mount(t, "dialog", "closed");
    expect(screen.getByText("Needs uv 0.5 or later")).toBeTruthy();
    expect(screen.getByText("Couldn't get it: The download kept failing")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install uv for Zwiim" })).toBeNull();
  });

  it("when a runtime becomes ready the connectors are listed again and the connector starts", async () => {
    const { t, state, status } = localHost(
      { runtime_needed: { runtime: "node", need: "Node 22.21 or later", found: null } },
      { status: "error", error: "Node is needed" },
      { node: missingNode },
    );
    t.handlers["connector.validate"] = () => {
      state.connectors = [localConnector({}, {})];
      return { connector: state.connectors[0], changes: { added: [], removed: [], changed: [] } };
    };
    await mount(t, "dialog", "closed");
    const listed = ops(t, "connector.list").length;
    status.node = runtime({ version: "22.22.0", source: "zwiim" });
    await t.feedEvent("connector.runtime.updated", { runtime: "node", state: status.node });
    await tick();
    expect(ops(t, "connector.list").length).toBe(listed + 1);
    expect(ops(t, "connector.validate")).toEqual([{ connector_id: "c9" }]);
    expect(screen.queryByRole("button", { name: "Install Node for Zwiim" })).toBeNull();
  });

  it("looks again when the window gets focus", async () => {
    const { t, status } = localHost(
      { runtime_needed: { runtime: "node", need: "Node 22.21 or later", found: "20.11.0" } },
      { status: "error", error: "Node is needed" },
      { node: missingNode },
    );
    await mount(t, "dialog", "closed");
    expect(ops(t, "connector.runtime.status")).toHaveLength(1);
    status.node = runtime();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await tick();
    expect(ops(t, "connector.runtime.status")).toHaveLength(2);
    expect(screen.queryByText(/^Needs Node 22/)).toBeNull();
  });

  it("shows a package install underway, and why one failed with Try again", async () => {
    const { t } = localHost({ install: "installing" });
    await mount(t, "dialog", "closed");
    expect(screen.getByText("Installing @modelcontextprotocol/server-memory 2025.8.4…")).toBeTruthy();
    cleanup();

    const failed = localHost({ install: "failed", install_error: "The registry could not be reached" }, { status: "error" });
    failed.t.handlers["connector.validate"] = () => ({
      connector: localConnector({}, {}),
      changes: { added: [], removed: [], changed: [] },
    });
    await mount(failed.t, "dialog", "closed");
    expect(screen.getByRole("alert").textContent).toContain("The registry could not be reached");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await tick();
    expect(ops(failed.t, "connector.validate")).toEqual([{ connector_id: "c9" }]);
  });

  describe("folders", () => {
    const folders = [{ name: "notes", path: null, write: true, can_write: true }];
    const waiting = (extra: Partial<LocalConnector> = {}) =>
      localHost(
        { package: { type: "npm", name: "@modelcontextprotocol/server-filesystem", version: "2025.8.21" }, folders, ...extra },
        { status: "error", error: "A folder it needs isn't approved" },
      );

    it("approves a folder picked in the system's dialog, with the write switch, then starts the connector", async () => {
      const { t, state } = waiting();
      vi.mocked(pickFolder).mockResolvedValue("/Users/me/notes");
      const approved = [{ name: "notes", path: "/Users/me/notes", write: false, can_write: true }];
      t.handlers["connector.folders.set"] = () => {
        state.connectors = [localConnector({ status: "error" }, { folders: approved })];
        return { connector: state.connectors[0] };
      };
      t.handlers["connector.validate"] = () => {
        state.connectors = [localConnector({}, { folders: approved })];
        return { connector: state.connectors[0], changes: { added: [], removed: [], changed: [] } };
      };
      await mount(t, "dialog", "closed");
      expect(screen.getByTestId("connector-c9").textContent).toContain("Needs a folder");
      expect(screen.getByTestId("connector-state").textContent).toBe("Waiting for you to choose its folder.");
      const approve = screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
      expect(approve.disabled).toBe(true);
      // Nothing else stops it, so Approve is the one primary button.
      expect(approve.className).toContain("bg-primary");
      fireEvent.click(screen.getByRole("button", { name: "Choose…" }));
      await tick();
      expect((screen.getByLabelText("Path for notes") as HTMLInputElement).value).toBe("/Users/me/notes");
      const access = within(screen.getByRole("radiogroup", { name: "What notes lets it do" }));
      expect(access.getByRole("radio", { name: "Read & write" }).getAttribute("aria-checked")).toBe("true");
      fireEvent.click(access.getByRole("radio", { name: "Read only" }));
      fireEvent.click(approve);
      await tick();
      expect(ops(t, "connector.folders.set")).toEqual([
        { connector_id: "c9", folders: [{ name: "notes", path: "/Users/me/notes", write: false }] },
      ]);
      expect(ops(t, "connector.validate")).toEqual([{ connector_id: "c9" }]);
      expect(screen.getByTestId("connector-c9").textContent).not.toContain("Needs a folder");
      // Approved, the folder folds to one line: where it is, what it may do, and Change.
      const lane = within(screen.getByRole("region", { name: "Folders" }));
      expect(lane.queryByLabelText("Path for notes")).toBeNull();
      expect(lane.getByTestId("folder-notes").textContent).toContain("/Users/me/notes");
      expect(lane.getByTestId("folder-notes").textContent).toContain("Read only");
      expect(lane.getByRole("button", { name: "Change notes" })).toBeTruthy();
    });

    it("puts the Node it needs first, under the header, with one primary button", async () => {
      const { t } = localHost(
        {
          runtime_needed: { runtime: "node", need: "Node 22.21 or later", found: "20.11.0" },
          folders: [{ name: "notes", path: null, write: true, can_write: true }],
        },
        { status: "error", error: "Node 22.21 or later is needed" },
        { node: missingNode },
      );
      await mount(t, "dialog", "closed");
      // What stops it first is under the header, with the one primary button.
      const blocker = within(screen.getByTestId("blocker"));
      expect(blocker.getByText("Needs Node 22.21 or later (found 20.11)")).toBeTruthy();
      const install = blocker.getByRole("button", { name: "Install Node for Zwiim" });
      expect(install.className).toContain("bg-primary");
      // The folder waits in Reach, where the folders are, said once.
      const approve = within(screen.getByRole("region", { name: "Folders" })).getByRole("button", { name: "Approve" });
      expect(approve.className).not.toContain("bg-primary");
      expect(screen.getAllByLabelText("Path for notes")).toHaveLength(1);
    });

    it("shows why the Host refused a folder, next to it, and keeps what was typed", async () => {
      const { t } = waiting();
      t.handlers["connector.folders.set"] = () => {
        throw new ZwiimClientError("invalid_input", "~/.ssh holds keys, so it can't be given to a server", 400);
      };
      await mount(t, "dialog", "closed");
      fireEvent.change(screen.getByLabelText("Path for notes"), { target: { value: "~/.ssh" } });
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      await tick();
      expect(screen.getByRole("alert").textContent).toBe("~/.ssh holds keys, so it can't be given to a server");
      expect((screen.getByLabelText("Path for notes") as HTMLInputElement).value).toBe("~/.ssh");
      expect(ops(t, "connector.validate")).toEqual([]);
    });

    it("a folder the server only reads has no switch, and an approved one shows its path", async () => {
      const { t } = localHost({
        folders: [{ name: "docs", path: "/Users/me/docs", write: false, can_write: false }],
      });
      await mount(t, "dialog", "closed");
      const lane = within(screen.getByRole("region", { name: "Folders" }));
      expect(lane.getByTestId("folder-docs").textContent).toContain("/Users/me/docs");
      expect(lane.getByTestId("folder-docs").textContent).toContain("Read only");
      expect(screen.queryByTestId("blocker")).toBeNull();
      expect(lane.queryByRole("button", { name: "Save" })).toBeNull();
      fireEvent.click(lane.getByRole("button", { name: "Change docs" }));
      expect(lane.queryByRole("radiogroup", { name: "What docs lets it do" })).toBeNull();
      expect(lane.getByText("Read only")).toBeTruthy();
      expect((screen.getByLabelText("Path for docs") as HTMLInputElement).value).toBe("/Users/me/docs");
    });

    it("an approved folder changed here is saved, or the change cancelled", async () => {
      const { t, state } = localHost({
        folders: [{ name: "notes", path: "/Users/me/notes", write: false, can_write: true }],
      });
      const moved = [{ name: "notes", path: "/Users/me/other", write: false, can_write: true }];
      t.handlers["connector.folders.set"] = () => {
        state.connectors = [localConnector({}, { folders: moved })];
        return { connector: state.connectors[0] };
      };
      await mount(t, "dialog", "closed");
      fireEvent.click(screen.getByRole("button", { name: "Change notes" }));
      fireEvent.change(screen.getByLabelText("Path for notes"), { target: { value: "/Users/me/x" } });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByLabelText("Path for notes")).toBeNull();
      expect(screen.getByTestId("folder-notes").textContent).toContain("/Users/me/notes");
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Change notes" }));
      fireEvent.change(screen.getByLabelText("Path for notes"), { target: { value: "/Users/me/other" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await tick();
      expect(ops(t, "connector.folders.set")).toEqual([
        { connector_id: "c9", folders: [{ name: "notes", path: "/Users/me/other", write: false }] },
      ]);
      // An active connector isn't started again.
      expect(ops(t, "connector.validate")).toEqual([]);
    });
  });

  describe("blocked hosts", () => {
    const blocked = [
      { origin: "https://api.github.com", count: 3, last_at: "2026-12-04T10:00:00Z" },
      { origin: "https://example.com", count: 1, last_at: "2026-12-04T09:00:00Z" },
    ];

    it("lists the hosts its server was refused with how often, and Allow lets one through", async () => {
      const { t, state } = localHost({ blocked_hosts: blocked });
      t.handlers["connector.endpoint.allow"] = (p: { origin: string }) => {
        state.connectors = [
          localConnector({}, { blocked_hosts: blocked.filter((b) => b.origin !== p.origin), allowed_hosts: [p.origin] }),
        ];
        return { connector: state.connectors[0] };
      };
      await mount(t, "dialog", "closed");
      // Folded under one line until reviewed.
      expect(screen.queryByTestId("blocked-https://api.github.com")).toBeNull();
      const review = screen.getByRole("button", { name: "Review" });
      expect(review.closest("[class*=min-h-11]")!.textContent).toContain("2 sites tried and were blocked");
      fireEvent.click(review);
      expect(review.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByTestId("blocked-https://api.github.com").textContent).toContain("api.github.comBlocked, tried 3 times");
      expect(screen.getByTestId("blocked-https://example.com").textContent).toContain("tried once");
      fireEvent.click(within(screen.getByTestId("blocked-https://api.github.com")).getByRole("button", { name: "Allow api.github.com" }));
      await tick();
      expect(ops(t, "connector.endpoint.allow")).toEqual([{ connector_id: "c9", origin: "https://api.github.com" }]);
      expect(screen.queryByTestId("blocked-https://api.github.com")).toBeNull();
      expect(screen.getByTestId("allowed-https://api.github.com").textContent).toContain("api.github.comRemove");
    });

    it("lists the hosts allowed, and Remove takes one back", async () => {
      const { t, state } = localHost({ allowed_hosts: ["https://api.github.com"] });
      t.handlers["connector.endpoint.remove"] = () => {
        state.connectors = [localConnector({}, {})];
        return { connector: state.connectors[0] };
      };
      await mount(t, "dialog", "closed");
      fireEvent.click(within(screen.getByTestId("allowed-https://api.github.com")).getByRole("button", { name: "Remove api.github.com" }));
      await tick();
      expect(ops(t, "connector.endpoint.remove")).toEqual([{ connector_id: "c9", origin: "https://api.github.com" }]);
      expect(screen.queryByTestId("allowed-https://api.github.com")).toBeNull();
      expect(screen.getByText(/can't reach any site yet/)).toBeTruthy();
    });

    it("says why the Host refused a change", async () => {
      const { t } = localHost({ blocked_hosts: blocked });
      t.handlers["connector.endpoint.allow"] = () => {
        throw new ZwiimClientError("invalid_input", "That host is on this computer", 400);
      };
      await mount(t, "dialog", "closed");
      fireEvent.click(screen.getByRole("button", { name: "Review" }));
      fireEvent.click(within(screen.getByTestId("blocked-https://example.com")).getByRole("button", { name: "Allow example.com" }));
      await tick();
      expect(screen.getByRole("alert").textContent).toBe("That host is on this computer");
    });
  });

  describe("Add: Local package", () => {
    const resolved = (extra: object = {}) => ({
      package: { type: "npm", name: "@modelcontextprotocol/server-memory", version: "2025.8.4" },
      bins: ["mcp-server-memory"],
      description: "A knowledge-graph memory for agents.",
      ...extra,
    });
    const openPackage = async (t: FakeTransport) => {
      await mount(t, "dialog", "closed");
      fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
      await tick();
      fireEvent.click(screen.getByRole("button", { name: "enter a package name" }));
    };
    const settle = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
    const typeName = async (text: string) => {
      fireEvent.change(screen.getByLabelText("Package name"), { target: { value: text } });
      await settle();
    };
    const withTimers = async (run: () => Promise<void>) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await run();
      } finally {
        vi.useRealTimers();
      }
    };
    const create = (state: { connectors: Connector[] }) => (p: { name: string }) => {
      const made = localConnector({ connector_id: "c2", name: p.name });
      state.connectors = [made];
      return { connector: made, validation_error: null };
    };

    it("looks the package up, prefills its exact version, and adds it", async () => {
      await withTimers(async () => {
        const { t, state } = localHost();
        state.connectors = [];
        state.grants = [];
        t.handlers["connector.package.resolve"] = () => resolved();
        t.handlers["connector.create"] = create(state);
        await openPackage(t);
        expect((screen.getByRole("radio", { name: "npm" }) as HTMLInputElement).getAttribute("aria-checked")).toBe("true");
        await typeName("@modelcontextprotocol/server-memory");
        expect(ops(t, "connector.package.resolve")).toEqual([{ type: "npm", name: "@modelcontextprotocol/server-memory" }]);
        expect((screen.getByLabelText("Version") as HTMLInputElement).value).toBe("2025.8.4");
        expect(screen.getByText("A knowledge-graph memory for agents.")).toBeTruthy();
        // One command: nothing to pick.
        expect(screen.queryByLabelText("Command")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Add server-memory" }));
        await tick();
        expect(ops(t, "connector.create")).toEqual([
          { package: resolved().package, name: "server-memory", label: "Default" },
        ]);
        expect(ops(t, "connector.grant.set")).toEqual([
          { connector_id: "c2", workspace_id: "w1", default_policy: "ask", new_tools: "ask" },
        ]);
        expect(screen.getByTestId("connector-c2").getAttribute("aria-current")).toBe("true");
      });
    });

    it("can't be added until the package is found; says why when it isn't", async () => {
      await withTimers(async () => {
        const { t } = localHost();
        t.handlers["connector.package.resolve"] = () => {
          throw new ZwiimClientError("package_unsupported", "mcp-nope has no wheel, so it can't be added", 400);
        };
        await openPackage(t);
        await typeName("mcp-nope");
        expect(screen.getByRole("alert").textContent).toBe("mcp-nope has no wheel, so it can't be added");
        expect((screen.getByRole("button", { name: "Add mcp-nope" }) as HTMLButtonElement).disabled).toBe(true);
      });
    });

    it("PyPI, a version typed, a command picked, arguments, settings, keys and folders go to the Host", async () => {
      await withTimers(async () => {
        const { t, state } = localHost();
        state.connectors = [];
        t.handlers["connector.package.resolve"] = (p: { version?: string }) =>
          resolved({
            package: { type: "pypi", name: "mcp-server-git", version: p.version ?? "2025.1.0" },
            bins: ["mcp-server-git", "mcp-git-cli"],
          });
        t.handlers["connector.create"] = create(state);
        vi.mocked(pickFolder).mockResolvedValue("/Users/me/code");
        await openPackage(t);
        fireEvent.click(screen.getByRole("radio", { name: "PyPI" }));
        await typeName("mcp-server-git");
        expect(ops(t, "connector.package.resolve")).toEqual([{ type: "pypi", name: "mcp-server-git" }]);
        fireEvent.change(screen.getByLabelText("Version"), { target: { value: "2024.12.1" } });
        await settle();
        expect(ops(t, "connector.package.resolve")[1]).toEqual({ type: "pypi", name: "mcp-server-git", version: "2024.12.1" });
        fireEvent.change(screen.getByLabelText("Command"), { target: { value: "mcp-git-cli" } });
        // Arguments and settings wait behind More options.
        expect(screen.queryByLabelText("Arguments")).toBeNull();
        const more = screen.getByRole("button", { name: "More options" });
        expect(more.getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(more);
        expect(more.getAttribute("aria-expanded")).toBe("true");
        fireEvent.change(screen.getByLabelText("Arguments"), { target: { value: "--repository\n{folder:code}\n" } });
        fireEvent.click(screen.getByRole("button", { name: "Add a setting" }));
        fireEvent.change(screen.getByLabelText("Settings name 1"), { target: { value: "GIT_REGION" } });
        fireEvent.change(screen.getByLabelText("Settings value 1"), { target: { value: "eu" } });
        // The package found, its step folds and the folders open.
        next();
        expect(screen.getByTestId("step-package").textContent).toContain("mcp-server-git 2024.12.1 from PyPI");
        fireEvent.click(screen.getByRole("button", { name: "Add a folder" }));
        fireEvent.change(screen.getByLabelText("Folder name 1"), { target: { value: "code" } });
        const add = screen.getByRole("button", { name: "Add mcp-server-git" }) as HTMLButtonElement;
        expect(add.disabled).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "Choose…" }));
        await tick();
        fireEvent.click(screen.getByRole("radio", { name: "Read & write" }));
        next();
        fireEvent.click(screen.getByRole("button", { name: "Add a key" }));
        fireEvent.change(screen.getByLabelText("Keys name 1"), { target: { value: "GIT_TOKEN" } });
        // A key without its value waits.
        expect(add.disabled).toBe(true);
        fireEvent.change(screen.getByLabelText("Keys value 1"), { target: { value: "ghp_secret" } });
        fireEvent.click(add);
        await tick();
        expect(ops(t, "connector.create")).toEqual([
          {
            package: { type: "pypi", name: "mcp-server-git", version: "2024.12.1" },
            name: "mcp-server-git",
            label: "Default",
            bin: "mcp-git-cli",
            args: ["--repository", "{folder:code}"],
            env: [{ name: "GIT_REGION", value: "eu" }],
            folders: [{ name: "code", path: "/Users/me/code", write: true }],
            secrets: { GIT_TOKEN: "ghp_secret" },
          },
        ]);
      });
    });

    it("shows what Node needs in the form, and keeps what was typed when the Host refuses", async () => {
      await withTimers(async () => {
        const { t } = localHost({}, {}, { node: missingNode });
        t.handlers["connector.package.resolve"] = () => resolved();
        t.handlers["connector.create"] = () => {
          throw new ZwiimClientError("invalid_input", "That is too many settings", 400);
        };
        await openPackage(t);
        await tick();
        expect(screen.getByText("Needs Node 22.21 or later (found 20.11)")).toBeTruthy();
        // A suggestion while adding, not the form's main button.
        expect(screen.getByRole("button", { name: "Install Node for Zwiim" }).className).not.toContain("bg-primary");
        await typeName("@modelcontextprotocol/server-memory");
        fireEvent.click(screen.getByRole("button", { name: "Add server-memory" }));
        await tick();
        expect(screen.getByRole("alert").textContent).toBe("That is too many settings");
        expect((screen.getByLabelText("Package name") as HTMLInputElement).value).toBe("@modelcontextprotocol/server-memory");
      });
    });

    it("is not offered by a Host that can't sandbox", async () => {
      const { t } = localHost();
      t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "connector.stdio") });
      await mount(t, "dialog", "closed");
      fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
      await tick();
      expect(screen.getByTestId("service-github")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "enter a package name" })).toBeNull();
    });
  });

  describe("catalog and Registry rows that run a package", () => {
    const filesystem: CatalogEntry = {
      catalog_id: "filesystem",
      name: "Filesystem",
      description: "Read and edit files in folders you pick.",
      url: "",
      auth: "none",
      key: null,
      added: false,
      local: {
        package: { type: "npm", name: "@modelcontextprotocol/server-filesystem", version: "2025.8.21" },
        folders: [{ name: "files", write: true }],
      },
    };
    const fetchEntry: CatalogEntry = {
      ...filesystem,
      catalog_id: "fetch",
      name: "Fetch",
      description: "Read web pages.",
      local: { package: { type: "pypi", name: "mcp-server-fetch", version: "2025.4.7" }, folders: [] },
    };
    const withCatalog = () => {
      const host = localHost();
      host.t.handlers["connector.catalog.list"] = () => ({ entries: [filesystem, fetchEntry] });
      return host;
    };
    const openAdd = async (t: FakeTransport) => {
      await mount(t, "dialog", "closed");
      fireEvent.click(screen.getByRole("button", { name: "Add connector", pressed: false }));
      await tick();
    };
    const withoutStdio = (t: FakeTransport) => {
      t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "connector.stdio") });
    };

    it("a local service needs its folder before it is added, and goes with it", async () => {
      const { t, state } = withCatalog();
      vi.mocked(pickFolder).mockResolvedValue("/Users/me/notes");
      t.handlers["connector.create"] = () => {
        const made = localConnector({ connector_id: "c2", name: "Filesystem" });
        state.connectors = [made];
        return { connector: made, validation_error: null };
      };
      await openAdd(t);
      // Rows that run on the Host's computer say so in the list.
      expect(within(screen.getByTestId("service-filesystem")).getByText("On this computer")).toBeTruthy();
      fireEvent.click(screen.getByTestId("service-filesystem"));
      await tick();
      expect(screen.getByText("@modelcontextprotocol/server-filesystem 2025.8.21 from npm")).toBeTruthy();
      expect(screen.getByText(/^Runs in Zwiim's sandbox/)).toBeTruthy();
      // Node is there already: that step is done, and the folder is the one open.
      expect(screen.getByTestId("step-runtime").textContent).toContain("Node 22.21 is ready");
      expect(screen.getByTestId("step-folders").getAttribute("aria-current")).toBe("step");
      const add = screen.getByRole("button", { name: "Add Filesystem" }) as HTMLButtonElement;
      expect(add.disabled).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Choose…" }));
      await tick();
      expect(add.disabled).toBe(false);
      fireEvent.click(add);
      await tick();
      expect(ops(t, "connector.create")).toEqual([
        { catalog_id: "filesystem", label: "Default", folders: [{ name: "files", path: "/Users/me/notes", write: true }] },
      ]);
    });

    it("a local service with no folders is just added", async () => {
      const { t, state } = withCatalog();
      t.handlers["connector.create"] = () => {
        const made = localConnector({ connector_id: "c2", name: "Fetch" });
        state.connectors = [made];
        return { connector: made, validation_error: null };
      };
      await openAdd(t);
      fireEvent.click(screen.getByTestId("service-fetch"));
      fireEvent.click(screen.getByRole("button", { name: "Add Fetch" }));
      await tick();
      expect(ops(t, "connector.create")).toEqual([{ catalog_id: "fetch", label: "Default", folders: [] }]);
    });

    it("are disabled, saying Local connectors need macOS, on a Host without the capability", async () => {
      const { t } = withCatalog();
      withoutStdio(t);
      await openAdd(t);
      const row = screen.getByTestId("service-filesystem");
      expect(row.textContent).toContain("Local connectors need macOS");
      expect(row.tagName).not.toBe("BUTTON");
      fireEvent.click(row);
      expect(screen.queryByRole("button", { name: "Add Filesystem" })).toBeNull();
      expect(screen.getByTestId("service-fetch").textContent).toContain("Local connectors need macOS");
    });

    describe("from the Registry", () => {
      const pkg = found({
        name: "io.example/weather",
        title: "Weather",
        url: null,
        version: "1.2.0",
        local: {
          package: { type: "pypi", name: "weather-mcp", version: "1.2.0" },
          env: [
            { name: "WEATHER_API_KEY", required: true, secret: true },
            { name: "WEATHER_UNITS", required: false, secret: false },
          ],
          note: null,
        },
      });
      const open = async (t: FakeTransport) => {
        t.handlers["connector.registry.search"] = () => ({ entries: [pkg], next_cursor: null });
        await openAdd(t);
        fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "weather" } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(400);
        });
      };

      it("asks for its keys, and sends them by name", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const { t, state } = withCatalog();
          t.handlers["connector.create"] = () => {
            const made = localConnector({ connector_id: "c2", name: "Weather" });
            state.connectors = [made];
            return { connector: made, validation_error: null };
          };
          await open(t);
          fireEvent.click(screen.getByTestId("registry-io.example/weather"));
          expect(screen.getByText("weather-mcp 1.2.0 from PyPI")).toBeTruthy();
          const add = screen.getByRole("button", { name: "Add Weather" }) as HTMLButtonElement;
          expect(add.disabled).toBe(true);
          fireEvent.change(screen.getByLabelText("WEATHER_API_KEY"), { target: { value: "wk_secret" } });
          expect(add.disabled).toBe(false);
          fireEvent.click(add);
          await tick();
          expect(ops(t, "connector.create")).toEqual([
            {
              registry: { name: "io.example/weather", version: "1.2.0" },
              label: "Default",
              secrets: { WEATHER_API_KEY: "wk_secret" },
            },
          ]);
        } finally {
          vi.useRealTimers();
        }
      });

      it("asks for the folder its arguments name, then its keys, and sends both", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const { t, state } = withCatalog();
          const withFolder = { ...pkg, local: { ...pkg.local!, folders: [{ name: "data", write: false }] } };
          t.handlers["connector.registry.search"] = () => ({ entries: [withFolder], next_cursor: null });
          t.handlers["connector.create"] = () => {
            const made = localConnector({ connector_id: "c2", name: "Weather" });
            state.connectors = [made];
            return { connector: made, validation_error: null };
          };
          vi.mocked(pickFolder).mockResolvedValue("/Users/me/data");
          await openAdd(t);
          fireEvent.change(screen.getByLabelText("Search connectors to add"), { target: { value: "weather" } });
          await act(async () => {
            await vi.advanceTimersByTimeAsync(400);
          });
          fireEvent.click(screen.getByTestId("registry-io.example/weather"));
          await tick();
          expect(screen.getByTestId("step-folders").getAttribute("aria-current")).toBe("step");
          // Only reads: nothing to switch.
          expect(screen.queryByRole("radiogroup", { name: "What data lets it do" })).toBeNull();
          fireEvent.click(screen.getByRole("button", { name: "Choose…" }));
          await tick();
          next();
          fireEvent.change(screen.getByLabelText("WEATHER_API_KEY"), { target: { value: "wk_secret" } });
          fireEvent.click(screen.getByRole("button", { name: "Add Weather" }));
          await tick();
          expect(ops(t, "connector.create")).toEqual([
            {
              registry: { name: "io.example/weather", version: "1.2.0" },
              label: "Default",
              secrets: { WEATHER_API_KEY: "wk_secret" },
              folders: [{ name: "data", path: "/Users/me/data", write: false }],
            },
          ]);
        } finally {
          vi.useRealTimers();
        }
      });

      it("is disabled on a Host without the capability", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          const { t } = withCatalog();
          withoutStdio(t);
          await open(t);
          const row = screen.getByTestId("registry-io.example/weather");
          expect(row.textContent).toContain("Local connectors need macOS");
          expect(row.tagName).not.toBe("BUTTON");
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });

  describe("Import: servers started with npx or uvx", () => {
    const candidate = (extra: Partial<ImportCandidate>): ImportCandidate => ({
      key: "notes",
      agents: ["Claude Code"],
      name: "notes",
      url: null,
      transport: "stdio",
      credential: "key",
      importable: true,
      reason: null,
      added_as: null,
      local: {
        package: { type: "npm", name: "@modelcontextprotocol/server-filesystem", version: null },
        args: ["{folder:notes}"],
        folders: [{ name: "notes", path: "~/notes", write: true }],
        keys: [
          { name: "GITHUB_TOKEN", has_value: false },
          { name: "REGION", has_value: true },
        ],
      },
      ...extra,
    });
    const scan = (...servers: ImportCandidate[]) => ({ servers, warnings: [] });
    const openImport = async (t: FakeTransport) => {
      await mount(t, "dialog", "closed");
      fireEvent.click(screen.getByRole("button", { name: "Import from your agents" }));
      await tick();
    };

    it("shows the latest version to confirm, the folder to approve and the key to paste, then imports with them", async () => {
      const { t, state } = localHost();
      state.connectors = [];
      t.handlers["connector.import.scan"] = () => scan(candidate({}));
      t.handlers["connector.package.resolve"] = () => ({
        package: { type: "npm", name: "@modelcontextprotocol/server-filesystem", version: "2025.8.21" },
        bins: ["mcp-server-filesystem"],
        description: null,
      });
      t.handlers["connector.import.apply"] = () => ({
        results: [{ key: "notes", connector_id: "c-notes", error: null, validation_error: null, removed_from: null, removal_error: null }],
      });
      await openImport(t);
      expect(screen.getByTestId("import-notes").textContent).toContain("@modelcontextprotocol/server-filesystem from npm, in Claude Code");
      await tick();
      expect(ops(t, "connector.package.resolve")).toEqual([{ type: "npm", name: "@modelcontextprotocol/server-filesystem" }]);
      expect(screen.getByText("@modelcontextprotocol/server-filesystem 2025.8.21 from npm")).toBeTruthy();
      expect((screen.getByLabelText("Path for notes") as HTMLInputElement).value).toBe("~/notes");
      next();
      expect(within(screen.getByTestId("import-notes")).getByText(/kept from the agent's settings/).textContent).toContain(
        "REGION: kept from the agent's settings",
      );
      // The key the settings don't hold has to be pasted first.
      const importButton = screen.getByRole("button", { name: "Import 1" }) as HTMLButtonElement;
      expect(importButton.disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("GITHUB_TOKEN for notes"), { target: { value: "ghp_secret" } });
      expect(importButton.disabled).toBe(false);
      fireEvent.click(importButton);
      await tick();
      expect(ops(t, "connector.import.apply")).toEqual([
        {
          imports: [
            {
              key: "notes",
              remove_from_agents: false,
              version: "2025.8.21",
              folders: [{ name: "notes", path: "~/notes", write: true }],
              secrets: { GITHUB_TOKEN: "ghp_secret" },
            },
          ],
        },
      ]);
    });

    it("says once what Node the ticked servers need, not on each row", async () => {
      const { t, state } = localHost({}, {}, { node: missingNode });
      state.connectors = [];
      const second = candidate({ key: "memory", name: "memory" });
      second.local = { ...second.local!, folders: [], keys: [] };
      t.handlers["connector.import.scan"] = () => scan(candidate({}), second);
      t.handlers["connector.package.resolve"] = (p: { name: string }) => ({
        package: { type: "npm", name: p.name, version: "1.0.0" },
        bins: [],
        description: null,
      });
      await openImport(t);
      fireEvent.click(screen.getByRole("button", { name: "Select none" }));
      expect(screen.queryByRole("button", { name: "Install Node for Zwiim" })).toBeNull();
      fireEvent.click(screen.getByRole("checkbox", { name: "Import notes" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Import memory" }));
      await tick();
      expect(screen.getAllByRole("button", { name: "Install Node for Zwiim" })).toHaveLength(1);
    });

    it("a version the settings name is not asked for again", async () => {
      const { t, state } = localHost();
      state.connectors = [];
      const named = candidate({});
      named.local!.package.version = "1.4.2";
      named.local!.keys = [];
      t.handlers["connector.import.scan"] = () => scan(named);
      t.handlers["connector.import.apply"] = () => ({ results: [] });
      await openImport(t);
      await tick();
      expect(ops(t, "connector.package.resolve")).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Import 1" }));
      await tick();
      expect(ops(t, "connector.import.apply")).toEqual([
        { imports: [{ key: "notes", remove_from_agents: false, folders: [{ name: "notes", path: "~/notes", write: true }] }] },
      ]);
    });

    it("is listed as not possible, saying Local connectors need macOS, on a Host without the capability", async () => {
      const { t, state } = localHost();
      state.connectors = [];
      withoutStdio(t);
      t.handlers["connector.import.scan"] = () => scan(candidate({}));
      await openImport(t);
      expect(screen.queryByRole("checkbox", { name: "Import notes" })).toBeNull();
      expect(screen.getByTestId("import-notes").textContent).toContain("Local connectors need macOS");
    });

    function withoutStdio(t: FakeTransport) {
      t.handlers["host.hello"] = () => hostHello({ capabilities: CLIENT_CAPABILITIES.filter((c) => c !== "connector.stdio") });
    }
  });
});
