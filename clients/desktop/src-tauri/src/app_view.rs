//! MCP Apps (ADR 0002): each app open in the chat is a sandboxed iframe of
//! the main page, its page served from `zwiim-app://<instance>/` by this
//! scheme to the main webview alone. The page's CSP sandboxes it (an opaque
//! origin: no storage, no reach into Zwiim's page, no Tauri IPC key) and lets
//! it reach only the origins the Host allowed it; it talks to Zwiim only by
//! `postMessage` to its parent.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, State, UriSchemeContext};
use url::Url;

/// The webview apps are framed in.
const MAIN: &str = "main";

/// The origins an app may reach, by what for, as the Host allowed them
/// (`connector.ui.open`'s `csp`).
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct AppCsp {
    connect_domains: Vec<String>,
    resource_domains: Vec<String>,
    frame_domains: Vec<String>,
    base_uri_domains: Vec<String>,
}

/// Runs first in an app's page. WebRTC reaches the network outside any CSP,
/// so the page loses it. Each origin the CSP refuses is told to Zwiim once,
/// for the person to allow; the app could fake or hide these, so they only
/// feed the connector's blocked hosts.
const PRELUDE: &str = r#"<script>(() => {
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) {
    try {
      delete window[name];
      Object.defineProperty(window, name, { value: undefined, configurable: false });
    } catch {}
  }
  const told = new Set();
  addEventListener("securitypolicyviolation", (e) => {
    let origin;
    try { origin = new URL(e.blockedURI).origin; } catch { return; }
    if (!/^(https?|wss?):/.test(origin) || told.has(origin)) return;
    told.add(origin);
    parent.postMessage({ jsonrpc: "2.0", method: "zwiim/blocked", params: { origin } }, "*");
  });
})();</script>"#;

/// Turns WebRTC off for every frame of `window`'s webview: an app's page
/// could otherwise get it back from a blank child frame, past [`PRELUDE`],
/// and reach the network outside its CSP. Zwiim's own page uses none.
/// macOS only, through WebKit's preference; elsewhere the prelude alone.
pub fn no_webrtc<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(|webview| {
        use objc2::runtime::{AnyObject, Sel};
        use objc2::{msg_send, sel};
        let view = webview.inner() as *mut AnyObject;
        if view.is_null() {
            return;
        }
        // The configuration is a copy, but its preferences are the view's.
        let config: *mut AnyObject = unsafe { msg_send![&*view, configuration] };
        if config.is_null() {
            return;
        }
        let prefs: *mut AnyObject = unsafe { msg_send![&*config, preferences] };
        if prefs.is_null() {
            return;
        }
        let set: Sel = sel!(_setPeerConnectionEnabled:);
        let known: bool = unsafe { msg_send![&*prefs, respondsToSelector: set] };
        if known {
            let _: () = unsafe { msg_send![&*prefs, _setPeerConnectionEnabled: false] };
        } else {
            eprintln!("[app_view] this WebKit can't turn WebRTC off");
        }
    });
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// `html` with [`PRELUDE`] first in its head, before any script of its own:
/// after `<head>`, else after `<html>`, else after the doctype, else first.
fn with_prelude(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let after = |tag: &str| {
        let start = lower.find(tag)?;
        let next = lower.as_bytes().get(start + tag.len())?;
        if !matches!(next, b'>' | b' ' | b'\t' | b'\n' | b'\r') {
            return None;
        }
        Some(start + lower[start..].find('>')? + 1)
    };
    let at = after("<head")
        .or_else(|| after("<html"))
        .or_else(|| after("<!doctype"))
        .unwrap_or(0);
    format!("{}{PRELUDE}{}", &html[..at], &html[at..])
}

/// Each open app's page and its CSP, by instance.
#[derive(Default)]
pub struct AppViews(Mutex<HashMap<String, (String, String)>>);

/// An instance id the Host made: a UUID, so a valid host.
fn is_instance(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// `origins` as CSP sources: each a plain web origin, rebuilt from its
/// parts so nothing else gets into the header; `'none'` for none.
fn sources(origins: &[String]) -> String {
    let kept: Vec<String> = origins
        .iter()
        .filter_map(|o| Url::parse(o).ok())
        .filter(|u| matches!(u.scheme(), "https" | "http" | "wss" | "ws") && u.host().is_some())
        .map(|u| u.origin().ascii_serialization())
        .collect();
    if kept.is_empty() {
        "'none'".into()
    } else {
        kept.join(" ")
    }
}

/// The CSP an app's page gets: a sandbox with an opaque origin, its own
/// inline scripts and styles, and the network only to `csp`'s origins.
fn csp_header(csp: &AppCsp) -> String {
    let res = sources(&csp.resource_domains);
    // `'none'` can't join other sources: with none allowed, a directive
    // keeps just its local schemes.
    let with = |local: &str| {
        if res == "'none'" {
            local.to_string()
        } else {
            format!("{local} {res}")
        }
    };
    [
        "sandbox allow-scripts allow-forms".to_string(),
        "default-src 'none'".into(),
        format!("script-src {}", with("'unsafe-inline' 'unsafe-eval' blob:")),
        format!("worker-src {}", with("blob:")),
        format!("style-src {}", with("'unsafe-inline'")),
        format!("img-src {}", with("data: blob:")),
        format!("font-src {}", with("data:")),
        format!("media-src {}", with("data: blob:")),
        format!("connect-src {}", sources(&csp.connect_domains)),
        format!("frame-src {}", sources(&csp.frame_domains)),
        format!("base-uri {}", sources(&csp.base_uri_domains)),
        "object-src 'none'".into(),
        "form-action 'none'".into(),
    ]
    .join("; ")
}

/// Keeps app `instance_id`'s page, and the origins it may reach, for its
/// frame to load.
#[tauri::command]
pub fn app_view_open(
    views: State<'_, AppViews>,
    instance_id: String,
    html: String,
    csp: AppCsp,
) -> Result<(), String> {
    if !is_instance(&instance_id) {
        return Err("not an app".into());
    }
    views
        .0
        .lock()
        .unwrap()
        .insert(instance_id, (with_prelude(&html), csp_header(&csp)));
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
        Some((html, csp)) => page_response(html, &csp),
        None => reply(StatusCode::NOT_FOUND, "The app is closed"),
    }
}

/// The app's page, as its frame gets it.
fn page_response(html: String, csp: &str) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::CONTENT_SECURITY_POLICY, csp)
        .body(Cow::Owned(html.into_bytes()))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn directive<'a>(csp: &'a str, name: &str) -> &'a str {
        csp.split("; ")
            .find(|d| d.starts_with(&format!("{name} ")))
            .unwrap_or_else(|| panic!("no {name} in {csp}"))
    }

    #[test]
    fn the_prelude_runs_before_the_apps_own_scripts() {
        let page = with_prelude("<!DOCTYPE html><html lang=en><HEAD><script>app()</script>");
        assert!(
            page.starts_with("<!DOCTYPE html><html lang=en><HEAD><script>(() =>"),
            "{page}"
        );
        assert!(page.ends_with("</script><script>app()</script>"), "{page}");
        // No head: after <html>; a <header> is not a <head>.
        let page = with_prelude("<html><body><header>x</header></body></html>");
        assert!(page.starts_with("<html><script>"), "{page}");
        assert!(with_prelude("<p>bare</p>").starts_with(PRELUDE));
        assert!(with_prelude("<!doctype html><p>hi</p>").starts_with("<!doctype html><script>"));
    }

    #[test]
    fn only_a_host_instance_id_names_an_app() {
        assert!(is_instance("6f1c2a9e-3b4d-4e5f-8a7b-1c2d3e4f5a6b"));
        for bad in ["", "a/b", "a.b", "../x", &"a".repeat(65)] {
            assert!(!is_instance(bad), "{bad}");
        }
    }

    #[test]
    fn an_app_with_no_origins_is_sandboxed_and_off_the_network() {
        let csp = csp_header(&AppCsp::default());
        assert!(
            csp.starts_with("sandbox allow-scripts allow-forms;"),
            "{csp}"
        );
        assert!(!csp.contains("allow-same-origin"), "{csp}");
        assert_eq!(directive(&csp, "connect-src"), "connect-src 'none'");
        assert_eq!(directive(&csp, "frame-src"), "frame-src 'none'");
        assert_eq!(directive(&csp, "img-src"), "img-src data: blob:");
        let page = page_response("<p>hi</p>".into(), &csp);
        assert_eq!(
            page.headers()[header::CONTENT_SECURITY_POLICY],
            csp.as_str()
        );
        assert_eq!(&page.body()[..], b"<p>hi</p>");
    }

    #[test]
    fn an_app_reaches_its_allowed_origins_and_nothing_slips_into_the_header() {
        let csp = csp_header(&AppCsp {
            connect_domains: vec![
                "https://api.example/v1".into(),
                "https://x.example; script-src *".into(),
                "javascript:alert(1)".into(),
                "*".into(),
            ],
            resource_domains: vec!["https://cdn.example".into()],
            ..AppCsp::default()
        });
        assert_eq!(
            directive(&csp, "connect-src"),
            "connect-src https://api.example"
        );
        assert_eq!(
            directive(&csp, "script-src"),
            "script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdn.example"
        );
        assert_eq!(
            directive(&csp, "img-src"),
            "img-src data: blob: https://cdn.example"
        );
        assert_eq!(csp.matches("script-src").count(), 1, "{csp}");
        assert!(!csp.contains('*'), "{csp}");
    }
}
