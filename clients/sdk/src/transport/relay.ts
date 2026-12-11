import { ZwiimClientError } from "../client/errors";
import { relayCloseError, type CloudClient, type TicketSource } from "../remote/cloud";
import { decodeKey } from "../remote/keys";
import { connectTunnel, type Tunnel } from "../remote/tunnel";
import { TunnelTransport } from "./tunneled";

export interface RelayTransportOptions {
  /** The account's Cloud connection. */
  cloud: CloudClient;
  /** The host to reach, from `cloud.hosts()` or pairing. */
  hostId: string;
  /**
   * The host's X25519 static public key (base64url or raw), pinned at
   * pairing. Never taken from the Cloud: it is what keeps the Cloud out of
   * the tunnel.
   */
  hostStaticPubkey: string | Uint8Array;
  /** This device's X25519 static secret, whose public key the host trusts. */
  deviceSecret: Uint8Array;
  /** Default request timeout. */
  timeoutMs?: number;
  /** Ticket + relay + Noise handshake budget. */
  connectTimeoutMs?: number;
  /** A ticket asked for ahead of time, tried before asking for one; a failed one is replaced. */
  ticket?: TicketSource | null;
  /** Called when the host has joined the relay and the handshake starts. */
  onSecuring?: () => void;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

/**
 * A host reached through Zwiim Cloud: the same `/zwiim/v1` requests and
 * event socket as `LocalTransport`, carried in the device's end-to-end
 * encrypted tunnel over the Cloud relay.
 *
 * The tunnel is opened on first use (ticket → relay → Noise handshake) and
 * shared by requests and event streams. When it drops, in-flight requests
 * fail (`unknown_outcome` if mutating) and open event streams close; the
 * next request opens a new tunnel with a fresh ticket. Nothing is resent.
 */
export class RelayTransport extends TunnelTransport {
  private readonly cloud: CloudClient;
  private readonly hostId: string;
  private readonly hostKey: Uint8Array;
  private readonly deviceSecret: Uint8Array;
  private readonly connectTimeoutMs: number;
  private readonly prefetched: TicketSource | null;
  private readonly onSecuring: (() => void) | undefined;
  /** Stops the tunnel being opened, wherever it is. */
  private opening: AbortController | null = null;

  constructor(options: RelayTransportOptions) {
    super(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.cloud = options.cloud;
    this.hostId = options.hostId;
    this.hostKey = pinnedKey(options.hostStaticPubkey);
    this.deviceSecret = deviceSecret(options.deviceSecret);
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.prefetched = options.ticket ?? null;
    this.onSecuring = options.onSecuring;
  }

  /** A fresh ticket, a relay socket, and the handshake; `close()` stops it at any step. */
  protected async openTunnel(): Promise<Tunnel> {
    const deadline = Date.now() + this.connectTimeoutMs;
    const opening = new AbortController();
    this.opening = opening;
    const { signal } = opening;
    const closed = () => new ZwiimClientError("network", "Transport closed");
    try {
      const ask = () => this.cloud.ticket(this.hostId, "control", { signal });
      const prefetched = this.prefetched?.();
      // A ticket asked for ahead of time is not waited for once stopped.
      const stopped = new Promise<never>((_, reject) => {
        if (signal.aborted) reject(closed());
        signal.addEventListener("abort", () => reject(closed()), { once: true });
      });
      stopped.catch(() => {});
      const { ticket } = await (prefetched
        ? Promise.race([prefetched.catch((e: unknown) => (signal.aborted ? Promise.reject(e) : ask())), stopped])
        : ask());
      if (signal.aborted) throw closed();
      const channel = await this.cloud.dial(ticket, { signal });
      if (signal.aborted) {
        channel.close();
        throw closed();
      }
      const stop = () => channel.close();
      signal.addEventListener("abort", stop, { once: true });
      this.onSecuring?.();
      try {
        return await connectTunnel(
          channel,
          {
            hostId: this.hostId,
            deviceSecret: this.deviceSecret,
            hostStaticPubkey: this.hostKey,
            timeoutMs: Math.max(1, deadline - Date.now()),
          },
          relayCloseError,
        );
      } finally {
        signal.removeEventListener("abort", stop);
      }
    } catch (e) {
      throw signal.aborted ? closed() : e;
    } finally {
      if (this.opening === opening) this.opening = null;
    }
  }

  /** Close the tunnel, or stop the one being opened. */
  override close(): void {
    this.opening?.abort();
    this.opening = null;
    super.close();
  }
}

/** The pinned host key, raw. */
export function pinnedKey(key: string | Uint8Array): Uint8Array {
  const raw = typeof key === "string" ? decodeKey(key) : key;
  if (raw.length !== 32) throw new Error("hostStaticPubkey must be 32 bytes");
  return raw;
}

export function deviceSecret(secret: Uint8Array): Uint8Array {
  if (secret.length !== 32) throw new Error("deviceSecret must be 32 bytes");
  return secret;
}
