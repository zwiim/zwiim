// Pairing a device with a host through Zwiim Cloud, from the host's v2 QR.
//
// The QR (`device.pair_invite` on the host) carries the host's id, its
// static key and a one-time code — no address, no reusable secret. The device
// pins that key and opens the tunnel with the code in its first handshake
// message; the host redeems the code for the key the device proves it holds,
// and from then on trusts the device. The Cloud only relays the handshake.

import { sha256 } from "@noble/hashes/sha2.js";
import { ZwiimClientError } from "../client/errors";
import type { KeyPairingInvitation } from "../types/protocol";
import { isValidHostId, normalizeCloudUrl, relayCloseError, type CloudClient } from "./cloud";
import { decodeKey, encodeKey } from "./keys";
import { connectTunnel } from "./tunnel";

const FIELDS = ["v", "host_id", "host_static_pubkey", "code", "expires_at", "cloud"];
const MAX_CODE_LEN = 128;
const MAX_DEVICE_ID_LEN = 64;
const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * A pairing without an account waits for the host's owner to allow it (the
 * host waits 90 s), then for the handshake to finish.
 */
export const PAIRING_APPROVAL_WAIT_MS = 120_000;
/** Domain separation for the match code; the host uses the same. */
const MATCH_CODE_CONTEXT = new TextEncoder().encode("zwiim-pair-code");

/** A one-time code's SHA-256, base64url: what a pairing ticket names it by. */
export function pairingCodeHash(code: string): string {
  return encodeKey(sha256(new TextEncoder().encode(code)));
}

/**
 * The four digits both ends of a pairing show, from the Noise handshake hash
 * after the device's first message. The owner allows the pairing only when
 * the device in their hand shows the same; a device that copied the QR has a
 * different handshake, so different digits.
 */
export function pairingMatchCode(handshakeHash: Uint8Array): string {
  const digest = sha256(new Uint8Array([...MATCH_CODE_CONTEXT, ...handshakeHash]));
  const n = ((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0;
  return String(n % 10_000).padStart(4, "0");
}

const invalid = (message: string) => new ZwiimClientError("pairing_invalid", message);

/** A device id the host accepts (`is_valid_device_id`). */
export function isValidDeviceId(deviceId: string): boolean {
  return deviceId.length > 0 && deviceId.length <= MAX_DEVICE_ID_LEN && /^[A-Za-z0-9_-]+$/.test(deviceId);
}

/** How a pairing link starts: `zwiim://pair?invite=<the invitation's JSON, base64url>`. */
export const PAIRING_LINK_PREFIX = "zwiim://pair?invite=";
/** Longer than any invitation's link; a longer one is refused unread. */
const MAX_LINK_LEN = 2048;

/**
 * The pairing link for another computer: today's v2 invitation, exactly as the
 * QR carries it, wrapped so a click opens Zwiim. Nothing is added or left out,
 * so trust is the QR's: the pinned host key and the one-time code.
 */
export function pairingLink(invitation: KeyPairingInvitation): string {
  return PAIRING_LINK_PREFIX + encodeKey(new TextEncoder().encode(JSON.stringify(invitation)));
}

/** Whether `text` is meant as a pairing link (well formed or not). */
export function isPairingLink(text: string): boolean {
  return /^zwiim:\/\/pair\b/i.test(text.trim());
}

/** The invitation's JSON inside a pairing link; throws `pairing_invalid` for a damaged one. */
function linkPayload(text: string): string {
  const link = text.trim();
  const damaged = () => invalid("This pairing link is damaged. Copy it again from the host.");
  if (link.length > MAX_LINK_LEN || !link.startsWith(PAIRING_LINK_PREFIX)) throw damaged();
  const encoded = link.slice(PAIRING_LINK_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw damaged();
  try {
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4);
    const binary = atob(padded);
    // An invitation is printable ASCII (JSON of ids, base64url and a timestamp), so its
    // bytes are its text: no TextDecoder, which React Native's engine may lack.
    if (!/^[\x20-\x7e]*$/.test(binary)) throw damaged();
    return binary;
  } catch {
    throw damaged();
  }
}

/**
 * Read a host's pairing invitation: the QR's JSON text, or a pairing link
 * that wraps it. Throws `pairing_invalid` for anything that is not exactly a
 * v2 or v3 invitation (v3 adds the host's Cloud), and `pairing_expired` once
 * its code has expired.
 */
export function parsePairingInvitation(text: string, now: number = Date.now()): KeyPairingInvitation {
  if (isPairingLink(text)) text = linkPayload(text);
  let raw: unknown;
  try {
    raw = JSON.parse(text.trim());
  } catch {
    throw invalid("This is not a Zwiim pairing code");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid("This is not a Zwiim pairing code");
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !FIELDS.includes(k))) throw invalid("This is not a Zwiim pairing code");
  if (o.v !== 2 && o.v !== 3) throw invalid("This pairing code is for a different version of Zwiim");
  const { host_id, host_static_pubkey, code, expires_at } = o;
  let cloud: string | undefined;
  if (o.v === 3 && o.cloud !== undefined) {
    try {
      cloud = normalizeCloudUrl(typeof o.cloud === "string" ? o.cloud : "");
    } catch {
      throw invalid("The pairing code names an invalid Zwiim Cloud");
    }
  } else if (o.cloud !== undefined) {
    throw invalid("This is not a Zwiim pairing code");
  }
  if (typeof host_id !== "string" || !isValidHostId(host_id)) throw invalid("The pairing code names no valid host");
  if (typeof host_static_pubkey !== "string") throw invalid("The pairing code carries no host key");
  try {
    decodeKey(host_static_pubkey);
  } catch {
    throw invalid("The pairing code's host key is invalid");
  }
  if (typeof code !== "string" || code.length === 0 || code.length > MAX_CODE_LEN) {
    throw invalid("The pairing code is malformed");
  }
  const expires = typeof expires_at === "string" ? Date.parse(expires_at) : NaN;
  if (Number.isNaN(expires)) throw invalid("The pairing code has no valid expiry");
  if (expires <= now) {
    throw new ZwiimClientError("pairing_expired", "This pairing code has expired. Show a new one on the host.");
  }
  return {
    v: o.v,
    host_id,
    host_static_pubkey,
    code,
    expires_at: expires_at as string,
    ...(cloud ? { cloud } : {}),
  };
}

export interface PairThroughCloudOptions {
  cloud: CloudClient;
  invitation: KeyPairingInvitation;
  /** This device's X25519 static secret; the host trusts its public key. */
  deviceSecret: Uint8Array;
  deviceId: string;
  deviceName?: string;
  timeoutMs?: number;
  now?: () => number;
  /** Without an account: the four digits to show while the owner decides. */
  onMatchCode?: (code: string) => void;
}

/**
 * Pair this device with the invitation's host through the Cloud relay. With
 * an account, the host must be one of the account's, enrolled with the key
 * the QR pins. Without one, the ticket names the code by its hash and the
 * host's owner allows the pairing, comparing `onMatchCode`'s digits with
 * theirs. On success the host trusts this device; pin
 * `invitation.host_static_pubkey` and connect with `RelayTransport`.
 */
export async function pairThroughCloud(options: PairThroughCloudOptions): Promise<void> {
  const { cloud, invitation, deviceSecret, deviceId } = options;
  const now = options.now?.() ?? Date.now();
  if (Date.parse(invitation.expires_at) <= now) {
    throw new ZwiimClientError("pairing_expired", "This pairing code has expired. Show a new one on the host.");
  }
  if (!isValidDeviceId(deviceId)) throw new ZwiimClientError("invalid_input", "Invalid device id");
  const hostKey = decodeKey(invitation.host_static_pubkey);

  const account = cloud.hasAccount;
  if (account) {
    const host = (await cloud.hosts()).find((h) => h.host_id === invitation.host_id);
    if (!host) {
      throw new ZwiimClientError("host_unknown", "This pairing code is for a host that is not in your account");
    }
    // The QR is the trust anchor; the Cloud's record must agree with it.
    if (host.static_pubkey !== invitation.host_static_pubkey) {
      throw invalid("This pairing code does not match the host registered to your account");
    }
  }

  const hello = new TextEncoder().encode(
    JSON.stringify({
      pair: { code: invitation.code, device_id: deviceId, device_name: options.deviceName ?? null },
    }),
  );
  let ticket: string;
  try {
    ({ ticket } = await cloud.ticket(invitation.host_id, "control", account ? {} : { pairingCodeHash: pairingCodeHash(invitation.code) }));
  } catch (e) {
    if (e instanceof ZwiimClientError && e.code === "device_refused") {
      throw new ZwiimClientError(
        "pairing_rejected",
        "This pairing code was already used or has expired. Deny any request you don't recognise on the host, then show a new code.",
      );
    }
    throw e;
  }
  const channel = await cloud.dial(ticket);
  try {
    const tunnel = await connectTunnel(
      channel,
      {
        hostId: invitation.host_id,
        deviceSecret,
        hostStaticPubkey: hostKey,
        timeoutMs: options.timeoutMs ?? (account ? DEFAULT_TIMEOUT_MS : PAIRING_APPROVAL_WAIT_MS),
        hello,
        onHandshakeHash: (hash) => options.onMatchCode?.(pairingMatchCode(hash)),
      },
      relayCloseError,
    );
    tunnel.close();
  } catch (e) {
    if (e instanceof ZwiimClientError && e.code === "device_refused") {
      // Without an account the code was live when the ticket was given, so
      // a refusal here is the owner's.
      if (!account) throw new ZwiimClientError("pairing_denied", "The host's owner did not allow this device.");
      throw new ZwiimClientError(
        "pairing_rejected",
        "The host refused this pairing code. It may have expired or been used already; show a new one on the host.",
      );
    }
    throw e;
  }
}
