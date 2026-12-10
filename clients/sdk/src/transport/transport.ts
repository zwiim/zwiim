import type { ClientMessage, OpName, ServerFrame } from "../types/protocol";

export interface RequestOptions {
  /** Abort the request after this many milliseconds. */
  timeoutMs?: number;
  /** Operation is not safe to repeat; failures after sending are `unknown_outcome`. */
  mutating?: boolean;
}

export interface EventChannelHandlers {
  onOpen(): void;
  onFrame(frame: ServerFrame): void;
  /** `error`: the connection was refused rather than lost (a trust failure), as a connect would report it. */
  onClose(info: { code: number; reason: string; error?: unknown }): void;
  /**
   * The open channel now runs on another proven connection to the same host,
   * without having closed: everything subscribed is to be asked for again on
   * it. Only a transport that moves connections calls it (`ConnectionManager`).
   */
  onRebind?(): void;
}

/**
 * One multiplexed event socket to a host. Messages sent before it opened
 * are carried once it does, in order, and lost with it if it never opens.
 */
export interface EventChannel {
  send(msg: ClientMessage): void;
  close(): void;
}

/**
 * How a client reaches one host. `LocalTransport` is localhost HTTP + WS;
 * `RelayTransport` and `LanTransport` are the same contract in the device
 * tunnel, through Zwiim Cloud or directly on the local network, and
 * `ConnectionManager` chooses between those two. Clients never need to know
 * which one they hold.
 */
export interface Transport {
  request(op: OpName, params: unknown, options?: RequestOptions): Promise<unknown>;
  openEvents(handlers: EventChannelHandlers): EventChannel;
  /** Release any connection the transport holds open between calls. */
  close?(): void;
}
