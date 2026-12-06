---
status: superseded in part by 0002 (MCP Apps now run in a sandboxed iframe; the A2UI decision stands)
---

# Connector UI: MCP Apps in a native child webview, A2UI drawn natively

A Connector shows UI in one of two generic ways, and the Connector's output picks which: an **MCP App** (`ui://` HTML) runs on the desktop in its own native child webview, placed inline in the chat with an empty, non-persistent data store and its network forced through a Host-owned proxy; **A2UI** JSON is checked by the Host against a fixed catalog (the A2UI basic catalog plus Table, Chart, Markdown, CodeBlock, Progress, Alert) and drawn with Zwiim's own components. This replaces the connector platform design's ADR-15, which put MCP Apps in a sandboxed iframe inside Zwiim's own webview. The child webview runs the app's code in a separate WebKit process with no shared storage, at native speed, and lets the Host own every request the app makes, not only the CSP. No app-specific code is allowed: Excalidraw is just one MCP App.

## Considered options

- **Host browser screencast** (the app runs in the Host's Chromium, clients see frames): strongest isolation and works on any client, but every frame is a picture, so drawing lags. Rejected for the desktop; it stays the only option if the phone ever shows MCP Apps.
- **Iframe in Zwiim's webview** (ADR-15): no lag and true clipping, but the app shares Zwiim's web process and relies on origin separation and CSP alone.
- **Bundling known apps as Zwiim components** (e.g. Excalidraw): no lag and works everywhere, but it is per-app code, which this decision rules out.

## Consequences

- A native view floats above the chat's DOM and cannot be clipped by it. The chat must keep an MCP App out of its edges (hide or freeze it when partly scrolled out, or pin it while in use), and Zwiim's own menus and popovers must not open over it, or must hide it while open.
- Child webviews need Tauri's `unstable` feature; the per-webview proxy needs `macos-proxy` and macOS 14+.
- Other platforms (not yet tested): on Windows each MCP App gets its own WebView2 environment, since WebView2 sets the proxy per environment; on Linux, Tauri places child webviews on X11 only, so Wayland needs GTK placement or the iframe fallback, decided when Linux is built.
- WebKit stops drawing a webview in a hidden window or another Space, so an app in a background window does not animate.
- The phone is out of scope; A2UI is the path that can reach it later.
- Evidence: the `prototype/connector-ui-webview` branch (Excalidraw in a child webview: bounds updates median 1 ms while scrolling, bridge round trip, empty storage, chat channel blocked, all traffic through the proxy).
