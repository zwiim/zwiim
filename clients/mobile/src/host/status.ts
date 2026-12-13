// How the current host's connection reads on screen (DESIGN.md, Status
// semantics and Global States): the Host bar's dot and path pill, the status
// line, and the banner or full-screen state a failure calls for.

import {
  reachability,
  type ActiveConnection,
  type AgentAuthStatus,
  type ConnectionMode,
  type ConnectProgress,
  type KeepAwakeStatus,
  type Reachability,
} from "@zwiim/sdk";
import { hostMeta, type HostEntry } from "./paired";
import type { DotState, RailSegment } from "../ui/components";
import type { ErrorInfo, HostConnectionView } from "./connection";
import type { CurrentHostState } from "./current";
import { CONNECT_STEP_COPY, COPY, MS_PER_SECOND } from "../constants";

/** The connection as the Host bar and status line show it. `now` in ms. */
export function connectionText(
  view: HostConnectionView | null,
  now = Date.now(),
): { status: string; pill: string; dot: DotState } {
  switch (view?.active) {
    case "lan":
      return { status: "Connected locally", pill: "⌂ local", dot: "done" };
    case "relay":
      return { status: "Connected through Zwiim Cloud", pill: "☁\uFE0E cloud", dot: "done" };
    case "connecting":
      return { status: "Connecting…", pill: "connecting…", dot: "work" };
    case "reconnecting": {
      const wait = view.retryAt ? Math.ceil((view.retryAt - now) / MS_PER_SECOND) : 0;
      return { status: COPY.reconnecting, pill: wait > 0 ? `reconnecting · ${wait}s` : "reconnecting", dot: "work" };
    }
    default:
      return { status: "Offline", pill: "offline", dot: "idle" };
  }
}

/** How far connecting to the Mac has got: reaching it, securing the tunnel, then loading the first state. */
export type ConnectStep = ConnectProgress | "loading";

/**
 * The step the connecting placeholder names; null while waiting out a
 * retry (the pill counts it down) and when not connecting at all.
 */
export function connectStep(view: HostConnectionView | null): ConnectStep | null {
  // The host is being opened: the connect is about to start.
  if (!view) return "reaching";
  switch (view.status) {
    case "connecting":
      return view.progress ?? (view.transportOpen ? "loading" : "reaching");
    case "reconnecting":
      if (view.retryAt !== null) return null;
      return view.progress ?? (view.transportOpen ? "loading" : "reaching");
    case "handshaking":
    case "live":
      return "loading";
    default:
      return null;
  }
}

const RAIL_STEPS = ["reaching", "securing", "loading"] as const;

/**
 * The connecting step rail: one part per step, filled once done, and the
 * line under it; null when no step is under way (the pill says why).
 */
export function connectRail(
  step: ConnectStep | null,
  loads: "sessions" | "workspaces",
): { segments: RailSegment[]; text: string; count: string } | null {
  if (step === null) return null;
  const at = RAIL_STEPS.indexOf(step);
  const text =
    step === "reaching"
      ? CONNECT_STEP_COPY.reaching
      : step === "securing"
        ? CONNECT_STEP_COPY.securing
        : loads === "workspaces"
          ? CONNECT_STEP_COPY.loadingWorkspaces
          : CONNECT_STEP_COPY.loadingSessions;
  return {
    segments: RAIL_STEPS.map((_, i) => (i < at ? "done" : i === at ? "active" : "pending")),
    text,
    count: CONNECT_STEP_COPY.count(at + 1, RAIL_STEPS.length),
  };
}

const REACHABILITY: Record<Exclude<Reachability, "unsupported">, { line: string; dot: DotState }> = {
  held: { line: "Mac kept awake", dot: "done" },
  while_working: { line: "Mac kept awake while agents work", dot: "idle" },
  off: { line: "Mac sleeps as usual", dot: "idle" },
  on_battery: { line: "Mac on battery: may sleep", dot: "idle" },
  low_battery: { line: "Mac battery below 10%: may sleep", dot: "idle" },
  thermal: { line: "Mac too hot: may sleep", dot: "idle" },
  not_held: { line: "Could not keep the Mac awake", dot: "idle" },
};

const KEEP_AWAKE_WARNINGS: Record<KeepAwakeStatus["warnings"][number], string> = {
  lid_close_will_sleep: "Closing the lid will sleep the Mac",
  on_battery_will_drain: "Running on battery",
};

/**
 * Whether the Mac stays reachable while the phone is away from it, as the
 * Host tab shows it. Null until the Host says, where it cannot keep awake,
 * and while the phone cannot reach it: what it last said is no longer true.
 */
export function reachabilityText(
  s: KeepAwakeStatus | null,
  view: HostConnectionView | null,
): { line: string; dot: DotState; warnings: string[] } | null {
  if (!s || (view?.active !== "lan" && view?.active !== "relay")) return null;
  const reason = reachability(s);
  if (reason === "unsupported") return null;
  return { ...REACHABILITY[reason], warnings: s.warnings.map((w) => KEEP_AWAKE_WARNINGS[w]) };
}

/** A failure that needs more than waiting. */
export type HostProblem =
  /** Replaces the Host shell: only pairing again fixes it. */
  | { kind: "screen"; title: string; body: string }
  /**
   * Replaces the Host shell: this app or the Host is too old for the other.
   * Nothing runs against the Host until the named side is updated.
   */
  | { kind: "update"; update: "app" | "host"; title: string; body: string }
  /** Under the Host bar, with its next step. */
  | { kind: "banner"; text: string; action: "retry" | "switch" };

export function hostProblem(
  view: HostConnectionView | null,
  openError: ErrorInfo | null,
  name: string,
): HostProblem | null {
  if (openError) {
    return openError.code === "device_refused"
      ? { kind: "screen", title: `This phone isn't paired with ${name}`, body: "Pair it to connect." }
      : { kind: "banner", text: `Couldn't open ${name}. Try again.`, action: "retry" };
  }
  if (!view || view.status === "live") return null;
  if (view.status === "incompatible") {
    return view.compat?.status === "update_required" && view.compat.update === "host"
      ? {
          kind: "update",
          update: "host",
          title: `${name} needs an update`,
          body: `Update Zwiim on ${name}, then come back. This phone reconnects by itself.`,
        }
      : {
          kind: "update",
          update: "app",
          title: "Update Zwiim",
          body: `${name} needs a newer version of this app.`,
        };
  }
  switch (view.error?.code) {
    case undefined:
      return null;
    case "device_refused":
      return { kind: "screen", title: `${name} removed this phone`, body: "Scan its code to pair again." };
    case "handshake_failed":
    case "host_identity_mismatch":
      return {
        kind: "screen",
        title: `Couldn't verify ${name}`,
        body: "The Mac answering isn't the one you paired with. Pair again if you reinstalled Zwiim.",
      };
    case "lan_unavailable":
      if (view.mode !== "local") return null;
      return {
        kind: "banner",
        text: view.lanKnown
          ? `${name} isn't on this network. Switch to Automatic to connect through Zwiim Cloud.`
          : `This phone doesn't know where ${name} is on the network yet. Switch to Automatic to connect through Zwiim Cloud.`,
        action: "switch",
      };
    case "host_offline":
      return { kind: "banner", text: `${name} is offline. Showing nothing until it's back.`, action: "retry" };
    case "cloud_unavailable":
      // Only claim the direct path when this phone knows where to dial and
      // hasn't just missed it: in Automatic the Cloud is tried after the LAN.
      return {
        kind: "banner",
        text:
          view.mode === "cloud" && view.lanKnown
            ? "Zwiim Cloud is unreachable. Local connections still work."
            : "Zwiim Cloud is unreachable.",
        action: "retry",
      };
    case "relay_quota_exceeded":
      // The account's total relay limit (browser design 15.6); its sheet says when it resets.
      return { kind: "banner", text: `Remote limit reached. On the same Wi-Fi as ${name}, everything works.`, action: "retry" };
    case "host_outdated":
      return { kind: "banner", text: `Update Zwiim on ${name} to reach it from this phone away from home.`, action: "retry" };
    case "cloud_outdated":
      return { kind: "banner", text: `${name}'s Zwiim Cloud needs an update.`, action: "retry" };
    default:
      // Retryable failures show in the pill; a stopped connection needs a hand.
      return view.status === "reconnecting"
        ? null
        : { kind: "banner", text: `Couldn't connect to ${name}. Try again.`, action: "retry" };
  }
}

/**
 * A host row's dot and meta line: this phone's own connection when the host
 * is the current one, the Cloud's presence otherwise. `now` in Unix seconds.
 */
export function hostRowState(
  host: HostEntry,
  current: CurrentHostState,
  mode: ConnectionMode | undefined,
  now: number,
): { meta: string; dot: DotState } {
  let active: ActiveConnection | null = null;
  if (host.paired && current.host?.host_id === host.host_id && !current.openError) {
    active = current.view?.active ?? "connecting";
    // Retrying a host the Cloud has seen go offline: it's offline.
    if (active === "offline" || (active === "reconnecting" && !host.online)) active = null;
  }
  const dot: DotState =
    active === "connecting" || active === "reconnecting" ? "work" : active || host.online ? "done" : "idle";
  return { meta: hostMeta(host, now, { mode, active }), dot };
}

const AGENT_NAMES: Record<string, { name: string; account: string }> = {
  claude_code: { name: "Claude", account: "Claude subscription" },
  codex: { name: "Codex", account: "ChatGPT account" },
  open_code: { name: "OpenCode", account: "opencode auth login" },
};

/**
 * An agent's sign-in on the host as its row reads: name, how it is signed in,
 * and the account's email and plan. Read only — signing in happens on the Mac.
 */
export function agentSignInRow(status: AgentAuthStatus): {
  name: string;
  state: string;
  detail: string | null;
  dot: DotState;
} {
  const known = AGENT_NAMES[status.agent] ?? { name: status.agent, account: "Account" };
  const method =
    status.method === "account"
      ? known.account
      : status.method === "api_key"
        ? "API key"
        : status.method === "cloud"
          ? "Cloud provider"
          : status.method === "free"
            ? "Free models"
            : null;
  const state = status.sign_in === "running" ? "Signing in…" : status.connected ? (method ?? "Signed in") : "Not signed in";
  const detail = [status.email, status.plan].filter(Boolean).join(" · ") || null;
  return { name: known.name, state, detail, dot: status.sign_in === "running" ? "work" : status.connected ? "done" : "idle" };
}
