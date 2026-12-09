import { describe, expect, it } from "vitest";
import { netInfoSignal, networkKind, type NetInfoReport } from "../src/platform/network";

/** NetInfo as the app sees it: a configuration and state changes. */
function fakeNetInfo() {
  const listeners = new Set<(state: NetInfoReport) => void>();
  const configured: unknown[] = [];
  return {
    configured,
    listeners,
    configure(config: unknown) {
      configured.push(config);
    },
    addEventListener(listener: (state: NetInfoReport) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    report(state: NetInfoReport) {
      for (const l of [...listeners]) l(state);
    },
  };
}

describe("the phone's network", () => {
  it("maps NetInfo's kinds to the SDK's", () => {
    const cases: [NetInfoReport, string][] = [
      [{ type: "wifi", isConnected: true }, "wifi"],
      [{ type: "ethernet", isConnected: true }, "wifi"],
      [{ type: "cellular", isConnected: true }, "cellular"],
      [{ type: "none", isConnected: false }, "none"],
      [{ type: "wifi", isConnected: false }, "none"],
      [{ type: "unknown", isConnected: null }, "unknown"],
      [{ type: "vpn", isConnected: true }, "unknown"],
      [{ type: "bluetooth", isConnected: true }, "unknown"],
      [{ type: "other", isConnected: true }, "unknown"],
      // Connected without Internet (a Wi-Fi with only the Mac on it) is still Wi-Fi.
      [{ type: "wifi", isConnected: null }, "wifi"],
    ];
    for (const [state, kind] of cases) expect([state, networkKind(state)]).toEqual([state, kind]);
  });

  it("reads the network type only: no Wi-Fi name, no reachability requests", () => {
    const netinfo = fakeNetInfo();
    netInfoSignal(netinfo);
    expect(netinfo.configured).toHaveLength(1);
    const config = netinfo.configured[0] as { shouldFetchWiFiSSID: boolean; reachabilityShouldRun: () => boolean };
    expect(config.shouldFetchWiFiSSID).toBe(false);
    expect(config.reachabilityShouldRun()).toBe(false);
  });

  it("is unknown until NetInfo reports, then forwards each change once", () => {
    const netinfo = fakeNetInfo();
    const signal = netInfoSignal(netinfo);
    expect(signal.current()).toBe("unknown");
    const seen: string[] = [];
    const off = signal.subscribe((kind) => seen.push(kind));
    netinfo.report({ type: "wifi", isConnected: true });
    netinfo.report({ type: "wifi", isConnected: true });
    netinfo.report({ type: "cellular", isConnected: true });
    expect(signal.current()).toBe("cellular");
    expect(seen).toEqual(["wifi", "cellular"]);
    off();
    netinfo.report({ type: "none", isConnected: false });
    expect(seen).toEqual(["wifi", "cellular"]);
    expect(signal.current()).toBe("none");
  });
});
