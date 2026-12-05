// The main window's half of an MCP App: Rust keeps each open app's page
// for its sandboxed frame to load from `zwiim-app://<instance>/`
// (`app_view.rs`).

import type { ConnectorUiCsp } from "@zwiim/sdk";

/** Keeps app `instanceId`'s page for its frame, which reaches only `csp`'s origins. */
export async function appViewOpen(instanceId: string, html: string, csp: ConnectorUiCsp): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("app_view_open", { instanceId, html, csp });
}

/** Drops app `instanceId`'s page. */
export async function appViewClose(instanceId: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("app_view_close", { instanceId });
}
