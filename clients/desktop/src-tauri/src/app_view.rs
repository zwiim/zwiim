//! MCP Apps (Connector UI design §5.4, ADR 0001): each app open in the chat
//! runs in a child webview of the main window, placed over its card's slot.
//! The webview is incognito (no storage survives it, none is shared), its
//! every request goes through the app's own Host proxy port, and it gets no
//! IPC: the app takes commands only from its own origin, and this one's is
//! `zwiim-app://<instance>/`. Its page comes from the scheme, which serves it
//! to that app's webview alone.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::http::{header, Request, Response, StatusCode};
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

/// Each open app's page, by instance.
#[derive(Default)]
pub struct AppViews(Mutex<HashMap<String, String>>);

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

/// Opens app `instance_id`'s webview, out of sight until placed. An app
/// already open stays as it is.
#[tauri::command]
pub fn app_view_open<R: Runtime>(
    app: AppHandle<R>,
    views: State<'_, AppViews>,
    instance_id: String,
    html: String,
    proxy: String,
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
    views.0.lock().unwrap().insert(instance_id.clone(), html);
    let page: Url = format!("zwiim-app://{instance_id}/")
        .parse()
        .map_err(|e| format!("{e}"))?;
    let own = page.clone();
    let view = WebviewBuilder::new(&label, WebviewUrl::CustomProtocol(page))
        .incognito(true)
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

/// `zwiim-app://<instance>/`: the app's page, to that app's webview only.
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
    if request.uri().path() != "/" {
        return reply(StatusCode::NOT_FOUND, "Not found");
    }
    let page = ctx
        .app_handle()
        .state::<AppViews>()
        .0
        .lock()
        .unwrap()
        .get(instance)
        .cloned();
    match page {
        Some(html) => Response::builder()
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Cow::Owned(html.into_bytes()))
            .unwrap(),
        None => reply(StatusCode::NOT_FOUND, "The app is closed"),
    }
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
