---
status: accepted
supersedes: 0001 (the MCP App half; its A2UI half stands)
---

# MCP Apps run in a sandboxed iframe of the chat

An **MCP App** (`ui://` HTML) runs on the desktop in an iframe of Zwiim's own page, inline in the chat, as the MCP Apps spec requires ("All View content MUST be rendered in sandboxed iframes") and as other hosts do (Claude, ChatGPT, T3 Code). Its page is served from `zwiim-app://<instance>/` to the main webview only, with a CSP header that sandboxes it (`allow-scripts allow-forms`, no `allow-same-origin`: an opaque origin with no storage and no reach into Zwiim's page) and limits its network. It talks to Zwiim only by `postMessage` with its own frame. ADR 0001's native child webview is dropped.

## Why

The native child webview of ADR 0001 floats above the page: it can't scroll, clip or sit under Zwiim's menus. Placing it every frame, hiding it at the chat's edges and under overlays, and finally folding it on scroll all still lagged or flickered. An iframe is part of the page, so scrolling, clipping, menus over it and Expand come free.

## Considered options

- **Native child webview** (ADR 0001): own WebKit process, network forced through a per-app Host proxy port. Rejected: it can't follow the page.
- **Spec's double-iframe sandbox proxy**: needed when the host is a web page that must not share an origin with the app's frame; a custom scheme gives each app its own origin without the extra frame.

## Consequences

- Network control is the CSP alone, by host name: the Host builds it from the secure (`https`, `wss`) origins the app's page declares (`_meta.ui.csp`), as other hosts do, with nothing for the person to allow (user call, 2026-12-06: asking per site confused people; they trusted the server when they added it). Undeclared origins, patterns and plain `http` are never reachable. A CSP can't block by IP, so a declared name that resolves to a private address passes, and WebRTC is outside CSP, so the app's page must not keep it: on macOS WebKit's preference turns it off for every frame of Zwiim's webview (a blank child frame would otherwise bring it back), and the page's own script removes it as a second guard. The per-app proxy port is gone.
- The app's frame could leave its CSP by loading another page, since the main page's `frame-src` decides where its frames may go. That is `zwiim-preview: zwiim-app:` only (Windows, whose custom schemes are `http://`, keeps `http:` in `tauri.windows.conf.json` until its gap below is closed), and a frame that loads a second page is closed and never heard.
- The frame has no Tauri invoke key, so Tauri drops its IPC calls (checked: a forged call is rejected for its key) and Zwiim's commands take only the app's own origin. On Windows, Tauri's script runs in every frame; that must be closed before the Windows build.
- No macOS 14 requirement, no Tauri `unstable` or `macos-proxy` feature. Apps show on the Host's computer only: the Host refuses a paired device `connector.ui.open` and `.call`, and a desktop on a remote Host says where the app shows.
- Evidence: the `prototype/connector-ui-iframe` branch (origin `null`, `window.top` blocked, storage blocked, CSP blocks and reports `example.com`, a forged IPC call rejected, the bridge works, scrolling smooth).
