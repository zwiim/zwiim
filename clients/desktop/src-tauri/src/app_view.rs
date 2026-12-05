//! MCP Apps (Connector UI design §5.4, ADR 0001): each app open in the chat
//! is a sandboxed iframe of the main page, its page served from
//! `zwiim-app://<instance>/` by this scheme to the main webview alone. The
//! page's CSP sandboxes it (an opaque origin: no storage, no reach into
//! Zwiim's page, no Tauri IPC key) and keeps it off the network; it talks to
//! Zwiim only by `postMessage` to its parent.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Mutex;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, State, UriSchemeContext};

/// The webview apps are framed in.
const MAIN: &str = "main";

/// What an app's page may do, whatever it says: run its own scripts and
/// styles in a sandbox with an opaque origin, and nothing over the network.
const CSP: &str = "sandbox allow-scripts allow-forms; default-src 'none'; \
    script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; \
    font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; \
    object-src 'none'; base-uri 'none'; form-action 'none'";

/// Each open app's page, by instance.
#[derive(Default)]
pub struct AppViews(Mutex<HashMap<String, String>>);

/// An instance id the Host made: a UUID, so a valid host.
fn is_instance(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Keeps app `instance_id`'s page for its frame to load.
#[tauri::command]
pub fn app_view_open(
    views: State<'_, AppViews>,
    instance_id: String,
    html: String,
) -> Result<(), String> {
    if !is_instance(&instance_id) {
        return Err("not an app".into());
    }
    views.0.lock().unwrap().insert(instance_id, html);
    Ok(())
}

/// Drops app `instance_id`'s page. Closing one that isn't open is fine.
#[tauri::command]
pub fn app_view_close(views: State<'_, AppViews>, instance_id: String) {
    views.0.lock().unwrap().remove(&instance_id);
}

/// `zwiim-app://<instance>/`: the app's page, to the main webview's frames only.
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
    if !is_instance(instance) || ctx.webview_label() != MAIN {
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
        Some(html) => page_response(html),
        None => reply(StatusCode::NOT_FOUND, "The app is closed"),
    }
}

/// The app's page, as its frame gets it.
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
    fn an_apps_page_is_sandboxed_and_off_the_network() {
        let page = page_response("<p>hi</p>".into());
        let csp = page.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(
            csp.starts_with("sandbox allow-scripts allow-forms;"),
            "{csp}"
        );
        assert!(!csp.contains("allow-same-origin"), "{csp}");
        assert!(csp.contains("connect-src 'none'"), "{csp}");
        assert_eq!(&page.body()[..], b"<p>hi</p>");
    }
}
