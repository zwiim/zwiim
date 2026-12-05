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
        .insert(instance_id, (html, csp_header(&csp)));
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
