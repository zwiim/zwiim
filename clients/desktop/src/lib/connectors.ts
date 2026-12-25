// What the connectors dialog shows, worked out from what the Host reports.
//
// Each tool has one control: Off, Ask or Allow. Off is the connector's own
// switch (`enabled`), the same in every workspace; Ask and Allow are the row
// on the grant shown, the one for this workspace or else the one for every
// workspace. A grant made for one agent is left alone here.

import { CONNECTORS_AGENTS_IN_CHATS, CONNECTORS_NOT_ALLOWED_ANYWHERE, CONNECTORS_ONLY_SOME_WORKSPACES } from "@/constants";
import type {
  Connector,
  ConnectorExecution,
  ConnectorGrant,
  ConnectorTool,
  LocalConnector,
  RuntimeName,
  WorkspaceInfo,
} from "@zwiim/sdk";

export type ToolChoice = "off" | "ask" | "allow";
export type ToolGroup = "read" | "write" | "destructive";
export type Scope = "nowhere" | "workspace" | "all";

/** A raised limit is a multiple of this; a custom one is any whole number from MIN_LIMIT to MAX_LIMIT. */
export const LIMIT_STEP = 500;
export const MIN_LIMIT = 1000;
export const MAX_LIMIT = 100000;
/** The limits offered at a click, around a new connector's 4,000; anything else is Custom. */
export const LIMIT_PRESETS = [2000, 4000, 8000, 16000];
/** A tool taking more than this is marked heavy: half of a new connector's 4,000. */
export const HEAVY = 2000;
/** Above this across the connectors a session gets, the user is warned (r3 §8.2). Nothing is held back. */
export const SESSION_WARNING = 12000;

/** What grants are read against: a root workspace, or null for a chat, which only every-workspace grants reach. */
export type Root = string | null;

/** The root workspace a worktree belongs to: grants name roots. A chat has no workspace, so no root. */
export function rootOf(workspaces: readonly WorkspaceInfo[] | null | undefined, workspaceId: string | null): Root {
  if (workspaceId === null) return null;
  return workspaces?.find((w) => w.workspace_id === workspaceId)?.parent_workspace_id ?? workspaceId;
}

/** The grant the dialog shows and edits: this workspace's, else every workspace's. A chat has only the latter. */
export function shownGrant(grants: readonly ConnectorGrant[], root: Root): ConnectorGrant | null {
  const anyAgent = grants.filter((g) => g.agent === null);
  const own = root === null ? null : (anyAgent.find((g) => g.workspace_id === root) ?? null);
  return own ?? anyAgent.find((g) => g.workspace_id === null) ?? null;
}

/** A new grant's place: this root's, or none (every workspace, and so chats) for a chat. */
export const grantPlace = (root: Root) => (root === null ? {} : { workspace_id: root });

/** Who gets a connector just added: "Agents in zwiim", or for a chat, every workspace's too. */
export const agentsIn = (rootName: string | null) => (rootName === null ? CONNECTORS_AGENTS_IN_CHATS : `Agents in ${rootName}`);

/** Why a connector isn't on in a chat: the workspaces it is limited to, else that nothing allows it. */
export function notInChatsLine(
  grants: readonly ConnectorGrant[],
  workspaces: readonly WorkspaceInfo[] | null | undefined,
): string {
  if (grants.length === 0) return CONNECTORS_NOT_ALLOWED_ANYWHERE;
  const names = new Set<string>();
  for (const g of grants) {
    const name = workspaces?.find((w) => w.workspace_id === g.workspace_id)?.name;
    if (name) names.add(name);
  }
  return names.size ? `Only in ${[...names].join(", ")}` : CONNECTORS_ONLY_SOME_WORKSPACES;
}

export function scopeOf(grant: ConnectorGrant | null): Scope {
  if (!grant) return "nowhere";
  return grant.workspace_id === null ? "all" : "workspace";
}

/** Connected and turned on: agents allowed it get its tools. */
export function usable(c: Connector): boolean {
  return c.status === "active" && c.enabled;
}

/**
 * About what the tools that are on take of a session's context in `root`,
 * across every connector that is on and allowed there. An upper bound: a grant for
 * one agent, or a tool a grant denies, can leave some out.
 */
export function sessionCost(
  connectors: readonly Connector[],
  grants: Readonly<Record<string, readonly ConnectorGrant[]>>,
  root: Root,
): number {
  return connectors
    .filter((c) => usable(c) && allowedHere(grants[c.connector_id] ?? [], root))
    .reduce((sum, c) => sum + c.tools_used, 0);
}

/** Whether a session in `root` gets the connector, by any grant; a chat (null root) by an every-workspace one only. */
export function allowedHere(grants: readonly ConnectorGrant[], root: Root): boolean {
  return grants.some((g) => g.workspace_id === null || (root !== null && g.workspace_id === root));
}

export function toolChoice(tool: ConnectorTool, grant: ConnectorGrant | null): ToolChoice {
  if (!tool.enabled) return "off";
  const row = grant?.tools.find((r) => r.name === tool.name);
  if (row?.policy === "deny") return "off";
  if (row?.policy === "allow" && !row.changed) return "allow";
  return "ask";
}

/** An `allow` given for an earlier version of the tool: it asks again. */
export function changed(tool: ConnectorTool, grant: ConnectorGrant | null): boolean {
  return grant?.tools.some((r) => r.name === tool.name && r.changed) ?? false;
}

/** By the server's own hints; a tool that says nothing counts as a write. */
export function toolGroup(tool: ConnectorTool): ToolGroup {
  const hints = tool.annotations ?? {};
  if (hints.readOnlyHint === true) return "read";
  if (hints.destructiveHint === true) return "destructive";
  return "write";
}

/** The smallest limit that fits `needs` more, or null when none does. */
export function limitThatFits(needs: number, used: number): number | null {
  const limit = Math.max(MIN_LIMIT, Math.ceil((used + needs) / LIMIT_STEP) * LIMIT_STEP);
  return limit > MAX_LIMIT ? null : limit;
}

/** A custom limit typed in, or null when it isn't a whole number in range. */
export function customLimit(text: string): number | null {
  const n = Number(text.replace(/[,\s]/g, ""));
  return Number.isInteger(n) && n >= MIN_LIMIT && n <= MAX_LIMIT ? n : null;
}

export function heavy(tool: ConnectorTool): boolean {
  return tool.estimate > HEAVY;
}

/** Heaviest first, so what takes the most context is seen first; ties by name. */
export function byWeight(a: ConnectorTool, b: ConnectorTool): number {
  return b.estimate - a.estimate || a.name.localeCompare(b.name);
}

export type Tone = "ok" | "brand" | "bad" | "faint";

/** The connector's state in a few words, and its dot's colour. */
export function statusLine(c: Connector): { text: string; tone: Tone } {
  const waiting = c.status === "active" ? null : localWait(c.local);
  if (waiting) return waiting;
  switch (c.status) {
    case "active":
      return c.enabled ? { text: "Connected", tone: "ok" } : { text: "Turned off", tone: "faint" };
    case "needs_reauth":
      return { text: waitsForSignIn(c) ? "Needs a sign-in" : "Needs a key", tone: "brand" };
    case "error":
      return { text: "Can't connect", tone: "bad" };
    case "validating":
      return { text: "Checking", tone: "faint" };
    case "revoking":
    case "revoked":
      return { text: "Disconnecting", tone: "faint" };
  }
}

/** What a local connector waits for before it can start, when it does. */
function localWait(local: LocalConnector | null | undefined): { text: string; tone: Tone } | null {
  if (!local) return null;
  if (local.install === "installing") return { text: "Installing", tone: "faint" };
  if (local.runtime_needed) return { text: `Needs ${RUNTIME_NAME[local.runtime_needed.runtime]}`, tone: "brand" };
  if (local.folders.some((f) => f.path === null)) return { text: "Needs a folder", tone: "brand" };
  if (local.install === "failed") return { text: "Install failed", tone: "bad" };
  return null;
}

/** What a local entry says on a Host that can't sandbox it. */
export const LOCAL_NEEDS_MACOS = "Local connectors need macOS";

export const RUNTIME_NAME: Record<RuntimeName, string> = { node: "Node", uv: "uv" };

/** "@scope/server 1.4.2 from npm": a package as the person reads it. */
export function packageLine(p: { type: "npm" | "pypi"; name: string; version: string | null }): string {
  return `${p.name}${p.version ? ` ${p.version}` : ""} from ${p.type === "npm" ? "npm" : "PyPI"}`;
}

/** "20.11.0" → "20.11": the part of a version a person compares. */
export const shortVersion = (v: string) => v.replace(/^v/, "").split(".").slice(0, 2).join(".");

/** What the Host says when it adds an OAuth connector that hasn't signed in yet. */
export const SIGN_IN_TO_FINISH = "Sign in to finish adding";

/**
 * A connector waiting for a browser sign-in: one that signs in with the
 * browser and has none now, or one added with no key whose service asked for
 * a sign-in. Decided from its fields alone.
 */
export function waitsForSignIn(c: Connector): boolean {
  return c.status === "needs_reauth" && (c.auth === "oauth" || c.auth === "none");
}

/** How a call through a connector went, in a few words, and its colour. */
export function callOutcome(e: ConnectorExecution): { text: string; tone: Tone } {
  switch (e.state) {
    case "received":
    case "dispatched":
      return { text: "running", tone: "faint" };
    case "awaiting_approval":
      return { text: "waiting for you", tone: "brand" };
    case "succeeded":
      return { text: "ran", tone: "ok" };
    case "tool_error":
      return { text: "tool error", tone: "bad" };
    case "failed":
      return { text: "failed", tone: "bad" };
    case "outcome_unknown":
      return { text: "may have run", tone: "brand" };
    case "approval_denied":
      return { text: "you denied", tone: "faint" };
    case "approval_expired":
      return { text: "no answer", tone: "faint" };
    case "approval_void":
      return { text: "approval no longer valid", tone: "faint" };
    case "cancelled_before_dispatch":
      return { text: "cancelled", tone: "faint" };
    case "rejected":
      return { text: REJECTED[e.reason ?? ""] ?? "not sent", tone: "faint" };
  }
}

const REJECTED: Record<string, string> = {
  unavailable: "connector unavailable",
  not_exposed: "tool off",
  not_sent: "not sent",
  denied: "not allowed",
  paused: "paused: service kept failing",
};

/** "4,000": sizes and limits, grouped in thousands. */
export const count = (n: number) => n.toLocaleString("en-US");

/** A name to start the add form with: `https://mcp.linear.app/mcp` → `Linear`. */
export function guessName(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return "";
  }
  // An address names no service: leave the name to the user.
  if (host === "localhost" || host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return "";
  const part = host.split(".").find((p) => !["mcp", "api", "www"].includes(p)) ?? "";
  return part.charAt(0).toUpperCase() + part.slice(1);
}

/**
 * A server on this machine or network: the Host reaches it as `local`,
 * which also allows plain http. Everything else is `public`, https only.
 */
export function isLocalUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
  const ip = host.split(".").map(Number);
  if (ip.length !== 4 || ip.some((n) => !Number.isInteger(n))) return false;
  const [a, b] = ip as [number, number, number, number];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}
