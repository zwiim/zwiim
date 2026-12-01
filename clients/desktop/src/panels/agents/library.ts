// What the Agents library says of each agent: its group on the left, and the
// words on its page. Everything here reads what the Host reported.

import type { AgentAuthStatus, AgentSummary, HostDownload, SessionSummary } from "@zwiim/sdk";

/** The library's groups, in the order the list shows them (spec §9.3). */
export type Group = "ready" | "signin" | "custom" | "bundled" | "self";

export const GROUPS: { id: Group; title: string }[] = [
  { id: "ready", title: "Ready" },
  { id: "signin", title: "Needs sign-in" },
  { id: "custom", title: "Your agents" },
  { id: "bundled", title: "Comes with Zwiim" },
  { id: "self", title: "Install yourself" },
];

/** Where the install guides for the agents Zwiim doesn't download live. */
export const INSTALL_GUIDE_URL = "https://agentclientprotocol.com/overview/agents";

/** Who makes each agent Zwiim ships, what it is, and how it signs in. */
const INFO: Record<string, { maker: string; about: string; signsIn?: string }> = {
  claude_code: {
    maker: "Anthropic",
    about: "Anthropic's coding agent. Uses your Claude subscription or an API key.",
    signsIn: "Claude subscription or API key",
  },
  codex: {
    maker: "OpenAI",
    about: "OpenAI's coding agent. Sign in with ChatGPT or use an API key.",
    signsIn: "ChatGPT account or API key",
  },
  open_code: {
    maker: "SST",
    about: "Open-source agent that works with many model providers, using your keys.",
    signsIn: "Free models, or your own provider keys",
  },
  gemini: { maker: "Google", about: "Google's open-source coding agent.", signsIn: "Google account or API key" },
  open_claw: { maker: "OpenClaw", about: "Open-source personal agent." },
  cline: { maker: "Cline", about: "Open-source autonomous coding agent." },
  hermes: { maker: "Nous Research", about: "Open agent from Nous Research." },
  code_buddy: { maker: "Tencent", about: "Tencent's coding assistant." },
  kimi_code: { maker: "Moonshot AI", about: "Moonshot's coding agent." },
  pi: { maker: "Pi", about: "Minimal coding agent." },
  grok: { maker: "xAI", about: "xAI's coding agent." },
  cursor: { maker: "Anysphere", about: "Cursor's agent from the command line." },
  deepseek: { maker: "DeepSeek", about: "DeepSeek's coding agent harness." },
  qoder: { maker: "Qoder", about: "Agentic coding from Qoder." },
  antigravity: { maker: "Google", about: "Google's agent-first coding tool." },
};

const info = (a: AgentSummary) => (Object.hasOwn(INFO, a.agent) ? INFO[a.agent] : undefined);

/** "Anthropic", or for an added agent where it came from. */
export function maker(a: AgentSummary): string {
  if (a.custom) return a.source === "registry" ? "From the ACP registry" : "Your own command";
  return info(a)?.maker ?? "";
}

export function about(a: AgentSummary): string {
  if (a.custom) {
    const own = a.definition?.description.trim();
    if (own) return own;
    return a.source === "registry" ? "You added it from the ACP registry." : "An agent you added with your own command.";
  }
  return info(a)?.about ?? "";
}

export function signsInWith(a: AgentSummary): string {
  if (a.custom) return "Set in the agent, or with environment values";
  return info(a)?.signsIn ?? "Set up in the agent itself";
}

/** An added agent's id for `agent.save_custom` / `agent.remove_custom`: its `custom:` wire name without the prefix. */
export const customId = (agent: string) => agent.replace(/^custom:/, "");

/** Signed in, as far as the Host can tell: its sign-in status when it has one, else the adapter's credentials. */
export function signedIn(a: AgentSummary, auth: AgentAuthStatus | undefined): boolean {
  if (auth) return auth.connected;
  return a.adapter?.authenticated ?? a.available;
}

/** An agent Zwiim downloads that is downloading now, or was just asked to. */
export const installing = (a: AgentSummary) => a.adapter?.setup.state === "installing";

export function groupOf(a: AgentSummary, auth: AgentAuthStatus | undefined): Group {
  if (a.custom) return "custom";
  if (a.adapter) {
    if (installing(a)) return "signin";
    if (!a.adapter.installed) return "bundled";
    return signedIn(a, auth) ? "ready" : "signin";
  }
  return a.available ? "ready" : "self";
}

/**
 * The label the Host gives each agent's adapter download (`ManagedAdapter::label`
 * in runtime/host/src/adapters.rs), which is not always its `agent.list` name.
 */
const DOWNLOAD_LABELS: Record<string, string> = { claude_code: "Claude Code", codex: "Codex", open_code: "OpenCode" };

/** The agent's download in the Host's list, if one is running. */
export function downloadOf(a: AgentSummary, downloads: HostDownload[]): HostDownload | null {
  const label = Object.hasOwn(DOWNLOAD_LABELS, a.agent) ? DOWNLOAD_LABELS[a.agent] : null;
  return (label && downloads.find((d) => d.label === label)) || null;
}

/** How far a download is, 0–100; null while unknown or queued. */
export function percentOf(d: HostDownload | null): number | null {
  return d && !d.waiting && d.total ? Math.min(100, Math.round((d.received / d.total) * 100)) : null;
}

/** "14 chats this week", "No chats this week", or "Not used yet", from the sessions the Host listed. */
export function usedLine(agent: string, sessions: SessionSummary[], now = Date.now()): string {
  const own = sessions.filter((s) => s.agent === agent);
  if (own.length === 0) return "Not used yet";
  const week = own.filter((s) => now - Date.parse(s.updated_at) < 7 * 24 * 3600 * 1000).length;
  if (week === 0) return "No chats this week";
  return `${week} chat${week === 1 ? "" : "s"} this week`;
}

/** Whether a search matches the agent: its name, maker or id. */
export function matches(a: AgentSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || [a.name, maker(a), a.agent].some((s) => s.toLowerCase().includes(q));
}
