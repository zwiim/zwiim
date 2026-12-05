// The main window's half of an MCP App: Rust holds each app's child webview
// (`app_view.rs`); this opens, places and closes it.

import type { Box } from "@/lib/overlays";

/** Whether this computer can give an app's webview its own proxy (macOS 14 on). */
export async function appViewSupported(): Promise<boolean> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<boolean>("app_view_supported");
}

/**
 * Opens app `instanceId`'s webview with its page and the Host proxy its
 * network goes through; what the app posts arrives at `onMessage`.
 */
export async function appViewOpen(
  instanceId: string,
  html: string,
  proxy: string,
  onMessage: (message: unknown) => void,
): Promise<void> {
  const { Channel, invoke } = await import("@tauri-apps/api/core");
  const messages = new Channel<unknown>();
  messages.onmessage = onMessage;
  await invoke("app_view_open", { instanceId, html, proxy, onMessage: messages });
}

/** Delivers `message` to app `instanceId`, as its parent frame would. */
export async function appViewSend(instanceId: string, message: unknown): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("app_view_send", { instanceId, message });
}

/** Places app `instanceId` over `bounds` (logical window pixels), or out of sight. */
export async function appViewPlace(instanceId: string, bounds: Box | null): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("app_view_place", { instanceId, bounds });
}

export async function appViewClose(instanceId: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("app_view_close", { instanceId });
}
