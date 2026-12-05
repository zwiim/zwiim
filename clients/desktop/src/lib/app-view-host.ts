// The main window's half of an MCP App: Rust keeps each open app's page
// for its sandboxed frame to load from `zwiim-app://<instance>/`
// (`app_view.rs`).

/** Keeps app `instanceId`'s page for its frame. */
export async function appViewOpen(instanceId: string, html: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("app_view_open", { instanceId, html });
}

/** Drops app `instanceId`'s page. */
export async function appViewClose(instanceId: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("app_view_close", { instanceId });
}
