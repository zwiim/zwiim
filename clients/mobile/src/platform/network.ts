// Which network the phone is on, from NetInfo: its kind only. No Wi-Fi
// name (which would need the location permission) and no reachability
// requests to outside servers.

import type { NetworkKind, NetworkSignal } from "@zwiim/sdk";

/** What is read of a NetInfo state. */
export interface NetInfoReport {
  type: string;
  isConnected: boolean | null;
}

/** NetInfo's surface used here. */
export interface NetInfoSource {
  configure(config: { shouldFetchWiFiSSID: boolean; reachabilityShouldRun: () => boolean }): void;
  addEventListener(listener: (state: NetInfoReport) => void): () => void;
}

/** NetInfo's report as the SDK's kind: Wi-Fi and Ethernet may reach the host directly. */
export function networkKind(state: NetInfoReport): NetworkKind {
  if (state.isConnected === false || state.type === "none") return "none";
  switch (state.type) {
    case "wifi":
    case "ethernet":
      return "wifi";
    case "cellular":
      return "cellular";
    default:
      return "unknown";
  }
}

/** The phone's network as the SDK's signal, followed for the app's lifetime. */
export function netInfoSignal(netinfo: NetInfoSource): NetworkSignal {
  netinfo.configure({ shouldFetchWiFiSSID: false, reachabilityShouldRun: () => false });
  let kind: NetworkKind = "unknown";
  const listeners = new Set<(kind: NetworkKind) => void>();
  netinfo.addEventListener((state) => {
    const next = networkKind(state);
    if (next === kind) return;
    kind = next;
    for (const l of [...listeners]) l(next);
  });
  return {
    current: () => kind,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
