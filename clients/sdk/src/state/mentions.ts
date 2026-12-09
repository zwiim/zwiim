// Agent mentions in a message: `@Claude Code` as the person types it, and the
// `[@Claude Code](zwiim://agent/claude_code)` link it is sent as. The Host
// routes a delegation to every agent a prompt links this way, by the same
// pattern as `AGENT_LINK` (runtime/host/src/acp/agent_mentions.rs).

/** The `@query` the caret is at the end of; `start` is the `@`'s index. */
export interface MentionQuery {
  start: number;
  query: string;
}

/** What a mention needs of an agent: its wire name and the name people know it by. */
export interface MentionAgent {
  agent: string;
  name: string;
}

/** A run of a message's text, or an agent it mentions. */
export type MentionPart = { text: string } | { mention: { label: string; agent: string } };

/** An agent link, as the Host reads it. */
const AGENT_LINK = /\[((?:\\.|[^\]\\\r\n])+)\]\(zwiim:\/\/agent\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\)/g;

/** The `@word` before the caret, when it starts the text or follows whitespace. */
export function mentionQuery(text: string, caret: number): MentionQuery | null {
  const m = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  return m ? { start: m.index + m[1]!.length, query: m[2]! } : null;
}

/** Agents matching `query`: a name or wire name starting with it first, then names containing it. */
export function matchAgents<T extends MentionAgent>(agents: readonly T[], query: string): T[] {
  const q = query.toLowerCase();
  const starts = (a: T) => a.name.toLowerCase().startsWith(q) || a.agent.toLowerCase().startsWith(q);
  return [
    ...agents.filter(starts),
    ...agents.filter((a) => !starts(a) && a.name.toLowerCase().includes(q)),
  ];
}

const escapeLabel = (label: string) => label.replace(/[\\\]]/g, (c) => `\\${c}`);
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `text` with each `@Name` of one of `agents` (see `agentNames`) made its agent
 * link. Links already in the text stay as they are.
 */
export function linkAgentMentions(text: string, agents: readonly MentionAgent[]): string {
  const names = agentNames(agents);
  if (!names) return text;
  const pattern = new RegExp(`${AGENT_LINK.source}|${names.source}`, "gi");
  return text.replace(pattern, (whole, _label, _agent, before: string | undefined, name: string | undefined) => {
    if (name === undefined) return whole;
    const a = names.byName.get(name.toLowerCase())!;
    return `${before}[@${escapeLabel(a.name)}](zwiim://agent/${a.agent})`;
  });
}

/**
 * `text` split into plain runs and the `@Name` mentions typed in it, each as
 * written, so the parts spell `text` exactly: what a message box draws under
 * its text to color the mentions.
 */
export function typedMentionParts(text: string, agents: readonly MentionAgent[]): MentionPart[] {
  const names = agentNames(agents);
  if (!names) return [{ text }];
  const parts: MentionPart[] = [];
  let at = 0;
  for (const m of text.matchAll(new RegExp(names.source, "gi"))) {
    const start = m.index + m[1]!.length;
    if (start > at) parts.push({ text: text.slice(at, start) });
    const end = start + 1 + m[2]!.length;
    parts.push({ mention: { label: text.slice(start, end), agent: names.byName.get(m[2]!.toLowerCase())!.agent } });
    at = end;
  }
  if (at < text.length || parts.length === 0) parts.push({ text: text.slice(at) });
  return parts;
}

/**
 * A typed mention of one of `agents`: it starts the text or follows whitespace
 * and ends at whitespace, the end or punctuation. Groups: what precedes the
 * `@`, then the name. Names match regardless of case, the longest first.
 */
function agentNames(agents: readonly MentionAgent[]): { source: string; byName: Map<string, MentionAgent> } | null {
  const byName = new Map<string, MentionAgent>();
  for (const a of agents) if (!byName.has(a.name.toLowerCase())) byName.set(a.name.toLowerCase(), a);
  if (byName.size === 0) return null;
  const names = [...byName.values()]
    .map((a) => a.name)
    .sort((x, y) => y.length - x.length)
    .map(escapeRegExp)
    .join("|");
  return { source: `(^|\\s)@(${names})(?=$|[\\s.,;:!?)])`, byName };
}

/** `text` split into plain runs and the agents it links, labels unescaped. */
export function agentMentionParts(text: string): MentionPart[] {
  const parts: MentionPart[] = [];
  let at = 0;
  for (const m of text.matchAll(AGENT_LINK)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    parts.push({ mention: { label: m[1]!.replace(/\\(.)/g, "$1"), agent: m[2]! } });
    at = m.index + m[0].length;
  }
  if (at < text.length || parts.length === 0) parts.push({ text: text.slice(at) });
  return parts;
}
