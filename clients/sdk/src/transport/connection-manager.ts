import { backoffDelay, type BackoffOptions, type ConnectionStatus } from "../client/connection";
import { ZwiimClientError } from "../client/errors";
import type { CloudClient } from "../remote/cloud";
import type { ClientMessage, OpName } from "../types/protocol";
import { isLanUnavailable, LanTransport, type LanDial, type LanDiscover } from "./lan";
import { RelayTransport } from "./relay";
import type {
  EventChannel,
  EventChannelHandlers,
  RequestOptions,
  Transport,
} from "./transport";

/**
 * How a remote host is reached:
 *
 * - `auto`: directly on the LAN when the host is there, else through Zwiim
 *   Cloud.
 * - `local`: directly on the LAN only; never contacts the Cloud.
 * - `cloud`: through Zwiim Cloud only; never looks on the LAN.
 */
export type ConnectionMode = "auto" | "local" | "cloud";

/** The path an open connection takes. */
export type ConnectionPath = "lan" | "relay";

/** What a UI shows for a host connection. */
export type ActiveConnection = ConnectionPath | "connecting" | "reconnecting" | "offline";

/**
 * The kind of network this device is on: `wifi` (Wi-Fi or Ethernet, where
 * the host may be reachable directly), `cellular`, `none`, or `unknown`
 * (not reported, as on a computer).
 */
export type NetworkKind = "wifi" | "cellular" | "none" | "unknown";

/** The platform's report of which network this device is on, as it changes. */
export interface NetworkSignal {
  current(): NetworkKind;
  subscribe(listener: (kind: NetworkKind) => void): () => void;
}

export interface ConnectionManagerOptions {
  mode: ConnectionMode;
  /** The selected host. */
  hostId: string;
  /** The host's X25519 static public key, pinned at pairing. */
  hostStaticPubkey: string | Uint8Array;
  /** This device's X25519 static secret. */
  deviceSecret: Uint8Array;
  /** The platform's LAN discovery and dialer. Without them, no LAN path. */
  lan?: { discover: LanDiscover; dial: LanDial } | null;
  /** The account's Cloud. Without it, no relay path. */
  cloud?: CloudClient | null;
  /** Which network this device is on. Absent: unknown, the LAN may be there. */
  network?: NetworkSignal | null;
  /** Default request timeout. */
  timeoutMs?: number;
  lanDiscoverTimeoutMs?: number;
  lanConnectTimeoutMs?: number;
  relayConnectTimeoutMs?: number;
  /** Tests: the LAN's head start over the Cloud in `auto` (default `LAN_HEAD_START_MS`). */
  lanHeadStartMs?: number;
  /** Tests: the LAN attempt's budget in the `auto` race (default `LAN_RACE_BUDGET_MS`). */
  lanRaceBudgetMs?: number;
  /**
   * In `auto` mode, after the LAN path is found unavailable, how long to go
   * straight to the relay before looking on the LAN again (grows with each
   * miss, reset by a LAN connection).
   */
  lanRetry?: BackoffOptions;
  now?: () => number;
  random?: () => number;
}

const DEFAULT_LAN_RETRY: BackoffOptions = { baseMs: 5_000, maxMs: 60_000 };
/** In `auto`, how long the LAN is tried alone before the Cloud is started too. */
export const LAN_HEAD_START_MS = 300;
/** In `auto`, how long the LAN attempt may take, every saved address at once. */
export const LAN_RACE_BUDGET_MS = 1_500;

/** Whether the host may be reachable directly on this network. */
const mayBeLocal = (kind: NetworkKind) => kind === "wifi" || kind === "unknown";

interface Selected {
  path: ConnectionPath;
  transport: LanTransport | RelayTransport;
}

/**
 * The one place a remote host's connection path is chosen. A `Transport`
 * like any other: `HostClient` and everything above it are the same
 * whichever path is taken.
 *
 * A path is chosen only when there is no open connection — on first use,
 * and after the previous connection ended. An open connection is never
 * dropped because another path became available; a reconnect is when
 * `auto` looks on the LAN again. Switching closes the old connection
 * before the new one carries anything, and `HostClient` takes a fresh
 * snapshot on it, so no state crosses paths.
 *
 * In `auto`:
 *
 * 1. The LAN and the relay race, the LAN first by a short head start and
 *    within a short budget (every saved address at once): the host's
 *    advertisement is checked against the pinned key and the tunnel
 *    handshake proves the host holds it. On mobile data or without a
 *    network, only the relay is tried.
 * 2. The LAN is used when it answers. A relay connection that is ready
 *    first is held, unused, until the LAN attempt has ended; it is used
 *    only if the host is just not reachable directly (`lan_unavailable`).
 * 3. An identity or trust failure on the LAN (`host_identity_mismatch`,
 *    `handshake_failed`, `device_refused`) is reported, never hidden
 *    behind the relay: a held relay connection is closed unused.
 *
 * Errors: `lan_unavailable` in `local` mode when the host is not reachable
 * directly; relay errors (`host_offline`, `cloud_unavailable`, …) as
 * `RelayTransport` reports them.
 */
export class ConnectionManager implements Transport {
  readonly mode: ConnectionMode;
  private readonly options: ConnectionManagerOptions;
  private readonly lanRetry: BackoffOptions;
  private readonly now: () => number;
  private readonly random: () => number;
  private current: Selected | null = null;
  private selecting: Promise<Selected> | null = null;
  /** Bumped by `close()`; a selection that finishes after it is discarded. */
  private generation = 0;
  private lanMisses = 0;
  private pathValue: ConnectionPath | null = null;
  private readonly listeners = new Set<(path: ConnectionPath | null) => void>();

  constructor(options: ConnectionManagerOptions) {
    this.mode = options.mode;
    this.options = options;
    this.lanRetry = options.lanRetry ?? DEFAULT_LAN_RETRY;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  /** The path of the current connection; `null` before the first one. */
  get path(): ConnectionPath | null {
    return this.pathValue;
  }

  /** Whether a connection is open now. */
  get connected(): boolean {
    return this.current?.transport.connected ?? false;
  }

  /** Called with the path of each new connection. */
  onPath(listener: (path: ConnectionPath | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async request(op: OpName, params: unknown, options?: RequestOptions): Promise<unknown> {
    // A failure to connect happens before anything is sent: never
    // `unknown_outcome`.
    const { transport } = await this.active();
    return transport.request(op, params, options);
  }

  openEvents(handlers: EventChannelHandlers): EventChannel {
    let closed = false;
    let inner: EventChannel | null = null;
    const finish = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      handlers.onClose({ code, reason });
    };
    this.active().then(
      ({ transport }) => {
        if (closed) return;
        inner = transport.openEvents({
          onOpen: () => {
            if (!closed) handlers.onOpen();
          },
          onFrame: (frame) => {
            if (!closed) handlers.onFrame(frame);
          },
          onClose: ({ code, reason }) => finish(code, reason),
        });
      },
      (e: unknown) => finish(1006, e instanceof Error ? e.message : "connect failed"),
    );
    return {
      send(msg: ClientMessage) {
        if (!closed) inner?.send(msg);
      },
      close() {
        const i = inner;
        inner = null;
        finish(1000, "closed by client");
        i?.close();
      },
    };
  }

  /** Close the connection. A later request chooses a path again. */
  close(): void {
    this.generation++;
    this.selecting = null;
    const current = this.current;
    this.current = null;
    current?.transport.close();
  }

  /** The open connection, or a newly chosen one. */
  private active(): Promise<Selected> {
    const current = this.current;
    if (current?.transport.connected) return Promise.resolve(current);
    if (this.selecting) return this.selecting;
    const generation = this.generation;
    const attempt = (async () => {
      // The old connection ended: let go of it before opening another.
      if (this.current) {
        this.current.transport.close();
        this.current = null;
      }
      const next = await this.select();
      if (generation !== this.generation) {
        next.transport.close();
        throw new ZwiimClientError("network", "Transport closed");
      }
      this.current = next;
      this.setPath(next.path);
      return next;
    })();
    this.selecting = attempt;
    const clear = () => {
      if (this.selecting === attempt) this.selecting = null;
    };
    attempt.then(clear, clear);
    return attempt;
  }

  private async select(): Promise<Selected> {
    switch (this.mode) {
      case "cloud":
        return { path: "relay", transport: await this.openRelay() };
      case "local":
        return { path: "lan", transport: await this.openLan() };
      case "auto": {
        if (!this.options.lan || !mayBeLocal(this.network())) {
          return { path: "relay", transport: await this.openRelay() };
        }
        // Without a relay there is nothing to race: the LAN as in `local`.
        if (!this.options.cloud) return { path: "lan", transport: await this.openLan() };
        return this.race();
      }
    }
  }

  /**
   * The LAN now, the Cloud after the head start. The LAN is used if it
   * answers; a Cloud connection that is ready first is held, unused, until
   * the LAN attempt has ended. Only `lan_unavailable` falls back to the
   * Cloud: a trust failure fails the connect, and the held Cloud connection
   * is closed.
   */
  private async race(): Promise<Selected> {
    const lan = this.lanTransport(this.options.lanRaceBudgetMs ?? LAN_RACE_BUDGET_MS);
    let relay: Promise<RelayTransport> | null = null;
    let relayTransport: RelayTransport | null = null;
    const startRelay = () => {
      if (relay) return relay;
      relayTransport = this.relayTransport();
      const transport = relayTransport;
      relay = transport.connect().then(() => transport);
      relay.catch(() => {}); // awaited below, if the LAN is unreachable
      return relay;
    };
    const headStart = setTimeout(startRelay, this.options.lanHeadStartMs ?? LAN_HEAD_START_MS);
    try {
      await lan.connect();
    } catch (e) {
      clearTimeout(headStart);
      if (!isLanUnavailable(e)) {
        (relayTransport as RelayTransport | null)?.close();
        throw e;
      }
      this.lanMisses++;
      return { path: "relay", transport: await startRelay() };
    }
    clearTimeout(headStart);
    (relayTransport as RelayTransport | null)?.close();
    this.lanMisses = 0;
    return { path: "lan", transport: lan };
  }

  private network(): NetworkKind {
    return this.options.network?.current() ?? "unknown";
  }

  private async openLan(): Promise<LanTransport> {
    const transport = this.lanTransport();
    await transport.connect();
    return transport;
  }

  private lanTransport(raceBudgetMs?: number): LanTransport {
    const lan = this.options.lan;
    if (!lan) throw new ZwiimClientError("lan_unavailable", "Local network access is not available here");
    return new LanTransport({
      hostId: this.options.hostId,
      hostStaticPubkey: this.options.hostStaticPubkey,
      deviceSecret: this.options.deviceSecret,
      discover: lan.discover,
      dial: lan.dial,
      timeoutMs: this.options.timeoutMs,
      discoverTimeoutMs: this.options.lanDiscoverTimeoutMs,
      connectTimeoutMs: this.options.lanConnectTimeoutMs,
      ...(raceBudgetMs === undefined ? {} : { raceBudgetMs }),
    });
  }

  private async openRelay(): Promise<RelayTransport> {
    const transport = this.relayTransport();
    await transport.connect();
    return transport;
  }

  private relayTransport(): RelayTransport {
    const cloud = this.options.cloud;
    if (!cloud) throw new ZwiimClientError("cloud_unavailable", "Zwiim Cloud is not configured");
    return new RelayTransport({
      cloud,
      hostId: this.options.hostId,
      hostStaticPubkey: this.options.hostStaticPubkey,
      deviceSecret: this.options.deviceSecret,
      timeoutMs: this.options.timeoutMs,
      connectTimeoutMs: this.options.relayConnectTimeoutMs,
    });
  }

  private setPath(path: ConnectionPath | null): void {
    if (this.pathValue === path) return;
    this.pathValue = path;
    for (const l of [...this.listeners]) l(path);
  }
}

/**
 * The connection a UI shows, from `HostClient`'s status and the manager's
 * path: `lan` / `relay` only while live.
 */
export function activeConnection(status: ConnectionStatus, path: ConnectionPath | null): ActiveConnection {
  switch (status) {
    case "live":
      return path ?? "connecting";
    case "connecting":
    case "handshaking":
      return "connecting";
    case "reconnecting":
      return "reconnecting";
    default:
      return "offline";
  }
}
