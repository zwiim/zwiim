//! `zwiim://pair?invite=…` pairing links (revamp spec §9.2.8).
//!
//! A link carries a host's v2 pairing invitation unchanged (its id, static
//! key, one-time code and expiry); the web UI reads and checks it, shows the
//! person what it pairs with, and pairs exactly as from the QR's text. The
//! shell only hands links over: macOS delivers a clicked link to the running
//! app (and to one it launches) as an "open URL" event, and the UI may not be
//! listening yet, so links wait here until it asks.
//!
//! "Share" shows the macOS share sheet (AirDrop, Messages, Mail…) for a
//! pairing link, anchored to the button that asked.

use std::sync::Mutex;

use tauri::ipc::Channel;
use tauri::Manager as _;

/// Longer than any invitation; a link past this is not one.
pub const MAX_LINK_LEN: usize = 2048;
/// Links kept for a UI not listening yet; the newest win.
const MAX_PENDING: usize = 4;

/// Whether `link` is a pairing link this app takes: `zwiim://pair…`, short.
pub fn is_pair_link(link: &str) -> bool {
    link.len() <= MAX_LINK_LEN
        && url::Url::parse(link)
            .is_ok_and(|u| u.scheme() == "zwiim" && u.host_str() == Some("pair"))
}

#[derive(Default)]
pub struct PairLinks {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    pending: Vec<String>,
    listener: Option<Channel<String>>,
}

impl PairLinks {
    /// A link arrived: to the UI when it listens, else kept for it.
    pub fn arrive(&self, link: String) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(listener) = &inner.listener {
            if listener.send(link.clone()).is_ok() {
                return;
            }
            inner.listener = None;
        }
        inner.pending.push(link);
        let extra = inner.pending.len().saturating_sub(MAX_PENDING);
        inner.pending.drain(..extra);
    }

    /// The UI listens from now on; returns what arrived before.
    fn listen(&self, listener: Channel<String>) -> Vec<String> {
        let mut inner = self.inner.lock().unwrap();
        inner.listener = Some(listener);
        std::mem::take(&mut inner.pending)
    }
}

/// Links the system asked this app to open: pairing links go to the UI, and
/// the window comes forward. Anything else is ignored.
pub fn opened<'a>(app: &tauri::AppHandle, links: impl IntoIterator<Item = &'a str>) {
    let mut any = false;
    for link in links.into_iter().filter(|l| is_pair_link(l)) {
        app.state::<PairLinks>().arrive(link.to_string());
        any = true;
    }
    if any {
        // The window, not the `WebviewWindow`: one with an MCP App open has
        // more than one webview.
        if let Some(window) = app.get_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
}

/// The UI's listener for pairing links; answers with the ones that waited.
#[tauri::command]
pub fn pair_links_listen(
    state: tauri::State<'_, PairLinks>,
    on_link: Channel<String>,
) -> Vec<String> {
    state.listen(on_link)
}

/// Where the share sheet points from, in the page's coordinates (points).
#[derive(Clone, Copy, Debug, serde::Deserialize)]
pub struct Anchor {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Show the system share sheet for a pairing link (macOS only).
#[tauri::command]
pub fn share_pair_link(
    window: tauri::Window,
    link: String,
    anchor: Anchor,
) -> Result<(), String> {
    if !is_pair_link(&link) {
        return Err("Not a pairing link".into());
    }
    #[cfg(target_os = "macos")]
    {
        let view = window.ns_view().map_err(|e| e.to_string())? as usize;
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(mac::share(view as *mut std::ffi::c_void, &link, anchor));
            })
            .map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, anchor);
        Err("Sharing is not available here".into())
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::RefCell;

    use objc2::msg_send;
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::{NSArray, NSPoint, NSRect, NSSize, NSString, NSURL};

    use super::Anchor;

    thread_local! {
        /// The picker on screen: kept alive while it shows; a new one replaces it.
        static PICKER: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    }

    /// On the main thread: the share picker for `link` beside `anchor` in `view`.
    pub fn share(view: *mut std::ffi::c_void, link: &str, anchor: Anchor) -> Result<(), String> {
        let view = view as *mut AnyObject;
        if view.is_null() {
            return Err("No window to share from".into());
        }
        let view = unsafe { &*view };
        let url = NSURL::URLWithString(&NSString::from_str(link)).ok_or("Not a link")?;
        let items = NSArray::from_retained_slice(&[url]);
        let class = AnyClass::get(c"NSSharingServicePicker").ok_or("Sharing unavailable")?;
        let allocated: Allocated<AnyObject> = unsafe { msg_send![class, alloc] };
        let picker: Option<Retained<AnyObject>> =
            unsafe { msg_send![allocated, initWithItems: &*items] };
        let picker = picker.ok_or("Sharing unavailable")?;
        let flipped: bool = unsafe { msg_send![view, isFlipped] };
        let bounds: NSRect = unsafe { msg_send![view, bounds] };
        let y = if flipped {
            anchor.y
        } else {
            bounds.size.height - anchor.y - anchor.height
        };
        let rect = NSRect::new(
            NSPoint::new(anchor.x, y),
            NSSize::new(anchor.width, anchor.height),
        );
        // Below the button: the edge is in the view's own coordinates, so in
        // a flipped view (WKWebView's) that is NSMaxYEdge, else NSMinYEdge.
        let edge: usize = if flipped { 3 } else { 1 };
        let _: () = unsafe {
            msg_send![&*picker, showRelativeToRect: rect, ofView: view, preferredEdge: edge]
        };
        PICKER.with(|p| *p.borrow_mut() = Some(picker));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_pairing_links() {
        assert!(is_pair_link("zwiim://pair?invite=eyJ2IjoyfQ"));
        assert!(!is_pair_link("zwiim://open?x=1"));
        assert!(!is_pair_link("https://pair.example.com/?invite=x"));
        assert!(!is_pair_link("zwiim:pair"));
        let long = format!("zwiim://pair?invite={}", "a".repeat(MAX_LINK_LEN));
        assert!(!is_pair_link(&long));
    }
}
