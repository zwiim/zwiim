import { backoffDelay, type BackoffOptions, type ConnectionStatus } from "../client/connection";
import { ZwiimClientError } from "../client/errors";
import type { HostClient } from "../client/host-client";
import type { CloudClient, TicketSource } from "../remote/cloud";
import type { ClientMessage, OpName, ServerFrame } from "../types/protocol";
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

/**
 * How far a connect has got: `reaching` the host (a ticket, the relay and
 * the host joining it, or the LAN dial), then `securing` the tunnel (the
 * Noise handshake).
 */
export type ConnectProgress = "reaching" | "securing";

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
  /** A Cloud ticket asked for ahead of time, for the first relay connection. */
  ticket?: TicketSource | null;
  /** Which network this device is on. Absent: unknown, the LAN may be there. */
  network?: NetworkSignal | null;
  /** Default request timeout. */
  timeoutMs?: number;
  lanDiscoverTimeoutMs?: number;
  lanConnectTimeoutMs?: number;
  relayConnectTimeoutMs?: number;
  /** Tests: the LAN's head start over the Cloud in `auto` (default `LAN_HEAD_START_MS`). */
  lanHeadStartMs?: number;
  /** Tests: the LAN attempt's budget in `auto` (default `LAN_RACE_BUDGET_MS`). */
  lanRaceBudgetMs?: number;
  /** Tests: how often the LAN is looked at while on the relay (default `PROBE_INTERVAL_MS`). */
  probeIntervalMs?: number;
  /** Tests: how long a move to the LAN waits for the client (default `HANDOVER_WAIT_MS`). */
  handoverWaitMs?: number;
  /**
   * In `auto` mode, while on the relay, how the LAN is looked at less often
   * after each miss (never more often than `PROBE_INTERVAL_MS`; reset by a
   * LAN connection or a network change).
   */
  lanRetry?: BackoffOptions;
  random?: () => number;
}

const DEFAULT_LAN_RETRY: BackoffOptions = { baseMs: 5_000, maxMs: 60_000 };
/** In `auto`, how long the LAN is tried alone before the Cloud is started too. */
export const LAN_HEAD_START_MS = 700;
/** In `auto`, how long the LAN attempt may take, every saved address at once. */
export const LAN_RACE_BUDGET_MS = 1_500;
/** On the relay in `auto`, how often the LAN is looked at, at most. */
export const PROBE_INTERVAL_MS = 30_000;
/** How long a move to the LAN waits: for no request to be waiting, then for the LAN feed. */
export const HANDOVER_WAIT_MS = 10_000;
/** After a network change, how long the connection has to answer a ping. */
export const LAN_LIVENESS_TIMEOUT_MS = 2_000;

/** Whether the host may be reachable directly on this network. */
const mayBeLocal = (kind: NetworkKind) => kind === "wifi" || kind === "unknown";

interface Selected {
  path: ConnectionPath;
  transport: LanTransport | RelayTransport;
}

/** A selection under way: what it opened, and whether `close()` stopped it. */
interface Opening {
  closed: boolean;
  transports: Set<LanTransport | RelayTransport>;
  /** Those that reached the host and are securing the tunnel. */
  securing: Set<LanTransport | RelayTransport>;
}

/** A move to the LAN: `stop` ends it, rolling back whatever it changed. */
interface Move {
  stopped: boolean;
  /** Set while the event channel is being switched. */
  abort: (() => void) | null;
  stop(): void;
}

/** The event channel a client holds: the channel under it can move to another connection. */
interface MovableEvents {
  readonly handlers: EventChannelHandlers;
  /** The channel the client's frames come from and its messages go to. */
  inner: EventChannel | null;
  /** The connection `inner` is on. */
  on: Selected | null;
  /** `onOpen` reached the client. */
  live: boolean;
  closed: boolean;
  /** How far the host feed delivered to the client has come. */
  feed?: { epoch: string; seq: number };
  /** While a move runs: sees each channel's events first; true when it took one. */
  tap: {
    open(inner: EventChannel): boolean;
    frame(inner: EventChannel, frame: ServerFrame): boolean;
    close(inner: EventChannel): boolean;
  } | null;
}

/**
 * The one place a remote host's connection path is chosen. A `Transport`
 * like any other: `HostClient` and everything above it are the same
 * whichever path is taken.
 *
 * A path is chosen when there is no open connection — on first use, and
 * after the previous connection ended; switching then closes the old
 * connection before the new one carries anything, and `HostClient` takes a
 * fresh snapshot on it, so no state crosses paths.
 *
 * In `auto`, an open relay connection also moves to the LAN once the host
 * is reachable there (`moveToLocal`: on a network change, on
 * `foreground()`, and every `PROBE_INTERVAL_MS` or less often on Wi-Fi or
 * an unknown network). The move is make-before-break: the LAN connection
 * is proven and greeted first; the event channel moves over while no
 * request awaits a reply, new ones held meanwhile; `HostClient` subscribes
 * again on it without leaving `live`; the relay's feed goes on until the
 * LAN's has caught up, and only then is the relay connection closed and
 * the path reported as `lan`. A failure on the way leaves everything on the
 * relay. A request the client already gave up on (timed out) may still be
 * running on the host when the relay connection closes.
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
  private readonly random: () => number;
  private current: Selected | null = null;
  private selecting: Promise<Selected> | null = null;
  /** Bumped by `close()`; a selection that finishes after it is discarded. */
  private generation = 0;
  /** LAN attempts in `auto` that found the host unreachable since it was last reached there. */
  private lanMisses = 0;
  private pathValue: ConnectionPath | null = null;
  private readonly listeners = new Set<(path: ConnectionPath | null) => void>();
  private progressValue: ConnectProgress | null = null;
  private readonly progressListeners = new Set<(progress: ConnectProgress | null) => void>();
  private readonly networkListeners = new Set<(kind: NetworkKind) => void>();
  private network: { kind: NetworkKind; stop: () => void } | null = null;
  /** The event channel `HostClient` holds on the current connection. */
  private events: MovableEvents | null = null;
  /** Requests sent and not yet answered. */
  private inFlight = 0;
  /** Called when `inFlight` drops to zero. */
  private onIdle: (() => void) | null = null;
  /** While set, new requests wait for it (a handover is switching). */
  private gate: { opened: Promise<void>; open: () => void } | null = null;
  /** The last `host.hello` params, sent again on a connection being moved to. */
  private helloParams: unknown = {};
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  /** A move to the LAN running now. */
  private move: Move | null = null;
  /** The transports a selection running now has opened, closed with it by `close()`. */
  private opening: Opening | null = null;

  constructor(options: ConnectionManagerOptions) {
    this.mode = options.mode;
    this.options = options;
    this.lanRetry = options.lanRetry ?? DEFAULT_LAN_RETRY;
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

  /** Called with the path of each new connection, and when a connection moves to the LAN. */
  onPath(listener: (path: ConnectionPath | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** How far the connect under way has got; `null` when none is (a move to the LAN is not one). */
  get progress(): ConnectProgress | null {
    return this.progressValue;
  }

  /** Called as a connect moves on, and with `null` when it ends, connected or not. */
  onProgress(listener: (progress: ConnectProgress | null) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  /** Called when the network signal reports another kind of network, while a connection is wanted. */
  onNetwork(listener: (kind: NetworkKind) => void): () => void {
    this.networkListeners.add(listener);
    return () => this.networkListeners.delete(listener);
  }

  async request(op: OpName, params: unknown, options?: RequestOptions): Promise<unknown> {
    if (op === "host.hello") this.helloParams = params;
    while (this.gate) await this.gate.opened;
    this.inFlight++;
    try {
      // A failure to connect happens before anything is sent: never
      // `unknown_outcome`.
      const { transport } = await this.active();
      return await transport.request(op, params, options);
    } finally {
      if (--this.inFlight === 0) this.onIdle?.();
    }
  }

  openEvents(handlers: EventChannelHandlers): EventChannel {
    const events: MovableEvents = { handlers, inner: null, on: null, live: false, closed: false, tap: null };
    /** Sent before a connection was there. */
    const queued: ClientMessage[] = [];
    this.active().then(
      (selected) => {
        if (events.closed) return;
        this.events = events;
        events.on = selected;
        const inner = this.openInner(events, selected.transport);
        events.inner = inner;
        for (const msg of queued.splice(0)) inner.send(msg);
      },
      (e: unknown) => this.finish(events, { code: 1006, reason: e instanceof Error ? e.message : "connect failed" }),
    );
    return {
      send(msg: ClientMessage) {
        if (events.closed) return;
        if (events.inner) events.inner.send(msg);
        else if (!events.on) queued.push(msg);
      },
      close: () => {
        const inner = events.inner;
        events.inner = null;
        this.finish(events, { code: 1000, reason: "closed by client" });
        inner?.close();
      },
    };
  }

  /** Close the connection. A later request chooses a path again. */
  close(): void {
    this.generation++;
    this.selecting = null;
    const opening = this.opening;
    this.opening = null;
    if (opening) {
      opening.closed = true;
      for (const transport of opening.transports) transport.close();
      this.setProgress(null);
    }
    this.move?.stop();
    this.stopProbe();
    this.openGate();
    this.network?.stop();
    this.network = null;
    const current = this.current;
    this.current = null;
    current?.transport.close();
  }

  /** The app came back to the foreground: on the relay, look for the host on the LAN now. */
  foreground(): void {
    void this.moveToLocal();
  }

  /**
   * On the relay in `auto`, move the open connection to the LAN if the host
   * is reachable there, without closing it: the LAN connection is opened
   * and proven first, then the event channel moves over while no request is
   * waiting for a reply, and only then is the relay connection closed.
   *
   * `moved`: now on the LAN. `stayed`: still on the relay (the host is not
   * reachable directly, the client stayed busy, or the move failed and was
   * rolled back) — or, after a trust failure on the LAN, closed, the error
   * reported on the event channel as a failed connect. `skipped`: nothing to
   * do (not on the relay, no LAN access, mobile data or no network, or a
   * move already running).
   */
  async moveToLocal(): Promise<"moved" | "stayed" | "skipped"> {
    const relay = this.current;
    const events = this.events;
    if (
      this.move ||
      this.mode !== "auto" ||
      !this.options.lan ||
      relay?.path !== "relay" ||
      !relay.transport.connected ||
      !events?.live ||
      events.on !== relay ||
      !events.handlers.onRebind ||
      !mayBeLocal(this.networkKind())
    ) {
      return "skipped";
    }
    const move: Move = {
      stopped: false,
      abort: null,
      stop() {
        this.stopped = true;
        this.abort?.();
      },
    };
    this.move = move;
    this.stopProbe();
    const generation = this.generation;
    const here = () => !move.stopped && generation === this.generation && this.current === relay && !events.closed;
    let lan: LanTransport | null = null;
    try {
      // 1. The LAN connection, proven against the pinned key.
      lan = this.lanTransport(this.options.lanRaceBudgetMs ?? LAN_RACE_BUDGET_MS);
      try {
        await lan.connect();
      } catch (e) {
        if (!here()) return "stayed";
        if (isLanUnavailable(e)) {
          this.lanMisses++;
          return "stayed";
        }
        this.refuse(events, e);
        return "stayed";
      }
      if (!here()) return "stayed";
      // 2. The same host: before anything else is sent on it.
      let hello: { host_id?: unknown };
      try {
        hello = (await lan.request("host.hello", this.helloParams)) as { host_id?: unknown };
      } catch {
        return "stayed";
      }
      if (!here()) return "stayed";
      if (hello.host_id !== this.options.hostId) {
        this.refuse(events, new ZwiimClientError("host_mismatch", "A different host is running at this address"));
        return "stayed";
      }
      // 3. No request waiting for a reply; new ones wait from here.
      const wait = this.options.handoverWaitMs ?? HANDOVER_WAIT_MS;
      if (!(await this.quiesce(wait, move)) || !here()) return "stayed";
      // 4. The event channel moves over.
      const to: Selected = { path: "lan", transport: lan };
      const moved = await this.switchEvents(events, relay, to, wait, move);
      if (moved) {
        lan = null;
        this.lanMisses = 0;
        return "moved";
      }
      return "stayed";
    } finally {
      lan?.close();
      this.openGate();
      if (this.move === move) this.move = null;
      this.scheduleProbe();
    }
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
      this.watchNetwork();
      const opening: Opening = { closed: false, transports: new Set(), securing: new Set() };
      this.opening = opening;
      this.setProgress("reaching");
      let next: Selected;
      try {
        next = await this.select(opening);
      } catch (e) {
        this.opened(opening);
        throw e;
      }
      if (generation !== this.generation) {
        next.transport.close();
        throw new ZwiimClientError("network", "Transport closed");
      }
      this.current = next;
      // Ended once the connection is open: `connected` is true from here.
      this.opened(opening);
      this.setPath(next.path);
      this.scheduleProbe();
      return next;
    })();
    this.selecting = attempt;
    const clear = () => {
      if (this.selecting === attempt) this.selecting = null;
    };
    attempt.then(clear, clear);
    return attempt;
  }

  /** An event channel on `transport` for `events`; only the one `events` holds reaches the client. */
  private openInner(events: MovableEvents, transport: Transport): EventChannel {
    const inner: EventChannel = transport.openEvents({
      onOpen: () => {
        if (events.closed || events.tap?.open(inner)) return;
        if (inner !== events.inner) return;
        events.live = true;
        events.handlers.onOpen();
      },
      onFrame: (frame) => {
        if (events.closed || events.tap?.frame(inner, frame)) return;
        if (inner === events.inner) this.deliver(events, frame);
      },
      onClose: (info) => {
        if (events.closed || events.tap?.close(inner)) return;
        if (inner === events.inner) this.finish(events, info);
      },
    });
    return inner;
  }

  /** A frame to the client, noting how far the host feed has come. */
  private deliver(events: MovableEvents, frame: ServerFrame): void {
    if (frame.type === "host.snapshot") events.feed = { epoch: frame.epoch, seq: frame.seq };
    else if (frame.type === "host.event" && events.feed?.epoch === frame.epoch) {
      events.feed.seq = Math.max(events.feed.seq, frame.event.seq);
    }
    events.handlers.onFrame(frame);
  }

  private finish(events: MovableEvents, info: { code: number; reason: string; error?: unknown }): void {
    if (events.closed) return;
    events.closed = true;
    if (this.events === events) this.events = null;
    // The client let go of the channel being moved: the move ends here.
    if (events.tap) this.move?.stop();
    events.handlers.onClose(info);
  }

  /**
   * A trust failure on the LAN while on the relay: the relay connection is
   * closed too, and the client is told why, exactly as a failed connect.
   */
  private refuse(events: MovableEvents, error: unknown): void {
    const current = this.current;
    this.current = null;
    const inner = events.inner;
    events.inner = null;
    this.finish(events, { code: 1006, reason: error instanceof Error ? error.message : String(error), error });
    inner?.close();
    current?.transport.close();
  }

  /**
   * Wait until no request is waiting for a reply, then hold new ones (the
   * gate, opened by `openGate`). False if still busy after `ms`, or stopped.
   */
  private quiesce(ms: number, move: Move): Promise<boolean> {
    return new Promise((resolve) => {
      const idle = () => {
        if (this.inFlight > 0) return false;
        let open = () => {};
        const opened = new Promise<void>((r) => (open = r));
        this.gate = { opened, open };
        return true;
      };
      if (idle()) return resolve(true);
      const end = (result: boolean) => {
        clearTimeout(timer);
        this.onIdle = null;
        move.abort = null;
        resolve(result);
      };
      const timer = setTimeout(() => end(false), ms);
      move.abort = () => end(false);
      this.onIdle = () => {
        if (idle()) end(true);
      };
    });
  }

  private openGate(): void {
    const gate = this.gate;
    this.gate = null;
    gate?.open();
  }

  /**
   * Move `events` from the relay to the LAN (make-before-break): a channel is
   * opened on the LAN; once open, it becomes the client's and the client
   * subscribes again on it, while the relay's feed events still reach the
   * client until the LAN's feed has caught up with them. Only then is the
   * relay connection closed. A failure before that returns everything to the
   * relay, which never closed. False if it stayed on the relay.
   */
  private switchEvents(
    events: MovableEvents,
    from: Selected,
    to: Selected,
    waitMs: number,
    move: Move,
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const old = events.inner!;
      let next: EventChannel | null = null;
      let swapped = false;
      let oldGone = false;
      /** The LAN feed's first snapshot, held until the relay's feed has caught up with it. */
      let snapshot: Extract<ServerFrame, { type: "host.snapshot" }> | null = null;
      /** The LAN's other frames, held as long as the snapshot. */
      const held: ServerFrame[] = [];
      let settled = false;
      const settle = (moved: boolean) => {
        settled = true;
        clearTimeout(timer);
        events.tap = null;
        move.abort = null;
        resolve(moved);
      };
      // Before the switch, or the client let go: the relay stays as it was.
      const abort = () => {
        if (settled) return;
        if (swapped) return back();
        next?.close();
        settle(false);
      };
      // After the switch: everything back to the relay, still open.
      const back = () => {
        if (settled) return;
        settle(false);
        this.current = from;
        // The client's channel is the relay's again before the LAN's closes.
        if (oldGone || events.closed || !from.transport.connected) {
          events.inner = null;
          next?.close();
          this.finish(events, { code: 1006, reason: "Event connection closed" });
          old.close();
          return;
        }
        events.inner = old;
        events.on = from;
        next?.close();
        events.handlers.onRebind?.();
      };
      const caughtUp = () =>
        !events.feed || oldGone || (events.feed.epoch === snapshot!.epoch && events.feed.seq >= snapshot!.seq);
      const done = () => {
        if (settled) return;
        settle(true);
        this.setPath(to.path);
        this.deliver(events, snapshot!);
        for (const frame of held) this.deliver(events, frame);
        old.close();
        from.transport.close();
      };
      const timer = setTimeout(() => {
        if (snapshot) done();
        else abort();
      }, waitMs);
      move.abort = abort;
      if (move.stopped) return abort();
      events.tap = {
        open: (inner) => {
          if (inner !== next) return false;
          swapped = true;
          events.inner = next;
          events.on = to;
          this.current = to;
          events.handlers.onRebind?.();
          return true;
        },
        frame: (inner, frame) => {
          // A pong answers the client's liveness check whichever way it came.
          if (swapped && frame.type === "pong" && (inner === old || inner === next)) {
            this.deliver(events, frame);
            return true;
          }
          if (inner === old) {
            // Before the switch as usual; after it, only the feed goes on.
            if (!swapped) return false;
            if (frame.type === "host.event") {
              this.deliver(events, frame);
              if (snapshot && caughtUp()) done();
            }
            return true;
          }
          if (inner !== next) return false;
          if (!snapshot && frame.type === "host.snapshot") {
            snapshot = frame;
            if (caughtUp()) done();
          } else if (!snapshot && frame.type === "error" && frame.subscription_id === null) {
            back(); // the LAN feed could not start
          } else held.push(frame);
          return true;
        },
        close: (inner) => {
          if (inner === next) {
            abort();
            return true;
          }
          if (inner !== old) return false;
          if (!swapped) {
            // The relay dropped first: the client reconnects as usual.
            abort();
            return false;
          }
          oldGone = true;
          if (snapshot) done();
          return true;
        },
      };
      next = this.openInner(events, to.transport);
    });
  }

  private scheduleProbe(): void {
    if (this.probeTimer !== null || this.move) return;
    const current = this.current;
    if (
      this.mode !== "auto" ||
      !this.options.lan ||
      current?.path !== "relay" ||
      !current.transport.connected ||
      !mayBeLocal(this.networkKind())
    ) {
      return;
    }
    const interval = this.options.probeIntervalMs ?? PROBE_INTERVAL_MS;
    const delay = this.lanMisses === 0 ? interval : Math.max(interval, backoffDelay(this.lanMisses, this.random, this.lanRetry));
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      void this.moveToLocal().then(() => this.scheduleProbe());
    }, delay);
  }

  private stopProbe(): void {
    if (this.probeTimer !== null) clearTimeout(this.probeTimer);
    this.probeTimer = null;
  }

  /** Follow the network signal while a connection is wanted. */
  private watchNetwork(): void {
    const signal = this.options.network;
    if (!signal || this.network) return;
    const network = { kind: signal.current(), stop: () => {} };
    this.network = network;
    network.stop = signal.subscribe((kind) => {
      if (this.network !== network || kind === network.kind) return;
      network.kind = kind;
      // Another network: earlier misses say nothing about this one.
      this.lanMisses = 0;
      this.stopProbe();
      if (this.current?.path === "relay") void this.moveToLocal();
      this.scheduleProbe();
      for (const l of [...this.networkListeners]) l(kind);
    });
  }

  private async select(opening: Opening): Promise<Selected> {
    switch (this.mode) {
      case "cloud":
        return { path: "relay", transport: await this.openRelay(opening) };
      case "local":
        return { path: "lan", transport: await this.openLan(opening) };
      case "auto": {
        if (!this.options.lan || !mayBeLocal(this.networkKind())) {
          return { path: "relay", transport: await this.openRelay(opening) };
        }
        // Without a relay there is nothing to race: the LAN as in `local`.
        if (!this.options.cloud) return { path: "lan", transport: await this.openLan(opening) };
        return this.race(opening);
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
  private async race(opening: Opening): Promise<Selected> {
    const lan = this.lanTransport(this.options.lanRaceBudgetMs ?? LAN_RACE_BUDGET_MS, opening);
    opening.transports.add(lan);
    let relay: Promise<RelayTransport> | null = null;
    let relayTransport: RelayTransport | null = null;
    const startRelay = () => {
      if (relay) return relay;
      // Stopped meanwhile: the Cloud is not contacted.
      if (opening.closed) return Promise.reject(new ZwiimClientError("network", "Transport closed"));
      relayTransport = this.relayTransport(opening);
      opening.transports.add(relayTransport);
      const transport = relayTransport;
      relay = transport.connect().then(() => transport);
      // Awaited below, if the LAN is unreachable.
      relay.catch(() => this.securing(opening, transport, false));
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
      this.securing(opening, lan, false);
      this.lanMisses++;
      return { path: "relay", transport: await startRelay() };
    }
    clearTimeout(headStart);
    (relayTransport as RelayTransport | null)?.close();
    this.lanMisses = 0;
    return { path: "lan", transport: lan };
  }

  private networkKind(): NetworkKind {
    return this.network?.kind ?? this.options.network?.current() ?? "unknown";
  }

  private async openLan(opening: Opening): Promise<LanTransport> {
    const transport = this.lanTransport(undefined, opening);
    opening.transports.add(transport);
    await transport.connect();
    return transport;
  }

  /** A LAN transport; one for `opening` reports its progress. */
  private lanTransport(raceBudgetMs?: number, opening?: Opening): LanTransport {
    const lan = this.options.lan;
    if (!lan) throw new ZwiimClientError("lan_unavailable", "Local network access is not available here");
    const transport: LanTransport = new LanTransport({
      hostId: this.options.hostId,
      hostStaticPubkey: this.options.hostStaticPubkey,
      deviceSecret: this.options.deviceSecret,
      discover: lan.discover,
      dial: lan.dial,
      timeoutMs: this.options.timeoutMs,
      discoverTimeoutMs: this.options.lanDiscoverTimeoutMs,
      connectTimeoutMs: this.options.lanConnectTimeoutMs,
      ...(raceBudgetMs === undefined ? {} : { raceBudgetMs }),
      onSecuring: opening && ((on) => this.securing(opening, transport, on)),
    });
    return transport;
  }

  private async openRelay(opening: Opening): Promise<RelayTransport> {
    const transport = this.relayTransport(opening);
    opening.transports.add(transport);
    await transport.connect();
    return transport;
  }

  private relayTransport(opening: Opening): RelayTransport {
    const cloud = this.options.cloud;
    if (!cloud) throw new ZwiimClientError("cloud_unavailable", "Zwiim Cloud is not configured");
    const transport: RelayTransport = new RelayTransport({
      cloud,
      hostId: this.options.hostId,
      hostStaticPubkey: this.options.hostStaticPubkey,
      deviceSecret: this.options.deviceSecret,
      timeoutMs: this.options.timeoutMs,
      connectTimeoutMs: this.options.relayConnectTimeoutMs,
      ticket: this.options.ticket,
      onSecuring: () => this.securing(opening, transport, true),
    });
    return transport;
  }

  /**
   * One of `opening`'s transports started, or stopped, securing its tunnel:
   * the progress is that of the attempt furthest along.
   */
  private securing(opening: Opening, transport: LanTransport | RelayTransport, on: boolean): void {
    if (on) opening.securing.add(transport);
    else opening.securing.delete(transport);
    if (this.opening === opening) this.setProgress(opening.securing.size > 0 ? "securing" : "reaching");
  }

  /** `opening` ended, connected or not: no progress to report. */
  private opened(opening: Opening): void {
    if (this.opening !== opening) return;
    this.opening = null;
    this.setProgress(null);
  }

  private setProgress(progress: ConnectProgress | null): void {
    if (this.progressValue === progress) return;
    this.progressValue = progress;
    for (const l of [...this.progressListeners]) l(progress);
  }

  private setPath(path: ConnectionPath | null): void {
    if (this.pathValue === path) return;
    this.pathValue = path;
    for (const l of [...this.listeners]) l(path);
  }
}

/**
 * Act on `manager`'s network changes for `client`, its owner: not live,
 * retry now rather than after the backoff; live, check the connection
 * still answers (a socket carried by the network just left can be dead
 * without having closed). On the relay, the manager also looks for the
 * LAN. Returns the unsubscribe.
 */
export function followNetwork(client: HostClient, manager: ConnectionManager): () => void {
  return manager.onNetwork(() => {
    if (client.state.status !== "live") client.retryNow();
    else client.checkAlive(LAN_LIVENESS_TIMEOUT_MS);
  });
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
