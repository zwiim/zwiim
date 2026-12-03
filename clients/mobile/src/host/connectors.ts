// The Host tab's Connectors group: the outside services the host's agents
// reach, whether each is working, and Disconnect. Adding one, its key, its
// tools and where it is allowed stay on the Mac running the host.

import { isHostOutdated, type Connector, type OpName, type OpParams, type OpResult } from "@zwiim/sdk";
import type { DotState } from "../ui/components";
import { errorInfo } from "./connection";

export interface ConnectorsHost {
  request<O extends OpName>(op: O, params: OpParams<O>): Promise<OpResult<O>>;
}

/** The host's connectors, `outdated` for a host from before them, or why they couldn't be read. */
export async function loadConnectors(
  host: ConnectorsHost,
): Promise<{ connectors: Connector[] } | "outdated" | { error: string }> {
  try {
    const { connectors } = await host.request("connector.list", {});
    return { connectors: connectors.filter((c) => c.status !== "revoked") };
  } catch (e) {
    if (isHostOutdated(e)) return "outdated";
    return { error: errorInfo(e).message };
  }
}

/** Disconnects one: agents lose it and the host deletes its key. Null when done, else why not. */
export async function disconnectConnector(host: ConnectorsHost, id: string): Promise<string | null> {
  try {
    await host.request("connector.revoke", { connector_id: id });
    return null;
  } catch (e) {
    return errorInfo(e).message;
  }
}

/** One row: "Linear (Work)", where it points (and whether its key is kept unencrypted), and how it is. */
export function connectorRow(c: Connector): { name: string; detail: string; state: string; dot: DotState } {
  const name = c.label === "Default" ? c.name : `${c.name} (${c.label})`;
  let detail: string;
  try {
    detail = new URL(c.url).host;
  } catch {
    detail = c.url;
  }
  // A headless host's file store is plaintext on its disk.
  if (c.credentials === "file") detail += " · key stored unencrypted";
  switch (c.status) {
    case "active":
      if (!c.enabled) return { name, detail, state: "Off", dot: "off" };
      return { name, detail, state: "Connected", dot: "done" };
    case "needs_reauth":
      // Signing in happens in a browser on the host's computer, for one that signs in or one with no key whose service asked.
      return {
        name,
        detail,
        state: c.auth === "oauth" || c.auth === "none" ? "Needs a sign-in on the Host" : "Needs a key",
        dot: "need",
      };
    case "error":
      return { name, detail, state: "Can't connect", dot: "err" };
    case "validating":
      return { name, detail, state: "Checking", dot: "work" };
    case "revoking":
    case "revoked":
      return { name, detail, state: "Disconnecting", dot: "off" };
  }
}
