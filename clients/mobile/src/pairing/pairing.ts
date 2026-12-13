// Pairing this phone with a Mac from the Mac's QR (Zwiim → Devices → Pair a
// device). The phone has no account: the QR names the Mac's Cloud, the
// ticket names the code by its hash, and the Mac's owner allows the phone,
// comparing the four digits both screens show. The SDK runs the flow
// (`pairThroughCloud`); this pins the Mac's key and Cloud, keeps the
// device's identity in the secure store, and adds the Mac to the list.

import {
  generateDeviceKeys,
  isClientError,
  pairThroughCloud,
  parsePairingInvitation,
  type CloudClient,
  type KeyPairingInvitation,
} from "@zwiim/sdk";
import { rememberPaired, type HostEntry } from "../host/paired";
import type { DeviceIdentity, Preferences, SecureStore } from "../platform/capabilities";
import { COPY } from "../constants";

/** This device's identity, made and kept on first use. */
export async function ensureIdentity(store: SecureStore): Promise<DeviceIdentity> {
  const kept = await store.deviceIdentity();
  if (kept) return kept;
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const identity = {
    device_id: `mobile-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`,
    keys: generateDeviceKeys(),
  };
  await store.setDeviceIdentity(identity);
  return identity;
}

/** Why pairing did not complete, as the pairing screen explains it. */
export type PairingProblem =
  | "not_a_code"
  | "wrong_host"
  | "unknown_host"
  | "expired"
  | "rejected"
  | "denied"
  | "host_outdated"
  | "cloud_outdated"
  | "offline"
  | "unreachable"
  | "failed";

/** The host being paired, when one was chosen (pairing again). */
export interface PairingHost {
  host_id: string;
  static_pubkey: string;
}

/**
 * A scanned QR, checked before anything is sent: it must be a current v2
 * invitation for `host` (when pairing a chosen host), carrying the key the
 * host enrolled with.
 */
export function readPairingCode(
  text: string,
  host: PairingHost | null,
  now = Date.now(),
): { invitation: KeyPairingInvitation } | { problem: PairingProblem } {
  let invitation: KeyPairingInvitation;
  try {
    invitation = parsePairingInvitation(text, now);
  } catch (e) {
    return { problem: isClientError(e, "pairing_expired") ? "expired" : "not_a_code" };
  }
  if (host && (invitation.host_id !== host.host_id || invitation.host_static_pubkey !== host.static_pubkey)) {
    return { problem: "wrong_host" };
  }
  return { invitation };
}

/** The paired host a code scanned without choosing one is for; a new Mac goes by its id. */
export function invitedHost(invitation: KeyPairingInvitation, hosts: HostEntry[]): HostEntry {
  return (
    hosts.find((h) => h.host_id === invitation.host_id) ?? {
      host_id: invitation.host_id,
      name: null,
      static_pubkey: invitation.host_static_pubkey,
      online: false,
      last_seen_at: null,
      paired: false,
    }
  );
}

export interface PairDeviceOptions {
  store: SecureStore;
  prefs: Preferences;
  /** The Cloud at `url`, asking as the device with `devicePubkey`. */
  cloud(url: string, devicePubkey: string): CloudClient;
  /** The app's Cloud, for a code that names none (an older Mac). */
  fallbackCloud: string;
  invitation: KeyPairingInvitation;
  deviceName: string;
  /** The four digits to show while the Mac's owner decides. */
  onMatchCode?(code: string): void;
}

/**
 * Pair through the Mac's Cloud, then pin the Mac's key and Cloud and list it.
 * The QR's key is the one pinned.
 */
export async function pairDevice(o: PairDeviceOptions): Promise<void> {
  const { store, invitation } = o;
  const identity = await ensureIdentity(store);
  await pairThroughCloud({
    cloud: o.cloud(invitation.cloud ?? o.fallbackCloud, identity.keys.publicKey),
    invitation,
    deviceSecret: identity.keys.secret,
    deviceId: identity.device_id,
    deviceName: o.deviceName.trim() || undefined,
    onMatchCode: o.onMatchCode,
  });
  await store.pinHost({
    host_id: invitation.host_id,
    host_static_pubkey: invitation.host_static_pubkey,
    cloud_url: invitation.cloud ?? null,
  });
  await rememberPaired(o.prefs, invitation.host_id);
}

/** A failed `pairDevice`, by the SDK's error code. */
export function pairingProblem(e: unknown): PairingProblem {
  if (!isClientError(e)) return "failed";
  switch (e.code) {
    // The QR was read already: here it means the Cloud's key for the host differs.
    case "pairing_invalid":
      return "wrong_host";
    case "host_unknown":
      return "unknown_host";
    case "pairing_expired":
      return "expired";
    case "pairing_rejected":
      return "rejected";
    case "pairing_denied":
      return "denied";
    case "host_outdated":
      return "host_outdated";
    case "cloud_outdated":
      return "cloud_outdated";
    case "host_offline":
      return "offline";
    case "cloud_unavailable":
    case "network":
    case "timeout":
      return "unreachable";
    default:
      return "failed";
  }
}

export interface ProblemCopy {
  title: string;
  body: string;
  /** What the screen's one button does next. */
  action: "scan" | "retry";
}

/** The pairing screen's words for each problem (DESIGN.md, Pairing). */
export function problemCopy(problem: PairingProblem, hostName: string): ProblemCopy {
  switch (problem) {
    case "not_a_code":
      return {
        title: "That's not a Zwiim pairing code",
        body: "Scan the code shown in Zwiim → Devices on your Mac.",
        action: "scan",
      };
    case "wrong_host":
      return {
        title: "This code is for a different Mac",
        body: `It isn't ${hostName}'s code. Scan the one ${hostName} shows.`,
        action: "scan",
      };
    case "unknown_host":
      return {
        title: "This Mac can't be reached through Zwiim Cloud",
        body: "On your Mac, turn on Settings → Devices → Remote access, then show a new code.",
        action: "scan",
      };
    case "expired":
      return { title: "This code expired", body: "Codes last a few minutes. Show a new one on your Mac.", action: "scan" };
    case "rejected":
      return {
        title: "This code was already used or has expired",
        body: "On your Mac, deny any request you don't recognise, then show a new code.",
        action: "scan",
      };
    case "denied":
      return {
        title: "Your Mac didn't allow this phone",
        body: `Scan a new code, and click Allow on your Mac ${COPY.sameDigits}.`,
        action: "scan",
      };
    case "host_outdated":
      return {
        title: "Update Zwiim on your Mac",
        body: "This Mac's Zwiim is too old to pair a phone this way. Update it, then show a new code.",
        action: "scan",
      };
    case "cloud_outdated":
      return {
        title: "This Mac's Zwiim Cloud needs an update",
        body: "Ask whoever runs it to update it, then try again.",
        action: "retry",
      };
    case "offline":
      return {
        title: `${hostName} is offline`,
        body: "Open Zwiim on your Mac and make sure it's online.",
        action: "retry",
      };
    case "unreachable":
      return { title: "Can't reach Zwiim Cloud", body: "Check your connection and try again.", action: "retry" };
    case "failed":
      return { title: "Pairing didn't complete", body: "Try again. If it keeps failing, show a new code.", action: "scan" };
  }
}

// ─── the pairing screen's steps ────────────────────────────────────────────

export type PairingState =
  | { step: "explain" }
  | { step: "scan" }
  | { step: "confirm"; invitation: KeyPairingInvitation }
  /** `matchCode` once the Mac's owner is asked: the digits to compare. */
  | { step: "pairing"; invitation: KeyPairingInvitation; matchCode?: string }
  | { step: "done"; hostId: string }
  | { step: "failed"; problem: PairingProblem; invitation: KeyPairingInvitation | null };

export type PairingEvent =
  | { type: "scan" }
  | { type: "scanned"; text: string; now?: number }
  | { type: "pair" }
  | { type: "match_code"; code: string }
  | { type: "paired" }
  | { type: "error"; error: unknown }
  | { type: "retry" };

/**
 * The next step. Events that do not apply to the current step are ignored,
 * so a camera that keeps reporting the same code changes nothing.
 */
export function pairingStep(state: PairingState, event: PairingEvent, host: PairingHost | null): PairingState {
  switch (event.type) {
    case "scan":
      return state.step === "explain" || state.step === "failed" ? { step: "scan" } : state;
    case "scanned": {
      if (state.step !== "scan") return state;
      const read = readPairingCode(event.text, host, event.now);
      return "invitation" in read
        ? { step: "confirm", invitation: read.invitation }
        : { step: "failed", problem: read.problem, invitation: null };
    }
    case "pair":
      return state.step === "confirm" ? { step: "pairing", invitation: state.invitation } : state;
    case "match_code":
      return state.step === "pairing" ? { ...state, matchCode: event.code } : state;
    case "paired":
      return state.step === "pairing" ? { step: "done", hostId: state.invitation.host_id } : state;
    case "error":
      return state.step === "pairing"
        ? { step: "failed", problem: pairingProblem(event.error), invitation: state.invitation }
        : state;
    case "retry":
      // Try the same code again when only the network failed; otherwise scan anew.
      if (state.step !== "failed") return state;
      return state.invitation && problemCopy(state.problem, "").action === "retry"
        ? { step: "confirm", invitation: state.invitation }
        : { step: "scan" };
  }
}
