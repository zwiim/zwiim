//! MCP Apps (Connector UI design §5.4, ADR 0001): each app open in the chat
//! runs in a child webview of the main window, placed over its card's slot.
//! The webview is incognito (no storage survives it, none is shared), its
//! every request goes through the app's own Host proxy port, and it gets no
//! IPC: the app takes commands only from its own origin, and this one's is
//! `zwiim-app://<instance>/`. Its page comes from the scheme, which serves it
//! to that app's webview alone.
//!
//! The bridge (MCP Apps, 2026-01-26): the app posts JSON-RPC to its
//! "parent", which a top-level page is itself. The shim sends those to
//! `zwiim-app://<instance>/__bridge`, which hands them to the main window;
//! the main window answers through `app_view_send`.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::Value;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::ipc::Channel;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, State, UriSchemeContext, WebviewUrl,
};
use url::Url;

/// The window apps are placed in.
const MAIN: &str = "main";

/// Where a hidden app waits: a native view can't be clipped, so it goes out
/// of the window rather than under the page.
const AWAY: LogicalPosition<f64> = LogicalPosition {
    x: -10_000.0,
    y: -10_000.0,
};

/// What an app's page may not do whatever it declares: its network is the
/// proxy's to allow (the person allows each host), so this leaves loading
/// alone and closes what the proxy can't see: plugins, a `<base>` that
/// moves its links, forms posted away.
const CSP: &str = "object-src 'none'; base-uri 'self'; form-action 'self'";

/// The largest message an app may post: an MCP request, not a file drop.
const MAX_MESSAGE: usize = 4 * 1024 * 1024;

/// Runs in the app's page before its own scripts. JSON-RPC posted to the
/// window goes to the bridge, in order; anything else the page posts to
/// itself is left alone. Answers arrive as the window's `message` events,
/// from the window, as a parent frame's would. Wheel scroll the app neither
/// cancels nor can use goes on to the chat (`zwiim/wheel`), once a frame,
/// as an iframe's would to its page.
const SHIM: &str = r#"(() => {
  const own = window.postMessage.bind(window);
  const bridge = new URL("/__bridge", location.href).href;
  let queue = Promise.resolve();
  const send = (message) => {
    const body = JSON.stringify(message);
    queue = queue.then(() => fetch(bridge, { method: "POST", body }).catch(() => {}));
  };
  window.postMessage = function (message, ...rest) {
    if (message && typeof message === "object" && message.jsonrpc === "2.0") return send(message);
    return own(message, ...rest);
  };
  const scrolls = (el, dy) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const page = n === document.scrollingElement;
      if (!page && !/(auto|scroll|overlay)/.test(getComputedStyle(n).overflowY)) continue;
      if (dy < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true;
    }
    return false;
  };
  let wheels = [];
  addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    if (!wheels.length) requestAnimationFrame(() => {
      const unused = wheels.filter((w) => !w.e.defaultPrevented && !w.scrolls);
      wheels = [];
      const dy = unused.reduce((sum, w) => sum + w.dy, 0);
      if (dy) send({ jsonrpc: "2.0", method: "zwiim/wheel", params: { dy } });
    });
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1);
    wheels.push({ e, dy, scrolls: scrolls(e.target, dy) });
  }, { passive: true });
  Object.defineProperty(window, "__zwiimDeliver", {
    value: (data) => window.dispatchEvent(new MessageEvent("message", { data, source: window, origin: location.origin })),
  });
})();"#;

/// An open app: its page, and where its messages go in the main window.
struct AppView {
    html: String,
    messages: Channel<Value>,
}

/// Each open app, by instance.
#[derive(Default)]
pub struct AppViews(Mutex<HashMap<String, AppView>>);

/// An app's place in the window, in logical pixels.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn label(instance: &str) -> String {
    format!("app-{instance}")
}

/// An instance id the Host made: a UUID, so a valid host and label.
fn is_instance(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The app's proxy: only a loopback port of the Host's, plain `http`.
fn app_proxy(proxy: &str) -> Option<Url> {
    let url = Url::parse(proxy).ok()?;
    let loopback = url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
        && url.username().is_empty()
        && url.password().is_none();
    loopback.then_some(url)
}

/// Whether this computer can give an app's webview its own proxy: WebKit
/// takes one from macOS 14 on. Without it an app's network would bypass the
/// Host, so no app is shown.
#[tauri::command]
pub fn app_view_supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .and_then(|v| v.trim().split('.').next()?.parse::<u32>().ok())
            .is_some_and(|major| major >= 14)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Opens app `instance_id`'s webview, out of sight until placed; what it
/// posts arrives on `on_message`. An app already open stays as it is.
#[tauri::command]
pub fn app_view_open<R: Runtime>(
    app: AppHandle<R>,
    views: State<'_, AppViews>,
    instance_id: String,
    html: String,
    proxy: String,
    on_message: Channel<Value>,
) -> Result<(), String> {
    if !is_instance(&instance_id) {
        return Err("not an app".into());
    }
    let proxy = app_proxy(&proxy).ok_or("not the Host's proxy")?;
    let label = label(&instance_id);
    if app.get_webview(&label).is_some() {
        return Ok(());
    }
    let window = app.get_window(MAIN).ok_or("no main window")?;
    views.0.lock().unwrap().insert(
        instance_id.clone(),
        AppView {
            html,
            messages: on_message,
        },
    );
    let page: Url = format!("zwiim-app://{instance_id}/")
        .parse()
        .map_err(|e| format!("{e}"))?;
    let own = page.clone();
    let view = WebviewBuilder::new(&label, WebviewUrl::CustomProtocol(page))
        .incognito(true)
        .initialization_script(SHIM)
        .proxy_url(proxy)
        // The app stays on its page; links open through the bridge, which asks.
        .on_navigation(move |url| url.scheme() != "zwiim-app" || url.host_str() == own.host_str())
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Err(e) = window.add_child(view, AWAY, LogicalSize::new(1.0, 1.0)) {
        views.0.lock().unwrap().remove(&instance_id);
        return Err(e.to_string());
    }
    Ok(())
}

/// Places app `instance_id` over `bounds`, or out of sight for none.
#[tauri::command]
pub fn app_view_place<R: Runtime>(
    app: AppHandle<R>,
    instance_id: String,
    bounds: Option<Bounds>,
) -> Result<(), String> {
    let view = app
        .get_webview(&label(&instance_id))
        .ok_or("the app isn't open")?;
    let placed = match bounds {
        Some(b) => view
            .set_position(LogicalPosition::new(b.x, b.y))
            .and_then(|()| view.set_size(LogicalSize::new(b.width, b.height))),
        None => view.set_position(AWAY),
    };
    placed.map_err(|e| e.to_string())
}

/// Delivers `message` to app `instance_id`, as its parent's `postMessage`.
#[tauri::command]
pub fn app_view_send<R: Runtime>(
    app: AppHandle<R>,
    instance_id: String,
    message: Value,
) -> Result<(), String> {
    let view = app
        .get_webview(&label(&instance_id))
        .ok_or("the app isn't open")?;
    // JSON is a JavaScript expression.
    let message = serde_json::to_string(&message).map_err(|e| e.to_string())?;
    view.eval(format!("window.__zwiimDeliver({message})"))
        .map_err(|e| e.to_string())
}

/// A message an app posted to the bridge: one JSON-RPC 2.0 object.
fn bridge_message(body: &[u8]) -> Result<Value, StatusCode> {
    if body.len() > MAX_MESSAGE {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let message: Value = serde_json::from_slice(body).map_err(|_| StatusCode::BAD_REQUEST)?;
    if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(message)
}

/// Closes app `instance_id`'s webview. Closing one that isn't open is fine.
#[tauri::command]
pub fn app_view_close<R: Runtime>(
    app: AppHandle<R>,
    views: State<'_, AppViews>,
    instance_id: String,
) -> Result<(), String> {
    views.0.lock().unwrap().remove(&instance_id);
    match app.get_webview(&label(&instance_id)) {
        Some(view) => view.close().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// `zwiim-app://<instance>/`: the app's page and its bridge, to that app's
/// webview only.
pub fn scheme<R: Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    let instance = request.uri().host().unwrap_or("");
    let reply = |status: StatusCode, body: &'static str| {
        Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "text/plain")
            .body(Cow::Borrowed(body.as_bytes()))
            .unwrap()
    };
    if !is_instance(instance) || ctx.webview_label() != label(instance) {
        return reply(StatusCode::FORBIDDEN, "Not this app's page");
    }
    let views = ctx.app_handle().state::<AppViews>();
    if request.uri().path() == "/__bridge" && request.method() == "POST" {
        let message = match bridge_message(request.body()) {
            Ok(message) => message,
            Err(status) => return reply(status, "Not an MCP message"),
        };
        let views = views.0.lock().unwrap();
        // `Channel::send` does not come back into `AppViews`.
        return match views.get(instance).map(|v| v.messages.send(message)) {
            Some(Ok(())) => reply(StatusCode::NO_CONTENT, ""),
            _ => reply(StatusCode::NOT_FOUND, "The app is closed"),
        };
    }
    if request.uri().path() != "/" {
        return reply(StatusCode::NOT_FOUND, "Not found");
    }
    let page = views
        .0
        .lock()
        .unwrap()
        .get(instance)
        .map(|v| v.html.clone());
    match page {
        Some(html) => page_response(html),
        None => reply(StatusCode::NOT_FOUND, "The app is closed"),
    }
}

/// The app's page, as its webview gets it.
fn page_response(html: String) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::CONTENT_SECURITY_POLICY, CSP)
        .body(Cow::Owned(html.into_bytes()))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_host_instance_id_names_an_app() {
        assert!(is_instance("6f1c2a9e-3b4d-4e5f-8a7b-1c2d3e4f5a6b"));
        for bad in ["", "a/b", "a.b", "../x", &"a".repeat(65)] {
            assert!(!is_instance(bad), "{bad}");
        }
    }

    #[test]
    fn the_bridge_takes_one_json_rpc_message() {
        let ok = br#"{"jsonrpc":"2.0","id":1,"method":"ui/initialize"}"#;
        assert_eq!(bridge_message(ok).unwrap()["method"], "ui/initialize");
        for bad in [&b"not json"[..], br#"{"id":1}"#, br#"[{"jsonrpc":"2.0"}]"#] {
            assert_eq!(bridge_message(bad), Err(StatusCode::BAD_REQUEST));
        }
        let big = vec![b' '; MAX_MESSAGE + 1];
        assert_eq!(bridge_message(&big), Err(StatusCode::PAYLOAD_TOO_LARGE));
    }

    #[test]
    fn an_apps_page_carries_zwiims_csp() {
        let page = page_response("<p>hi</p>".into());
        let csp = page.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(csp.contains("object-src 'none'"), "{csp}");
        assert_eq!(&page.body()[..], b"<p>hi</p>");
    }

    #[test]
    fn an_app_takes_only_the_hosts_loopback_proxy() {
        assert!(app_proxy("http://127.0.0.1:53111").is_some());
        for bad in [
            "http://127.0.0.1",
            "https://127.0.0.1:1",
            "http://localhost:1",
            "http://10.0.0.2:1",
            "socks5://127.0.0.1:1",
            "http://u:p@127.0.0.1:1",
            "not a url",
        ] {
            assert!(app_proxy(bad).is_none(), "{bad}");
        }
    }
}
