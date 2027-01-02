//! `BrowserService`: the Host browser's tabs (design 6). Every tab belongs to
//! one owner. The person's tabs and the chats of every workspace set to the
//! shared profile live in one context the Host makes, kept in the Host's
//! sealed shared jar, so a sign-in is everyone's and survives restarts. No
//! user tab uses the engine's default context. A workspace set
//! to its own profile gives each of its chats an ephemeral context started
//! from, and saved back to, the workspace's sealed login; each run lane has
//! its own context too.
//!
//! The service is the only holder of tab state. Clients and agent tools go
//! through it; nothing else opens CDP sessions on a tab.
//!
//! - Tabs are persisted in `browser_tabs` and come back **discarded** after a
//!   Host restart or an idle stop of the engine: listed, not loaded, and
//!   reloaded from their URL when next used.
//! - After an engine crash the manager starts a new engine (a new
//!   generation); tabs that were loaded are opened again at their URL.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};

use sea_orm::DatabaseConnection;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::{broadcast, watch, Mutex};

use super::console::{self, ConsoleQuery, ConsoleReadout, ConsoleRing};
use super::dev_servers;
use super::engine::cdp::{Cdp, Event};
use super::engine::manager::{EngineError, EngineManager, EngineState};
use super::governor::{self, TabUse};
use super::handoff::{self, PageHandoff, PickReport};
use super::helper::{self, HelperMessage, PageMenu};
use super::network::{NetworkQuery, NetworkReadout, NetworkRing};
use super::policy::{self, HostRule};
use super::preview;
use super::saving;
use super::sites::{self, Actor, Verdict};
use super::snapshot::{self, Snapshot};
use super::store::{self, TabOwner, TabRecord};
use super::ui::{self, UiAnswer, UiKind, UiRequest};
use crate::acp::scratch_dir::{probe_pid, PidState};

const EVENT_BUFFER: usize = 256;

/// The site permissions an agent may set for its tabs (decision 12), as the
/// web's Permissions API names them.
pub const PERMISSIONS: [&str; 7] = [
    "geolocation",
    "notifications",
    "camera",
    "microphone",
    "clipboard-read",
    "clipboard-write",
    "midi",
];
const DEFAULT_WIDTH: u32 = 1280;
const DEFAULT_HEIGHT: u32 = 800;
/// How long after a page of a workspace with its own profile loads its
/// cookies are saved to the workspace's login.
const SAVE_DELAY: std::time::Duration = std::time::Duration::from_secs(5);
/// How long the sign-in window has to quit after Done before it is killed.
const SIGNIN_QUIT: std::time::Duration = std::time::Duration::from_secs(15);
/// In a sign-in profile, the window's process id.
const SIGNIN_PID: &str = "zwiim-window.pid";
/// The name of a sign-in window's profile starts so.
const SIGNIN_PREFIX: &str = "signin-";
/// Beside the snapshots once the workspaces' old logins are in the shared jar.
const MOVED_MARKER: &str = "moved-to-shared-profile";
/// How often the shared jar is saved while the engine runs, beside the saves
/// after page loads.
const SAVE_PERIOD: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// Once: merge every workspace's saved login (from before the shared
/// profile) into the shared jar `jar`: their cookies, the person's cookie
/// winning where both hold one; their `localStorage` is not kept, as the
/// shared jar keeps cookies only. Then delete them and leave a marker. Logins a workspace with
/// its own profile saves later stay its own. Anything unreadable keeps
/// every file for the next start.
fn migrate_logins(jar: &Snapshot) -> Result<(), snapshot::SnapshotError> {
    if jar.beside_exists(MOVED_MARKER) {
        return Ok(());
    }
    let logins = jar.logins();
    if !logins.is_empty() {
        let personal = jar.load()?;
        let mut all = Vec::new();
        for login in &logins {
            all.extend(login.load()?.cookies);
        }
        all.extend(personal.cookies);
        // The last of each wins: the person's come last.
        let key = |c: &Value| (c["name"].clone(), c["domain"].clone(), c["path"].clone());
        let mut cookies: Vec<Value> = Vec::new();
        for c in all {
            cookies.retain(|k| key(k) != key(&c));
            cookies.push(c);
        }
        jar.save(&snapshot::Contents { cookies, ..Default::default() })?;
        for login in &logins {
            login.remove()?;
        }
    }
    jar.mark_beside(MOVED_MARKER)
}
/// How long an element pick waits for the person to click (design 10.6).
const PICK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// A tab as clients see it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TabInfo {
    #[serde(rename = "tab_id")]
    pub id: String,
    pub owner: TabOwner,
    pub url: String,
    pub title: String,
    pub position: i32,
    pub loading: bool,
    /// Not loaded in the engine; it reloads from `url` when next used.
    pub discarded: bool,
    /// Its renderer died; reloading brings it back.
    pub crashed: bool,
    /// It loads again when files in its session's worktree change (design
    /// 10.5). Not kept across a Host restart.
    pub reload_on_save: bool,
    /// The device it is previewed as (design 7.7), by `preview::PREVIEWS`
    /// id; none for a desktop page. Not kept across a Host restart.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum BrowserEvent {
    Tab(TabInfo),
    Removed { tab_id: String, owner: TabOwner },
    /// A tab waits on a person (design 9).
    Ui(UiRequest),
    /// That request was answered, timed out, or its tab went.
    UiDone { request_id: String, tab_id: String },
    /// An agent is about to act on a tab (design 10.2).
    AgentAction(AgentAction),
    /// An agent's browser tool is using a tab: reading, capturing, loading
    /// or acting on it.
    AgentWorking { tab_id: String },
    /// A page's context menu was asked for (design 9).
    Menu(PageMenu),
    /// The sign-in window opened (`true`) or closed (design 6.5);
    /// on closing, why its sign-in could not be brought in, if it could not.
    SignIn {
        open: bool,
        /// The site: while open, the one signed in to; on closing, the one
        /// now signed in, if it was.
        site: Option<String>,
        /// While open, the browser the window is (`Brave`).
        browser: Option<String>,
        /// While open, whether it finishes by itself (a known site).
        auto: bool,
        /// On closing, what came of it ("Signed in to x.com.",
        /// "Imported 12 cookies from app.example.", "Nothing to import…").
        note: Option<String>,
        error: Option<String>,
    },
    /// A tab's page began a download, under the page's file name.
    Download {
        tab_id: String,
        name: String,
    },
    /// A person's element pick ended (design 10.6): what they picked, or
    /// `None` when they called it off, the page went, or nobody picked.
    Picked {
        tab_id: String,
        owner: TabOwner,
        handoff: Option<PageHandoff>,
    },
    /// A recording tab kept a step (recording design §1): how many it has,
    /// and the latest.
    Recorded {
        tab_id: String,
        owner: TabOwner,
        count: usize,
        last: super::recording::RecordedStep,
    },
    /// A lane's page needs a person (automation spec 14.3); told to the
    /// run, never to clients.
    LaneAsk {
        tab_id: String,
        site: String,
        account: String,
        need: LaneNeed,
    },
}

/// What a lane's page asks of a person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaneNeed {
    /// The site asks for a sign-in.
    SignIn,
    /// A dialog only a person can answer.
    Page,
}

/// What an agent is about to do, for clients to show: where its pointer
/// goes, in the page's CSS pixels, and the element's box when known.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AgentAction {
    pub tab_id: String,
    /// `click`, `hover`, `type`, `press` or `select`.
    pub kind: &'static str,
    pub x: f64,
    pub y: f64,
    #[serde(rename = "box", skip_serializing_if = "Option::is_none")]
    pub bounds: Option<super::capture::CaptureRegion>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Navigation {
    Url(String),
    Back,
    Forward,
    Reload,
    Stop,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct BrowserError {
    /// `tab_not_found`, `unsupported_url`, `engine_error`, or one of the
    /// engine's setup codes (`download_offline`, `crash_loop`, …).
    pub code: &'static str,
    pub message: String,
}

impl From<EngineError> for BrowserError {
    fn from(e: EngineError) -> Self {
        BrowserError {
            code: e.code,
            message: e.message,
        }
    }
}

impl From<super::engine::cdp::CdpError> for BrowserError {
    fn from(e: super::engine::cdp::CdpError) -> Self {
        BrowserError {
            code: "engine_error",
            message: e.to_string(),
        }
    }
}

/// Turn the page helper's recorder on or off in the document of `context`.
/// A document that went takes its recorder with it, so a failure is fine.
async fn arm_recorder(cdp: &Cdp, session: &str, context: i64, on: bool) {
    let _ = cdp
        .call(
            "Runtime.evaluate",
            json!({
                "expression": format!("globalThis.__zwiimUiHelper.record({on})"),
                "contextId": context,
            }),
            Some(session),
        )
        .await;
}

fn not_found(tab_id: &str) -> BrowserError {
    BrowserError {
        code: "tab_not_found",
        message: format!("no browser tab {tab_id}"),
    }
}

/// A tab loaded in the current engine.
#[derive(Debug, Clone)]
struct Live {
    target_id: String,
    session_id: String,
}

struct Tab {
    info: TabInfo,
    live: Option<Live>,
}

struct Inner {
    tabs: HashMap<String, Tab>,
    /// The engine generation `contexts` and every `Live` belong to.
    generation: u64,
    cdp: Option<Cdp>,
    /// Each owner's browser context. Shared owners hold `shared_context`.
    contexts: HashMap<TabOwner, String>,
    /// The shared profile: one context the Host made, kept in the shared
    /// jar (the personal snapshot) between engines.
    shared_context: Option<String>,
    /// The shared context of this generation holds the shared jar: until it
    /// does, nothing is saved over the jar.
    shared_restored: bool,
    /// What this generation's tabs tell sites they are (design 5.3).
    identity: Option<super::identity::Identity>,
    /// The owners (chats of a workspace with its own profile, lanes) whose
    /// context of this generation holds their saved sign-ins. Until one
    /// does, nothing is saved over them.
    restored: HashSet<TabOwner>,
    /// For each chat of a workspace with its own profile, the sites its
    /// context held cookies for when last restored or saved: one with none
    /// left since was signed out of, and leaves the login.
    kept_sites: HashMap<TabOwner, HashSet<String>>,
    /// A save of the workspaces' own logins is scheduled.
    save_pending: bool,
    /// Requests waiting on a person, by `request_id`.
    ui: HashMap<String, UiRequest>,
    next_ui: u64,
    /// Downloads the engine is saving, by its guid.
    saving: HashMap<String, Saving>,
    /// What session tabs printed, by tab id (design 10.2).
    consoles: HashMap<String, Console>,
    /// When a person last typed into each tab (design 10.3).
    typed: HashMap<String, tokio::time::Instant>,
    /// What session tabs fetched, by tab id (design 10.2).
    networks: HashMap<String, NetworkRing>,
    /// The page helper's world in each tab's current document (design 9).
    helpers: HashMap<String, i64>,
    /// The element pick under way in each tab, by its token (design 10.6).
    picks: HashMap<String, String>,
    /// The worktree watch of each tab that reloads on save (design 10.5).
    reloads: HashMap<String, super::reload::ReloadWatch>,
    /// What each recording tab's person has done (recording design §1).
    recordings: HashMap<String, super::recording::Recording>,
}

/// One tab's console lines, and its page's execution contexts: whether each
/// is the top document's, and its origin.
#[derive(Default)]
struct Console {
    ring: ConsoleRing,
    contexts: HashMap<i64, (bool, Option<String>)>,
}

/// A download in flight: the page's file name, and its row in the Host's
/// downloads.
struct Saving {
    /// The tab it came from, which is in use until it ends.
    tab_id: Option<String>,
    /// Whose it is: it ends in their downloads folder.
    owner: Option<TabOwner>,
    name: String,
    progress: crate::downloads::Progress,
    received: u64,
    sized: bool,
}

/// How tabs are used, for the memory governor (design 11), apart from
/// `inner` so the stream hub and the tools can say so without waiting.
struct Usage {
    /// Viewers of each tab.
    viewers: HashMap<String, usize>,
    /// When each tab was last viewed or driven.
    last_used: HashMap<String, tokio::time::Instant>,
    /// When an agent last used each tab.
    agent_at: HashMap<String, tokio::time::Instant>,
    /// Tabs the governor froze.
    frozen: std::collections::HashSet<String>,
    /// Tabs the Host opened for a session's dev server that its agent has not
    /// used yet (design 10.5).
    shown: std::collections::HashSet<String>,
    /// When anyone last viewed a tab or used the browser tools.
    active_at: tokio::time::Instant,
    /// Why new tabs are refused, while they are.
    refuse: Option<String>,
    /// Lanes whose item is working: their tabs are in use.
    working_lanes: HashSet<TabOwner>,
    /// The engine's tree runs in the background priority.
    background: bool,
}

/// What the site policy (design 13.2) knows, apart from `inner`: the pump
/// checks every page load with it, so a load never waits on the service.
#[derive(Default)]
struct Sites {
    /// Each loaded tab, by its CDP session.
    tabs: HashMap<String, SiteTab>,
    /// Strict site lists read so far, by session id.
    strict: HashMap<String, Vec<String>>,
    /// The sites a person always allows, once read.
    approved: Option<Vec<String>>,
    /// What a person allowed or denied for each session, by session id.
    answers: HashMap<String, Answers>,
    /// The administrator's rules.
    managed: Vec<HostRule>,
}

#[derive(Clone)]
struct SiteTab {
    owner: TabOwner,
    target_id: String,
    /// Who acted on the tab last.
    actor: Actor,
    /// Page loads refused since an agent last asked, newest last.
    refused: Vec<RefusedLoad>,
}

#[derive(Default, Clone)]
struct Answers {
    allowed: Vec<String>,
    denied: Vec<String>,
}

/// A page load the site policy refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefusedLoad {
    pub url: String,
    /// `site_blocked`, `site_not_allowed` or `site_denied`, or
    /// `too_many_tabs` for a window the page opened past the tab caps.
    pub code: &'static str,
}

/// What a session may keep as its workspace's login (design 6.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LoginSites {
    /// Sites the session's browser holds cookies for now.
    pub available: Vec<String>,
    /// Sites the workspace's saved login keeps.
    pub saved: Vec<String>,
}

/// An origin whose `localStorage` a hidden page reads, or writes with the
/// items given.
type StorageJob = (String, Option<Vec<(String, String)>>);

/// A recorded step's picture: this wide in pixels at most, as a JPEG of this
/// quality.
const THUMBNAIL_WIDTH: f64 = 480.0;
const THUMBNAIL_QUALITY: u8 = 60;

/// A small JPEG of the viewport of the page on CDP session `session`.
///
/// Shot at the page's own size and made small here: a `clip` with a `scale`
/// makes the engine paint the page at that scale for a moment, and a page
/// that then sits still leaves its viewers on that blurred frame.
async fn thumbnail(cdp: &Cdp, session: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    let shot = cdp
        .call(
            "Page.captureScreenshot",
            json!({ "format": "jpeg", "quality": 90 }),
            Some(session),
        )
        .await
        .map_err(|e| e.to_string())?;
    let jpeg = base64::engine::general_purpose::STANDARD
        .decode(shot["data"].as_str().unwrap_or_default())
        .map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || shrink_jpeg(&jpeg))
        .await
        .map_err(|e| e.to_string())?
}

/// `jpeg` at most [`THUMBNAIL_WIDTH`] pixels wide, at [`THUMBNAIL_QUALITY`];
/// one that fits already is kept as it is.
fn shrink_jpeg(jpeg: &[u8]) -> Result<Vec<u8>, String> {
    let image = image::load_from_memory(jpeg).map_err(|e| e.to_string())?;
    let width = THUMBNAIL_WIDTH as u32;
    if image.width() <= width {
        return Ok(jpeg.to_vec());
    }
    let image = image.resize(width, u32::MAX, image::imageops::FilterType::Triangle);
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, THUMBNAIL_QUALITY)
        .encode_image(&image.to_rgb8())
        .map_err(|e| e.to_string())?;
    Ok(out)
}

/// How long a hidden page waits for its origin's request.
const BLANK_PAGE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// The site an origin belongs to: its host.
fn origin_site(origin: &str) -> Option<String> {
    url::Url::parse(origin)
        .ok()?
        .host_str()
        .map(str::to_ascii_lowercase)
}

/// [`BrowserService::storage_pass`] on the hidden page of CDP session
/// `session`.
async fn storage_jobs(
    cdp: &Cdp,
    session: &str,
    jobs: Vec<StorageJob>,
) -> Result<Vec<snapshot::OriginStorage>, BrowserError> {
    use base64::Engine as _;
    let s = Some(session);
    let mut events = cdp.subscribe();
    cdp.call(
        "Fetch.enable",
        json!({ "patterns": [{ "urlPattern": "*" }] }),
        s,
    )
    .await?;
    cdp.call("DOMStorage.enable", json!({}), s).await?;
    let empty = base64::engine::general_purpose::STANDARD.encode("<!doctype html>");
    let mut read = Vec::new();
    for (origin, write) in jobs {
        let page = format!("{origin}/");
        let navigated = cdp.request(
            "Page.navigate",
            json!({ "url": page }),
            s,
            BLANK_PAGE_TIMEOUT,
        );
        let answered = tokio::time::timeout(BLANK_PAGE_TIMEOUT, async {
            loop {
                match events.recv().await {
                    Ok(e) if e.method == "Fetch.requestPaused"
                        && e.session_id.as_deref() == Some(session)
                        && e.params["request"]["url"] == page =>
                    {
                        let request = e.params["requestId"].as_str().unwrap_or_default();
                        let fulfilled = cdp
                            .call(
                                "Fetch.fulfillRequest",
                                json!({
                                    "requestId": request,
                                    "responseCode": 200,
                                    "responseHeaders": [{ "name": "Content-Type", "value": "text/html" }],
                                    "body": empty,
                                }),
                                s,
                            )
                            .await;
                        return fulfilled.is_ok();
                    }
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => return false,
                }
            }
        })
        .await
        .unwrap_or(false);
        if !answered || navigated.await.is_err() {
            tracing::warn!("a hidden page could not open a site for its storage");
            continue;
        }
        let storage_id = json!({ "securityOrigin": origin, "isLocalStorage": true });
        match write {
            Some(items) => {
                for (key, value) in items {
                    cdp.call(
                        "DOMStorage.setDOMStorageItem",
                        json!({ "storageId": storage_id, "key": key, "value": value }),
                        s,
                    )
                    .await?;
                }
            }
            None => {
                let got = cdp
                    .call(
                        "DOMStorage.getDOMStorageItems",
                        json!({ "storageId": storage_id }),
                        s,
                    )
                    .await?;
                let items: Vec<(String, String)> = got["entries"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|e| Some((e[0].as_str()?.to_string(), e[1].as_str()?.to_string())))
                    .collect();
                if !items.is_empty() {
                    read.push(snapshot::OriginStorage { origin, items });
                }
            }
        }
    }
    Ok(read)
}

/// A site as the person names it: lower case, no leading dot.
fn site_name(site: &str) -> String {
    site.trim().trim_start_matches('.').to_ascii_lowercase()
}

/// Whether `cookie` goes to `site`: set for the site itself, a domain above
/// it, or one under it.
fn for_site(cookie: &Value, site: &str) -> bool {
    let Some(domain) = cookie_site(cookie) else {
        return false;
    };
    let site = site_name(site);
    domain == site
        || site.ends_with(&format!(".{domain}"))
        || domain.ends_with(&format!(".{site}"))
}

/// The site a cookie belongs to: its domain, as [`site_name`] has it.
fn cookie_site(cookie: &Value) -> Option<String> {
    let domain = site_name(cookie["domain"].as_str()?);
    (!domain.is_empty()).then_some(domain)
}

/// Sites whose cookies are a Google sign-in: any `google.<tld>` (two labels
/// at most after it), and Google's own other domains.
const GOOGLE_SITES: [&str; 4] = ["youtube.com", "gstatic.com", "googleusercontent.com", "googleapis.com"];

/// Whether `cookie` belongs to Google: `GOOGLE_SITES`, or a Google search
/// domain (`google.com`, `google.de`, `google.co.in`, `google.com.au`, and
/// any of their subdomains). Not `google.<anything>.<tld>`, which anyone
/// may own (`google.netlify.app`).
fn is_google(cookie: &Value) -> bool {
    let Some(domain) = cookie_site(cookie) else {
        return false;
    };
    if GOOGLE_SITES
        .iter()
        .any(|site| domain == *site || domain.ends_with(&format!(".{site}")))
    {
        return true;
    }
    let country = |l: &str| l.len() == 2 && l.bytes().all(|b| b.is_ascii_lowercase());
    let labels: Vec<&str> = domain.split('.').collect();
    let Some(at) = labels.iter().rposition(|l| *l == "google") else {
        return false;
    };
    match &labels[at + 1..] {
        [tld] => *tld == "com" || country(tld),
        [second, cc] => (*second == "co" || *second == "com") && country(cc),
        _ => false,
    }
}

/// What `browser.profile.clear` clears (browser plan task 4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClearScope {
    /// Every cookie, the cache and the open sites' storage.
    All,
    /// Google's cookies only: signs out of Google, nowhere else.
    Google,
}

/// What a clear did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Cleared {
    /// Cookies removed.
    pub cookies: usize,
    /// Whether it was the shared profile (false: a workspace's own).
    pub shared: bool,
}

fn login_error(e: snapshot::SnapshotError) -> BrowserError {
    BrowserError {
        code: "login_unavailable",
        message: format!("The workspace's saved login cannot be used: {e}"),
    }
}

async fn load_login(login: Arc<Snapshot>) -> Result<snapshot::Contents, BrowserError> {
    tokio::task::spawn_blocking(move || login.load())
        .await
        .map_err(|e| engine_error(e.to_string()))?
        .map_err(login_error)
}

/// Write `contents` as the login, or remove it for None.
async fn store_login(
    login: Arc<Snapshot>,
    contents: Option<snapshot::Contents>,
) -> Result<(), BrowserError> {
    tokio::task::spawn_blocking(move || match contents {
        Some(contents) => login.save(&contents),
        None => login.remove(),
    })
    .await
    .map_err(|e| engine_error(e.to_string()))?
    .map_err(login_error)
}

/// What one `IO.read` of a PDF asks for, and the largest PDF kept.
const PDF_CHUNK: usize = 1 << 20;
const MAX_PDF: usize = 200 << 20;

fn engine_error(message: String) -> BrowserError {
    BrowserError {
        code: "engine_error",
        message,
    }
}

/// A PDF's name for `tab`: its title, else its host, else `page`. A page
/// without a title has its address for one.
fn pdf_title(tab: &TabInfo) -> String {
    let title = tab.title.trim();
    if !title.is_empty() && !tab.url.ends_with(title) {
        return title.to_string();
    }
    url::Url::parse(&tab.url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "page".into())
}

/// Most refused loads kept per tab.
const MAX_REFUSED: usize = 10;
/// How long a site's name may take to resolve before it counts as public.
const RESOLVE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

pub struct BrowserService {
    me: Weak<BrowserService>,
    engine: Arc<EngineManager>,
    snapshot: Option<Arc<Snapshot>>,
    db: DatabaseConnection,
    inner: Mutex<Inner>,
    sites: std::sync::Mutex<Sites>,
    usage: std::sync::Mutex<Usage>,
    events: broadcast::Sender<BrowserEvent>,
    /// CDP sessions of the hidden pages that read and write a workspace
    /// login's `localStorage`; their requests are answered, not screened.
    blank_pages: std::sync::Mutex<std::collections::HashSet<String>>,
    /// Where each session's recording goes, once the Host names it.
    timeline: std::sync::OnceLock<Arc<super::timeline::Timeline>>,
    /// Finished downloads, by guid, still being given the page's name: not
    /// listed until then. One whose rename failed lists under its guid.
    renaming: Arc<std::sync::Mutex<HashSet<String>>>,
    /// Opens the sign-in window, once the Host names it.
    signin_window: std::sync::OnceLock<super::engine::SignInFn>,
    /// The site the open sign-in window signs in to.
    signin_site: std::sync::Mutex<Option<String>>,
    /// The browser the open sign-in window is.
    signin_browser: std::sync::Mutex<Option<String>>,
    /// Whether the open sign-in window finishes by itself.
    signin_auto: std::sync::atomic::AtomicBool,
    /// Serializes every read-and-write of the shared jar.
    jar_lock: tokio::sync::Mutex<()>,
    /// While the sign-in window is open: what ends it, on Done or Cancel.
    signin: std::sync::Mutex<Option<Option<tokio::sync::oneshot::Sender<SignInEnd>>>>,
}

impl BrowserService {
    /// Load the persisted tabs (all discarded) and follow the engine.
    pub async fn start(
        engine: Arc<EngineManager>,
        db: DatabaseConnection,
        snapshot: Option<Snapshot>,
    ) -> Result<Arc<Self>, sea_orm::DbErr> {
        let tabs = store::load(&db)
            .await?
            .into_iter()
            .map(|record| {
                let info = TabInfo {
                    discarded: true,
                    ..info_of(record)
                };
                (info.id.clone(), Tab { info, live: None })
            })
            .collect();
        let state = engine.state();
        let service = Arc::new_cyclic(|me| BrowserService {
            me: me.clone(),
            engine,
            snapshot: snapshot.map(Arc::new),
            db,
            inner: Mutex::new(Inner {
                tabs,
                generation: 0,
                cdp: None,
                contexts: HashMap::new(),
                shared_context: None,
                shared_restored: false,
                identity: None,
                restored: HashSet::new(),
                kept_sites: HashMap::new(),
                save_pending: false,
                ui: HashMap::new(),
                next_ui: 0,
                saving: HashMap::new(),
                consoles: HashMap::new(),
                typed: HashMap::new(),
                networks: HashMap::new(),
                helpers: HashMap::new(),
                picks: HashMap::new(),
                recordings: HashMap::new(),
                reloads: HashMap::new(),
            }),
            sites: std::sync::Mutex::new(Sites {
                managed: policy::read_managed_policy(&policy::managed_policy_path())
                    .map(|p| p.host_rules)
                    .unwrap_or_default(),
                ..Sites::default()
            }),
            usage: std::sync::Mutex::new(Usage {
                viewers: HashMap::new(),
                last_used: HashMap::new(),
                agent_at: HashMap::new(),
                frozen: std::collections::HashSet::new(),
                shown: std::collections::HashSet::new(),
                active_at: tokio::time::Instant::now(),
                refuse: None,
                working_lanes: HashSet::new(),
                background: false,
            }),
            events: broadcast::channel(EVENT_BUFFER).0,
            blank_pages: std::sync::Mutex::new(std::collections::HashSet::new()),
            timeline: std::sync::OnceLock::new(),
            renaming: Arc::default(),
            signin_window: std::sync::OnceLock::new(),
            jar_lock: tokio::sync::Mutex::new(()),
            signin_site: std::sync::Mutex::new(None),
            signin_browser: std::sync::Mutex::new(None),
            signin_auto: std::sync::atomic::AtomicBool::new(false),
            signin: std::sync::Mutex::new(None),
        });
        tokio::spawn(follow_engine(Arc::downgrade(&service), state));
        tokio::spawn(govern(Arc::downgrade(&service)));
        tokio::spawn(keep_saving(Arc::downgrade(&service)));
        Ok(service)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<BrowserEvent> {
        self.events.subscribe()
    }

    pub fn engine(&self) -> &Arc<EngineManager> {
        &self.engine
    }

    /// Tabs in each owner's order; only `session_id`'s when given.
    pub async fn list(&self, session_id: Option<&str>) -> Vec<TabInfo> {
        let inner = self.inner.lock().await;
        let mut tabs: Vec<TabInfo> = inner
            .tabs
            .values()
            .map(|t| t.info.clone())
            .filter(|t| match (session_id, &t.owner) {
                (None, _) => true,
                (Some(id), TabOwner::Session { session_id }) => id == session_id,
                (Some(_), _) => false,
            })
            .collect();
        tabs.sort_by(|a, b| {
            (owner_key(&a.owner), a.position).cmp(&(owner_key(&b.owner), b.position))
        });
        tabs
    }

    pub async fn tab(&self, tab_id: &str) -> Option<TabInfo> {
        self.inner
            .lock()
            .await
            .tabs
            .get(tab_id)
            .map(|t| t.info.clone())
    }

    /// Open a tab for `owner`, at `url` or blank.
    pub async fn open(&self, owner: TabOwner, url: Option<&str>) -> Result<TabInfo, BrowserError> {
        let url = url.map(check_url).transpose()?;
        self.wake().await;
        let session_tabs = crate::settings::browser_session_tabs(&self.db).await;
        let mut inner = self.inner.lock().await;
        self.room_for_tab(&inner, &owner, session_tabs)?;
        let cdp = self.cdp_locked(&mut inner).await?;
        let live = self.create_target(&cdp, &mut inner, &owner).await?;
        if let Some(url) = &url {
            start_navigation(&cdp, &live.session_id, url);
        }
        let url = url.unwrap_or_else(|| "about:blank".into());
        Ok(self.add_tab(&mut inner, owner, url, live).await)
    }

    /// Record a new loaded tab and tell clients.
    async fn add_tab(
        &self,
        inner: &mut Inner,
        owner: TabOwner,
        url: String,
        live: Live,
    ) -> TabInfo {
        let position = store::next_position(&self.db, &owner).await.unwrap_or(0);
        let info = TabInfo {
            id: uuid::Uuid::new_v4().to_string(),
            owner,
            url,
            title: String::new(),
            position,
            loading: false,
            discarded: false,
            crashed: false,
            reload_on_save: false,
            preview: None,
        };
        if let Err(e) = store::insert(&self.db, &record_of(&info)).await {
            tracing::warn!(error = %e, "could not save a browser tab");
        }
        inner.tabs.insert(
            info.id.clone(),
            Tab {
                info: info.clone(),
                live: Some(live),
            },
        );
        self.emit(BrowserEvent::Tab(info.clone()));
        info
    }

    /// Print tab `tab_id` to a PDF in its owner's downloads folder (design
    /// 7.7); the file's name.
    pub async fn print(&self, tab_id: &str) -> Result<String, BrowserError> {
        let (cdp, session) = self.session(tab_id).await?;
        let info = self.tab(tab_id).await.ok_or_else(|| not_found(tab_id))?;
        let dir = saving::folder_for(&self.db, &info.owner)
            .await
            .ok_or_else(|| BrowserError {
                code: "tab_not_found",
                message: "This tab's session is gone".into(),
            })?;
        let reply = cdp
            .call(
                "Page.printToPDF",
                json!({ "transferMode": "ReturnAsStream", "printBackground": true }),
                Some(&session),
            )
            .await?;
        let stream = reply["stream"].as_str().unwrap_or_default().to_string();
        let written = async {
            let mut pdf = Vec::new();
            loop {
                let chunk = cdp
                    .call(
                        "IO.read",
                        json!({ "handle": stream, "size": PDF_CHUNK }),
                        Some(&session),
                    )
                    .await?;
                let data = chunk["data"].as_str().unwrap_or_default();
                if chunk["base64Encoded"].as_bool() == Some(true) {
                    use base64::Engine as _;
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(data)
                        .map_err(|e| engine_error(e.to_string()))?;
                    pdf.extend_from_slice(&bytes);
                } else {
                    pdf.extend_from_slice(data.as_bytes());
                }
                if pdf.len() > MAX_PDF {
                    return Err(BrowserError {
                        code: "page_too_large",
                        message: "This page makes a PDF over 200 MB".into(),
                    });
                }
                if chunk["eof"].as_bool() != Some(false) {
                    return Ok(pdf);
                }
            }
        }
        .await;
        // The stream is the page's: read and closed through its session.
        let _ = cdp
            .call("IO.close", json!({ "handle": stream }), Some(&session))
            .await;
        let pdf = written?;
        let saved = async {
            tokio::fs::create_dir_all(&dir).await?;
            if let Some(worktree) = saving::worktree_of_default(&dir) {
                crate::commands::folder_links::add_to_git_exclude(worktree, ".zwiim/").await;
            }
            let path = saving::free_name(&dir, &format!("{}.pdf", pdf_title(&info)));
            tokio::fs::write(&path, &pdf).await?;
            Ok::<_, std::io::Error>(path)
        }
        .await
        .map_err(|e| engine_error(format!("could not save the PDF: {e}")))?;
        Ok(saved
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default())
    }

    /// Drop `files` on tab `tab_id` at `(x, y)` in the page's CSS pixels, as
    /// a person dragging them there (design 7.6).
    pub async fn drop_files(
        &self,
        tab_id: &str,
        x: f64,
        y: f64,
        files: &[std::path::PathBuf],
    ) -> Result<(), BrowserError> {
        let (cdp, session) = self.session(tab_id).await?;
        self.acted(tab_id, Actor::Person).await;
        self.wake().await;
        // Copy: the page receives the files, the workspace keeps them.
        let data = json!({ "items": [], "files": files, "dragOperationsMask": 1 });
        for kind in ["dragEnter", "dragOver", "drop"] {
            cdp.call(
                "Input.dispatchDragEvent",
                json!({ "type": kind, "x": x, "y": y, "data": data }),
                Some(&session),
            )
            .await?;
        }
        Ok(())
    }

    /// Show session `session_id`'s new dev server on loopback `port` in one of
    /// its tabs, by [`dev_servers::choose`] (design 10.5).
    pub async fn show_dev_server(&self, session_id: &str, port: u16) {
        let origin = format!("http://localhost:{port}");
        let tabs = self.list(Some(session_id)).await;
        let mut stopped = std::collections::HashSet::new();
        for tab in &tabs {
            let Some(other) = url::Url::parse(&tab.url)
                .ok()
                .and_then(|u| super::listener::loopback_port(&u.origin().ascii_serialization()))
            else {
                continue;
            };
            if other != port && !dev_servers::is_up(other).await {
                stopped.insert(tab.id.clone());
            }
        }
        let choice = dev_servers::choose(&tabs, &origin, &stopped);
        tracing::info!(session_id, port, ?choice, "a session's dev server started");
        let shown = match choice {
            dev_servers::Choice::Reload(tab) => {
                self.navigate(&tab, Navigation::Reload).await.map(drop)
            }
            dev_servers::Choice::Navigate(tab) => self
                .navigate(&tab, Navigation::Url(format!("{origin}/")))
                .await
                .map(drop),
            dev_servers::Choice::Open => {
                let owner = TabOwner::Session {
                    session_id: session_id.to_string(),
                };
                self.open(owner, Some(&format!("{origin}/")))
                    .await
                    .map(|tab| {
                        self.usage_mut().shown.insert(tab.id);
                    })
            }
            dev_servers::Choice::Leave => Ok(()),
        };
        if let Err(e) = shown {
            tracing::warn!(
                session_id,
                port,
                code = e.code,
                "could not show a dev server"
            );
        }
    }

    pub async fn close(&self, tab_id: &str) -> Result<(), BrowserError> {
        let mut inner = self.inner.lock().await;
        let tab = inner.tabs.remove(tab_id).ok_or_else(|| not_found(tab_id))?;
        if let Some(live) = &tab.live {
            self.sites_mut().tabs.remove(&live.session_id);
        }
        self.forget_usage(tab_id);
        inner.consoles.remove(tab_id);
        inner.typed.remove(tab_id);
        inner.networks.remove(tab_id);
        inner.helpers.remove(tab_id);
        inner.reloads.remove(tab_id);
        inner.recordings.remove(tab_id);
        self.drop_ui_locked(&mut inner, |r| r.tab_id == tab_id);
        if let (Some(live), Some(cdp)) = (&tab.live, &inner.cdp) {
            let _ = cdp
                .call(
                    "Target.closeTarget",
                    json!({ "targetId": live.target_id }),
                    None,
                )
                .await;
        }
        drop(inner);
        if let Err(e) = store::remove(&self.db, tab_id).await {
            tracing::warn!(error = %e, "could not remove a browser tab");
        }
        self.save_jar(&tab.info.owner).await;
        self.emit(BrowserEvent::Removed {
            tab_id: tab_id.to_string(),
            owner: tab.info.owner,
        });
        Ok(())
    }

    /// Close every tab of a session that has ended, and drop its context.
    pub async fn close_session(&self, session_id: &str) {
        let ids: Vec<String> = self
            .list(Some(session_id))
            .await
            .into_iter()
            .map(|t| t.id)
            .collect();
        for id in ids {
            let _ = self.close(&id).await;
        }
        let mut inner = self.inner.lock().await;
        let owner = TabOwner::Session {
            session_id: session_id.to_string(),
        };
        inner.restored.remove(&owner);
        let removed = inner.contexts.remove(&owner);
        // The shared profile is everyone's: only an own context goes.
        let own = removed.filter(|ctx| Some(ctx) != inner.shared_context.as_ref());
        if let (Some(ctx), Some(cdp)) = (own, inner.cdp.clone()) {
            let _ = cdp
                .call(
                    "Target.disposeBrowserContext",
                    json!({ "browserContextId": ctx }),
                    None,
                )
                .await;
        }
    }

    pub async fn navigate(&self, tab_id: &str, to: Navigation) -> Result<TabInfo, BrowserError> {
        self.wake().await;
        let target_url = match &to {
            Navigation::Url(url) => Some(check_url(url)?),
            _ => None,
        };
        let mut inner = self.inner.lock().await;
        let tab = inner.tabs.get(tab_id).ok_or_else(|| not_found(tab_id))?;
        // A discarded tab comes back at the address asked for, or its own.
        if tab.live.is_none() {
            let url = target_url.unwrap_or_else(|| tab.info.url.clone());
            if matches!(to, Navigation::Stop) {
                return Ok(tab.info.clone());
            }
            return self.revive_locked(&mut inner, tab_id, &url).await;
        }
        let cdp = self.cdp_locked(&mut inner).await?;
        let tab = inner
            .tabs
            .get_mut(tab_id)
            .ok_or_else(|| not_found(tab_id))?;
        let session = tab
            .live
            .as_ref()
            .map(|l| l.session_id.clone())
            .unwrap_or_default();
        let s = Some(session.as_str());
        match to {
            Navigation::Url(_) => {
                let url = target_url.unwrap_or_default();
                start_navigation(&cdp, &session, &url);
            }
            Navigation::Reload => {
                tab.info.crashed = false;
                cdp.call("Page.reload", json!({}), s).await?;
            }
            Navigation::Stop => {
                cdp.call("Page.stopLoading", json!({}), s).await?;
            }
            Navigation::Back | Navigation::Forward => {
                let history = cdp.call("Page.getNavigationHistory", json!({}), s).await?;
                let current = history["currentIndex"].as_i64().unwrap_or(0);
                let step = if to == Navigation::Back { -1 } else { 1 };
                let entry = usize::try_from(current + step)
                    .ok()
                    .and_then(|i| history["entries"].get(i).cloned());
                if let Some(entry) = entry {
                    cdp.call(
                        "Page.navigateToHistoryEntry",
                        json!({ "entryId": entry["id"] }),
                        s,
                    )
                    .await?;
                }
            }
        }
        let tab = inner.tabs.get(tab_id).ok_or_else(|| not_found(tab_id))?;
        Ok(tab.info.clone())
    }

    /// Load a discarded tab again. A loaded tab is returned as is.
    pub async fn activate(&self, tab_id: &str) -> Result<TabInfo, BrowserError> {
        let mut inner = self.inner.lock().await;
        let tab = inner.tabs.get(tab_id).ok_or_else(|| not_found(tab_id))?;
        if tab.live.is_some() {
            return Ok(tab.info.clone());
        }
        let url = tab.info.url.clone();
        self.revive_locked(&mut inner, tab_id, &url).await
    }

    /// The tab's CDP session, loading it first if it was discarded. For the
    /// layers above (stream, agent tools), which must still go through the
    /// service's own checks first.
    pub async fn session(&self, tab_id: &str) -> Result<(Cdp, String), BrowserError> {
        self.activate(tab_id).await?;
        let mut inner = self.inner.lock().await;
        let cdp = self.cdp_locked(&mut inner).await?;
        let live = inner
            .tabs
            .get(tab_id)
            .and_then(|t| t.live.clone())
            .ok_or_else(|| not_found(tab_id))?;
        // Wanted again: a frozen tab wakes first.
        let frozen = {
            let mut usage = self.usage_mut();
            usage
                .last_used
                .insert(tab_id.to_string(), tokio::time::Instant::now());
            usage.frozen.remove(tab_id)
        };
        self.wake().await;
        if frozen {
            cdp.call(
                "Page.setWebLifecycleState",
                json!({ "state": "active" }),
                Some(&live.session_id),
            )
            .await?;
        }
        Ok((cdp, live.session_id))
    }

    async fn revive_locked(
        &self,
        inner: &mut Inner,
        tab_id: &str,
        url: &str,
    ) -> Result<TabInfo, BrowserError> {
        let cdp = self.cdp_locked(inner).await?;
        let owner = inner.tabs[tab_id].info.owner.clone();
        let live = self.create_target(&cdp, inner, &owner).await?;
        self.keep_preview(&cdp, inner, tab_id, &live).await;
        if url != "about:blank" {
            start_navigation(&cdp, &live.session_id, url);
        }
        let tab = inner
            .tabs
            .get_mut(tab_id)
            .ok_or_else(|| not_found(tab_id))?;
        tab.live = Some(live);
        tab.info.discarded = false;
        tab.info.crashed = false;
        tab.info.url = url.to_string();
        let info = tab.info.clone();
        if let Err(e) = store::set_discarded(&self.db, tab_id, false).await {
            tracing::warn!(error = %e, "could not save a browser tab");
        }
        self.emit(BrowserEvent::Tab(info.clone()));
        Ok(info)
    }

    /// The current engine's connection. A new generation means a new
    /// engine: contexts are gone and loaded tabs are opened again.
    async fn cdp_locked(&self, inner: &mut Inner) -> Result<Cdp, BrowserError> {
        let (cdp, generation) = self.engine.connect().await?;
        self.resync_locked(inner, cdp, generation).await
    }

    /// Adopt `cdp` of `generation`. Nothing to do if it is the one in use.
    async fn resync_locked(
        &self,
        inner: &mut Inner,
        cdp: Cdp,
        generation: u64,
    ) -> Result<Cdp, BrowserError> {
        if generation == inner.generation && inner.cdp.is_some() {
            return Ok(cdp);
        }
        inner.generation = generation;
        self.sites_mut().tabs.clear();
        self.drop_ui_locked(inner, |_| true);
        inner.contexts.clear();
        inner.shared_context = None;
        inner.shared_restored = false;
        inner.restored.clear();
        inner.kept_sites.clear();
        inner.cdp = Some(cdp.clone());
        // Subscribe before discovery, so no target event is missed.
        let events = cdp.subscribe();
        cdp.call(
            "Target.setDiscoverTargets",
            json!({ "discover": true }),
            None,
        )
        .await?;
        let version = cdp.call("Browser.getVersion", json!({}), None).await?;
        inner.identity = match version["userAgent"].as_str() {
            Some(ua) => Some(super::identity::read(&cdp, ua).await),
            None => None,
        };
        // Chrome's own profile runs on a mock keychain and holds nothing of
        // ours: what lingers in its default context goes.
        let contexts = cdp.call("Target.getBrowserContexts", json!({}), None).await?;
        if let Some(default) = contexts["defaultBrowserContextId"].as_str() {
            let cleared = cdp
                .call("Storage.clearCookies", json!({ "browserContextId": default }), None)
                .await;
            if let Err(e) = cleared {
                tracing::warn!(error = %e, "could not clear the engine's own profile");
            }
        }
        let created = cdp
            .call("Target.createBrowserContext", json!({ "disposeOnDetach": false }), None)
            .await?;
        let shared = created["browserContextId"].as_str().unwrap_or_default().to_string();
        inner.shared_context = Some(shared.clone());
        self.direct_downloads(&cdp, &TabOwner::Personal, &shared).await;
        inner.shared_restored = self.restore_shared(&cdp, &shared).await;
        tokio::spawn(pump(self.me.clone(), cdp.clone(), events, generation));

        let reopen: Vec<(String, String)> = inner
            .tabs
            .iter_mut()
            .filter_map(|(id, tab)| {
                let was_live = tab.live.take().is_some();
                was_live.then(|| (id.clone(), tab.info.url.clone()))
            })
            .collect();
        for (id, url) in reopen {
            let owner = inner.tabs[&id].info.owner.clone();
            match self.create_target(&cdp, inner, &owner).await {
                Ok(live) => {
                    self.keep_preview(&cdp, inner, &id, &live).await;
                    if url != "about:blank" {
                        start_navigation(&cdp, &live.session_id, &url);
                    }
                    if let Some(tab) = inner.tabs.get_mut(&id) {
                        tab.live = Some(live);
                        tab.info.crashed = false;
                    }
                }
                Err(e) => {
                    tracing::warn!(error = %e, "could not restore a browser tab");
                    self.discard_locked(inner, &id);
                }
            }
        }
        Ok(cdp)
    }

    async fn create_target(
        &self,
        cdp: &Cdp,
        inner: &mut Inner,
        owner: &TabOwner,
    ) -> Result<Live, BrowserError> {
        let context = match inner.contexts.get(owner) {
            Some(ctx) => ctx.clone(),
            None => match inner.shared_context.clone() {
                Some(shared) if self.shares_profile(owner).await => {
                    inner.contexts.insert(owner.clone(), shared.clone());
                    shared
                }
                _ => {
                    let created = cdp
                        .call(
                            "Target.createBrowserContext",
                            json!({ "disposeOnDetach": false }),
                            None,
                        )
                        .await?;
                    let ctx = created["browserContextId"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string();
                    inner.contexts.insert(owner.clone(), ctx.clone());
                    self.direct_downloads(cdp, owner, &ctx).await;
                    let restored = match owner {
                        TabOwner::Session { session_id } => {
                            match self.restore_login(cdp, &ctx, session_id).await {
                                Some(sites) => {
                                    inner.kept_sites.insert(owner.clone(), sites);
                                    true
                                }
                                None => false,
                            }
                        }
                        // The person's sign-in is in the shared profile.
                        TabOwner::Lane { site, .. } => {
                            let shared = inner.shared_context.clone();
                            self.restore_lane(cdp, &ctx, site, shared.as_deref()).await
                        }
                        TabOwner::Personal => false,
                    };
                    if restored {
                        inner.restored.insert(owner.clone());
                    }
                    ctx
                }
            },
        };
        let created = cdp
            .call(
                "Target.createTarget",
                // Each tab is its own (windowless) window: a second tab in a
                // window would be hidden behind the first, and full Chrome
                // sizes only a new window.
                json!({
                    "url": "about:blank",
                    "browserContextId": context,
                    "width": DEFAULT_WIDTH,
                    "height": DEFAULT_HEIGHT,
                    "newWindow": true,
                }),
                None,
            )
            .await?;
        let target_id = created["targetId"].as_str().unwrap_or_default().to_string();
        // Until someone acts on it, a tab's loads are its opener's: the
        // person's, or an agent's tool, which says so before it loads.
        let live = self
            .attach(cdp, inner, owner, target_id, Actor::Person)
            .await?;
        if matches!(owner, TabOwner::Lane { .. }) {
            super::stream::set_viewport(cdp, &live.session_id, &super::stream::ITEM_VIEWPORT)
                .await?;
        }
        Ok(live)
    }

    /// Attach to a page target and set it up as a tab's, its loads counted
    /// as `actor`'s until someone acts on it.
    async fn attach(
        &self,
        cdp: &Cdp,
        inner: &Inner,
        owner: &TabOwner,
        target_id: String,
        actor: Actor,
    ) -> Result<Live, BrowserError> {
        let attached = cdp
            .call(
                "Target.attachToTarget",
                json!({ "targetId": target_id, "flatten": true }),
                None,
            )
            .await?;
        let session_id = attached["sessionId"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let s = Some(session_id.as_str());
        self.sites_mut().tabs.insert(
            session_id.clone(),
            SiteTab {
                owner: owner.clone(),
                target_id: target_id.clone(),
                actor,
                refused: Vec::new(),
            },
        );
        cdp.call("Page.enable", json!({}), s).await?;
        // Pages only, so a site's sign-in reaches a person (design 9) and
        // the site policy sees every page load (design 13.2).
        cdp.call(
            "Fetch.enable",
            json!({
                "handleAuthRequests": true,
                "patterns": [{ "urlPattern": "*", "resourceType": "Document" }],
            }),
            s,
        )
        .await?;
        // A page's file input asks a person, not the Mac's own file dialog.
        cdp.call(
            "Page.setInterceptFileChooserDialog",
            json!({ "enabled": true }),
            s,
        )
        .await?;
        // A session tab's console, for its agent. Personal tabs go without:
        // pages can tell `Runtime` is on.
        if matches!(owner, TabOwner::Session { .. }) {
            cdp.call("Runtime.enable", json!({}), s).await?;
            cdp.call("Network.enable", json!({}), s).await?;
        }
        // The user agent always goes with the engine's client hints; with
        // none read, the engine's own is left as it is.
        if let Some(identity) = &inner.identity {
            cdp.call("Emulation.setUserAgentOverride", identity.desktop(), s)
                .await?;
        }
        tokio::spawn(helper::follow(
            self.me.clone(),
            cdp.clone(),
            session_id.clone(),
        ));
        Ok(Live {
            target_id,
            session_id,
        })
    }

    fn discard_locked(&self, inner: &mut Inner, tab_id: &str) {
        self.drop_ui_locked(inner, |r| r.tab_id == tab_id);
        // Its requests in flight will never finish.
        inner.networks.remove(tab_id);
        inner.helpers.remove(tab_id);
        let Some(tab) = inner.tabs.get_mut(tab_id) else {
            return;
        };
        if let Some(live) = tab.live.take() {
            self.sites_mut().tabs.remove(&live.session_id);
        }
        self.usage_mut().frozen.remove(tab_id);
        tab.info.discarded = true;
        tab.info.loading = false;
        let info = tab.info.clone();
        let db = self.db.clone();
        let id = tab_id.to_string();
        tokio::spawn(async move {
            let _ = store::set_discarded(&db, &id, true).await;
        });
        self.emit(BrowserEvent::Tab(info));
    }

    /// Tell clients what an agent is about to do.
    pub fn agent_action(&self, action: AgentAction) {
        self.emit(BrowserEvent::AgentAction(action));
    }

    fn emit(&self, event: BrowserEvent) {
        let _ = self.events.send(event);
    }

    /// Apply one engine event to the tab it names.
    async fn on_event(&self, generation: u64, event: Event) {
        let mut inner = self.inner.lock().await;
        if inner.generation != generation {
            return;
        }
        let p = &event.params;
        let by_target = |inner: &Inner, target: &str| {
            inner
                .tabs
                .iter()
                .find(|(_, t)| t.live.as_ref().is_some_and(|l| l.target_id == target))
                .map(|(id, _)| id.clone())
        };
        let by_session = |inner: &Inner, session: &str| {
            inner
                .tabs
                .iter()
                .find(|(_, t)| t.live.as_ref().is_some_and(|l| l.session_id == session))
                .map(|(id, _)| id.clone())
        };
        match event.method.as_str() {
            "Target.targetInfoChanged" => {
                let info = &p["targetInfo"];
                let Some(id) = by_target(&inner, info["targetId"].as_str().unwrap_or_default())
                else {
                    return;
                };
                let tab = inner.tabs.get_mut(&id).expect("found above");
                let url = info["url"].as_str().unwrap_or_default().to_string();
                let title = info["title"].as_str().unwrap_or_default().to_string();
                if tab.info.url == url && tab.info.title == title {
                    return;
                }
                tab.info.url = url;
                tab.info.title = title;
                let info = tab.info.clone();
                let db = self.db.clone();
                tokio::spawn(async move {
                    let _ = store::update_page(&db, &info.id, &info.url, &info.title).await;
                });
                self.emit(BrowserEvent::Tab(tab.info.clone()));
            }
            "Page.frameStartedLoading" | "Page.frameStoppedLoading" => {
                let Some(session) = event.session_id.as_deref() else {
                    return;
                };
                let Some(id) = by_session(&inner, session) else {
                    return;
                };
                let tab = inner.tabs.get_mut(&id).expect("found above");
                // Only the main frame, whose id is the target's.
                let main = tab.live.as_ref().map(|l| l.target_id.as_str());
                if p["frameId"].as_str() != main {
                    return;
                }
                let loading = event.method == "Page.frameStartedLoading";
                if tab.info.loading != loading {
                    tab.info.loading = loading;
                    self.emit(BrowserEvent::Tab(tab.info.clone()));
                }
                if !loading {
                    self.refresh_info(&inner, &id, generation);
                }
            }
            // Chromium reports a new title only when asked: `targetInfoChanged`
            // fires when the URL commits, not when the title changes.
            "Page.domContentEventFired"
            | "Page.loadEventFired"
            | "Page.navigatedWithinDocument" => {
                let Some(id) = event
                    .session_id
                    .as_deref()
                    .and_then(|s| by_session(&inner, s))
                else {
                    return;
                };
                self.refresh_info(&inner, &id, generation);
                // Sign-ins are saved soon after: the shared tabs' to the
                // shared jar, an own workspace's chat's to its login.
                let owner = &inner.tabs[&id].info.owner;
                let kept = !matches!(owner, TabOwner::Lane { .. });
                if kept && event.method == "Page.loadEventFired" {
                    self.schedule_save(&mut inner);
                }
            }
            // A page opened a window (`window.open`, `target=_blank`, an
            // OAuth popup): it becomes a tab of the opener's owner, in the
            // same context, so `window.opener` keeps working.
            "Target.targetCreated" => {
                let info = &p["targetInfo"];
                let target_id = info["targetId"].as_str().unwrap_or_default().to_string();
                let Some(opener) = info["openerId"].as_str().and_then(|o| by_target(&inner, o))
                else {
                    return;
                };
                if info["type"] != "page" || by_target(&inner, &target_id).is_some() {
                    return;
                }
                let (Some(cdp), owner) =
                    (inner.cdp.clone(), inner.tabs[&opener].info.owner.clone())
                else {
                    return;
                };
                let url = info["url"].as_str().unwrap_or("about:blank").to_string();
                // Past the tab caps the window is closed, and the opener's
                // next action tells the agent why.
                let session_tabs = crate::settings::browser_session_tabs(&self.db).await;
                if self.room_for_tab(&inner, &owner, session_tabs).is_err() {
                    let _ = cdp
                        .call("Target.closeTarget", json!({ "targetId": target_id }), None)
                        .await;
                    if let Some(live) = &inner.tabs[&opener].live {
                        self.refused(&live.session_id, &url, "too_many_tabs");
                    }
                    return;
                }
                // Whoever made the opener open it.
                let actor = inner.tabs[&opener]
                    .live
                    .as_ref()
                    .and_then(|l| self.sites_mut().tabs.get(&l.session_id).map(|t| t.actor))
                    .unwrap_or(Actor::Agent);
                match self.attach(&cdp, &inner, &owner, target_id, actor).await {
                    Ok(live) => {
                        self.add_tab(&mut inner, owner, url, live).await;
                    }
                    Err(e) => tracing::warn!(error = %e, "could not adopt a popup"),
                }
            }
            "Page.javascriptDialogOpening" => {
                let Some(id) = event
                    .session_id
                    .as_deref()
                    .and_then(|s| by_session(&inner, s))
                else {
                    return;
                };
                self.ask_locked(&mut inner, &id, ui::dialog_of(p));
            }
            // The pump already let it go on.
            "Fetch.requestPaused" => {
                // A new page in a frame ends a sign-in it was waiting on.
                let frame = p["frameId"].as_str().unwrap_or_default();
                if let Some(id) = by_session(&inner, &event.session_id.clone().unwrap_or_default())
                {
                    self.drop_ui_locked(&mut inner, |r| {
                        r.tab_id == id
                            && matches!(&r.kind, UiKind::Auth { frame_id, .. } if frame_id == frame)
                    });
                }
            }
            "Page.fileChooserOpened" => {
                let Some(id) = event
                    .session_id
                    .as_deref()
                    .and_then(|s| by_session(&inner, s))
                else {
                    return;
                };
                if let Some(kind) = ui::chooser_of(p, &inner.tabs[&id].info.url) {
                    self.ask_locked(&mut inner, &id, kind);
                }
            }
            "Fetch.authRequired" => {
                let Some(id) = event
                    .session_id
                    .as_deref()
                    .and_then(|s| by_session(&inner, s))
                else {
                    return;
                };
                self.ask_locked(&mut inner, &id, ui::auth_of(p));
            }
            // Answered here, by the page going away, or by another client of
            // the engine: whatever is still asked of that tab is done.
            "Page.javascriptDialogClosed" => {
                let Some(id) = event
                    .session_id
                    .as_deref()
                    .and_then(|s| by_session(&inner, s))
                else {
                    return;
                };
                self.drop_ui_locked(&mut inner, |r| {
                    r.tab_id == id && matches!(r.kind, UiKind::Dialog { .. })
                });
            }
            "Browser.downloadWillBegin" => {
                let name = p["suggestedFilename"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                let from = by_target(&inner, p["frameId"].as_str().unwrap_or_default());
                if let Some(tab_id) = from.clone() {
                    self.emit(BrowserEvent::Download {
                        tab_id,
                        name: name.clone(),
                    });
                }
                let progress = crate::downloads::global().begin(name.clone(), 1);
                let guid = p["guid"].as_str().unwrap_or_default().to_string();
                let owner = from
                    .as_ref()
                    .and_then(|id| inner.tabs.get(id))
                    .map(|t| t.info.owner.clone());
                inner.saving.insert(
                    guid,
                    Saving {
                        tab_id: from,
                        owner,
                        name,
                        progress,
                        received: 0,
                        sized: false,
                    },
                );
            }
            "Browser.downloadProgress" => {
                let guid = p["guid"].as_str().unwrap_or_default();
                match p["state"].as_str() {
                    Some("inProgress") => {
                        let Some(d) = inner.saving.get_mut(guid) else {
                            return;
                        };
                        let total = p["totalBytes"].as_u64().unwrap_or(0);
                        if !d.sized && total > 0 {
                            d.sized = true;
                            d.progress.file(Some(total));
                        }
                        let received = p["receivedBytes"].as_u64().unwrap_or(0);
                        d.progress.received(received.saturating_sub(d.received));
                        d.received = d.received.max(received);
                    }
                    // The engine saved it under its guid: give it the page's
                    // name, in its owner's folder. A context several owners
                    // share saves into the person's, so a chat's moves on.
                    Some("completed") => {
                        let Some(d) = inner.saving.remove(guid) else {
                            return;
                        };
                        let saved = std::path::PathBuf::from(p["filePath"].as_str().unwrap_or_default());
                        let guid = guid.to_string();
                        self.renaming.lock().unwrap().insert(guid.clone());
                        let renaming = self.renaming.clone();
                        let db = self.db.clone();
                        tokio::spawn(async move {
                            let folder = match &d.owner {
                                Some(owner) => saving::folder_for(&db, owner).await,
                                None => None,
                            };
                            let dir = folder.or_else(|| saved.parent().map(std::path::Path::to_path_buf));
                            if let Some(worktree) = dir.as_deref().and_then(saving::worktree_of_default) {
                                crate::commands::folder_links::add_to_git_exclude(worktree, ".zwiim/").await;
                            }
                            let _ = tokio::task::spawn_blocking(move || {
                                let Some(dir) = dir else {
                                    return;
                                };
                                match saving::save_as(&saved, &dir, &d.name) {
                                    Ok(named) => saving::quarantine(&named),
                                    Err(e) => {
                                        tracing::warn!(error = %e, "could not name a browser download");
                                        saving::quarantine(&saved);
                                    }
                                }
                                drop(d.progress);
                            })
                            .await;
                            renaming.lock().unwrap().remove(&guid);
                        });
                    }
                    // The engine removes what it had saved.
                    Some("canceled") => {
                        inner.saving.remove(guid);
                    }
                    _ => {}
                }
            }
            "Network.requestWillBeSent"
            | "Network.responseReceived"
            | "Network.loadingFinished"
            | "Network.loadingFailed" => {
                let Some(id) = event
                    .session_id
                    .as_deref()
                    .and_then(|s| by_session(&inner, s))
                else {
                    return;
                };
                let now = chrono::Utc::now().timestamp_millis();
                inner
                    .networks
                    .entry(id)
                    .or_default()
                    .on_event(&event.method, p, now);
            }
            "Runtime.executionContextCreated"
            | "Runtime.executionContextsCleared"
            | "Runtime.consoleAPICalled"
            | "Runtime.exceptionThrown" => {
                let Some(id) = event
                    .session_id
                    .as_deref()
                    .and_then(|s| by_session(&inner, s))
                else {
                    return;
                };
                let main = inner.tabs[&id].live.as_ref().map(|l| l.target_id.clone());
                let console = inner.consoles.entry(id).or_default();
                let at = chrono::Utc::now().timestamp_millis();
                let context_of = |console: &Console, context: &serde_json::Value| {
                    context
                        .as_i64()
                        .and_then(|c| console.contexts.get(&c).cloned())
                        .unwrap_or((false, None))
                };
                match event.method.as_str() {
                    "Runtime.executionContextCreated" => {
                        let context = &p["context"];
                        let top = context["auxData"]["isDefault"] == true
                            && context["auxData"]["frameId"].as_str() == main.as_deref();
                        let origin = console::cdp_context_origin(context["origin"].as_str());
                        if let Some(c) = context["id"].as_i64() {
                            console.contexts.insert(c, (top, origin));
                        }
                    }
                    // A new document.
                    "Runtime.executionContextsCleared" => {
                        console.ring.clear();
                        console.contexts.clear();
                    }
                    "Runtime.consoleAPICalled" => {
                        let (top, origin) = context_of(console, &p["executionContextId"]);
                        if let Some(line) = console::cdp_console_line(p, at, top, origin) {
                            console.ring.push(line, true);
                        }
                    }
                    _ => {
                        let context = &p["exceptionDetails"]["executionContextId"];
                        let (top, origin) = context_of(console, context);
                        if let Some(line) = console::cdp_exception_line(p, at, top, origin) {
                            console.ring.push(line, true);
                        }
                    }
                }
            }
            "Target.targetCrashed" => {
                let Some(id) = by_target(&inner, p["targetId"].as_str().unwrap_or_default()) else {
                    return;
                };
                self.drop_ui_locked(&mut inner, |r| r.tab_id == id);
                inner.networks.remove(&id);
                let tab = inner.tabs.get_mut(&id).expect("found above");
                tab.info.crashed = true;
                tab.info.loading = false;
                self.emit(BrowserEvent::Tab(tab.info.clone()));
            }
            "Target.targetDestroyed" => {
                // The page closed itself (`window.close()`); ours were
                // removed from `tabs` before their target went.
                let Some(id) = by_target(&inner, p["targetId"].as_str().unwrap_or_default()) else {
                    return;
                };
                self.drop_ui_locked(&mut inner, |r| r.tab_id == id);
                inner.reloads.remove(&id);
                inner.recordings.remove(&id);
                let tab = inner.tabs.remove(&id).expect("found above");
                let db = self.db.clone();
                let tab_id = id.clone();
                tokio::spawn(async move {
                    let _ = store::remove(&db, &tab_id).await;
                });
                self.emit(BrowserEvent::Removed {
                    tab_id: id,
                    owner: tab.info.owner,
                });
            }
            _ => {}
        }
    }

    /// Point the context `ctx` of `owner` at where its downloads go
    /// (design, decision 13), or refuse them when there is nowhere.
    async fn direct_downloads(&self, cdp: &Cdp, owner: &TabOwner, ctx: &str) {
        let params = match saving::folder_for(&self.db, owner).await {
            Some(dir) => {
                if let Some(worktree) = saving::worktree_of_default(&dir) {
                    let worktree = worktree.to_path_buf();
                    tokio::spawn(async move {
                        crate::commands::folder_links::add_to_git_exclude(&worktree, ".zwiim/").await;
                    });
                }
                json!({ "behavior": "allowAndName", "browserContextId": ctx,
                        "downloadPath": dir, "eventsEnabled": true })
            }
            None => json!({ "behavior": "deny", "browserContextId": ctx }),
        };
        if let Err(e) = cdp.call("Browser.setDownloadBehavior", params, None).await {
            tracing::warn!(error = %e, "could not set where browser downloads go");
        }
    }

    /// Set what `origin` may use in `owner`'s context (design, decision 12):
    /// each of `PERMISSIONS` granted when listed, denied otherwise. Refused
    /// (`shared_profile`) in the shared profile: a grant there would reach
    /// the person's own tabs and every other workspace.
    pub async fn set_permissions(
        &self,
        owner: &TabOwner,
        origin: &str,
        granted: &[String],
    ) -> Result<(), BrowserError> {
        let (cdp, ctx) = {
            let mut inner = self.inner.lock().await;
            let cdp = self.cdp_locked(&mut inner).await?;
            let ctx = inner.contexts.get(owner).cloned().ok_or_else(|| BrowserError {
                code: "tab_not_found",
                message: "no tab of this owner is loaded".into(),
            })?;
            if Some(&ctx) == inner.shared_context.as_ref() {
                return Err(BrowserError {
                    code: "shared_profile",
                    message: "This tab is in the browser profile the person's own tabs and every \
                              workspace share, so an agent can't change its site permissions. Ask \
                              the person: they can give this repository its own browser profile \
                              (Settings › Repository › Browser profile), where you can."
                        .into(),
                });
            }
            (cdp, ctx)
        };
        for name in PERMISSIONS {
            let setting = if granted.iter().any(|g| g == name) { "granted" } else { "denied" };
            cdp.call(
                "Browser.setPermission",
                json!({ "permission": { "name": name }, "setting": setting,
                        "origin": origin, "browserContextId": ctx }),
                None,
            )
            .await?;
        }
        Ok(())
    }

    /// What tab `tab_id` printed to its console, if it is a session tab.
    pub async fn console(&self, tab_id: &str, query: &ConsoleQuery) -> Option<ConsoleReadout> {
        let inner = self.inner.lock().await;
        let tab = inner.tabs.get(tab_id)?;
        let empty = Console::default();
        let console = inner.consoles.get(tab_id).unwrap_or(&empty);
        Some(console.ring.read(query, &tab.info.url, |_| true))
    }

    /// What tab `tab_id` fetched, if it is open.
    pub async fn network(&self, tab_id: &str, query: &NetworkQuery) -> Option<NetworkReadout> {
        let inner = self.inner.lock().await;
        let tab = inner.tabs.get(tab_id)?;
        let empty = NetworkRing::default();
        let ring = inner.networks.get(tab_id).unwrap_or(&empty);
        Some(ring.read(query, &tab.info.url))
    }

    /// How many of tab `tab_id`'s requests are still waiting on an answer.
    pub async fn network_busy(&self, tab_id: &str) -> usize {
        let inner = self.inner.lock().await;
        inner.networks.get(tab_id).map_or(0, NetworkRing::busy)
    }

    /// Tab `tab_id`'s downloads folder, none for a lane's, and the files
    /// finished in it, newest first.
    pub async fn downloads(
        &self,
        tab_id: &str,
    ) -> Result<(Option<std::path::PathBuf>, Vec<saving::SavedFile>), BrowserError> {
        let info = self.tab(tab_id).await.ok_or_else(|| not_found(tab_id))?;
        let Some(dir) = saving::folder_for(&self.db, &info.owner).await else {
            return Ok((None, Vec::new()));
        };
        let in_flight = self.in_flight().await;
        let listed = dir.clone();
        let files = tokio::task::spawn_blocking(move || saving::list(&listed, &in_flight))
            .await
            .unwrap_or_default();
        Ok((Some(dir), files))
    }

    /// Guids of the downloads not finished and named yet.
    async fn in_flight(&self) -> HashSet<String> {
        let mut guids: HashSet<String> = self.inner.lock().await.saving.keys().cloned().collect();
        guids.extend(self.renaming.lock().unwrap().iter().cloned());
        guids
    }

    /// Where `owner`'s browser files go: its downloads folder.
    pub async fn files_folder(&self, owner: &TabOwner) -> Option<std::path::PathBuf> {
        saving::folder_for(&self.db, owner).await
    }

    /// Whether the person lets agents type passwords on any site.
    pub async fn agent_passwords(&self) -> bool {
        crate::settings::browser_agent_passwords(&self.db).await
    }

    /// Whether a tab is attached on engine session `session`.
    pub async fn has_session(&self, session: &str) -> bool {
        let inner = self.inner.lock().await;
        tab_on(&inner, session).is_some()
    }

    /// The page helper is in the new document of the tab on `session`.
    /// Picks the old document waited on are gone with it.
    pub async fn helper_ready(&self, session: &str, context: i64) {
        let mut inner = self.inner.lock().await;
        let Some(id) = tab_on(&inner, session) else {
            return;
        };
        inner.helpers.insert(id.clone(), context);
        self.drop_ui_locked(&mut inner, |r| r.tab_id == id && r.kind.is_pick());
        // A recording follows the person to each new page.
        let url = inner.tabs[&id].info.url.clone();
        let Some(recording) = inner.recordings.get_mut(&id) else {
            return;
        };
        if recording.navigated(&url) {
            self.emit_recorded(&inner, &id);
        }
        if let Some(cdp) = inner.cdp.clone() {
            let session = session.to_string();
            tokio::spawn(async move {
                arm_recorder(&cdp, &session, context, true).await;
            });
        }
    }

    /// Start recording what the person does in their tab `tab_id`.
    pub async fn record_start(&self, tab_id: &str) -> Result<(), BrowserError> {
        let (cdp, session, context) = {
            let mut inner = self.inner.lock().await;
            let tab = inner.tabs.get(tab_id).ok_or_else(|| not_found(tab_id))?;
            if tab.info.owner != TabOwner::Personal {
                return Err(BrowserError {
                    code: "not_personal",
                    message: "Only a tab of your own can record".into(),
                });
            }
            if inner.recordings.contains_key(tab_id) {
                return Err(BrowserError {
                    code: "already_recording",
                    message: "This tab is already recording".into(),
                });
            }
            let url = tab.info.url.clone();
            let session = tab.live.as_ref().map(|l| l.session_id.clone());
            inner.recordings.insert(
                tab_id.to_string(),
                super::recording::Recording::new(tab_id, &url),
            );
            (inner.cdp.clone(), session, inner.helpers.get(tab_id).copied())
        };
        // A page not loaded yet is armed when its helper is ready.
        if let (Some(cdp), Some(session), Some(context)) = (cdp, session, context) {
            arm_recorder(&cdp, &session, context, true).await;
        }
        Ok(())
    }

    /// Stop recording tab `tab_id` and hand back what the person did.
    pub async fn record_stop(
        &self,
        tab_id: &str,
    ) -> Result<super::recording::Recording, BrowserError> {
        let (recording, cdp, session, context) = {
            let mut inner = self.inner.lock().await;
            let recording = inner
                .recordings
                .remove(tab_id)
                .ok_or_else(|| BrowserError {
                    code: "not_recording",
                    message: "This tab is not recording".into(),
                })?;
            let session = inner
                .tabs
                .get(tab_id)
                .and_then(|t| t.live.as_ref())
                .map(|l| l.session_id.clone());
            (
                recording,
                inner.cdp.clone(),
                session,
                inner.helpers.get(tab_id).copied(),
            )
        };
        if let (Some(cdp), Some(session), Some(context)) = (cdp, session, context) {
            arm_recorder(&cdp, &session, context, false).await;
        }
        Ok(recording)
    }

    fn emit_recorded(&self, inner: &Inner, tab_id: &str) {
        let (Some(recording), Some(tab)) = (inner.recordings.get(tab_id), inner.tabs.get(tab_id))
        else {
            return;
        };
        if let Some(last) = recording.steps.last() {
            self.emit(BrowserEvent::Recorded {
                tab_id: tab_id.to_string(),
                owner: tab.info.owner.clone(),
                count: recording.steps.len(),
                last: last.clone(),
            });
        }
    }

    /// Highlight `query` in tab `tab_id` and move to its next match (the one
    /// before with `backwards`); an empty query clears it. `(matches,
    /// current)`, `current` counting from 1, 0 with no match.
    pub async fn find(
        &self,
        tab_id: &str,
        query: &str,
        backwards: bool,
    ) -> Result<(u32, u32), BrowserError> {
        let (cdp, session, context) = {
            let inner = self.inner.lock().await;
            let tab = inner.tabs.get(tab_id).ok_or_else(|| not_found(tab_id))?;
            let live = tab.live.as_ref().ok_or_else(|| BrowserError {
                code: "page_not_ready",
                message: "The page is not loaded yet".into(),
            })?;
            let context = inner.helpers.get(tab_id).copied();
            (inner.cdp.clone(), live.session_id.clone(), context)
        };
        let (Some(cdp), Some(context)) = (cdp, context) else {
            return Err(BrowserError {
                code: "page_not_ready",
                message: "The page is not loaded yet".into(),
            });
        };
        let reply = cdp
            .call(
                "Runtime.evaluate",
                json!({
                    "expression": helper::find_expression(query, backwards),
                    "contextId": context,
                    "returnByValue": true,
                }),
                Some(&session),
            )
            .await?;
        let found: serde_json::Value = reply["result"]["value"]
            .as_str()
            .and_then(|raw| serde_json::from_str(raw).ok())
            .unwrap_or_default();
        let count = |key: &str| found[key].as_u64().unwrap_or(0).min(u32::MAX.into()) as u32;
        Ok((count("matches"), count("current")))
    }

    /// Let the person point at an element of `tab_id`'s page (design 10.6).
    /// Returns once the picker is armed; the outcome is a
    /// [`BrowserEvent::Picked`] once they click an element, call it off, the
    /// page goes, or after [`PICK_TIMEOUT`]. A pick replaces the tab's
    /// earlier one, which then ends without an event.
    pub async fn pick(&self, tab_id: &str) -> Result<(), BrowserError> {
        let not_ready = || BrowserError {
            code: "page_not_ready",
            message: "The page is not loaded yet".into(),
        };
        let token = format!("pick-{}", uuid::Uuid::new_v4().simple());
        let (cdp, session, context) = {
            let mut inner = self.inner.lock().await;
            let tab = inner.tabs.get(tab_id).ok_or_else(|| not_found(tab_id))?;
            let session = tab.live.as_ref().ok_or_else(not_ready)?.session_id.clone();
            let context = *inner.helpers.get(tab_id).ok_or_else(not_ready)?;
            let cdp = inner.cdp.clone().ok_or_else(not_ready)?;
            inner.picks.insert(tab_id.to_string(), token.clone());
            (cdp, session, context)
        };
        let armed = cdp
            .call(
                "Runtime.evaluate",
                json!({
                    "expression": handoff::arm_pick(&token),
                    "contextId": context,
                    "returnByValue": true,
                }),
                Some(&session),
            )
            .await;
        if !matches!(&armed, Ok(r) if r["result"]["value"] == "started") {
            let mut inner = self.inner.lock().await;
            if inner.picks.get(tab_id) == Some(&token) {
                inner.picks.remove(tab_id);
            }
            return Err(armed
                .err()
                .map(BrowserError::from)
                .unwrap_or_else(not_ready));
        }
        let me = self.me.clone();
        let tab_id = tab_id.to_string();
        tokio::spawn(async move {
            if let Some(me) = me.upgrade() {
                me.await_pick(tab_id, token, cdp, session, context).await;
            }
        });
        Ok(())
    }

    /// Reload session tab `tab_id` whenever files in its worktree change, or
    /// stop (design 10.5). A sleeping tab is left asleep.
    pub async fn set_reload_on_save(
        &self,
        tab_id: &str,
        on: bool,
    ) -> Result<TabInfo, BrowserError> {
        let owner = self
            .tab(tab_id)
            .await
            .ok_or_else(|| not_found(tab_id))?
            .owner;
        let watch = match (&owner, on) {
            (_, false) => None,
            (TabOwner::Personal | TabOwner::Lane { .. }, true) => {
                return Err(BrowserError {
                    code: "session_tab_only",
                    message: "Only a chat's tab follows its worktree".into(),
                })
            }
            (TabOwner::Session { session_id }, true) => {
                let root = saving::worktree_of(&self.db, session_id)
                    .await
                    .ok_or_else(|| not_found(tab_id))?;
                let me = self.me.clone();
                let id = tab_id.to_string();
                let watch = super::reload::watch(root, move || {
                    let (me, id) = (me.clone(), id.clone());
                    tokio::spawn(async move {
                        let Some(me) = me.upgrade() else { return };
                        if me.tab(&id).await.is_some_and(|t| !t.discarded) {
                            if let Err(e) = me.navigate(&id, Navigation::Reload).await {
                                tracing::debug!(code = e.code, "[browser] reload on save");
                            }
                        }
                    });
                })
                .map_err(|e| BrowserError {
                    code: "engine_error",
                    message: format!("could not watch the worktree: {e}"),
                })?;
                Some(watch)
            }
        };
        let mut inner = self.inner.lock().await;
        // The tab may have closed while the watch started.
        let tab = inner
            .tabs
            .get_mut(tab_id)
            .ok_or_else(|| not_found(tab_id))?;
        tab.info.reload_on_save = on;
        let info = tab.info.clone();
        match watch {
            Some(watch) => inner.reloads.insert(tab_id.to_string(), watch),
            None => inner.reloads.remove(tab_id),
        };
        drop(inner);
        self.emit(BrowserEvent::Tab(info.clone()));
        Ok(info)
    }

    /// Preview tab `tab_id` as device `preview` (design 7.7), or as a desktop
    /// page again with None. A sleeping tab takes it when it wakes.
    pub async fn set_preview(
        &self,
        tab_id: &str,
        preview: Option<&str>,
    ) -> Result<TabInfo, BrowserError> {
        let device = match preview {
            Some(id) => Some(preview::find(id).ok_or_else(|| BrowserError {
                code: "unknown_preview",
                message: format!("No device {id} to preview as"),
            })?),
            None => None,
        };
        let mut inner = self.inner.lock().await;
        let identity = inner.identity.clone();
        let cdp = inner.cdp.clone();
        let tab = inner
            .tabs
            .get_mut(tab_id)
            .ok_or_else(|| not_found(tab_id))?;
        tab.info.preview = device.map(|d| d.id.to_string());
        let info = tab.info.clone();
        let live = tab.live.clone();
        drop(inner);
        if let (Some(cdp), Some(live)) = (cdp, live) {
            preview::apply(&cdp, &live.session_id, device, identity.as_ref()).await?;
        }
        self.emit(BrowserEvent::Tab(info.clone()));
        Ok(info)
    }

    /// Give a tab that just went live again the device it is previewed as.
    async fn keep_preview(&self, cdp: &Cdp, inner: &Inner, tab_id: &str, live: &Live) {
        let device = inner
            .tabs
            .get(tab_id)
            .and_then(|t| t.info.preview.as_deref())
            .and_then(preview::find);
        if let Some(device) = device {
            let identity = inner.identity.as_ref();
            if let Err(e) = preview::apply(cdp, &live.session_id, Some(device), identity).await {
                tracing::debug!(code = e.code, "[browser] preview");
            }
        }
    }

    /// Call off `tab_id`'s element pick, if one is under way.
    pub async fn pick_cancel(&self, tab_id: &str) -> Result<(), BrowserError> {
        let (cdp, session, context, token) = {
            let inner = self.inner.lock().await;
            let tab = inner.tabs.get(tab_id).ok_or_else(|| not_found(tab_id))?;
            let (Some(token), Some(live), Some(context), Some(cdp)) = (
                inner.picks.get(tab_id).cloned(),
                tab.live.as_ref(),
                inner.helpers.get(tab_id).copied(),
                inner.cdp.clone(),
            ) else {
                return Ok(());
            };
            (cdp, live.session_id.clone(), context, token)
        };
        // The cancellation lands in the pick's own inbox, so its waiter
        // reports it; a page already gone has nothing left to stop.
        let _ = cdp
            .call(
                "Runtime.evaluate",
                json!({
                    "expression": handoff::cancel_pick(&token),
                    "contextId": context,
                    "returnByValue": true,
                }),
                Some(&session),
            )
            .await;
        Ok(())
    }

    /// Wait for pick `token`'s report, then say how it ended.
    async fn await_pick(
        &self,
        tab_id: String,
        token: String,
        cdp: Cdp,
        session: String,
        context: i64,
    ) {
        let deadline = tokio::time::Instant::now() + PICK_TIMEOUT;
        let current = |inner: &Inner| inner.picks.get(&tab_id) == Some(&token);
        let mut timed_out = false;
        let handoff = loop {
            if !current(&*self.inner.lock().await) {
                return;
            }
            if tokio::time::Instant::now() >= deadline {
                timed_out = true;
                break None;
            }
            let reply = cdp
                .call(
                    "Runtime.evaluate",
                    json!({
                        "expression": handoff::wait_for_pick(),
                        "contextId": context,
                        "awaitPromise": true,
                        "returnByValue": true,
                    }),
                    Some(&session),
                )
                .await;
            // An error is the document gone, and the picker with it.
            let Ok(reply) = reply else { break None };
            if reply.get("exceptionDetails").is_some() {
                break None;
            }
            let raw = reply["result"]["value"].as_str().unwrap_or_default();
            match handoff::pick_from_envelope(raw) {
                Some(report) if report.id() == token => {
                    break match report {
                        PickReport::Cancelled { .. } => None,
                        PickReport::Picked(element) => Some(handoff::element_handoff(&element)),
                    };
                }
                _ => continue,
            }
        };
        if timed_out {
            let _ = cdp
                .call(
                    "Runtime.evaluate",
                    json!({
                        "expression": handoff::stop_pick_call(&token),
                        "contextId": context,
                        "returnByValue": true,
                    }),
                    Some(&session),
                )
                .await;
        }
        let owner = {
            let mut inner = self.inner.lock().await;
            if !current(&inner) {
                return;
            }
            inner.picks.remove(&tab_id);
            inner.tabs.get(&tab_id).map(|t| t.info.owner.clone())
        };
        if let Some(owner) = owner {
            self.emit(BrowserEvent::Picked {
                tab_id,
                owner,
                handoff,
            });
        }
    }

    /// What the page helper of the tab on `session` reported.
    pub async fn helper_said(&self, session: &str, context: i64, messages: Vec<HelperMessage>) {
        let mut inner = self.inner.lock().await;
        let Some(id) = tab_on(&inner, session) else {
            return;
        };
        if inner.helpers.get(&id) != Some(&context) {
            return;
        }
        for message in messages {
            match message {
                HelperMessage::Menu {
                    x,
                    y,
                    link_url,
                    image_url,
                    selection,
                    editable,
                } => self.emit(BrowserEvent::Menu(PageMenu {
                    tab_id: id.clone(),
                    x,
                    y,
                    link_url,
                    image_url,
                    selection,
                    editable,
                })),
                HelperMessage::Title => {
                    let generation = inner.generation;
                    self.refresh_info(&inner, &id, generation);
                }
                HelperMessage::Step(step) => {
                    let kept = inner
                        .recordings
                        .get_mut(&id)
                        .is_some_and(|recording| recording.push(step));
                    if kept {
                        self.emit_recorded(&inner, &id);
                    }
                }
                HelperMessage::Select {
                    id: element,
                    options,
                    at,
                } => {
                    self.drop_ui_locked(&mut inner, |r| r.tab_id == id && r.kind.is_pick());
                    let kind = UiKind::Select {
                        options,
                        at,
                        context,
                        element,
                    };
                    self.ask_locked(&mut inner, &id, kind);
                }
                HelperMessage::Date {
                    id: element,
                    input_type,
                    value,
                    min,
                    max,
                    at,
                } => {
                    self.drop_ui_locked(&mut inner, |r| r.tab_id == id && r.kind.is_pick());
                    let kind = UiKind::Date {
                        input_type,
                        value,
                        min,
                        max,
                        at,
                        context,
                        element,
                    };
                    self.ask_locked(&mut inner, &id, kind);
                }
            }
        }
    }

    /// The lanes whose item is working now (automation spec 15.4): memory
    /// pressure never takes their tabs.
    pub fn set_working_lanes(&self, lanes: HashSet<TabOwner>) {
        self.usage_mut().working_lanes = lanes;
    }

    fn usage_mut(&self) -> std::sync::MutexGuard<'_, Usage> {
        self.usage.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn forget_usage(&self, tab_id: &str) {
        let mut usage = self.usage_mut();
        usage.viewers.remove(tab_id);
        usage.last_used.remove(tab_id);
        usage.agent_at.remove(tab_id);
        usage.frozen.remove(tab_id);
        usage.shown.remove(tab_id);
    }

    /// The tab the Host opened for session `session_id`'s dev server at
    /// `url`'s origin, while its agent has not used it: the agent's own open
    /// of that server takes it rather than adding a second tab.
    pub async fn dev_server_tab(&self, session_id: &str, url: &str) -> Option<String> {
        let origin = dev_servers::origin_of(url)?;
        let tabs = self.list(Some(session_id)).await;
        let usage = self.usage_mut();
        tabs.into_iter()
            .find(|t| {
                usage.shown.contains(&t.id)
                    && dev_servers::origin_of(&t.url).as_deref() == Some(origin.as_str())
            })
            .map(|t| t.id)
    }

    /// Someone is using the browser: out of the background priority at once
    /// rather than at the next check (design 11.4).
    async fn wake(&self) {
        let was_background = {
            let mut usage = self.usage_mut();
            usage.active_at = tokio::time::Instant::now();
            std::mem::replace(&mut usage.background, false)
        };
        #[cfg(target_os = "macos")]
        if was_background {
            if let Some(pid) = self.engine.pid().await {
                let _ = tokio::task::spawn_blocking(move || {
                    governor::sys::set_priority(pid, super::engine::launch::ENGINE_NICE, false)
                })
                .await;
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = was_background;
    }

    /// A viewer started (`on`) or stopped watching tab `tab_id`.
    pub fn viewing(&self, tab_id: &str, on: bool) {
        let mut usage = self.usage_mut();
        let now = tokio::time::Instant::now();
        let viewers = usage.viewers.entry(tab_id.to_string()).or_default();
        *viewers = if on {
            *viewers + 1
        } else {
            viewers.saturating_sub(1)
        };
        if *viewers == 0 {
            usage.viewers.remove(tab_id);
        }
        usage.last_used.insert(tab_id.to_string(), now);
        usage.active_at = now;
    }

    /// An agent used tab `tab_id` through its browser tools; clients are
    /// told, to show the tab it works in.
    pub fn agent_used(&self, tab_id: &str) {
        {
            let mut usage = self.usage_mut();
            let now = tokio::time::Instant::now();
            usage.agent_at.insert(tab_id.to_string(), now);
            usage.last_used.insert(tab_id.to_string(), now);
            usage.shown.remove(tab_id);
            usage.active_at = now;
        }
        self.emit(BrowserEvent::AgentWorking {
            tab_id: tab_id.to_string(),
        });
    }

    /// Whether `owner` may open another tab: within its own cap, a session
    /// holding at most `session_tabs` and the person or a lane at most
    /// [`governor::MAX_TABS`], and while the governor is not refusing new tabs
    /// (design 11.2, 11.3). Tabs other owners hold count only toward the
    /// generous [`governor::MAX_TABS_IN_ALL`] safety ceiling; the memory
    /// budget is what bounds the browser as a whole.
    fn room_for_tab(
        &self,
        inner: &Inner,
        owner: &TabOwner,
        session_tabs: usize,
    ) -> Result<(), BrowserError> {
        let cap = match owner {
            TabOwner::Session { .. } => session_tabs,
            TabOwner::Personal | TabOwner::Lane { .. } => governor::MAX_TABS,
        };
        let mine = inner
            .tabs
            .values()
            .filter(|t| t.info.owner == *owner)
            .count();
        if mine >= cap {
            let message = match owner {
                TabOwner::Session { .. } => format!(
                    "This chat has {cap} browser tabs open, its most. Close one to open another."
                ),
                TabOwner::Personal => format!(
                    "You have {cap} browser tabs open, the most. Close one to open another."
                ),
                TabOwner::Lane { site, .. } => format!(
                    "The sign-in for {site} has {cap} browser tabs open, its most. Close one to open another."
                ),
            };
            return Err(BrowserError {
                code: "too_many_tabs",
                message,
            });
        }
        let all = governor::MAX_TABS_IN_ALL;
        if inner.tabs.len() >= all {
            return Err(BrowserError {
                code: "too_many_tabs",
                message: format!(
                    "Zwiim's browser has {all} tabs open across every chat, its most. Close some to open another."
                ),
            });
        }
        if let Some(why) = self.usage_mut().refuse.clone() {
            return Err(BrowserError {
                code: "browser_memory_full",
                message: why,
            });
        }
        Ok(())
    }

    /// Measure, then freeze, discard and refuse as the governor says, and
    /// set the engine's priority (design 11).
    async fn govern_once(&self) {
        let Some(pid) = self.engine.pid().await else {
            return;
        };
        let background = {
            let mut usage = self.usage_mut();
            usage.background =
                usage.viewers.is_empty() && usage.active_at.elapsed() >= governor::IDLE_AFTER;
            usage.background
        };
        #[cfg(target_os = "macos")]
        let measured = tokio::task::spawn_blocking(move || {
            // Background when nobody views a tab or uses the tools; new
            // processes since the last check get it too.
            governor::sys::set_priority(pid, super::engine::launch::ENGINE_NICE, background);
            (governor::sys::usage(pid).0, governor::sys::pressure())
        })
        .await
        .ok();
        #[cfg(not(target_os = "macos"))]
        let measured: Option<(u64, governor::Pressure)> = {
            let _ = (pid, background);
            None
        };
        if let Some((used, pressure)) = measured {
            self.ease(used, governor::budget(), pressure).await;
        }
    }

    /// With the engine at `used` of `budget`: freeze, discard and refuse new
    /// tabs as the ladder says (design 11.3).
    async fn ease(&self, used: u64, budget: u64, pressure: governor::Pressure) {
        let now = tokio::time::Instant::now();
        let mut inner = self.inner.lock().await;
        let busy: std::collections::HashSet<String> = inner
            .saving
            .values()
            .filter_map(|d| d.tab_id.clone())
            .collect();
        let tabs: Vec<TabUse> = {
            let usage = self.usage_mut();
            inner
                .tabs
                .iter()
                .filter(|(_, t)| t.live.is_some())
                .map(|(id, t)| TabUse {
                    tab_id: id.clone(),
                    in_use: usage.viewers.contains_key(id)
                        || busy.contains(id)
                        || usage.working_lanes.contains(&t.info.owner)
                        || usage
                            .agent_at
                            .get(id)
                            .is_some_and(|at| now.duration_since(*at) < governor::AGENT_IN_USE),
                    frozen: usage.frozen.contains(id),
                    last_used: usage.last_used.get(id).copied().unwrap_or(now),
                })
                .collect()
        };
        let plan = governor::plan(now, used, budget, pressure, &tabs);
        self.usage_mut().refuse = plan.refuse_new.then(|| busiest(&inner, used, budget));
        if plan.freeze.is_empty() && plan.discard.is_empty() {
            return;
        }
        tracing::info!(
            used_mb = used >> 20,
            budget_mb = budget >> 20,
            ?pressure,
            freeze = plan.freeze.len(),
            discard = plan.discard.len(),
            "the browser governor is easing memory"
        );
        let Some(cdp) = inner.cdp.clone() else {
            return;
        };
        for id in &plan.freeze {
            let Some(live) = inner.tabs.get(id).and_then(|t| t.live.clone()) else {
                continue;
            };
            let frozen = cdp
                .call(
                    "Page.setWebLifecycleState",
                    json!({ "state": "frozen" }),
                    Some(&live.session_id),
                )
                .await;
            if frozen.is_ok() {
                self.usage_mut().frozen.insert(id.clone());
            }
        }
        for id in &plan.discard {
            let Some(live) = inner.tabs.get(id).and_then(|t| t.live.clone()) else {
                continue;
            };
            let _ = cdp
                .call(
                    "Target.closeTarget",
                    json!({ "targetId": live.target_id }),
                    None,
                )
                .await;
            self.discard_locked(&mut inner, id);
        }
    }

    fn sites_mut(&self) -> std::sync::MutexGuard<'_, Sites> {
        self.sites.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `actor` acted on tab `tab_id`: its next page loads are theirs (design
    /// 13.2).
    pub async fn acted(&self, tab_id: &str, actor: Actor) {
        let inner = self.inner.lock().await;
        let Some(live) = inner.tabs.get(tab_id).and_then(|t| t.live.as_ref()) else {
            return;
        };
        if let Some(tab) = self.sites_mut().tabs.get_mut(&live.session_id) {
            tab.actor = actor;
            if actor == Actor::Agent {
                tab.refused.clear();
            }
        }
    }

    /// The page loads of tab `tab_id` the site policy refused since an agent
    /// last acted on it.
    pub async fn refused_loads(&self, tab_id: &str) -> Vec<RefusedLoad> {
        let inner = self.inner.lock().await;
        let Some(live) = inner.tabs.get(tab_id).and_then(|t| t.live.as_ref()) else {
            return Vec::new();
        };
        self.sites_mut()
            .tabs
            .get(&live.session_id)
            .map(|t| t.refused.clone())
            .unwrap_or_default()
    }

    /// What the site policy says of an agent loading `url` in tab `tab_id`,
    /// before it does.
    pub async fn site_check(&self, tab_id: &str, url: &str) -> Verdict {
        let session = {
            let inner = self.inner.lock().await;
            match inner.tabs.get(tab_id).and_then(|t| t.live.as_ref()) {
                Some(live) => live.session_id.clone(),
                None => return Verdict::Allow,
            }
        };
        self.site_verdict_as(&session, url, None, Some(Actor::Agent))
            .await
    }

    /// Session `session_id`'s strict site list; empty for none.
    pub async fn strict_sites(&self, session_id: &str) -> Vec<String> {
        if let Some(list) = self.sites_mut().strict.get(session_id) {
            return list.clone();
        }
        let list = store::strict_sites(&self.db, session_id)
            .await
            .unwrap_or_else(|e| {
                tracing::warn!(error = %e, "could not read a strict site list");
                Vec::new()
            });
        self.sites_mut()
            .strict
            .insert(session_id.to_string(), list.clone());
        list
    }

    /// Replace session `session_id`'s strict site list with `entries`
    /// (site patterns or pasted addresses); empty removes it. Returns the
    /// list as kept.
    pub async fn set_strict_sites(
        &self,
        session_id: &str,
        entries: &[String],
    ) -> Result<Vec<String>, BrowserError> {
        let mut list: Vec<String> = Vec::new();
        for entry in entries {
            let pattern = sites::site_pattern(entry).ok_or_else(|| BrowserError {
                code: "invalid_site",
                message: format!("{entry:?} is not a site: use a name like example.com, *.example.com or localhost:3000"),
            })?;
            if !list.contains(&pattern) {
                list.push(pattern);
            }
        }
        if list.len() > sites::MAX_SITES {
            return Err(BrowserError {
                code: "invalid_site",
                message: format!(
                    "a strict site list holds at most {} sites",
                    sites::MAX_SITES
                ),
            });
        }
        store::set_strict_sites(&self.db, session_id, &list)
            .await
            .map_err(|e| BrowserError {
                code: "engine_error",
                message: e.to_string(),
            })?;
        self.sites_mut()
            .strict
            .insert(session_id.to_string(), list.clone());
        Ok(list)
    }

    /// The site policy's answer for loading `url` in the tab of CDP session
    /// `session`, in frame `frame` (the tab's own page when none).
    async fn site_verdict(&self, session: &str, url: &str, frame: Option<&str>) -> Verdict {
        self.site_verdict_as(session, url, frame, None).await
    }

    async fn site_verdict_as(
        &self,
        session: &str,
        url: &str,
        frame: Option<&str>,
        actor: Option<Actor>,
    ) -> Verdict {
        let Ok(url) = url::Url::parse(url) else {
            return Verdict::Allow;
        };
        if !matches!(url.scheme(), "http" | "https") {
            return Verdict::Allow;
        }
        let (tab, managed) = {
            let sites = self.sites_mut();
            let Some(tab) = sites.tabs.get(session) else {
                return Verdict::Allow;
            };
            (tab.clone(), sites.managed.clone())
        };
        let actor = actor.unwrap_or(tab.actor);
        let main_frame = frame.is_none_or(|f| f == tab.target_id);
        let mut check = sites::Check {
            url: &url,
            main_frame,
            actor,
            managed: &managed,
            strict: &[],
            ask: false,
            approved: &[],
            denied: &[],
            workspace_server: false,
            resolves_local: false,
        };
        // Blocked, or nothing more to know.
        let quick = sites::decide(&check);
        let TabOwner::Session { session_id } = &tab.owner else {
            return quick;
        };
        if quick != Verdict::Allow || actor == Actor::Person || !main_frame {
            return quick;
        }
        let strict = self.strict_sites(session_id).await;
        let ask = strict.is_empty() && crate::settings::browser_agent_ask_sites(&self.db).await;
        if strict.is_empty() && !ask {
            return Verdict::Allow;
        }
        let approved = if ask {
            self.approved_sites().await
        } else {
            Vec::new()
        };
        let answers = self
            .sites_mut()
            .answers
            .get(session_id)
            .cloned()
            .unwrap_or_default();
        let approved: Vec<String> = approved.into_iter().chain(answers.allowed).collect();
        check.strict = &strict;
        check.ask = ask;
        check.approved = &approved;
        check.denied = &answers.denied;
        check.workspace_server = self.workspace_server(session_id, &url).await;
        check.resolves_local = resolves_local(&url).await;
        sites::decide(&check)
    }

    async fn approved_sites(&self) -> Vec<String> {
        if let Some(approved) = &self.sites_mut().approved {
            return approved.clone();
        }
        let approved = store::approved_sites(&self.db).await.unwrap_or_else(|e| {
            tracing::warn!(error = %e, "could not read the allowed sites");
            Vec::new()
        });
        self.sites_mut().approved = Some(approved.clone());
        approved
    }

    /// `url` is a loopback server running from session `session_id`'s
    /// worktree (design 10.5).
    async fn workspace_server(&self, session_id: &str, url: &url::Url) -> bool {
        let Some(port) = super::listener::loopback_port(&url.origin().ascii_serialization()) else {
            return false;
        };
        let Some(worktree) = saving::worktree_of(&self.db, session_id).await else {
            return false;
        };
        let identity = tokio::task::spawn_blocking(move || super::listener::identify(port))
            .await
            .ok()
            .flatten();
        identity
            .and_then(|i| i.workdir)
            .is_some_and(|dir| std::path::Path::new(&dir).starts_with(&worktree))
    }

    /// Note a page load the site policy or the tab caps refused in the tab
    /// of CDP session `session`.
    fn refused(&self, session: &str, url: &str, code: &'static str) {
        let site = url::Url::parse(url).ok().and_then(|u| sites::site_of(&u));
        tracing::info!(
            site = site.as_deref().unwrap_or("?"),
            code,
            "refused a browser page load"
        );
        if let Some(tab) = self.sites_mut().tabs.get_mut(session) {
            if tab.refused.len() >= MAX_REFUSED {
                tab.refused.remove(0);
            }
            tab.refused.push(RefusedLoad {
                url: url.to_string(),
                code,
            });
        }
    }

    /// Ask the person whether the paused load `fetch_request` of `url` may
    /// go on. A newer load in the same tab replaces one still waiting.
    async fn ask_site(&self, session: &str, fetch_request: String, url: &str) {
        let Ok(parsed) = url::Url::parse(url) else {
            return;
        };
        let local = resolves_local(&parsed).await;
        let mut inner = self.inner.lock().await;
        let Some(tab_id) = tab_on(&inner, session) else {
            return;
        };
        let waiting: Vec<String> = inner
            .ui
            .values()
            .filter(|r| r.tab_id == tab_id)
            .filter_map(|r| match &r.kind {
                UiKind::Site { fetch_request, .. } => Some(fetch_request.clone()),
                _ => None,
            })
            .collect();
        if let Some(cdp) = inner.cdp.clone() {
            for old in waiting {
                let (method, params) = ui::refuse_load(&old);
                let _ = cdp.call(method, params, Some(session)).await;
            }
        }
        self.drop_ui_locked(&mut inner, |r| {
            r.tab_id == tab_id && matches!(r.kind, UiKind::Site { .. })
        });
        let kind = UiKind::Site {
            site: sites::site_of(&parsed).unwrap_or_default(),
            url: url.to_string(),
            local,
            fetch_request,
        };
        self.ask_locked(&mut inner, &tab_id, kind);
    }

    /// A person typed into tab `tab_id`.
    pub async fn person_typed(&self, tab_id: &str) {
        let now = tokio::time::Instant::now();
        self.inner
            .lock()
            .await
            .typed
            .insert(tab_id.to_string(), now);
    }

    /// When a person last typed into tab `tab_id`, if they have.
    pub async fn last_typed(&self, tab_id: &str) -> Option<tokio::time::Instant> {
        self.inner.lock().await.typed.get(tab_id).copied()
    }

    /// The seq of tab `tab_id`'s newest console line, to read only what
    /// comes after it.
    pub async fn console_mark(&self, tab_id: &str) -> u64 {
        let inner = self.inner.lock().await;
        inner.consoles.get(tab_id).map_or(0, |c| c.ring.last_seq())
    }

    /// The download folder setting changed: every open context follows it.
    pub async fn redirect_downloads(&self) {
        let inner = self.inner.lock().await;
        let Some(cdp) = inner.cdp.clone() else {
            return;
        };
        let shared = inner.shared_context.as_ref();
        for (owner, ctx) in &inner.contexts {
            if Some(ctx) != shared {
                self.direct_downloads(&cdp, owner, ctx).await;
            }
        }
        if let Some(shared) = shared {
            self.direct_downloads(&cdp, &TabOwner::Personal, shared).await;
        }
    }

    /// The request `request_id`, while it waits.
    pub async fn ui_request(&self, request_id: &str) -> Option<UiRequest> {
        self.inner.lock().await.ui.get(request_id).cloned()
    }

    /// Every request waiting on a person, oldest first.
    pub async fn ui_requests(&self) -> Vec<UiRequest> {
        let inner = self.inner.lock().await;
        let mut requests: Vec<UiRequest> = inner.ui.values().cloned().collect();
        requests.sort_by_key(|r| ui_order(&r.request_id));
        requests
    }

    /// Give a person's answer to a request. The first answer wins; a later
    /// one finds no request.
    pub async fn answer(&self, request_id: &str, answer: &UiAnswer) -> Result<(), BrowserError> {
        let mut inner = self.inner.lock().await;
        let request = inner
            .ui
            .get(request_id)
            .cloned()
            .ok_or_else(|| BrowserError {
                code: "request_not_found",
                message: "That request was already answered or has expired".into(),
            })?;
        let call = ui::answer_call(&request.kind, answer)?;
        // A recording keeps which files the person gave the page.
        if let (
            UiKind::FileChooser { .. },
            UiAnswer::FileChooser {
                accept: true,
                files,
                ..
            },
        ) = (&request.kind, answer)
        {
            if let Some(recording) = inner.recordings.get_mut(&request.tab_id) {
                recording.chose_files(
                    files
                        .iter()
                        .map(|f| f.to_string_lossy().into_owned())
                        .collect(),
                );
            }
        }
        if let (
            UiKind::Site { site, .. },
            UiAnswer::Site { allow, always },
            TabOwner::Session { session_id },
        ) = (&request.kind, answer, &request.owner)
        {
            if *allow && *always {
                if let Err(e) = store::approve_site(&self.db, site).await {
                    tracing::warn!(error = %e, "could not save an allowed site");
                }
                // Unread yet: the next read finds it.
                if let Some(approved) = &mut self.sites_mut().approved {
                    approved.push(site.clone());
                }
            }
            let mut sites = self.sites_mut();
            let answers = sites.answers.entry(session_id.clone()).or_default();
            if *allow {
                &mut answers.allowed
            } else {
                &mut answers.denied
            }
            .push(site.clone());
        }
        let session = inner
            .tabs
            .get(&request.tab_id)
            .and_then(|t| t.live.as_ref())
            .map(|l| l.session_id.clone());
        // A dialog or sign-in that already went is no error: the request is done.
        let delivered = match (inner.cdp.clone(), session, call) {
            (Some(cdp), Some(session), Some((method, params))) => {
                cdp.call(method, params, Some(&session)).await.map(|_| ())
            }
            _ => Ok(()),
        };
        self.drop_ui_locked(&mut inner, |r| r.request_id == request_id);
        if let Err(e) = delivered {
            tracing::debug!(error = %e, "a browser request went before its answer");
        }
        Ok(())
    }

    /// Dismiss a request nobody answered in time.
    async fn expire(&self, request_id: &str) {
        let mut inner = self.inner.lock().await;
        let Some(request) = inner.ui.get(request_id).cloned() else {
            return;
        };
        tracing::warn!(tab_id = %request.tab_id, "ended a browser request nobody answered");
        let session = inner
            .tabs
            .get(&request.tab_id)
            .and_then(|t| t.live.as_ref())
            .map(|l| l.session_id.clone());
        if let (Some(cdp), Some(session), Some((method, params))) =
            (inner.cdp.clone(), session, ui::dismiss_call(&request.kind))
        {
            let _ = cdp.call(method, params, Some(&session)).await;
        }
        self.drop_ui_locked(&mut inner, |r| r.request_id == request_id);
    }

    /// Ask a person for `kind` on behalf of the tab `tab_id`, until answered
    /// or [`ui::timeout`].
    /// A lane's page also tells its run (automation spec 14.3), and its
    /// file chooser is never asked: files reach lane pages through
    /// `playbook_attach_file`.
    fn ask_locked(&self, inner: &mut Inner, tab_id: &str, kind: UiKind) {
        let owner = inner.tabs[tab_id].info.owner.clone();
        let lane_need = match (&owner, &kind) {
            (TabOwner::Lane { .. }, UiKind::FileChooser { .. }) => return,
            (TabOwner::Lane { .. }, UiKind::Auth { .. }) => Some(LaneNeed::SignIn),
            (TabOwner::Lane { .. }, UiKind::Dialog { .. }) => Some(LaneNeed::Page),
            _ => None,
        };
        inner.next_ui += 1;
        let request = UiRequest {
            request_id: format!("ui-{}", inner.next_ui),
            tab_id: tab_id.to_string(),
            owner: owner.clone(),
            kind,
        };
        let wait = ui::timeout(&request.kind);
        let request_id = request.request_id.clone();
        inner.ui.insert(request_id.clone(), request.clone());
        self.emit(BrowserEvent::Ui(request));
        if let (TabOwner::Lane { site, account }, Some(need)) = (owner, lane_need) {
            self.emit(BrowserEvent::LaneAsk {
                tab_id: tab_id.to_string(),
                site,
                account,
                need,
            });
        }
        let me = self.me.clone();
        tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            if let Some(service) = me.upgrade() {
                service.expire(&request_id).await;
            }
        });
    }

    /// End the requests `done` picks.
    fn drop_ui_locked(&self, inner: &mut Inner, done: impl Fn(&UiRequest) -> bool) {
        let done: Vec<UiRequest> = inner.ui.values().filter(|r| done(r)).cloned().collect();
        for request in done {
            inner.ui.remove(&request.request_id);
            self.emit(BrowserEvent::UiDone {
                request_id: request.request_id,
                tab_id: request.tab_id,
            });
        }
    }

    /// Clear the profile tab `tab_id` uses (browser plan task 4): its cookies
    /// for `scope`, and for `All` its cache and the storage of the sites its
    /// tabs are on. A workspace's own profile loses them from its saved
    /// login too, so they do not come back.
    pub async fn clear_profile(&self, tab_id: &str, scope: ClearScope) -> Result<Cleared, BrowserError> {
        let (cdp, session) = self.session(tab_id).await?;
        let (ctx, shared, owner, origins) = {
            let inner = self.inner.lock().await;
            let owner = inner.tabs.get(tab_id).ok_or_else(|| not_found(tab_id))?.info.owner.clone();
            let ctx = inner.contexts.get(&owner).cloned().ok_or_else(|| not_found(tab_id))?;
            let shared = Some(&ctx) == inner.shared_context.as_ref();
            // The sites open in this profile, whoever's tab they are in.
            let origins: Vec<String> = inner
                .tabs
                .values()
                .filter(|t| inner.contexts.get(&t.info.owner) == Some(&ctx))
                .filter_map(|t| url::Url::parse(&t.info.url).ok())
                .filter(|u| matches!(u.scheme(), "http" | "https"))
                .map(|u| u.origin().ascii_serialization())
                .collect::<HashSet<_>>()
                .into_iter()
                .collect();
            (ctx, shared, owner, origins)
        };
        let all = cdp
            .call("Storage.getCookies", json!({ "browserContextId": ctx }), None)
            .await?["cookies"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let cookies = match scope {
            ClearScope::All => {
                cdp.call("Storage.clearCookies", json!({ "browserContextId": ctx }), None)
                    .await?;
                cdp.call("Network.clearBrowserCache", json!({}), Some(&session))
                    .await?;
                for origin in &origins {
                    let cleared = cdp
                        .call(
                            "Storage.clearDataForOrigin",
                            json!({ "origin": origin, "storageTypes": "all" }),
                            Some(&session),
                        )
                        .await;
                    if let Err(e) = cleared {
                        tracing::warn!(error = %e, "could not clear a site's storage");
                    }
                }
                all.len()
            }
            ClearScope::Google => {
                let google: Vec<&Value> = all.iter().filter(|c| is_google(c)).collect();
                for c in &google {
                    cdp.call(
                        "Network.deleteCookies",
                        json!({ "name": c["name"], "domain": c["domain"], "path": c["path"] }),
                        Some(&session),
                    )
                    .await?;
                }
                google.len()
            }
        };
        if let (false, TabOwner::Session { session_id }) = (shared, &owner) {
            if let Ok(login) = self.login_of(session_id).await {
                let mut contents = load_login(login.clone()).await?;
                match scope {
                    ClearScope::All => contents = snapshot::Contents::default(),
                    ClearScope::Google => {
                        contents.cookies.retain(|c| !is_google(c));
                        let mut kept: HashSet<String> =
                            contents.cookies.iter().filter_map(cookie_site).collect();
                        kept.extend(contents.storage.iter().filter_map(|o| o.site()));
                        contents.sites.retain(|site| kept.contains(site));
                    }
                }
                let empty = contents.cookies.is_empty() && contents.storage.is_empty();
                store_login(login, (!empty).then_some(contents)).await?;
            }
        }
        if shared {
            // Or the cleared sign-ins come back from the jar.
            self.save_shared().await;
        }
        Ok(Cleared { cookies, shared })
    }

    /// Save the sign-ins of every chat of a workspace with its own profile
    /// to its workspace's login now.
    pub async fn save_logins(&self) {
        let owners: Vec<TabOwner> = self
            .inner
            .lock()
            .await
            .restored
            .iter()
            .filter(|o| matches!(o, TabOwner::Session { .. }))
            .cloned()
            .collect();
        for owner in owners {
            self.save_jar(&owner).await;
        }
    }

    /// Write lane (`site`, `account`)'s cookies for its site back into the
    /// person's sign-ins now, so cookies the site rotated persist into the
    /// next run and the person's browser (spec 14.2).
    pub async fn save_lane(&self, site: &str, account: &str) {
        self.save_jar(&TabOwner::Lane {
            site: site.to_string(),
            account: account.to_string(),
        })
        .await;
    }

    /// Start lane context `ctx` from the person's sign-in for `site`, in
    /// the shared profile `shared`. Returns whether it did (or there was
    /// none to start from).
    async fn restore_lane(&self, cdp: &Cdp, ctx: &str, site: &str, shared: Option<&str>) -> bool {
        let Some(shared) = shared else {
            return false;
        };
        let cookies: Vec<Value> = match cdp
            .call("Storage.getCookies", json!({ "browserContextId": shared }), None)
            .await
        {
            Ok(got) => got["cookies"]
                .as_array()
                .map(|all| all.iter().filter_map(snapshot::cookie_param).collect())
                .unwrap_or_default(),
            Err(e) => {
                tracing::warn!(error = %e, "could not read the person's sign-ins for a lane");
                return false;
            }
        };
        let cookies: Vec<Value> = cookies.into_iter().filter(|c| for_site(c, site)).collect();
        if cookies.is_empty() {
            return true;
        }
        let set = cdp
            .call(
                "Storage.setCookies",
                json!({ "cookies": cookies, "browserContextId": ctx }),
                None,
            )
            .await;
        if let Err(e) = &set {
            tracing::warn!(error = %e, "could not give a lane the person's sign-in");
        }
        set.is_ok()
    }

    /// Write lane `owner`'s cookies for `site` back into the person's
    /// sign-ins in the shared profile, replacing what they held for it.
    async fn save_lane_jar(&self, owner: &TabOwner, site: &str) {
        let (cdp, ctx, shared) = {
            let inner = self.inner.lock().await;
            match (&inner.cdp, inner.contexts.get(owner), &inner.shared_context) {
                (Some(cdp), Some(ctx), Some(shared)) if inner.restored.contains(owner) => {
                    (cdp.clone(), ctx.clone(), shared.clone())
                }
                _ => return,
            }
        };
        let cookies: Vec<Value> = match cdp
            .call("Storage.getCookies", json!({ "browserContextId": ctx }), None)
            .await
        {
            Ok(got) => got["cookies"]
                .as_array()
                .map(|all| {
                    all.iter()
                        .filter(|c| for_site(c, site))
                        .filter_map(snapshot::cookie_param)
                        .collect()
                })
                .unwrap_or_default(),
            Err(e) => {
                tracing::warn!(error = %e, "could not read a lane's cookies");
                return;
            }
        };
        if cookies.is_empty() {
            return;
        }
        if let Err(e) = cdp
            .call(
                "Storage.setCookies",
                json!({ "cookies": cookies, "browserContextId": shared }),
                None,
            )
            .await
        {
            tracing::warn!(error = %e, "could not give the person a lane's sign-in");
            return;
        }
        self.save_shared().await;
    }

    /// Save `owner`'s cookies: a lane's into the person's sign-ins, the
    /// shared profile's into the shared jar, a chat of a workspace with its
    /// own profile into its workspace's login. Does nothing before the
    /// context exists, or when its restore failed: an empty or partial jar
    /// must never replace the saved one.
    async fn save_jar(&self, owner: &TabOwner) {
        let shared = {
            let inner = self.inner.lock().await;
            inner.contexts.get(owner).is_some() && inner.contexts.get(owner) == inner.shared_context.as_ref()
        };
        match owner {
            TabOwner::Lane { site, .. } => self.save_lane_jar(owner, site).await,
            TabOwner::Personal => {
                self.save_shared().await;
            }
            TabOwner::Session { .. } if shared => {
                self.save_shared().await;
            }
            TabOwner::Session { session_id } => self.save_own_login(owner, session_id).await,
        }
    }

    /// Start the shared context `ctx` from the shared jar's cookies, after
    /// moving the workspaces' old saved logins into it once. Returns whether
    /// it holds the jar (or there was none), so saving over it is safe.
    async fn restore_shared(&self, cdp: &Cdp, ctx: &str) -> bool {
        let Some(jar) = self.snapshot.clone() else {
            return false;
        };
        let loaded = tokio::task::spawn_blocking(move || {
            if let Err(e) = migrate_logins(&jar) {
                tracing::warn!(error = %e, "could not move the workspaces' saved logins into the shared jar");
            }
            jar.load()
        })
        .await;
        let contents = match loaded {
            Ok(Ok(contents)) => contents,
            Ok(Err(e)) => {
                tracing::warn!(error = %e, "could not read the browser's saved sign-ins");
                return false;
            }
            Err(_) => return false,
        };
        if !contents.cookies.is_empty() {
            if let Err(e) = cdp
                .call(
                    "Storage.setCookies",
                    json!({ "cookies": contents.cookies, "browserContextId": ctx }),
                    None,
                )
                .await
            {
                tracing::warn!(error = %e, "could not restore the browser's saved sign-ins");
                return false;
            }
        }
        true
    }

    /// Save the shared context's cookies to the shared jar now: the jar
    /// keeps cookies only. Returns whether it did.
    pub async fn save_shared(&self) -> bool {
        let _jar = self.jar_lock.lock().await;
        self.save_shared_locked().await
    }

    /// [`Self::save_shared`], `jar_lock` held: the cookies are read and the
    /// jar written under it, so saves never cross.
    async fn save_shared_locked(&self) -> bool {
        let Some(jar) = self.snapshot.clone() else {
            return false;
        };
        let (cdp, ctx) = {
            let inner = self.inner.lock().await;
            match (&inner.cdp, &inner.shared_context) {
                (Some(cdp), Some(ctx)) if inner.shared_restored => (cdp.clone(), ctx.clone()),
                _ => return false,
            }
        };
        let cookies: Vec<Value> = match cdp
            .call("Storage.getCookies", json!({ "browserContextId": ctx }), None)
            .await
        {
            Ok(got) => got["cookies"]
                .as_array()
                .map(|all| all.iter().filter_map(snapshot::cookie_param).collect())
                .unwrap_or_default(),
            Err(e) => {
                tracing::warn!(error = %e, "could not read the browser's cookies");
                return false;
            }
        };
        let contents = snapshot::Contents { cookies, ..Default::default() };
        match tokio::task::spawn_blocking(move || jar.save(&contents)).await {
            Ok(Ok(())) => true,
            Ok(Err(e)) => {
                tracing::warn!(error = %e, "could not save the browser's sign-ins");
                false
            }
            Err(_) => false,
        }
    }

    /// Merge chat `owner`'s cookies into its workspace's login: each site
    /// it holds cookies for now replaces what the login kept for that site.
    async fn save_own_login(&self, owner: &TabOwner, session_id: &str) {
        let (cdp, ctx) = {
            let inner = self.inner.lock().await;
            match (&inner.cdp, inner.contexts.get(owner)) {
                (Some(cdp), Some(ctx)) if inner.restored.contains(owner) => {
                    (cdp.clone(), ctx.clone())
                }
                _ => return,
            }
        };
        let Ok(login) = self.login_of(session_id).await else {
            return;
        };
        let live: Vec<Value> = match cdp
            .call("Storage.getCookies", json!({ "browserContextId": ctx }), None)
            .await
        {
            Ok(got) => got["cookies"].as_array().cloned().unwrap_or_default(),
            Err(e) => {
                tracing::warn!(error = %e, "could not read a workspace's browser cookies");
                return;
            }
        };
        let mut sites: Vec<String> = live.iter().filter_map(cookie_site).collect();
        sites.sort();
        sites.dedup();
        // Sites it held cookies for before and holds none for now: signed out.
        let gone: Vec<String> = {
            let mut inner = self.inner.lock().await;
            let now: HashSet<String> = sites.iter().cloned().collect();
            let before = inner.kept_sites.insert(owner.clone(), now.clone()).unwrap_or_default();
            before.difference(&now).cloned().collect()
        };
        if sites.is_empty() && gone.is_empty() {
            return;
        }
        let mut contents = match load_login(login.clone()).await {
            Ok(contents) => contents,
            Err(e) => {
                tracing::warn!(error = %e.message, "could not read a workspace's browser login");
                return;
            }
        };
        contents.cookies.retain(|c| {
            !cookie_site(c).is_some_and(|site| sites.contains(&site) || gone.contains(&site))
        });
        contents
            .cookies
            .extend(live.iter().filter_map(snapshot::cookie_param));
        let stored: HashSet<String> = contents.storage.iter().filter_map(|o| o.site()).collect();
        contents
            .sites
            .retain(|site| !gone.contains(site) || stored.contains(site));
        contents.sites.extend(sites);
        contents.sites.sort();
        contents.sites.dedup();
        let empty = contents.cookies.is_empty() && contents.storage.is_empty();
        if let Err(e) = store_login(login, (!empty).then_some(contents)).await {
            tracing::warn!(error = %e.message, "could not save a workspace's browser login");
        }
    }

    /// Save the shared jar and the workspaces' own logins a little after
    /// page loads settle.
    fn schedule_save(&self, inner: &mut Inner) {
        if inner.save_pending || self.snapshot.is_none() {
            return;
        }
        inner.save_pending = true;
        let me = self.me.clone();
        tokio::spawn(async move {
            tokio::time::sleep(SAVE_DELAY).await;
            let Some(service) = me.upgrade() else {
                return;
            };
            service.inner.lock().await.save_pending = false;
            service.save_logins().await;
            service.save_shared().await;
        });
    }

    /// Stop the engine on purpose, saving the shared jar, the workspaces'
    /// own logins and the lanes' sign-ins first.
    pub async fn stop_engine(&self) {
        let owners: Vec<TabOwner> = self.inner.lock().await.restored.iter().cloned().collect();
        for owner in owners {
            self.save_jar(&owner).await;
        }
        self.save_shared().await;
        self.engine.stop().await;
    }

    /// Open Google sign-in windows with `tools` (design 6.5), sweeping the
    /// profiles of sign-ins an earlier Host left behind.
    pub fn keep_signin(&self, tools: super::engine::SignInFn) {
        sweep_signins(&tools.root);
        let _ = self.signin_window.set(tools);
    }

    /// Whether the sign-in window is open.
    pub fn signing_in(&self) -> bool {
        self.signin.lock().unwrap().is_some()
    }

    /// The site the open sign-in window signs in to.
    pub fn signin_site(&self) -> Option<String> {
        self.signin_site.lock().unwrap().clone()
    }

    /// The browser the open sign-in window is.
    pub fn signin_browser(&self) -> Option<String> {
        self.signin_browser.lock().unwrap().clone()
    }

    /// Whether the open sign-in window finishes by itself.
    pub fn signin_auto(&self) -> bool {
        self.signing_in() && self.signin_auto.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Open the sign-in window for the site of tab `tab_id`, in the shared
    /// profile (design 6.5): the engine's binary, visible, at the root of the
    /// tab's site, on a new profile of its own that nothing drives. The
    /// browser carries on meanwhile. The window's cookies are read every
    /// few seconds, and once the site holds a login cookie the window is
    /// quit as ⌘Q does; quitting it, or Done, ends it too. Its cookies then
    /// go into the shared context and jar, the profile is deleted and the
    /// tab reloads. After `timeout` it is called off.
    pub async fn open_signin(&self, tab_id: &str) -> Result<(), BrowserError> {
        let tab = self.tab(tab_id).await.ok_or_else(|| not_found(tab_id))?;
        let page = url::Url::parse(&tab.url)
            .ok()
            .filter(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
            .ok_or_else(|| BrowserError {
                code: "no_site",
                message: "This tab is on no site to sign in to; open the site first.".into(),
            })?;
        let site = super::signin_watch::site_of(page.host_str().unwrap_or_default());
        let start = format!("{}/", page.origin().ascii_serialization());
        if !self.shares_profile(&tab.owner).await {
            return Err(BrowserError {
                code: "signin_unsupported",
                message: "Signing in in a window works for the shared browser profile only.".into(),
            });
        }
        let tools = self.signin_window.get().cloned().ok_or_else(|| BrowserError {
            code: "signin_unavailable",
            message: "This Host cannot open a sign-in window.".into(),
        })?;
        let (end, ended) = tokio::sync::oneshot::channel();
        {
            let mut signin = self.signin.lock().unwrap();
            if signin.is_some() {
                return Ok(());
            }
            *signin = Some(Some(end));
        }
        // Choosing the browser asks LaunchServices: off the async workers.
        let window = tools.clone();
        let opened = tokio::task::spawn_blocking(move || {
            new_signin_dir(&window.root).and_then(|dir| match (window.window)(&dir, &start) {
                Ok((child, browser)) => {
                    // So a Host start never sweeps the profile of a window
                    // still open.
                    if let Some(pid) = child.id() {
                        let _ = std::fs::write(dir.join(SIGNIN_PID), pid.to_string());
                    }
                    Ok((dir, child, browser))
                }
                Err(e) => {
                    remove_signin_dir(&dir);
                    Err(e)
                }
            })
        })
        .await
        .unwrap_or_else(|e| Err(std::io::Error::other(e.to_string())));
        let (dir, mut child, browser) = match opened {
            Ok(opened) => opened,
            Err(e) => {
                *self.signin.lock().unwrap() = None;
                return Err(engine_error(format!("The sign-in window could not open: {e}")));
            }
        };
        *self.signin_site.lock().unwrap() = Some(site.clone());
        *self.signin_browser.lock().unwrap() = Some(browser.clone());
        let auto = super::signin_watch::login_for(&site).is_some();
        self.signin_auto.store(auto, std::sync::atomic::Ordering::SeqCst);
        self.emit(BrowserEvent::SignIn {
            open: true,
            site: Some(site.clone()),
            browser: Some(browser),
            auto,
            note: None,
            error: None,
        });
        let me = self.me.clone();
        let tab_id = tab_id.to_string();
        tokio::spawn(async move {
            let outcome = watch_signin(&tools, &dir, &site, &mut child, ended).await;
            let Some(service) = me.upgrade() else {
                return;
            };
            let (note, error, reload) = match outcome {
                SignInOutcome::Cancelled => (None, None, false),
                SignInOutcome::TimedOut => (
                    None,
                    Some(format!(
                        "Signing in to {site} was called off: the window was open 15 minutes, so it was closed."
                    )),
                    false,
                ),
                SignInOutcome::Finished => {
                    // Once more after a pause, then given up on.
                    let mut taken = service.take_from(&tools, &dir, &site).await;
                    if taken.is_err() {
                        tokio::time::sleep(tools.retry).await;
                        taken = service.take_from(&tools, &dir, &site).await;
                    }
                    match taken {
                        Ok((note, imported)) => (Some(note), None, imported),
                        Err(e) => {
                            tracing::warn!(error = %e, "could not bring the sign-in into the browser");
                            (None, Some(format!("Signing in to {site} could not be brought into the browser: {e}")), false)
                        }
                    }
                }
            };
            let gone = dir.clone();
            let _ = tokio::task::spawn_blocking(move || remove_signin_dir(&gone)).await;
            *service.signin.lock().unwrap() = None;
            *service.signin_site.lock().unwrap() = None;
            *service.signin_browser.lock().unwrap() = None;
            let signed_in = note.as_deref() == Some(signed_in_note(&site).as_str());
            service.emit(BrowserEvent::SignIn {
                open: false,
                browser: None,
                site: signed_in.then(|| site.clone()),
                auto: false,
                note,
                error,
            });
            // The person sees the page with what was brought in.
            if reload {
                if let Err(e) = service.navigate(&tab_id, Navigation::Reload).await {
                    tracing::debug!(code = e.code, "could not reload the tab after signing in");
                }
            }
        });
        Ok(())
    }

    /// End the sign-in window and bring its sign-in in: Chrome is asked to
    /// quit as ⌘Q does, so it writes its cookies out first.
    pub fn finish_signin(&self) {
        self.end_signin(SignInEnd::Done);
    }

    /// Close the sign-in window (SIGKILL); nothing is taken from it.
    pub fn cancel_signin(&self) {
        self.end_signin(SignInEnd::Cancel);
    }

    fn end_signin(&self, how: SignInEnd) {
        if let Some(Some(end)) = self.signin.lock().unwrap().as_mut().map(Option::take) {
            let _ = end.send(how);
        }
    }

    /// Read what the window left for `site` and bring it in: what to tell
    /// the person, and whether anything came in.
    async fn take_from(
        &self,
        tools: &super::engine::SignInTools,
        dir: &std::path::Path,
        site: &str,
    ) -> Result<(String, bool), String> {
        let import = (tools.read_cookies)(dir.to_path_buf(), site.to_string()).await?;
        let count = import.cookies.len();
        if count == 0 {
            let why = if import.known {
                format!("Not logged in to {site}: nothing was imported.")
            } else {
                format!("Nothing to import from {site}.")
            };
            return Ok((why, false));
        }
        self.take_signin(import.cookies).await?;
        Ok((
            if import.known {
                signed_in_note(site)
            } else {
                format!("Imported {count} cookie{} from {site}.", if count == 1 { "" } else { "s" })
            },
            true,
        ))
    }

    /// Close the sign-in window and delete its profile: on Host shutdown,
    /// so the next start never sweeps it from under a running window.
    pub async fn close_signin(&self) {
        if !self.signing_in() {
            return;
        }
        self.cancel_signin();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while self.signing_in() {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        })
        .await;
    }

    /// Set the cookies the sign-in window ended with into the shared
    /// context, and save the shared jar, under the jar's lock.
    async fn take_signin(&self, cookies: Vec<Value>) -> Result<(), String> {
        let cookies: Vec<Value> = cookies.iter().filter_map(snapshot::cookie_param).collect();
        if cookies.is_empty() {
            return Ok(());
        }
        let _jar = self.jar_lock.lock().await;
        let (cdp, ctx) = {
            let mut inner = self.inner.lock().await;
            let cdp = self.cdp_locked(&mut inner).await.map_err(|e| e.message)?;
            let ctx = inner
                .shared_context
                .clone()
                .ok_or_else(|| "the browser has no shared profile".to_string())?;
            (cdp, ctx)
        };
        cdp.call(
            "Storage.setCookies",
            json!({ "cookies": cookies, "browserContextId": ctx }),
            None,
        )
        .await
        .map_err(|e| e.to_string())?;
        if self.save_shared_locked().await {
            Ok(())
        } else {
            Err("its sign-ins could not be saved".into())
        }
    }

    /// Record what agents do in sessions' tabs under `root` (design 10.7).
    pub fn keep_timeline(&self, root: std::path::PathBuf) {
        let _ = self
            .timeline
            .set(Arc::new(super::timeline::Timeline::new(root)));
    }

    /// Record a step of session `session_id`'s agent in tab `tab_id`: a
    /// small picture of the page now and `action`. Nothing is recorded
    /// without a timeline, and a picture that cannot be taken skips the
    /// step.
    pub async fn record_step(&self, session_id: &str, tab_id: &str, action: String) {
        let Some(timeline) = self.timeline.get().cloned() else {
            return;
        };
        let Ok((cdp, session)) = self.session(tab_id).await else {
            return;
        };
        let jpeg = match thumbnail(&cdp, &session).await {
            Ok(jpeg) => jpeg,
            Err(e) => {
                tracing::debug!(error = %e, "could not picture a browser step");
                return;
            }
        };
        let url = self.tab(tab_id).await.map(|t| t.url).unwrap_or_default();
        let limits = crate::settings::browser_timeline_limits(&self.db).await;
        let step = super::timeline::Step {
            seq: 0,
            at: chrono::Utc::now().timestamp_millis(),
            tab_id: tab_id.to_string(),
            action,
            url,
            bytes: 0,
        };
        let session_id = session_id.to_string();
        let saved =
            tokio::task::spawn_blocking(move || timeline.append(&session_id, step, &jpeg, limits))
                .await;
        if let Ok(Err(e)) = saved {
            tracing::warn!(error = %e, "could not record a browser step");
        }
    }

    /// Session `session_id`'s recorded steps, newest first: at most `limit`,
    /// older than step `before` when given.
    pub async fn timeline_steps(
        &self,
        session_id: &str,
        before: Option<u64>,
        limit: usize,
    ) -> Vec<super::timeline::Step> {
        let Some(timeline) = self.timeline.get().cloned() else {
            return Vec::new();
        };
        let limits = crate::settings::browser_timeline_limits(&self.db).await;
        let now = chrono::Utc::now().timestamp_millis();
        let session_id = session_id.to_string();
        tokio::task::spawn_blocking(move || timeline.steps(&session_id, before, limit, now, limits))
            .await
            .unwrap_or_default()
    }

    /// The picture of session `session_id`'s step `seq`.
    pub async fn timeline_image(&self, session_id: &str, seq: u64) -> Option<Vec<u8>> {
        let timeline = self.timeline.get().cloned()?;
        let session_id = session_id.to_string();
        tokio::task::spawn_blocking(move || timeline.image(&session_id, seq).ok())
            .await
            .ok()
            .flatten()
    }

    /// The workspace session `session_id` works in.
    async fn workspace_of(&self, session_id: &str) -> Option<String> {
        let row = crate::session::resolve(&self.db, session_id).await.ok()?;
        crate::workspace::workspace_id_of(&self.db, row.folder_id)
            .await
            .ok()
            .flatten()
    }

    /// The saved login of session `session_id`'s workspace.
    async fn login_of(&self, session_id: &str) -> Result<Arc<Snapshot>, BrowserError> {
        let unavailable = |message: &str| BrowserError {
            code: "login_unavailable",
            message: message.into(),
        };
        let workspace = self
            .workspace_of(session_id)
            .await
            .ok_or_else(|| unavailable("This session has no workspace to keep a login for."))?;
        self.snapshot
            .as_ref()
            .and_then(|s| s.login(&workspace))
            .map(Arc::new)
            .ok_or_else(|| unavailable("This Host keeps no browser logins."))
    }

    /// The engine and session `session_id`'s browser context, once it has
    /// one, with the origins its loaded tabs are on.
    async fn session_context(&self, session_id: &str) -> Option<(Cdp, String, Vec<String>)> {
        let owner = TabOwner::Session {
            session_id: session_id.to_string(),
        };
        let inner = self.inner.lock().await;
        let (cdp, ctx) = (inner.cdp.clone()?, inner.contexts.get(&owner)?.clone());
        let origins = inner
            .tabs
            .values()
            .filter(|t| t.info.owner == owner)
            .filter_map(|t| url::Url::parse(&t.info.url).ok())
            .filter(|u| matches!(u.scheme(), "http" | "https"))
            .map(|u| u.origin().ascii_serialization())
            .collect();
        Some((cdp, ctx, origins))
    }

    /// The cookies in session `session_id`'s context now; none before it
    /// has a tab.
    async fn session_cookies(&self, session_id: &str) -> Result<Vec<Value>, BrowserError> {
        let Some((cdp, ctx, _)) = self.session_context(session_id).await else {
            return Ok(Vec::new());
        };
        let got = cdp
            .call(
                "Storage.getCookies",
                json!({ "browserContextId": ctx }),
                None,
            )
            .await?;
        Ok(got["cookies"].as_array().cloned().unwrap_or_default())
    }

    /// The sites session `session_id`'s browser holds cookies for now, and
    /// those its workspace's saved login keeps (design 6.3).
    pub async fn login_sites(&self, session_id: &str) -> Result<LoginSites, BrowserError> {
        let login = self.login_of(session_id).await?;
        let mut available: Vec<String> = self
            .session_cookies(session_id)
            .await?
            .iter()
            .filter_map(cookie_site)
            .collect();
        // A site may keep its sign-in in `localStorage` alone.
        if let Some((_, _, origins)) = self.session_context(session_id).await {
            available.extend(origins.iter().filter_map(|o| origin_site(o)));
        }
        available.sort();
        available.dedup();
        let saved = load_login(login).await?.sites;
        Ok(LoginSites { available, saved })
    }

    /// Keep session `session_id`'s cookies for `sites` as its workspace's
    /// login, replacing what it kept for them. Returns the sites it keeps.
    pub async fn save_login(
        &self,
        session_id: &str,
        sites: &[String],
    ) -> Result<Vec<String>, BrowserError> {
        let login = self.login_of(session_id).await?;
        let chosen: Vec<String> = sites.iter().map(|s| site_name(s)).collect();
        let cookies: Vec<Value> = self
            .session_cookies(session_id)
            .await?
            .iter()
            .filter(|c| cookie_site(c).is_some_and(|site| chosen.contains(&site)))
            .filter_map(snapshot::cookie_param)
            .collect();
        let storage = match self.session_context(session_id).await {
            Some((cdp, ctx, tabs)) => {
                // The chosen sites' origins: those the session's tabs are on,
                // and each site over https.
                let mut origins: Vec<String> = tabs
                    .into_iter()
                    .filter(|o| origin_site(o).is_some_and(|site| chosen.contains(&site)))
                    .chain(chosen.iter().map(|site| format!("https://{site}")))
                    .collect();
                origins.sort();
                origins.dedup();
                let jobs = origins.into_iter().map(|o| (o, None)).collect();
                self.storage_pass(&cdp, &ctx, jobs).await?
            }
            None => Vec::new(),
        };
        if cookies.is_empty() && storage.is_empty() {
            return Err(BrowserError {
                code: "nothing_to_save",
                message: "This session is signed in to none of those sites.".into(),
            });
        }
        let mut contents = load_login(login.clone()).await?;
        contents
            .cookies
            .retain(|c| !cookie_site(c).is_some_and(|site| chosen.contains(&site)));
        contents.cookies.extend(cookies);
        contents
            .storage
            .retain(|o| !o.site().is_some_and(|site| chosen.contains(&site)));
        contents.storage.extend(storage);
        contents.sites.extend(chosen);
        contents.sites.sort();
        contents.sites.dedup();
        let kept = contents.sites.clone();
        store_login(login, Some(contents)).await?;
        Ok(kept)
    }

    /// Forget `sites` from session `session_id`'s workspace login, or all of
    /// it when `sites` is empty. Returns the sites it still keeps.
    pub async fn forget_login(
        &self,
        session_id: &str,
        sites: &[String],
    ) -> Result<Vec<String>, BrowserError> {
        let login = self.login_of(session_id).await?;
        let gone: Vec<String> = sites.iter().map(|s| site_name(s)).collect();
        let mut contents = load_login(login.clone()).await?;
        if !gone.is_empty() {
            contents
                .cookies
                .retain(|c| !cookie_site(c).is_some_and(|site| gone.contains(&site)));
            contents
                .storage
                .retain(|o| !o.site().is_some_and(|site| gone.contains(&site)));
            contents.sites.retain(|site| !gone.contains(site));
        }
        if gone.is_empty() || contents.sites.is_empty() {
            store_login(login, None).await?;
            return Ok(Vec::new());
        }
        let kept = contents.sites.clone();
        store_login(login, Some(contents)).await?;
        Ok(kept)
    }

    /// Start session `session_id`'s new context `ctx` from its workspace's
    /// saved login, if it has one. Returns the sites whose cookies the
    /// context now holds from it, once it holds them all (or there were
    /// none), so saving back is safe; none when it could not.
    async fn restore_login(&self, cdp: &Cdp, ctx: &str, session_id: &str) -> Option<HashSet<String>> {
        let login = self.login_of(session_id).await.ok()?;
        let contents = match load_login(login).await {
            Ok(contents) => contents,
            Err(e) => {
                tracing::warn!(error = %e.message, "could not read a workspace's browser login");
                return None;
            }
        };
        let sites: HashSet<String> = contents.cookies.iter().filter_map(cookie_site).collect();
        if !contents.cookies.is_empty() {
            if let Err(e) = cdp
                .call(
                    "Storage.setCookies",
                    json!({ "cookies": contents.cookies, "browserContextId": ctx }),
                    None,
                )
                .await
            {
                tracing::warn!(error = %e, "could not restore a workspace's browser login");
                return None;
            }
        }
        let jobs: Vec<_> = contents
            .storage
            .into_iter()
            .map(|o| (o.origin, Some(o.items)))
            .collect();
        if let Err(e) = self.storage_pass(cdp, ctx, jobs).await {
            tracing::warn!(error = %e.message, "could not restore a workspace's site storage");
        }
        Some(sites)
    }

    /// Whether `owner`'s tabs use the shared profile: the person's do, a
    /// lane's never, and a chat's unless its workspace has its own.
    async fn shares_profile(&self, owner: &TabOwner) -> bool {
        match owner {
            TabOwner::Personal => true,
            TabOwner::Lane { .. } => false,
            TabOwner::Session { session_id } => match self.workspace_of(session_id).await {
                Some(workspace) => {
                    !crate::repository_settings::browser_own_profile(&self.db, &workspace).await
                }
                None => true,
            },
        }
    }

    /// Read or write the `localStorage` of each origin in `jobs` in context
    /// `ctx`: write the items given, read the others. A hidden page opens
    /// each origin and its request is answered with an empty page, so
    /// nothing reaches the site and none of its script runs. Returns what
    /// was read, origins with no items left out.
    async fn storage_pass(
        &self,
        cdp: &Cdp,
        ctx: &str,
        jobs: Vec<StorageJob>,
    ) -> Result<Vec<snapshot::OriginStorage>, BrowserError> {
        if jobs.is_empty() {
            return Ok(Vec::new());
        }
        let created = cdp
            .call(
                "Target.createTarget",
                json!({ "url": "about:blank", "browserContextId": ctx, "background": true }),
                None,
            )
            .await?;
        let target = created["targetId"].as_str().unwrap_or_default().to_string();
        let attached = cdp
            .call(
                "Target.attachToTarget",
                json!({ "targetId": target, "flatten": true }),
                None,
            )
            .await;
        let result = match attached {
            Ok(attached) => {
                let session = attached["sessionId"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                self.blank_pages.lock().unwrap().insert(session.clone());
                let result = storage_jobs(cdp, &session, jobs).await;
                self.blank_pages.lock().unwrap().remove(&session);
                result
            }
            Err(e) => Err(e.into()),
        };
        let _ = cdp
            .call("Target.closeTarget", json!({ "targetId": target }), None)
            .await;
        result
    }

    /// Read the tab's URL and title from the engine, then apply them as a
    /// `targetInfoChanged` would.
    fn refresh_info(&self, inner: &Inner, tab_id: &str, generation: u64) {
        let (Some(cdp), Some(live)) = (
            inner.cdp.clone(),
            inner.tabs.get(tab_id).and_then(|t| t.live.clone()),
        ) else {
            return;
        };
        let me = self.me.clone();
        tokio::spawn(async move {
            let Ok(got) = cdp
                .call(
                    "Target.getTargetInfo",
                    json!({ "targetId": live.target_id }),
                    None,
                )
                .await
            else {
                return;
            };
            let Some(service) = me.upgrade() else {
                return;
            };
            let event = Event {
                session_id: None,
                method: "Target.targetInfoChanged".into(),
                params: Arc::new(got),
            };
            service.on_event(generation, event).await;
        });
    }

    /// The engine stopped on purpose: every loaded tab is now discarded.
    async fn on_stopped(&self) {
        let mut inner = self.inner.lock().await;
        inner.cdp = None;
        inner.contexts.clear();
        inner.shared_context = None;
        inner.restored.clear();
        inner.kept_sites.clear();
        let live: Vec<String> = inner
            .tabs
            .iter()
            .filter(|(_, t)| t.live.is_some())
            .map(|(id, _)| id.clone())
            .collect();
        for id in live {
            self.discard_locked(&mut inner, &id);
        }
    }

    /// A new engine generation is running: bring loaded tabs back now
    /// rather than on their next use.
    async fn on_restarted(&self) {
        let mut inner = self.inner.lock().await;
        // Never starts an engine: only one the manager already restarted.
        let Some((cdp, generation)) = self.engine.running().await else {
            return;
        };
        if inner.cdp.is_none() || generation == inner.generation {
            return;
        }
        if let Err(e) = self.resync_locked(&mut inner, cdp, generation).await {
            tracing::warn!(error = %e, "could not restore browser tabs after an engine restart");
        }
    }
}

/// How a sign-in window ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SignInOutcome {
    /// Signed in (seen in its cookies), quit by the person, or Done: take
    /// its sign-in.
    Finished,
    Cancelled,
    TimedOut,
}

/// Wait for the sign-in window on `dir` to end. For a known site its
/// cookies are read every `tools.poll` until the site's login cookie is
/// there; one poll interval later, for those set with it to land, it is
/// quit as ⌘Q does. Any other site waits for Done or ⌘Q. Done quits it the same way,
/// Cancel and the timeout kill it.
async fn watch_signin(
    tools: &super::engine::SignInTools,
    dir: &std::path::Path,
    site: &str,
    child: &mut tokio::process::Child,
    mut ended: tokio::sync::oneshot::Receiver<SignInEnd>,
) -> SignInOutcome {
    let read = |dir: std::path::PathBuf| {
        let watch = tools.watch.clone();
        async move {
            tokio::task::spawn_blocking(move || watch(&dir))
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default()
        }
    };
    // Only a known site's login cookie finishes it; others wait for Done.
    let auto = super::signin_watch::login_for(site).is_some();
    let deadline = tokio::time::sleep(tools.timeout);
    tokio::pin!(deadline);
    let mut seen = false;
    let quit = loop {
        tokio::select! {
            _ = child.wait() => return SignInOutcome::Finished,
            end = &mut ended => match end {
                Ok(SignInEnd::Done) => break true,
                Ok(SignInEnd::Cancel) | Err(_) => break false,
            },
            _ = &mut deadline => {
                let _ = child.kill().await;
                return SignInOutcome::TimedOut;
            }
            _ = tokio::time::sleep(tools.poll), if auto => {
                // Seen at the last read: one more poll interval has passed
                // for the cookies set with it to land, so quit now.
                if seen {
                    break true;
                }
                let now = read(dir.to_path_buf()).await;
                seen = super::signin_watch::signed_in(site, &now);
            }
        }
    };
    if !quit {
        let _ = child.kill().await;
        return SignInOutcome::Cancelled;
    }
    // Quit as ⌘Q does, so Chrome writes its cookies out; SIGTERM, then a
    // kill, only if it will not.
    if let Some(pid) = child.id() {
        if !(tools.quit)(pid).await {
            // SAFETY: signalling the window this service started.
            #[cfg(unix)]
            unsafe {
                libc::kill(pid as i32, libc::SIGTERM)
            };
        }
    }
    if tokio::time::timeout(SIGNIN_QUIT, child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
    SignInOutcome::Finished
}

/// What the person is told when a known site is signed in to.
fn signed_in_note(site: &str) -> String {
    format!("Signed in to {site}.")
}

/// How the sign-in window is ended from Zwiim.
#[derive(Debug, Clone, Copy)]
enum SignInEnd {
    /// Done: quit it gracefully and take its sign-in.
    Done,
    /// Cancel: kill it and take nothing.
    Cancel,
}

/// The cache Chrome keeps for a profile under `~/Library/Application
/// Support/<path>`: macOS Chrome mirrors it to `~/Library/Caches/<path>`.
fn cache_mirror(home: &std::path::Path, dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let rel = dir.strip_prefix(home.join("Library/Application Support")).ok()?;
    Some(home.join("Library/Caches").join(rel))
}

/// Remove a sign-in profile and Chrome's cache mirror of it.
fn remove_signin_dir(dir: &std::path::Path) {
    let _ = std::fs::remove_dir_all(dir);
    if let Some(mirror) = dirs::home_dir().and_then(|home| cache_mirror(&home, dir)) {
        let _ = std::fs::remove_dir_all(mirror);
    }
}

/// Where each sign-in window's own profile is made: `signin-<id>` under
/// `root`, readable by this user only.
fn new_signin_dir(root: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    std::fs::create_dir_all(root)?;
    let dir = root.join(format!("{SIGNIN_PREFIX}{}", uuid::Uuid::new_v4().simple()));
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir)?;
    Ok(dir)
}

/// Remove the sign-in profiles under `root`, and their cache mirrors:
/// what a Host that stopped mid-sign-in, or a sign-in that could not be
/// brought in, left. Run at Host start.
pub fn sweep_signins(root: &std::path::Path) {
    let mirror = dirs::home_dir().and_then(|home| cache_mirror(&home, root));
    for folder in std::iter::once(root.to_path_buf()).chain(mirror) {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            // A window still open keeps its profile, and its cache.
            if entry.file_name().to_string_lossy().starts_with(SIGNIN_PREFIX)
                && !window_alive(&root.join(entry.file_name()))
            {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}

/// Whether the window that owns the sign-in profile `dir` is still running.
fn window_alive(dir: &std::path::Path) -> bool {
    let Some(pid) = std::fs::read_to_string(dir.join(SIGNIN_PID))
        .ok()
        .and_then(|p| p.trim().parse::<u32>().ok())
        .filter(|pid| *pid > 0)
    else {
        return false;
    };
    probe_pid(pid) != PidState::Dead
}

/// Load `url` in the tab of `session` without waiting for the server: a
/// page that wants a sign-in answers only once a person has, and that needs
/// the service.
fn start_navigation(cdp: &Cdp, session: &str, url: &str) {
    let reply = cdp.request(
        "Page.navigate",
        json!({ "url": url }),
        Some(session),
        super::engine::cdp::DEFAULT_TIMEOUT,
    );
    tokio::spawn(async move {
        if let Err(e) = reply.await {
            tracing::debug!(error = %e, "a browser navigation did not start");
        }
    });
}

/// Whether `event` came from a hidden page a workspace login uses.
fn on_blank_page(service: &Weak<BrowserService>, event: &Event) -> bool {
    let (Some(service), Some(session)) = (service.upgrade(), event.session_id.as_deref()) else {
        return false;
    };
    let pages = service.blank_pages.lock().unwrap();
    pages.contains(session)
}

/// Decide a paused page load (`Fetch.enable` in `attach`) by the site
/// policy, without the service lock: a load the service waits on would
/// never come. It goes on, is refused, or waits on a person.
async fn screen(service: Weak<BrowserService>, cdp: Cdp, event: Event) {
    let p = &event.params;
    let session = event.session_id.clone().unwrap_or_default();
    let request = p["requestId"].as_str().unwrap_or_default().to_string();
    let url = p["request"]["url"].as_str().unwrap_or_default();
    let verdict = match service.upgrade() {
        Some(service) => {
            let frame = p["frameId"].as_str().unwrap_or_default();
            service.site_verdict(&session, url, Some(frame)).await
        }
        None => Verdict::Allow,
    };
    let (method, params) = match verdict {
        Verdict::Allow => ("Fetch.continueRequest", json!({ "requestId": request })),
        Verdict::Refuse(code) => {
            if let Some(service) = service.upgrade() {
                service.refused(&session, url, code);
            }
            ui::refuse_load(&request)
        }
        Verdict::Ask => {
            if let Some(service) = service.upgrade() {
                service.ask_site(&session, request, url).await;
            }
            return;
        }
    };
    if let Err(e) = cdp.call(method, params, Some(&session)).await {
        tracing::debug!(error = %e, "a paused page request went away");
    }
}

/// Why new tabs are refused: the browser is at `used` of its `budget`, and
/// which owners hold the most loaded tabs.
fn busiest(inner: &Inner, used: u64, budget: u64) -> String {
    let mut held: HashMap<String, usize> = HashMap::new();
    for tab in inner.tabs.values().filter(|t| t.live.is_some()) {
        let who = match &tab.info.owner {
            TabOwner::Session { session_id } => format!("session {}", short(session_id)),
            TabOwner::Personal => "your own tabs".to_string(),
            TabOwner::Lane { site, .. } => format!("runs on {site}"),
        };
        *held.entry(who).or_default() += 1;
    }
    let mut held: Vec<(String, usize)> = held.into_iter().collect();
    held.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let most: Vec<String> = held
        .iter()
        .take(3)
        .map(|(who, n)| format!("{who} ({n})"))
        .collect();
    format!(
        "The browser is using {} MB of its {} MB, so it opens no new tabs until some close. Most are held by {}.",
        used >> 20,
        budget >> 20,
        if most.is_empty() { "nobody".to_string() } else { most.join(", ") }
    )
}

fn short(id: &str) -> &str {
    id.get(..8).unwrap_or(id)
}

/// Run the governor every [`governor::INTERVAL`] while the service lives.
async fn govern(service: Weak<BrowserService>) {
    let mut tick = tokio::time::interval(governor::INTERVAL);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let Some(service) = service.upgrade() else {
            return;
        };
        service.govern_once().await;
    }
}

/// `url`'s host names, or resolves to, a loopback, private or link-local
/// address. A name that does not resolve in time counts as public.
async fn resolves_local(url: &url::Url) -> bool {
    if sites::is_local_host(url) {
        return true;
    }
    let Some(url::Host::Domain(name)) = url.host() else {
        return false;
    };
    let port = url.port_or_known_default().unwrap_or(80);
    let lookup = tokio::net::lookup_host((name.to_string(), port));
    match tokio::time::timeout(RESOLVE_TIMEOUT, lookup).await {
        Ok(Ok(mut addrs)) => addrs.any(|a| sites::is_local_addr(a.ip())),
        _ => false,
    }
}

fn ui_order(request_id: &str) -> u64 {
    request_id
        .strip_prefix("ui-")
        .and_then(|n| n.parse().ok())
        .unwrap_or(u64::MAX)
}

/// Route engine events to the service until the engine goes away.
async fn pump(
    service: Weak<BrowserService>,
    cdp: Cdp,
    mut events: broadcast::Receiver<Event>,
    generation: u64,
) {
    loop {
        let event = tokio::select! {
            event = events.recv() => event,
            _ = cdp.closed() => return,
        };
        let event = match event {
            Ok(event) => event,
            Err(broadcast::error::RecvError::Lagged(n)) => {
                tracing::warn!(missed = n, "browser tab events fell behind");
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => return,
        };
        if event.method == "Fetch.requestPaused" && !on_blank_page(&service, &event) {
            tokio::spawn(screen(service.clone(), cdp.clone(), event.clone()));
        }
        let Some(service) = service.upgrade() else {
            return;
        };
        service.on_event(generation, event).await;
    }
}

/// Save the shared jar and the workspaces' own logins every `SAVE_PERIOD`
/// while the engine runs, so a crash loses little.
async fn keep_saving(service: Weak<BrowserService>) {
    loop {
        tokio::time::sleep(SAVE_PERIOD).await;
        let Some(service) = service.upgrade() else {
            return;
        };
        if service.inner.lock().await.cdp.is_some() {
            service.save_shared().await;
            service.save_logins().await;
        }
    }
}

/// React to the engine stopping or coming back in a new generation.
/// `state` is subscribed before the service can start the engine, so no
/// generation is missed. A generation the service started itself is already
/// current there, and `on_restarted` leaves it alone.
async fn follow_engine(service: Weak<BrowserService>, mut state: watch::Receiver<EngineState>) {
    let mut last = 0;
    while state.changed().await.is_ok() {
        let now = state.borrow_and_update().clone();
        let Some(service) = service.upgrade() else {
            return;
        };
        match now {
            EngineState::Stopped => service.on_stopped().await,
            EngineState::Running { generation, .. } if generation != last => {
                last = generation;
                service.on_restarted().await;
            }
            _ => {}
        }
    }
}

fn info_of(record: TabRecord) -> TabInfo {
    TabInfo {
        id: record.id,
        owner: record.owner,
        url: record.url,
        title: record.title,
        position: record.position,
        loading: false,
        discarded: record.discarded,
        crashed: false,
        reload_on_save: false,
        preview: None,
    }
}

fn record_of(info: &TabInfo) -> TabRecord {
    TabRecord {
        id: info.id.clone(),
        owner: info.owner.clone(),
        url: info.url.clone(),
        title: info.title.clone(),
        position: info.position,
        discarded: info.discarded,
    }
}

/// Personal tabs first, then sessions by id, then lanes.
fn owner_key(owner: &TabOwner) -> (u8, &str, &str) {
    match owner {
        TabOwner::Personal => (0, "", ""),
        TabOwner::Session { session_id } => (1, session_id.as_str(), ""),
        TabOwner::Lane { site, account } => (2, site.as_str(), account.as_str()),
    }
}

/// Addresses a tab may be sent to. Site policy (design 13.2) comes on top.
/// The tab attached on engine session `session`.
fn tab_on(inner: &Inner, session: &str) -> Option<String> {
    inner
        .tabs
        .iter()
        .find(|(_, t)| t.live.as_ref().is_some_and(|l| l.session_id == session))
        .map(|(id, _)| id.clone())
}

pub(crate) fn check_url(url: &str) -> Result<String, BrowserError> {
    let unsupported = || BrowserError {
        code: "unsupported_url",
        message: format!("the browser cannot open {url}"),
    };
    if url == "about:blank" {
        return Ok(url.to_string());
    }
    let parsed = url::Url::parse(url).map_err(|_| unsupported())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        _ => Err(unsupported()),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    #[test]
    fn google_cookies_are_googles_domains_only() {
        let c = |d: &str| serde_json::json!({ "domain": d });
        for d in [".google.com", "accounts.google.com", "google.co.in", ".youtube.com", "ssl.gstatic.com", "lh3.googleusercontent.com"] {
            assert!(super::is_google(&c(d)), "{d}");
        }
        for d in [".google.de", "www.google.com.au", "google.co.uk"] {
            assert!(super::is_google(&c(d)), "{d}");
        }
        for d in [
            "x.com",
            "notgoogle.com",
            "google.example.evil.com",
            "googleblog.example",
            "mygoogle.com",
            "google.netlify.app",
            "google.github.io",
            "google.com.evil.com",
            "google.example",
        ] {
            assert!(!super::is_google(&c(d)), "{d}");
        }
    }

    #[test]
    fn a_step_picture_is_made_small_and_a_small_one_is_kept() {
        let mut big = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut big, 90)
            .encode_image(&image::RgbImage::new(1600, 1000))
            .unwrap();
        let small = image::load_from_memory(&shrink_jpeg(&big).unwrap()).unwrap();
        assert_eq!((small.width(), small.height()), (480, 300));
        let tiny = super::super::engine::fake::screenshot_jpeg();
        assert_eq!(shrink_jpeg(&tiny).unwrap(), tiny);
    }

    use super::super::engine::fake::FakeEngine;
    use super::*;
    use crate::db::test_helpers::fresh_in_memory_db;

    fn session(id: &str) -> TabOwner {
        TabOwner::Session {
            session_id: id.into(),
        }
    }

    async fn service(fake: &FakeEngine, db: &DatabaseConnection) -> Arc<BrowserService> {
        BrowserService::start(EngineManager::new(fake.start_fn()), db.clone(), None)
            .await
            .unwrap()
    }

    /// Wait until `f` holds for the service's tab `id`.
    async fn until(svc: &BrowserService, id: &str, f: impl Fn(&TabInfo) -> bool) -> TabInfo {
        let reached = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(tab) = svc.tab(id).await.filter(|t| f(t)) {
                    return tab;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
        match reached {
            Ok(tab) => tab,
            Err(_) => panic!("the tab did not reach the state: {:?}", svc.tab(id).await),
        }
    }

    /// The engine session of tab `id`.
    async fn session_of(svc: &BrowserService, id: &str) -> String {
        until(svc, id, |t| !t.loading).await;
        let inner = svc.inner.lock().await;
        inner.tabs[id].live.as_ref().unwrap().session_id.clone()
    }

    fn a_step(action: &str, name: &str, url: &str) -> HelperMessage {
        HelperMessage::Step(
            super::super::recording::step_from_helper(&json!({
                "kind": "step",
                "step": { "action": action, "role": "button", "name": name, "url": url }
            }))
            .unwrap(),
        )
    }

    #[tokio::test]
    async fn recording_only_on_a_personal_tab() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc.open(session("s1"), None).await.unwrap();
        let err = svc.record_start(&tab.id).await.unwrap_err();
        assert_eq!(err.code, "not_personal");
        let mine = svc.open(TabOwner::Personal, None).await.unwrap();
        svc.record_start(&mine.id).await.unwrap();
        assert_eq!(svc.record_start(&mine.id).await.unwrap_err().code, "already_recording");
    }

    #[tokio::test]
    async fn steps_collect_in_order_and_stop_returns_them() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let mine = svc
            .open(TabOwner::Personal, Some("https://jobs.example/search"))
            .await
            .unwrap();
        let session = session_of(&svc, &mine.id).await;
        svc.helper_ready(&session, 7).await;
        let mut events = svc.subscribe();
        svc.record_start(&mine.id).await.unwrap();
        // The helper in the current document is told to record.
        assert!(fake
            .calls("Runtime.evaluate")
            .iter()
            .any(|c| c["contextId"] == 7 && c["expression"] == "globalThis.__zwiimUiHelper.record(true)"));
        svc.helper_said(
            &session,
            7,
            vec![
                a_step("click", "Apply", "https://jobs.example/search"),
                a_step("click", "Next", "https://jobs.example/search"),
            ],
        )
        .await;
        let recorded = loop {
            match events.recv().await.unwrap() {
                BrowserEvent::Recorded { count: 2, .. } => break true,
                _ => continue,
            }
        };
        assert!(recorded);
        let recording = svc.record_stop(&mine.id).await.unwrap();
        assert_eq!(recording.start_url, "https://jobs.example/search");
        let names: Vec<&str> = recording.steps.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["Apply", "Next"]);
        assert_eq!(svc.record_stop(&mine.id).await.unwrap_err().code, "not_recording");
    }

    #[tokio::test]
    async fn a_new_document_rearms_the_recorder_and_adds_a_navigate_step() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let mine = svc
            .open(TabOwner::Personal, Some("https://jobs.example/search"))
            .await
            .unwrap();
        let session = session_of(&svc, &mine.id).await;
        svc.record_start(&mine.id).await.unwrap();
        svc.navigate(&mine.id, Navigation::Url("https://jobs.example/j/1".into()))
            .await
            .unwrap();
        until(&svc, &mine.id, |t| t.url == "https://jobs.example/j/1").await;
        svc.helper_ready(&session, 8).await;
        // A message from the old document's helper is not this page's.
        svc.helper_said(&session, 7, vec![a_step("click", "Stale", "https://jobs.example/search")])
            .await;
        let rearmed = || {
            fake.calls("Runtime.evaluate")
                .iter()
                .any(|c| c["contextId"] == 8 && c["expression"] == "globalThis.__zwiimUiHelper.record(true)")
        };
        tokio::time::timeout(Duration::from_secs(5), async {
            while !rearmed() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the new document records too");
        let recording = svc.record_stop(&mine.id).await.unwrap();
        assert_eq!(recording.steps.len(), 1, "{:?}", recording.steps);
        assert_eq!(recording.steps[0].action, super::super::recording::StepAction::Navigate);
        assert_eq!(recording.steps[0].url, "https://jobs.example/j/1");
    }

    #[tokio::test]
    async fn a_chosen_file_path_joins_its_step() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let mine = svc
            .open(TabOwner::Personal, Some("https://jobs.example/apply"))
            .await
            .unwrap();
        let session = session_of(&svc, &mine.id).await;
        svc.helper_ready(&session, 7).await;
        svc.record_start(&mine.id).await.unwrap();
        let mut events = svc.subscribe();
        fake.emit(
            "Page.fileChooserOpened",
            json!({"frameId": "F1", "mode": "selectSingle", "backendNodeId": 7}),
            Some(&session),
        );
        let request = loop {
            if let BrowserEvent::Ui(r) = events.recv().await.unwrap() {
                if matches!(r.kind, UiKind::FileChooser { .. }) {
                    break r;
                }
            }
        };
        svc.answer(
            &request.request_id,
            &UiAnswer::FileChooser {
                accept: true,
                workspace_id: Some("w1".into()),
                paths: vec!["cv.pdf".into()],
                files: vec![std::path::PathBuf::from("/Users/me/ws/cv.pdf")],
            },
        )
        .await
        .unwrap();
        svc.helper_said(&session, 7, vec![a_step("file", "Upload CV", "https://jobs.example/apply")])
            .await;
        let recording = svc.record_stop(&mine.id).await.unwrap();
        assert_eq!(recording.steps[0].paths, vec!["/Users/me/ws/cv.pdf".to_string()]);
    }

    #[tokio::test]
    async fn closing_the_tab_drops_its_recording() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let mine = svc.open(TabOwner::Personal, None).await.unwrap();
        svc.record_start(&mine.id).await.unwrap();
        svc.close(&mine.id).await.unwrap();
        assert_eq!(svc.record_stop(&mine.id).await.unwrap_err().code, "not_recording");
    }

    #[tokio::test]
    async fn owners_share_the_profile_by_default_and_tabs_are_saved() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let mut events = svc.subscribe();

        let a = svc
            .open(session("s1"), Some("http://localhost:5173/"))
            .await
            .unwrap();
        let b = svc.open(session("s1"), None).await.unwrap();
        let c = svc.open(session("s2"), None).await.unwrap();
        let p = svc.open(TabOwner::Personal, None).await.unwrap();
        assert_eq!(
            (a.position, b.position, c.position, p.position),
            (0, 1, 0, 0)
        );
        assert_eq!(a.url, "http://localhost:5173/");

        // Sessions with no workspace of their own profile, and the person,
        // all use the one shared context, never the engine's default one.
        let shared = svc.inner.lock().await.shared_context.clone().unwrap();
        for c in fake.tab_targets() {
            assert_eq!(c["browserContextId"], shared.as_str());
        }
        assert_eq!(fake.calls("Target.createBrowserContext").len(), 1);

        // Every tab says Chrome, and always with the engine's own hints.
        let overrides = fake.calls("Emulation.setUserAgentOverride");
        assert_eq!(overrides.len(), 4);
        let hints = crate::browser::engine::fake::client_hints();
        for o in &overrides {
            let ua = o["userAgent"].as_str().unwrap();
            assert!(ua.contains("Chrome/157") && !ua.contains("Headless"), "{ua}");
            assert_eq!(o["userAgentMetadata"]["brands"], hints["brands"]);
            assert_eq!(o["userAgentMetadata"]["platform"], "macOS");
            assert_eq!(o["userAgentMetadata"]["mobile"], false);
        }

        let ids: Vec<String> = svc
            .list(Some("s1"))
            .await
            .into_iter()
            .map(|t| t.id)
            .collect();
        assert_eq!(ids, vec![a.id.clone(), b.id.clone()]);
        assert_eq!(svc.list(None).await[0].id, p.id, "personal tabs first");
        assert_eq!(store::load(&db.conn).await.unwrap().len(), 4);
        assert_eq!(events.recv().await.unwrap(), BrowserEvent::Tab(a.clone()));
    }

    fn lane(site: &str, account: &str) -> TabOwner {
        TabOwner::Lane {
            site: site.into(),
            account: account.into(),
        }
    }

    /// Spec 14.1: a lane needs no session, and every run on (site, account)
    /// borrows its one context.
    #[tokio::test]
    async fn a_lane_has_one_context_shared_by_its_tabs_and_no_session() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let mut values = serde_json::Map::new();
        values.insert("browser.session_tabs".into(), json!(1));
        crate::settings::update(&db.conn, &values).await.unwrap();
        let svc = service(&fake, &db.conn).await;

        let item = svc
            .open(lane("jobsy.example", "main"), None)
            .await
            .unwrap();
        // Past the per-session cap: that cap is a chat's, not a lane's.
        let discovery = svc
            .open(lane("jobsy.example", "main"), None)
            .await
            .unwrap();
        let other_account = svc
            .open(lane("jobsy.example", "second"), None)
            .await
            .unwrap();
        let chat = svc.open(session("s1"), None).await.unwrap();

        let contexts: Vec<String> = fake
            .tab_targets()
            .iter()
            .map(|c| c["browserContextId"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(contexts[0], contexts[1], "one lane, one context");
        assert_ne!(contexts[1], contexts[2], "accounts do not share");
        assert_ne!(contexts[0], contexts[3], "a chat does not share a lane's");
        assert_eq!(
            (item.position, discovery.position, other_account.position),
            (0, 1, 0)
        );

        // A session's list never holds lane tabs; the Mac's has them all.
        assert_eq!(svc.list(Some("s1")).await, vec![chat]);
        assert_eq!(svc.list(None).await.len(), 4);
        // Ending a chat leaves the lanes alone.
        svc.close_session("s1").await;
        assert_eq!(svc.list(None).await.len(), 3);
        assert_eq!(store::load(&db.conn).await.unwrap().len(), 3);
    }

    #[tokio::test]
    async fn page_changes_reach_the_tab_and_the_store() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc.open(session("s1"), None).await.unwrap();

        svc.navigate(&tab.id, Navigation::Url("https://example.com/".into()))
            .await
            .unwrap();
        let target = fake.wait_url("https://example.com/").await;
        fake.set_title(&target, "Example Domain");
        until(&svc, &tab.id, |t| t.title == "Example Domain").await;
        assert_eq!(svc.tab(&tab.id).await.unwrap().url, "https://example.com/");

        tokio::time::timeout(Duration::from_secs(5), async {
            while store::load(&db.conn).await.unwrap()[0].title != "Example Domain" {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();

        svc.navigate(&tab.id, Navigation::Url("https://example.org/".into()))
            .await
            .unwrap();
        until(&svc, &tab.id, |t| t.url == "https://example.org/").await;
        svc.navigate(&tab.id, Navigation::Back).await.unwrap();
        until(&svc, &tab.id, |t| t.url == "https://example.com/").await;
        svc.navigate(&tab.id, Navigation::Forward).await.unwrap();
        until(&svc, &tab.id, |t| t.url == "https://example.org/").await;
    }

    #[tokio::test]
    async fn closing_removes_the_target_the_record_and_tells_clients() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc.open(session("s1"), None).await.unwrap();
        let mut events = svc.subscribe();

        svc.close(&tab.id).await.unwrap();
        assert!(fake.lock().targets.is_empty());
        assert!(store::load(&db.conn).await.unwrap().is_empty());
        assert_eq!(
            events.recv().await.unwrap(),
            BrowserEvent::Removed {
                tab_id: tab.id.clone(),
                owner: session("s1")
            }
        );
        assert_eq!(svc.close(&tab.id).await.unwrap_err().code, "tab_not_found");
    }

    /// Open a dialog in the page at `url`; returns the request the clients see.
    async fn open_dialog(
        fake: &FakeEngine,
        events: &mut broadcast::Receiver<BrowserEvent>,
        url: &str,
        params: serde_json::Value,
    ) -> UiRequest {
        let target = fake.wait_url(url).await;
        let session = fake.lock().targets[&target].session.clone().unwrap();
        fake.emit("Page.javascriptDialogOpening", params, Some(&session));
        loop {
            if let BrowserEvent::Ui(request) = events.recv().await.unwrap() {
                return request;
            }
        }
    }

    async fn ui_done(events: &mut broadcast::Receiver<BrowserEvent>) -> String {
        loop {
            if let BrowserEvent::UiDone { request_id, .. } = events.recv().await.unwrap() {
                return request_id;
            }
        }
    }

    /// Spec 14.3: what a page on a lane asks of a person is told to the
    /// run as well (`LaneAsk`); a lane's file chooser is never asked, as
    /// files reach lane pages through `playbook_attach_file`.
    #[tokio::test]
    async fn a_lane_tells_its_run_what_its_page_asks_of_a_person() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc
            .open(lane("jobsy.example", "main"), Some("https://jobsy.example/"))
            .await
            .unwrap();
        let chat = svc
            .open(session("s1"), Some("https://chat.example/"))
            .await
            .unwrap();
        let target = fake.wait_url("https://jobsy.example/").await;
        let page = fake.lock().targets[&target].session.clone().unwrap();
        let chat_target = fake.wait_url("https://chat.example/").await;
        let chat_page = fake.lock().targets[&chat_target].session.clone().unwrap();
        let mut events = svc.subscribe();
        let lane_ask = |need| BrowserEvent::LaneAsk {
            tab_id: tab.id.clone(),
            site: "jobsy.example".into(),
            account: "main".into(),
            need,
        };
        let next_lane_ask = |events: &mut broadcast::Receiver<BrowserEvent>| {
            let mut events = events.resubscribe();
            async move {
                loop {
                    if let e @ BrowserEvent::LaneAsk { .. } = events.recv().await.unwrap() {
                        return e;
                    }
                }
            }
        };

        // A session's dialog is the session's alone.
        let dialog = json!({"type": "confirm", "message": "Sure?", "url": "https://x/"});
        fake.emit("Page.javascriptDialogOpening", dialog.clone(), Some(&chat_page));
        let pending = next_lane_ask(&mut events);
        fake.emit("Page.javascriptDialogOpening", dialog, Some(&page));
        assert_eq!(pending.await, lane_ask(LaneNeed::Page));
        let asked = svc.ui_requests().await;
        assert!(asked.iter().any(|r| r.tab_id == chat.id));
        assert!(asked.iter().any(|r| r.tab_id == tab.id), "the Mac is asked too");

        let pending = next_lane_ask(&mut events);
        fake.emit(
            "Fetch.authRequired",
            json!({"requestId": "r1", "frameId": "F1", "resourceType": "Document",
                   "request": {"url": "https://jobsy.example/account"},
                   "authChallenge": {"source": "Server", "origin": "https://jobsy.example",
                                     "scheme": "basic", "realm": "Jobsy"}}),
            Some(&page),
        );
        assert_eq!(pending.await, lane_ask(LaneNeed::SignIn));

        let before = svc.ui_requests().await.len();
        fake.emit(
            "Page.fileChooserOpened",
            json!({"frameId": "F1", "mode": "selectSingle", "backendNodeId": 7}),
            Some(&page),
        );
        fake.emit(
            "Page.fileChooserOpened",
            json!({"frameId": "F1", "mode": "selectSingle", "backendNodeId": 7}),
            Some(&chat_page),
        );
        // The chat's chooser is asked; the lane's never is.
        loop {
            if let BrowserEvent::Ui(r) = events.recv().await.unwrap() {
                if matches!(r.kind, UiKind::FileChooser { .. }) {
                    assert_eq!(r.tab_id, chat.id);
                    break;
                }
            }
        }
        assert_eq!(svc.ui_requests().await.len(), before + 1);
    }

    #[tokio::test]
    async fn a_dialog_waits_for_the_first_answer() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc
            .open(session("s1"), Some("https://example.com/"))
            .await
            .unwrap();
        let mut events = svc.subscribe();
        let request = open_dialog(
            &fake,
            &mut events,
            "https://example.com/",
            json!({"type": "prompt", "message": "Name?", "defaultPrompt": "Ann",
                   "url": "https://example.com/"}),
        )
        .await;
        assert_eq!((request.tab_id.as_str(), &request.owner), (tab.id.as_str(), &session("s1")));
        assert_eq!(svc.ui_requests().await, vec![request.clone()]);

        let answer = UiAnswer::Dialog {
            accept: true,
            text: Some("Bo".into()),
        };
        svc.answer(&request.request_id, &answer).await.unwrap();
        assert_eq!(
            fake.calls("Page.handleJavaScriptDialog"),
            vec![json!({"accept": true, "promptText": "Bo"})]
        );
        assert_eq!(ui_done(&mut events).await, request.request_id);
        assert!(svc.ui_requests().await.is_empty());
        assert_eq!(
            svc.answer(&request.request_id, &answer).await.unwrap_err().code,
            "request_not_found"
        );
    }

    #[tokio::test]
    async fn a_dialog_ends_with_its_tab_or_unanswered() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let a = svc
            .open(session("s1"), Some("https://a.example/"))
            .await
            .unwrap();
        svc.open(session("s1"), Some("https://b.example/"))
            .await
            .unwrap();
        let mut events = svc.subscribe();
        let alert = json!({"type": "alert", "message": "Hi", "url": ""});

        let first = open_dialog(&fake, &mut events, "https://a.example/", alert.clone()).await;
        svc.close(&a.id).await.unwrap();
        assert_eq!(ui_done(&mut events).await, first.request_id);

        let second = open_dialog(&fake, &mut events, "https://b.example/", alert).await;
        svc.expire(&second.request_id).await;
        assert_eq!(fake.calls("Page.handleJavaScriptDialog"), vec![json!({"accept": false})]);
        assert_eq!(ui_done(&mut events).await, second.request_id);
        assert!(svc.ui_requests().await.is_empty());
    }

    #[tokio::test]
    async fn a_sign_in_waits_for_a_person_apart_from_dialogs() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc
            .open(TabOwner::Personal, Some("https://example.com/"))
            .await
            .unwrap();
        assert_eq!(
            fake.calls("Fetch.enable"),
            vec![json!({"handleAuthRequests": true,
                        "patterns": [{"urlPattern": "*", "resourceType": "Document"}]})]
        );
        let target = fake.wait_url("https://example.com/").await;
        let session = fake.lock().targets[&target].session.clone().unwrap();
        let mut events = svc.subscribe();

        let paused = |id: &str, frame: &str| {
            json!({"requestId": id, "frameId": frame, "resourceType": "Document",
                   "request": {"url": "https://example.com/admin"}})
        };
        let auth = |id: &str| {
            let mut p = paused(id, "F1");
            p["authChallenge"] = json!({"source": "Server", "origin": "https://example.com",
                                        "scheme": "basic", "realm": "Admin"});
            p
        };
        fake.emit("Fetch.requestPaused", paused("r1", "F1"), Some(&session));
        fake.emit("Fetch.authRequired", auth("r1"), Some(&session));
        let sign_in = loop {
            if let BrowserEvent::Ui(r) = events.recv().await.unwrap() {
                break r;
            }
        };
        assert_eq!(
            calls_until(&fake, "Fetch.continueRequest", 1).await,
            vec![json!({"requestId": "r1"})]
        );
        assert!(
            matches!(&sign_in.kind, UiKind::Auth { realm, proxy: false, .. } if realm == "Admin")
        );
        assert_eq!(sign_in.tab_id, tab.id);

        let dialog = open_dialog(
            &fake,
            &mut events,
            "https://example.com/",
            json!({"type": "alert", "message": "Hi", "url": ""}),
        )
        .await;
        let answer = UiAnswer::Auth {
            accept: true,
            username: "ann".into(),
            password: "pw".into(),
        };
        svc.answer(&sign_in.request_id, &answer).await.unwrap();
        assert_eq!(
            fake.calls("Fetch.continueWithAuth"),
            vec![json!({"requestId": "r1", "authChallengeResponse":
                        {"response": "ProvideCredentials", "username": "ann", "password": "pw"}})]
        );
        assert_eq!(ui_done(&mut events).await, sign_in.request_id);
        assert_eq!(svc.ui_requests().await, vec![dialog.clone()], "the dialog stays");
        assert_eq!(
            svc.answer(&dialog.request_id, &answer).await.unwrap_err().code,
            "invalid_answer"
        );

        // A new page in that frame ends a sign-in still waiting.
        fake.emit("Fetch.authRequired", auth("r2"), Some(&session));
        let second = loop {
            if let BrowserEvent::Ui(r) = events.recv().await.unwrap() {
                break r;
            }
        };
        fake.emit("Fetch.requestPaused", paused("r3", "F1"), Some(&session));
        assert_eq!(ui_done(&mut events).await, second.request_id);
        assert_eq!(svc.ui_requests().await, vec![dialog]);
    }

    /// The `method` calls once there are `n` of them.
    async fn calls_until(fake: &FakeEngine, method: &str, n: usize) -> Vec<serde_json::Value> {
        for _ in 0..200 {
            let calls = fake.calls(method);
            if calls.len() >= n {
                return calls;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!(
            "{method} was called {} times, not {n}",
            fake.calls(method).len()
        );
    }

    async fn asked(events: &mut broadcast::Receiver<BrowserEvent>) -> UiRequest {
        loop {
            if let BrowserEvent::Ui(r) = events.recv().await.unwrap() {
                return r;
            }
        }
    }

    fn page_load(id: &str, frame: &str, url: &str) -> serde_json::Value {
        json!({"requestId": id, "frameId": frame, "resourceType": "Document",
               "request": {"url": url}})
    }

    #[tokio::test]
    async fn a_strict_site_list_limits_what_the_agent_loads() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let kept = svc
            .set_strict_sites(
                "s1",
                &["https://GitHub.com/x".into(), "*.example.com".into()],
            )
            .await
            .unwrap();
        assert_eq!(kept, vec!["github.com".to_string(), "*.example.com".into()]);
        assert_eq!(svc.strict_sites("s1").await, kept);
        assert_eq!(
            svc.set_strict_sites("s1", &["not a site".into()])
                .await
                .unwrap_err()
                .code,
            "invalid_site"
        );

        let tab = svc
            .open(session("s1"), Some("https://github.com/"))
            .await
            .unwrap();
        let target = fake.wait_url("https://github.com/").await;
        let cdp_session = fake.lock().targets[&target].session.clone().unwrap();
        let refused = |id: &str| json!({"requestId": id, "errorReason": "BlockedByClient"});

        // The person opened it: anything goes.
        fake.emit(
            "Fetch.requestPaused",
            page_load("r1", &target, "https://other.test/"),
            Some(&cdp_session),
        );
        assert_eq!(
            calls_until(&fake, "Fetch.continueRequest", 1).await,
            vec![json!({"requestId": "r1"})]
        );

        svc.acted(&tab.id, Actor::Agent).await;
        assert_eq!(
            svc.site_check(&tab.id, "https://other.test/").await,
            Verdict::Refuse(sites::ERROR_SITE_NOT_ALLOWED)
        );
        assert_eq!(
            svc.site_check(&tab.id, "https://a.example.com/").await,
            Verdict::Allow
        );
        fake.emit(
            "Fetch.requestPaused",
            page_load("r2", &target, "https://other.test/"),
            Some(&cdp_session),
        );
        assert_eq!(
            calls_until(&fake, "Fetch.failRequest", 1).await,
            vec![refused("r2")]
        );
        // A redirect or link to a listed site, and a frame inside the page.
        fake.emit(
            "Fetch.requestPaused",
            page_load("r3", &target, "https://docs.example.com/"),
            Some(&cdp_session),
        );
        fake.emit(
            "Fetch.requestPaused",
            page_load("r4", "F9", "https://embed.other.test/"),
            Some(&cdp_session),
        );
        let went = calls_until(&fake, "Fetch.continueRequest", 3).await;
        assert!(
            went.contains(&json!({"requestId": "r3"}))
                && went.contains(&json!({"requestId": "r4"}))
        );
        let loads = svc.refused_loads(&tab.id).await;
        assert_eq!(loads.len(), 1);
        assert_eq!(loads[0].url, "https://other.test/");
        assert_eq!(loads[0].code, sites::ERROR_SITE_NOT_ALLOWED);

        // The person clicks: theirs again.
        svc.acted(&tab.id, Actor::Person).await;
        fake.emit(
            "Fetch.requestPaused",
            page_load("r5", &target, "https://other.test/"),
            Some(&cdp_session),
        );
        calls_until(&fake, "Fetch.continueRequest", 4).await;

        // Personal tabs and other sessions are not limited.
        svc.set_strict_sites("s1", &[]).await.unwrap();
        svc.acted(&tab.id, Actor::Agent).await;
        assert!(svc.refused_loads(&tab.id).await.is_empty());
        fake.emit(
            "Fetch.requestPaused",
            page_load("r6", &target, "https://other.test/"),
            Some(&cdp_session),
        );
        calls_until(&fake, "Fetch.continueRequest", 5).await;
        assert_eq!(fake.calls("Fetch.failRequest").len(), 1);
    }

    #[tokio::test]
    async fn asking_lets_the_person_allow_or_deny_a_site_for_the_session() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let on = serde_json::Map::from_iter([(
            crate::settings::BROWSER_AGENT_ASK_SITES.to_string(),
            json!(true),
        )]);
        crate::settings::update(&db.conn, &on).await.unwrap();
        let tab = svc
            .open(session("s1"), Some("https://start.test/"))
            .await
            .unwrap();
        let target = fake.wait_url("https://start.test/").await;
        let cdp_session = fake.lock().targets[&target].session.clone().unwrap();
        svc.acted(&tab.id, Actor::Agent).await;
        let mut events = svc.subscribe();

        fake.emit(
            "Fetch.requestPaused",
            page_load("r1", &target, "https://example.com/a"),
            Some(&cdp_session),
        );
        let first = asked(&mut events).await;
        assert!(
            matches!(&first.kind, UiKind::Site { site, local: false, .. } if site == "example.com:443")
        );
        assert!(
            fake.calls("Fetch.continueRequest").is_empty(),
            "the page waits"
        );
        // A newer load replaces the one waiting.
        fake.emit(
            "Fetch.requestPaused",
            page_load("r2", &target, "https://example.com/b"),
            Some(&cdp_session),
        );
        let second = asked(&mut events).await;
        assert_eq!(
            fake.calls("Fetch.failRequest"),
            vec![json!({"requestId": "r1", "errorReason": "BlockedByClient"})]
        );
        assert_eq!(svc.ui_requests().await, vec![second.clone()]);
        svc.answer(
            &second.request_id,
            &UiAnswer::Site {
                allow: true,
                always: false,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            fake.calls("Fetch.continueRequest"),
            vec![json!({"requestId": "r2"})]
        );
        fake.emit(
            "Fetch.requestPaused",
            page_load("r3", &target, "https://example.com/c"),
            Some(&cdp_session),
        );
        calls_until(&fake, "Fetch.continueRequest", 2).await;

        fake.emit(
            "Fetch.requestPaused",
            page_load("r4", &target, "http://127.0.0.1:9/"),
            Some(&cdp_session),
        );
        let local = asked(&mut events).await;
        assert!(matches!(&local.kind, UiKind::Site { local: true, .. }));
        svc.answer(
            &local.request_id,
            &UiAnswer::Site {
                allow: false,
                always: false,
            },
        )
        .await
        .unwrap();
        fake.emit(
            "Fetch.requestPaused",
            page_load("r5", &target, "http://127.0.0.1:9/x"),
            Some(&cdp_session),
        );
        let failed = calls_until(&fake, "Fetch.failRequest", 3).await;
        assert_eq!(failed[2]["requestId"], "r5", "denied without asking again");

        // Always: every session, and kept.
        fake.emit(
            "Fetch.requestPaused",
            page_load("r6", &target, "https://docs.test/"),
            Some(&cdp_session),
        );
        let docs = asked(&mut events).await;
        svc.answer(
            &docs.request_id,
            &UiAnswer::Site {
                allow: true,
                always: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            store::approved_sites(&db.conn).await.unwrap(),
            vec!["docs.test:443".to_string()]
        );
        let other = svc
            .open(session("s2"), Some("https://start.test/"))
            .await
            .unwrap();
        svc.acted(&other.id, Actor::Agent).await;
        assert_eq!(
            svc.site_check(&other.id, "https://docs.test/").await,
            Verdict::Allow
        );
        assert_eq!(
            svc.site_check(&other.id, "https://example.com/").await,
            Verdict::Ask
        );
    }

    #[tokio::test]
    async fn the_governor_frees_memory_from_tabs_nobody_uses() {
        use governor::Pressure;
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let mut ids = Vec::new();
        for _ in 0..4 {
            ids.push(svc.open(session("s1"), None).await.unwrap().id);
        }
        let [viewed, driven, old, older] = [&ids[0], &ids[1], &ids[2], &ids[3]];
        svc.viewing(viewed, true);
        svc.agent_used(driven);
        {
            let now = tokio::time::Instant::now();
            let mut usage = svc.usage_mut();
            for (id, age) in [(viewed, 900), (old, 600), (older, 1200)] {
                usage
                    .last_used
                    .insert(id.clone(), now - Duration::from_secs(age));
            }
        }
        let frozen = |id: &str| svc.usage_mut().frozen.contains(id);
        let discarded = |svc: Arc<BrowserService>, id: String| async move {
            svc.tab(&id).await.unwrap().discarded
        };

        // Under the first rung nothing happens.
        svc.ease(50, 100, Pressure::Normal).await;
        assert!(fake.calls("Page.setWebLifecycleState").is_empty());

        // Freeze the idle ones, discard the least recently used.
        svc.ease(86, 100, Pressure::Normal).await;
        assert!(discarded(svc.clone(), older.clone()).await);
        assert!(frozen(old) && !frozen(viewed) && !frozen(driven));
        assert_eq!(
            fake.calls("Page.setWebLifecycleState"),
            vec![json!({"state": "frozen"})]
        );
        assert!(!discarded(svc.clone(), viewed.clone()).await);

        // Used again: it wakes first.
        svc.session(old).await.unwrap();
        assert!(!frozen(old));
        assert_eq!(
            fake.calls("Page.setWebLifecycleState").last().unwrap(),
            &json!({"state": "active"})
        );

        // At the budget, new tabs wait; below it, they open again.
        svc.ease(100, 100, Pressure::Normal).await;
        let full = svc.open(session("s2"), None).await.unwrap_err();
        assert_eq!(full.code, "browser_memory_full");
        assert!(full.message.contains("session s1 (3)"), "{}", full.message);
        svc.ease(10, 100, Pressure::Normal).await;
        svc.open(session("s2"), None).await.unwrap();

        // Critical: everything not in use goes.
        svc.viewing(viewed, false);
        {
            let past = tokio::time::Instant::now() - Duration::from_secs(600);
            svc.usage_mut().agent_at.insert(driven.clone(), past);
        }
        svc.ease(10, 100, Pressure::Critical).await;
        for id in [viewed, driven, old] {
            assert!(discarded(svc.clone(), id.clone()).await, "{id}");
        }
    }

    /// Spec 15.4: memory pressure never takes the tab of a lane whose item
    /// is working, even unseen and idle; an idle lane's tab goes as any.
    #[tokio::test]
    async fn the_governor_keeps_a_working_lanes_tabs() {
        use governor::Pressure;
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let working = svc.open(lane("jobsy.example", "main"), None).await.unwrap();
        let idle = svc.open(lane("acme.example", "main"), None).await.unwrap();
        let discarded = |id: &str| {
            let (svc, id) = (svc.clone(), id.to_string());
            async move { svc.tab(&id).await.unwrap().discarded }
        };
        svc.set_working_lanes([lane("jobsy.example", "main")].into());
        svc.ease(10, 100, Pressure::Critical).await;
        assert!(discarded(&idle.id).await);
        assert!(!discarded(&working.id).await);

        // Its item done, the lane's tab may go too.
        svc.set_working_lanes(Default::default());
        svc.ease(10, 100, Pressure::Critical).await;
        assert!(discarded(&working.id).await);
    }

    #[tokio::test]
    async fn a_session_holds_at_most_its_share_of_tabs() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        for _ in 0..crate::settings::DEFAULT_SESSION_TABS {
            svc.open(session("s1"), None).await.unwrap();
        }
        assert_eq!(
            svc.open(session("s1"), None).await.unwrap_err().code,
            "too_many_tabs"
        );
        // The person's choice moves the cap.
        let mut values = serde_json::Map::new();
        values.insert("browser.session_tabs".into(), json!(2));
        crate::settings::update(&db.conn, &values).await.unwrap();
        svc.open(session("s3"), None).await.unwrap();
        svc.open(session("s3"), None).await.unwrap();
        let refused = svc.open(session("s3"), None).await.unwrap_err();
        assert_eq!(refused.code, "too_many_tabs");
        assert!(
            refused.message.contains("has 2 browser tabs"),
            "{}",
            refused.message
        );
        svc.open(session("s2"), None).await.unwrap();
        svc.open(TabOwner::Personal, None).await.unwrap();
    }

    /// The cap is each owner's own: tabs other sessions hold, however many,
    /// never block a new session's first tab (P18).
    #[tokio::test]
    async fn other_sessions_tabs_never_block_a_new_session() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        // Three sessions at their cap: more tabs than the person's own cap.
        for s in ["s1", "s2", "s3"] {
            for _ in 0..crate::settings::DEFAULT_SESSION_TABS {
                svc.open(session(s), None).await.unwrap();
            }
        }
        assert!(svc.list(None).await.len() > governor::MAX_TABS);
        svc.open(session("s4"), None).await.unwrap();
        svc.open(TabOwner::Personal, None).await.unwrap();
        // The person's own tabs have their own cap, and say so plainly.
        for _ in 1..governor::MAX_TABS {
            svc.open(TabOwner::Personal, None).await.unwrap();
        }
        let refused = svc.open(TabOwner::Personal, None).await.unwrap_err();
        assert_eq!(refused.code, "too_many_tabs");
        assert_eq!(
            refused.message,
            "You have 30 browser tabs open, the most. Close one to open another."
        );
        // A full session's message names the chat and what to do.
        let refused = svc.open(session("s1"), None).await.unwrap_err();
        assert_eq!(
            refused.message,
            "This chat has 20 browser tabs open, its most. Close one to open another."
        );
    }

    /// A lane has its own cap of 30, and says which sign-in is full.
    #[tokio::test]
    async fn a_lane_holds_at_most_its_own_tabs() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        for _ in 0..governor::MAX_TABS {
            svc.open(lane("jobsy.example", "main"), None).await.unwrap();
        }
        let refused = svc
            .open(lane("jobsy.example", "main"), None)
            .await
            .unwrap_err();
        assert_eq!(refused.code, "too_many_tabs");
        assert_eq!(
            refused.message,
            "The sign-in for jobsy.example has 30 browser tabs open, its most. Close one to open another."
        );
        svc.open(lane("jobsy.example", "second"), None).await.unwrap();
    }

    /// Every owner's tabs together stop at the safety ceiling, with a message
    /// that says it is all of Zwiim's browser, not this chat.
    #[tokio::test]
    async fn every_owners_tabs_stop_at_the_safety_ceiling() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let per = crate::settings::DEFAULT_SESSION_TABS;
        for s in 0..governor::MAX_TABS_IN_ALL / per {
            for _ in 0..per {
                svc.open(session(&format!("s{s}")), None).await.unwrap();
            }
        }
        assert_eq!(svc.list(None).await.len(), governor::MAX_TABS_IN_ALL);
        let refused = svc.open(session("fresh"), None).await.unwrap_err();
        assert_eq!(refused.code, "too_many_tabs");
        assert_eq!(
            refused.message,
            "Zwiim's browser has 120 tabs open across every chat, its most. Close some to open another."
        );
    }

    /// A session's cookies for the sites the person picks become its
    /// workspace's login, and the workspace's next session starts signed in
    /// (design 6.3).
    #[tokio::test]
    async fn a_workspace_login_carries_chosen_sites_to_new_sessions() {
        use crate::db::test_helpers::{seed_conversation, seed_worktree_folder};
        use sea_orm::EntityTrait;
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let wt = dir.path().join("wt");
        std::fs::create_dir_all(&wt).unwrap();
        let folder = seed_worktree_folder(&db, wt.to_str().unwrap()).await;
        let mut sids = Vec::new();
        for _ in 0..2 {
            let conv =
                seed_conversation(&db, folder, crate::models::agent::AgentType::ClaudeCode).await;
            sids.push(
                crate::db::entities::conversation::Entity::find_by_id(conv)
                    .one(&db.conn)
                    .await
                    .unwrap()
                    .unwrap()
                    .session_id
                    .unwrap(),
            );
        }
        // Its chats keep their own profile, started from the login.
        let workspace = crate::workspace::workspace_id_of(&db.conn, folder)
            .await
            .unwrap()
            .unwrap();
        let mut own = serde_json::Map::new();
        own.insert("browser.profile".into(), json!("own"));
        crate::repository_settings::update(&db.conn, &workspace, &own)
            .await
            .unwrap();
        let svc = BrowserService::start(
            EngineManager::new(fake.start_fn()),
            db.conn.clone(),
            Some(Snapshot::with_key(
                dir.path().join("personal.snapshot"),
                [3; 32],
            )),
        )
        .await
        .unwrap();

        // Before any tab there is nothing to keep.
        let none = svc.login_sites(&sids[0]).await.unwrap();
        assert!(none.available.is_empty() && none.saved.is_empty());

        svc.open(session(&sids[0]), None).await.unwrap();
        let ctx = svc.inner.lock().await.contexts[&session(&sids[0])].clone();
        fake.lock().cookies.insert(
            ctx,
            vec![
                json!({ "name": "sid", "value": "secret-a", "domain": ".app.example", "path": "/", "session": true }),
                json!({ "name": "t", "value": "secret-b", "domain": "other.example", "path": "/", "expires": 1_900_000_000.0 }),
            ],
        );
        let sites = svc.login_sites(&sids[0]).await.unwrap();
        assert_eq!(sites.available, ["app.example", "other.example"]);
        assert_eq!(
            svc.save_login(&sids[0], &["nothing.example".into()])
                .await
                .unwrap_err()
                .code,
            "nothing_to_save"
        );
        assert_eq!(
            svc.save_login(&sids[0], &["App.Example".into()])
                .await
                .unwrap(),
            ["app.example"]
        );
        let files: Vec<_> = std::fs::read_dir(dir.path().join("logins"))
            .unwrap()
            .collect();
        assert_eq!(files.len(), 1);
        let on_disk = std::fs::read(files[0].as_ref().unwrap().path()).unwrap();
        assert!(!String::from_utf8_lossy(&on_disk).contains("secret-a"));

        // The next session starts with app.example's cookie, not the other.
        svc.open(session(&sids[1]), None).await.unwrap();
        let ctx = svc.inner.lock().await.contexts[&session(&sids[1])].clone();
        let jar = fake.lock().cookies.get(&ctx).cloned().unwrap_or_default();
        assert_eq!(jar.len(), 1);
        assert_eq!(jar[0]["value"], "secret-a");
        assert_eq!(
            svc.login_sites(&sids[1]).await.unwrap().saved,
            ["app.example"]
        );

        assert!(svc
            .forget_login(&sids[1], &["app.example".into()])
            .await
            .unwrap()
            .is_empty());
        assert!(svc.login_sites(&sids[1]).await.unwrap().saved.is_empty());
        assert_eq!(
            std::fs::read_dir(dir.path().join("logins"))
                .unwrap()
                .count(),
            0
        );
    }

    /// A site that keeps its sign-in in `localStorage` alone is kept too:
    /// read and written on a hidden page whose request never reaches the
    /// site (design 6.3).
    #[tokio::test]
    async fn a_workspace_login_carries_local_storage() {
        use crate::db::test_helpers::{seed_conversation, seed_worktree_folder};
        use sea_orm::EntityTrait;
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let wt = dir.path().join("wt");
        std::fs::create_dir_all(&wt).unwrap();
        let folder = seed_worktree_folder(&db, wt.to_str().unwrap()).await;
        let mut sids = Vec::new();
        for _ in 0..2 {
            let conv =
                seed_conversation(&db, folder, crate::models::agent::AgentType::ClaudeCode).await;
            sids.push(
                crate::db::entities::conversation::Entity::find_by_id(conv)
                    .one(&db.conn)
                    .await
                    .unwrap()
                    .unwrap()
                    .session_id
                    .unwrap(),
            );
        }
        let svc = BrowserService::start(
            EngineManager::new(fake.start_fn()),
            db.conn.clone(),
            Some(Snapshot::with_key(
                dir.path().join("personal.snapshot"),
                [3; 32],
            )),
        )
        .await
        .unwrap();
        svc.open(session(&sids[0]), Some("http://app.example:3000/home"))
            .await
            .unwrap();
        fake.wait_url("http://app.example:3000/home").await;
        let ctx = svc.inner.lock().await.contexts[&session(&sids[0])].clone();
        fake.lock().local_storage.insert(
            (ctx, "http://app.example:3000".into()),
            vec![("token".into(), "secret-token".into())],
        );
        assert_eq!(
            svc.login_sites(&sids[0]).await.unwrap().available,
            ["app.example"]
        );
        assert_eq!(
            svc.save_login(&sids[0], &["app.example".into()])
                .await
                .unwrap(),
            ["app.example"]
        );
        // The hidden page's requests were answered, never let go on.
        assert_eq!(fake.calls("Fetch.fulfillRequest").len(), 2);
        assert!(fake.calls("Fetch.continueRequest").is_empty());
        let tabs_now = fake.lock().targets.len();
        assert_eq!(tabs_now, 1, "the hidden page closed");

        svc.open(session(&sids[1]), None).await.unwrap();
        let ctx = svc.inner.lock().await.contexts[&session(&sids[1])].clone();
        assert_eq!(
            fake.lock()
                .local_storage
                .get(&(ctx, "http://app.example:3000".into())),
            Some(&vec![("token".to_string(), "secret-token".to_string())])
        );
        assert_eq!(fake.lock().targets.len(), 2);
    }

    /// A printed page lands as a PDF in its session's downloads folder,
    /// read from the engine's stream to the end.
    #[tokio::test]
    async fn printing_saves_the_whole_pdf_beside_the_downloads() {
        use crate::db::test_helpers::{seed_conversation, seed_worktree_folder};
        use sea_orm::EntityTrait;
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let wt = dir.path().join("wt");
        std::fs::create_dir_all(&wt).unwrap();
        let folder = seed_worktree_folder(&db, wt.to_str().unwrap()).await;
        let conv =
            seed_conversation(&db, folder, crate::models::agent::AgentType::ClaudeCode).await;
        let sid = crate::db::entities::conversation::Entity::find_by_id(conv)
            .one(&db.conn)
            .await
            .unwrap()
            .unwrap()
            .session_id
            .unwrap();
        let svc = service(&fake, &db.conn).await;
        let tab = svc
            .open(session(&sid), Some("https://example.com/a"))
            .await
            .unwrap();

        let name = svc.print(&tab.id).await.unwrap();
        assert_eq!(name, "example.com.pdf");
        let folder = svc.files_folder(&session(&sid)).await.unwrap();
        assert_eq!(std::fs::read(folder.join(&name)).unwrap(), b"%PDF-%%EOF");
        assert_eq!(fake.calls("IO.close").len(), 1);
        // A second print never overwrites the first.
        fake.lock().reads = 0;
        assert_eq!(svc.print(&tab.id).await.unwrap(), "example.com (1).pdf");
    }

    #[tokio::test]
    async fn dropped_files_reach_the_page_as_a_person_dragged_them() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc.open(TabOwner::Personal, None).await.unwrap();
        let file = std::path::PathBuf::from("/work/a.png");
        svc.drop_files(&tab.id, 10.0, 20.0, &[file]).await.unwrap();
        let drags = fake.calls("Input.dispatchDragEvent");
        let kinds: Vec<_> = drags.iter().map(|d| d["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["dragEnter", "dragOver", "drop"]);
        assert_eq!(drags[2]["data"]["files"], json!(["/work/a.png"]));
        assert_eq!(drags[2]["x"], json!(10.0));
    }

    /// The session's tab follows its dev server: opened for the first, kept
    /// while it runs, taken by the next once it stops (design 10.5).
    #[tokio::test]
    async fn the_session_tab_follows_its_dev_server() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let first = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let a = first.local_addr().unwrap().port();
        let second = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let b = second.local_addr().unwrap().port();

        svc.show_dev_server("s1", a).await;
        fake.wait_url(&format!("http://localhost:{a}/")).await;
        assert_eq!(svc.list(Some("s1")).await.len(), 1);

        // A second server while the first runs leaves the tab alone.
        svc.show_dev_server("s1", b).await;
        let tabs = svc.list(Some("s1")).await;
        assert_eq!(tabs.len(), 1);
        assert_eq!(tabs[0].url, format!("http://localhost:{a}/"));

        // Once the first stops, the next one takes its tab.
        drop(first);
        svc.show_dev_server("s1", b).await;
        fake.wait_url(&format!("http://localhost:{b}/")).await;
        assert_eq!(svc.list(Some("s1")).await.len(), 1);
        // Another session's tabs are its own.
        assert!(svc.list(Some("s2")).await.is_empty());
    }

    #[tokio::test]
    async fn a_page_waiting_on_its_server_holds_nothing_up() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc.open(TabOwner::Personal, None).await.unwrap();
        fake.lock().hold_navigations = true;
        let mut events = svc.subscribe();
        tokio::time::timeout(
            Duration::from_secs(2),
            svc.navigate(&tab.id, Navigation::Url("https://example.com/".into())),
        )
        .await
        .expect("navigate returns before the page answers")
        .unwrap();

        // Meanwhile its sign-in still reaches a person.
        let target = fake.wait_url("https://example.com/").await;
        let session = fake.lock().targets[&target].session.clone().unwrap();
        fake.emit(
            "Fetch.authRequired",
            json!({"requestId": "r1", "frameId": target, "request": {"url": "https://example.com/"},
                   "authChallenge": {"source": "Server", "origin": "https://example.com",
                                     "scheme": "basic", "realm": ""}}),
            Some(&session),
        );
        let asked = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if let BrowserEvent::Ui(r) = events.recv().await.unwrap() {
                    return r;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(asked.tab_id, tab.id);
    }

    #[tokio::test]
    async fn a_download_is_shown_then_named_as_the_page_named_it() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        svc.open(TabOwner::Personal, None).await.unwrap();
        svc.open(session("gone"), None).await.unwrap();
        // One behaviour, the shared profile's: the person's Downloads.
        let behaviors = fake.calls("Browser.setDownloadBehavior");
        assert_eq!(behaviors.len(), 1);
        assert_eq!(behaviors[0]["behavior"], "allowAndName");
        assert_eq!(behaviors[0]["eventsEnabled"], true);
        assert_eq!(behaviors[0]["browserContextId"], svc.inner.lock().await.shared_context.clone().unwrap());
        assert!(behaviors[0]["downloadPath"].as_str().unwrap().ends_with("Downloads"));

        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("report.pdf"), "older").unwrap();
        let saved = dir.path().join("0c1d-guid");
        std::fs::write(&saved, "new").unwrap();
        let label = "report-for-the-download-test.pdf";
        fake.emit(
            "Browser.downloadWillBegin",
            json!({"guid": "0c1d-guid", "frameId": "F", "url": "https://example.com/r",
                   "suggestedFilename": label}),
            None,
        );
        fake.emit(
            "Browser.downloadProgress",
            json!({"guid": "0c1d-guid", "totalBytes": 3, "receivedBytes": 2, "state": "inProgress"}),
            None,
        );
        let listed = |want: Option<(u64, Option<u64>)>| async move {
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    let found = crate::downloads::global()
                        .list()
                        .into_iter()
                        .find(|d| d.label == label)
                        .map(|d| (d.received, d.total));
                    if found == want {
                        return;
                    }
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            })
            .await
            .expect("the download row changes");
        };
        listed(Some((2, Some(3)))).await;
        assert!(svc.in_flight().await.contains("0c1d-guid"), "while it downloads");

        fake.emit(
            "Browser.downloadProgress",
            json!({"guid": "0c1d-guid", "totalBytes": 3, "receivedBytes": 3, "state": "completed",
                   "filePath": saved}),
            None,
        );
        listed(None).await;
        // Listed only once it has its name.
        assert!(!svc.in_flight().await.contains("0c1d-guid"));
        assert_eq!(std::fs::read_to_string(dir.path().join(label)).unwrap(), "new");
        // Gatekeeper checks what is opened from it, as from any browser.
        #[cfg(target_os = "macos")]
        assert!(saving::quarantine_of(&dir.path().join(label))
            .unwrap()
            .ends_with(";Zwiim;"));
        assert!(!saved.exists());
        assert_eq!(std::fs::read_to_string(dir.path().join("report.pdf")).unwrap(), "older");
    }

    #[tokio::test]
    async fn a_page_that_closes_itself_is_removed() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc
            .open(session("s1"), Some("https://example.com/"))
            .await
            .unwrap();
        let target = fake.wait_url("https://example.com/").await;
        fake.lock().targets.remove(&target);
        fake.emit(
            "Target.targetDestroyed",
            json!({ "targetId": target }),
            None,
        );
        tokio::time::timeout(Duration::from_secs(5), async {
            while svc.tab(&tab.id).await.is_some() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn an_ended_session_loses_its_tabs_and_context() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        svc.open(session("s1"), None).await.unwrap();
        svc.open(session("s1"), None).await.unwrap();
        let other = svc.open(session("s2"), None).await.unwrap();

        svc.close_session("s1").await;
        assert_eq!(svc.list(None).await, vec![other]);
        // Its context was the shared profile, which stays.
        assert!(fake.calls("Target.disposeBrowserContext").is_empty());
    }

    #[tokio::test]
    async fn after_a_host_restart_tabs_are_discarded_until_used() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let tab = {
            let svc = service(&fake, &db.conn).await;
            svc.open(session("s1"), Some("https://example.com/"))
                .await
                .unwrap()
        };

        let fresh = FakeEngine::default();
        let svc = service(&fresh, &db.conn).await;
        let listed = svc.list(None).await;
        assert_eq!(listed.len(), 1);
        assert!(listed[0].discarded);
        assert_eq!(fresh.lock().starts, 0, "listing does not start the engine");

        let back = svc.activate(&tab.id).await.unwrap();
        assert!(!back.discarded);
        assert_eq!(fresh.lock().starts, 1);
        fresh.wait_url("https://example.com/").await;
        assert!(!store::load(&db.conn).await.unwrap()[0].discarded);
    }

    // Real time: the database pool's timeouts fire at once under paused time.
    // The restart waits 1 s.
    #[tokio::test]
    async fn after_an_engine_crash_loaded_tabs_open_again() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc
            .open(session("s1"), Some("https://example.com/"))
            .await
            .unwrap();

        fake.crash();
        tokio::time::timeout(Duration::from_secs(10), async {
            while fake.target_of_url("https://example.com/").is_none() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the tab was opened again in the new engine");
        assert_eq!(fake.lock().starts, 2);
        let restored = svc.tab(&tab.id).await.unwrap();
        assert!(!restored.discarded);
        let (_, session_id) = svc.session(&tab.id).await.unwrap();
        let target = fake.wait_url("https://example.com/").await;
        assert_eq!(
            fake.lock().targets[&target].session.as_deref(),
            Some(session_id.as_str())
        );
    }

    #[tokio::test]
    async fn stopping_the_engine_discards_loaded_tabs() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc.open(session("s1"), None).await.unwrap();

        svc.engine().stop().await;
        until(&svc, &tab.id, |t| t.discarded).await;
    }

    #[tokio::test]
    async fn a_popup_becomes_a_tab_of_the_openers_owner() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        let opener = svc
            .open(session("s1"), Some("https://app.example/"))
            .await
            .unwrap();
        let opener_target = fake.wait_url("https://app.example/").await;

        let popup = fake.open_popup(&opener_target, "https://auth.example/login");
        let tabs = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let tabs = svc.list(Some("s1")).await;
                if tabs.len() == 2 {
                    return tabs;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(tabs[0].id, opener.id);
        assert_eq!(tabs[1].url, "https://auth.example/login");
        assert_eq!(tabs[1].position, 1);
        assert!(fake.lock().targets[&popup].session.is_some(), "attached");

        // A target whose opener is not one of our tabs is left alone.
        fake.emit(
            "Target.targetCreated",
            json!({ "targetInfo": { "targetId": "stray", "type": "page", "url": "https://x.example/", "openerId": "not-ours" } }),
            None,
        );
        let other = svc.open(session("s2"), None).await.unwrap();
        assert_eq!(svc.list(Some("s2")).await, vec![other]);
        assert_eq!(svc.list(Some("s1")).await.len(), 2);
    }

    /// A page cannot open windows past its session's tab cap: the window is
    /// closed and the opener notes why (design 11.2).
    #[tokio::test]
    async fn a_popup_past_the_session_cap_is_closed() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let mut values = serde_json::Map::new();
        values.insert("browser.session_tabs".into(), json!(1));
        crate::settings::update(&db.conn, &values).await.unwrap();
        let svc = service(&fake, &db.conn).await;
        let opener = svc
            .open(session("s1"), Some("https://app.example/"))
            .await
            .unwrap();
        let opener_target = fake.wait_url("https://app.example/").await;

        let popup = fake.open_popup(&opener_target, "https://spam.example/");
        tokio::time::timeout(Duration::from_secs(5), async {
            while fake.lock().targets.contains_key(&popup) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the popup was closed");
        assert_eq!(svc.list(Some("s1")).await.len(), 1);
        let refused = svc.refused_loads(&opener.id).await;
        assert_eq!(refused.len(), 1);
        assert_eq!(refused[0].url, "https://spam.example/");
        assert_eq!(refused[0].code, "too_many_tabs");
    }

    use super::super::engine::fake::DEFAULT_CONTEXT;

    /// The context of the last tab opened.
    fn last_ctx(fake: &FakeEngine) -> String {
        let calls = fake.tab_targets();
        calls.last().unwrap()["browserContextId"]
            .as_str()
            .unwrap()
            .to_string()
    }

    /// The shared profile's context in the running engine.
    async fn shared_ctx(svc: &BrowserService) -> String {
        svc.inner.lock().await.shared_context.clone().unwrap()
    }

    fn cookie(name: &str, value: &str, domain: &str) -> Value {
        json!({ "name": name, "value": value, "domain": domain, "path": "/", "session": true })
    }

    fn personal_snapshot(dir: &tempfile::TempDir) -> Snapshot {
        Snapshot::with_key(dir.path().join("personal.snapshot"), [3; 32])
    }

    /// `(domain, value)` of each cookie in the fake's context `ctx`.
    fn jar(fake: &FakeEngine, ctx: &str) -> Vec<(String, String)> {
        sorted(fake.lock().cookies.get(ctx).cloned().unwrap_or_default())
    }

    /// `(domain, value)` of each cookie the shared jar on disk holds.
    fn saved(dir: &tempfile::TempDir) -> Vec<(String, String)> {
        sorted(personal_snapshot(dir).load().unwrap().cookies)
    }

    fn sorted(cookies: Vec<Value>) -> Vec<(String, String)> {
        let mut all: Vec<(String, String)> = cookies
            .iter()
            .map(|c| {
                (
                    c["domain"].as_str().unwrap().to_string(),
                    c["value"].as_str().unwrap().to_string(),
                )
            })
            .collect();
        all.sort();
        all
    }

    fn pairs(of: &[(&str, &str)]) -> Vec<(String, String)> {
        of.iter().map(|(d, v)| (d.to_string(), v.to_string())).collect()
    }

    async fn start_with_personal(
        fake: &FakeEngine,
        dir: &tempfile::TempDir,
    ) -> Arc<BrowserService> {
        let db = fresh_in_memory_db().await;
        start_on(fake, &db, dir).await
    }

    async fn start_on(
        fake: &FakeEngine,
        db: &crate::db::AppDatabase,
        dir: &tempfile::TempDir,
    ) -> Arc<BrowserService> {
        BrowserService::start(
            EngineManager::new(fake.start_fn()),
            db.conn.clone(),
            Some(personal_snapshot(dir)),
        )
        .await
        .unwrap()
    }

    /// The shared profile is a context the Host made, started from the
    /// shared jar; the engine's own profile is emptied and never used.
    #[tokio::test]
    async fn the_shared_profile_is_the_hosts_context_restored_from_its_jar() {
        let dir = tempfile::tempdir().unwrap();
        personal_snapshot(&dir)
            .save(&snapshot::Contents {
                cookies: vec![cookie("sid", "kept", "x.example")],
                ..Default::default()
            })
            .unwrap();
        let fake = FakeEngine::default();
        fake.lock()
            .cookies
            .insert(DEFAULT_CONTEXT.into(), vec![cookie("old", "stale", "y.example")]);
        let svc = start_with_personal(&fake, &dir).await;
        svc.open(TabOwner::Personal, None).await.unwrap();
        svc.open(session("s1"), None).await.unwrap();
        let shared = shared_ctx(&svc).await;
        assert_ne!(shared, DEFAULT_CONTEXT);
        for c in fake.tab_targets() {
            assert_eq!(c["browserContextId"], shared.as_str(), "no tab in the default context");
        }
        assert_eq!(jar(&fake, &shared), pairs(&[("x.example", "kept")]));
        assert!(jar(&fake, DEFAULT_CONTEXT).is_empty(), "the engine's profile is emptied");
    }

    /// A sign-in in the shared profile reaches the jar after a page loads,
    /// and the next engine starts with it.
    #[tokio::test]
    async fn the_shared_jar_is_saved_after_a_page_load_and_outlives_the_engine() {
        let dir = tempfile::tempdir().unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc.open(session("s1"), None).await.unwrap();
        let shared = shared_ctx(&svc).await;
        fake.lock()
            .cookies
            .insert(shared, vec![cookie("sid", "signed-in", "x.example")]);
        let target = fake.target_of_url("about:blank").unwrap();
        let s = fake.lock().targets[&target].session.clone().unwrap();
        tokio::time::pause();
        fake.emit("Page.loadEventFired", json!({ "timestamp": 1.0 }), Some(&s));
        tokio::time::sleep(SAVE_DELAY + Duration::from_secs(1)).await;
        tokio::time::resume();
        tokio::time::timeout(Duration::from_secs(5), async {
            while personal_snapshot(&dir).load().unwrap().cookies.is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the shared jar is saved");
        assert_eq!(saved(&dir), pairs(&[("x.example", "signed-in")]));

        // A crash loses the context; the next one starts from the jar.
        fake.crash();
        let mut state = svc.engine.state();
        state
            .wait_for(|s| matches!(s, EngineState::Running { generation: 2, .. }))
            .await
            .unwrap();
        svc.session(&tab.id).await.unwrap();
        let again = shared_ctx(&svc).await;
        assert_eq!(jar(&fake, &again), pairs(&[("x.example", "signed-in")]));
    }

    /// A lane starts from the person's sign-in for its site, in the shared
    /// profile: the site, a parent domain's cookie and a subdomain's, never
    /// another site's.
    #[tokio::test]
    async fn a_lane_starts_from_the_persons_sign_in_for_its_site_only() {
        let dir = tempfile::tempdir().unwrap();
        personal_snapshot(&dir)
            .save(&snapshot::Contents {
                cookies: vec![
                    cookie("sid", "site", "jobsy.example"),
                    cookie("pref", "parent", ".example"),
                    cookie("w", "sub", "www.jobsy.example"),
                    cookie("bank", "other", "bank.example"),
                    cookie("x", "lookalike", "notjobsy.example"),
                ],
                ..Default::default()
            })
            .unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        svc.open(lane("jobsy.example", "main"), None).await.unwrap();
        let ctx = last_ctx(&fake);
        assert_ne!(ctx, shared_ctx(&svc).await, "a lane has its own context");
        let mut values: Vec<String> = jar(&fake, &ctx).into_iter().map(|(_, v)| v).collect();
        values.sort();
        assert_eq!(values, ["parent", "site", "sub"]);
    }

    /// Spec 14.2, one copy: a lane writes its site's cookies back into the
    /// person's sign-ins, replacing that site's and keeping every other.
    #[tokio::test]
    async fn a_lane_writes_its_site_back_into_the_shared_profile() {
        let dir = tempfile::tempdir().unwrap();
        personal_snapshot(&dir)
            .save(&snapshot::Contents {
                cookies: vec![
                    cookie("sid", "old", "jobsy.example"),
                    cookie("bank", "keep", "bank.example"),
                ],
                ..Default::default()
            })
            .unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        svc.open(lane("jobsy.example", "main"), None).await.unwrap();
        let ctx = last_ctx(&fake);
        fake.lock()
            .cookies
            .insert(ctx, vec![cookie("sid", "rotated", "jobsy.example")]);
        svc.save_lane("jobsy.example", "main").await;
        let want = pairs(&[("bank.example", "keep"), ("jobsy.example", "rotated")]);
        assert_eq!(jar(&fake, &shared_ctx(&svc).await), want);
        assert_eq!(saved(&dir), want);
        assert!(!dir.path().join("lanes").exists(), "no lane copy");
    }

    /// Closing a lane's tab writes its sign-in back.
    #[tokio::test]
    async fn closing_a_lane_tab_writes_its_login_back() {
        let dir = tempfile::tempdir().unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc.open(lane("jobsy.example", "main"), None).await.unwrap();
        let ctx = last_ctx(&fake);
        fake.lock()
            .cookies
            .insert(ctx, vec![cookie("sid", "v", "jobsy.example")]);
        svc.close(&tab.id).await.unwrap();
        assert_eq!(saved(&dir), pairs(&[("jobsy.example", "v")]));
    }

    /// A chat in `own` (or a shared) workspace of its own: a worktree, its
    /// workspace id and a session in it.
    async fn workspace_chat(
        db: &crate::db::AppDatabase,
        dir: &std::path::Path,
        name: &str,
        own: bool,
    ) -> (String, String) {
        use crate::db::test_helpers::{seed_conversation, seed_worktree_folder};
        use sea_orm::EntityTrait;
        let wt = dir.join(name);
        std::fs::create_dir_all(&wt).unwrap();
        let folder = seed_worktree_folder(db, wt.to_str().unwrap()).await;
        let workspace = crate::workspace::workspace_id_of(&db.conn, folder)
            .await
            .unwrap()
            .unwrap();
        if own {
            let mut values = serde_json::Map::new();
            values.insert("browser.profile".into(), json!("own"));
            crate::repository_settings::update(&db.conn, &workspace, &values)
                .await
                .unwrap();
        }
        let conv = seed_conversation(db, folder, crate::models::agent::AgentType::ClaudeCode).await;
        let session = crate::db::entities::conversation::Entity::find_by_id(conv)
            .one(&db.conn)
            .await
            .unwrap()
            .unwrap()
            .session_id
            .unwrap();
        (workspace, session)
    }

    /// Chats of two workspaces, and the person's tabs, are one browser.
    #[tokio::test]
    async fn every_shared_workspace_uses_the_one_shared_context() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let (_, a) = workspace_chat(&db, dir.path(), "a", false).await;
        let (_, b) = workspace_chat(&db, dir.path(), "b", false).await;
        let svc = start_on(&fake, &db, &dir).await;
        svc.open(session(&a), None).await.unwrap();
        let shared = shared_ctx(&svc).await;
        fake.lock()
            .cookies
            .insert(shared.clone(), vec![cookie("sid", "signed-in", "x.example")]);
        svc.open(session(&b), None).await.unwrap();
        svc.open(TabOwner::Personal, None).await.unwrap();
        for c in fake.tab_targets() {
            assert_eq!(c["browserContextId"], shared.as_str());
        }
        assert_eq!(fake.calls("Target.createBrowserContext").len(), 1);
        assert_eq!(svc.session_cookies(&b).await.unwrap()[0]["value"], "signed-in");
        // Ending a chat never drops the shared profile.
        svc.close_session(&a).await;
        assert!(fake.calls("Target.disposeBrowserContext").is_empty());
    }

    /// A workspace set to its own profile keeps its chats out of the shared
    /// one, and keeps their sign-ins in its sealed login by itself.
    #[tokio::test]
    async fn a_workspace_with_its_own_profile_is_kept_apart_and_saved() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let (workspace, mine) = workspace_chat(&db, dir.path(), "own", true).await;
        let (_, other) = workspace_chat(&db, dir.path(), "shared", false).await;
        let svc = start_on(&fake, &db, &dir).await;

        svc.open(session(&mine), None).await.unwrap();
        let ctx = last_ctx(&fake);
        let shared = shared_ctx(&svc).await;
        assert_ne!(ctx, shared);
        svc.open(session(&other), None).await.unwrap();
        assert_eq!(last_ctx(&fake), shared);
        fake.lock()
            .cookies
            .insert(ctx.clone(), vec![cookie("sid", "own-only", "x.example")]);
        assert!(svc.session_cookies(&other).await.unwrap().is_empty());

        // Saved with no one asking, sealed on disk, and not in the shared jar.
        svc.stop_engine().await;
        let login = personal_snapshot(&dir).login(&workspace).unwrap();
        let kept = login.load().unwrap();
        assert_eq!(kept.cookies[0]["value"], "own-only");
        assert_eq!(kept.sites, ["x.example"]);
        assert!(saved(&dir).is_empty());

        // The next engine starts its chats from it.
        let tab = svc.open(session(&mine), None).await.unwrap();
        let again = last_ctx(&fake);
        assert_ne!(again, ctx);
        assert_eq!(jar(&fake, &again), pairs(&[("x.example", "own-only")]));
        // Closing it disposes its own context only.
        svc.close(&tab.id).await.unwrap();
        svc.close_session(&mine).await;
        assert_eq!(fake.calls("Target.disposeBrowserContext").len(), 1);
    }

    /// In a workspace's own profile, signing out of a site (its cookies all
    /// gone) takes it out of the saved login too; other sites stay.
    #[tokio::test]
    async fn signing_out_in_an_own_profile_sticks() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let (workspace, mine) = workspace_chat(&db, dir.path(), "own", true).await;
        personal_snapshot(&dir).mark_beside(MOVED_MARKER).unwrap();
        let login = personal_snapshot(&dir).login(&workspace).unwrap();
        login
            .save(&snapshot::Contents {
                cookies: vec![cookie("sid", "a", "a.example"), cookie("sid", "b", "b.example")],
                sites: vec!["a.example".into(), "b.example".into()],
                ..Default::default()
            })
            .unwrap();
        let svc = start_on(&fake, &db, &dir).await;
        svc.open(session(&mine), None).await.unwrap();
        let ctx = last_ctx(&fake);
        assert_eq!(jar(&fake, &ctx), pairs(&[("a.example", "a"), ("b.example", "b")]));
        // Signed out of a.example.
        fake.lock().cookies.insert(ctx.clone(), vec![cookie("sid", "b", "b.example")]);
        svc.save_logins().await;
        let kept = login.load().unwrap();
        assert_eq!(sorted(kept.cookies), pairs(&[("b.example", "b")]));
        assert_eq!(kept.sites, ["b.example"]);
        // Signed out of everything: the login goes.
        fake.lock().cookies.insert(ctx, Vec::new());
        svc.save_logins().await;
        assert_eq!(login.load().unwrap(), snapshot::Contents::default());
    }

    /// Clearing Google's cookies signs out of Google and nowhere else, in the
    /// shared profile and its jar; clearing all empties it, cache and open
    /// sites too.
    #[tokio::test]
    async fn clearing_the_profile_takes_google_or_everything() {
        let dir = tempfile::tempdir().unwrap();
        personal_snapshot(&dir)
            .save(&snapshot::Contents {
                cookies: vec![
                    cookie("SID", "g", ".google.com"),
                    cookie("VISITOR", "y", ".youtube.com"),
                    cookie("auth", "x", "x.com"),
                ],
                ..Default::default()
            })
            .unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc
            .open(session("s1"), Some("https://mail.google.com/"))
            .await
            .unwrap();
        let shared = shared_ctx(&svc).await;
        let cleared = svc.clear_profile(&tab.id, ClearScope::Google).await.unwrap();
        assert_eq!(cleared, Cleared { cookies: 2, shared: true });
        assert_eq!(jar(&fake, &shared), pairs(&[("x.com", "x")]));
        assert_eq!(saved(&dir), pairs(&[("x.com", "x")]), "nor do they come back");

        let cleared = svc.clear_profile(&tab.id, ClearScope::All).await.unwrap();
        assert_eq!(cleared, Cleared { cookies: 1, shared: true });
        assert!(jar(&fake, &shared).is_empty());
        assert!(saved(&dir).is_empty());
        assert_eq!(fake.calls("Network.clearBrowserCache").len(), 1);
        assert_eq!(
            fake.calls("Storage.clearDataForOrigin")[0]["origin"],
            "https://mail.google.com"
        );
        assert_eq!(svc.clear_profile("nope", ClearScope::All).await.unwrap_err().code, "tab_not_found");
    }

    /// An agent's camera, microphone or location grant would reach every
    /// workspace and the person's tabs in the shared profile, so it is
    /// refused there; a workspace's own profile takes it.
    #[tokio::test]
    async fn site_permissions_are_set_in_an_own_profile_only() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let (_, mine) = workspace_chat(&db, dir.path(), "own", true).await;
        let svc = start_on(&fake, &db, &dir).await;
        svc.open(session("s1"), None).await.unwrap();
        let camera = ["camera".to_string()];
        let refused = svc
            .set_permissions(&session("s1"), "https://meet.example", &camera)
            .await
            .unwrap_err();
        assert_eq!(refused.code, "shared_profile");
        assert!(refused.message.contains("Browser profile"), "{}", refused.message);
        assert!(fake.calls("Browser.setPermission").is_empty());

        svc.open(session(&mine), None).await.unwrap();
        let own = last_ctx(&fake);
        svc.set_permissions(&session(&mine), "https://meet.example", &camera)
            .await
            .unwrap();
        let set = fake.calls("Browser.setPermission");
        assert_eq!(set.len(), PERMISSIONS.len());
        assert!(set.iter().all(|c| c["browserContextId"] == own.as_str()));
    }

    /// In a workspace's own profile the saved login loses them too.
    #[tokio::test]
    async fn clearing_an_own_profile_clears_its_saved_login() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let (workspace, mine) = workspace_chat(&db, dir.path(), "own", true).await;
        // A login saved since the move into the shared profile.
        personal_snapshot(&dir).mark_beside(MOVED_MARKER).unwrap();
        let login = personal_snapshot(&dir).login(&workspace).unwrap();
        login
            .save(&snapshot::Contents {
                cookies: vec![cookie("SID", "g", ".google.com"), cookie("a", "x", "x.com")],
                sites: vec!["google.com".into(), "x.com".into()],
                ..Default::default()
            })
            .unwrap();
        let svc = start_on(&fake, &db, &dir).await;
        let tab = svc.open(session(&mine), None).await.unwrap();
        let cleared = svc.clear_profile(&tab.id, ClearScope::Google).await.unwrap();
        assert_eq!(cleared, Cleared { cookies: 1, shared: false });
        let kept = login.load().unwrap();
        assert_eq!(kept.cookies.len(), 1);
        assert_eq!(kept.sites, ["x.com"]);
        svc.clear_profile(&tab.id, ClearScope::All).await.unwrap();
        assert_eq!(login.load().unwrap(), snapshot::Contents::default());
    }

    use super::super::signin_watch::DbCookie;

    /// A fake sign-in window: `sleep 30`, whose profile's cookies are
    /// `watched`, and whose reader answers `cookies`.
    struct Window {
        tools: super::super::engine::SignInFn,
        /// Each profile it was given: on opening, then on reading.
        seen: Arc<std::sync::Mutex<Vec<std::path::PathBuf>>>,
        urls: Arc<std::sync::Mutex<Vec<String>>>,
        watched: Arc<std::sync::Mutex<Vec<DbCookie>>>,
        quits: Arc<std::sync::atomic::AtomicUsize>,
        /// The process ids it was asked to quit.
        quit_pids: Arc<std::sync::Mutex<Vec<u32>>>,
    }

    fn window(
        root: &std::path::Path,
        cookies: Result<super::super::signin_watch::Import, String>,
        timeout: Duration,
    ) -> Window {
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let urls = Arc::new(std::sync::Mutex::new(Vec::new()));
        let watched = Arc::new(std::sync::Mutex::new(Vec::<DbCookie>::new()));
        let quits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let quit_pids = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (windows, reads, opened, db, quit, pids) =
            (seen.clone(), seen.clone(), urls.clone(), watched.clone(), quits.clone(), quit_pids.clone());
        let tools = super::super::engine::SignInTools {
            root: root.to_path_buf(),
            window: Arc::new(move |dir, url| {
                windows.lock().unwrap().push(dir.to_path_buf());
                opened.lock().unwrap().push(url.to_string());
                let child = crate::process::tokio_command(std::path::Path::new("/bin/sleep"))
                    .arg("30")
                    .kill_on_drop(true)
                    .spawn()?;
                // Where the test finds it: the window's profile holds its pid.
                std::fs::write(dir.join("pid"), child.id().unwrap().to_string())?;
                Ok((child, "Brave".to_string()))
            }),
            watch: Arc::new(move |_| Ok(db.lock().unwrap().clone())),
            poll: Duration::from_millis(20),
            timeout,
            // Quits as ⌘Q would: here, the `sleep` ends.
            quit: Arc::new(move |pid| {
                use futures::FutureExt;
                quit.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                pids.lock().unwrap().push(pid);
                // SAFETY: signalling the process this test started.
                let asked = unsafe { libc::kill(pid as i32, libc::SIGTERM) } == 0;
                async move { asked }.boxed()
            }),
            retry: Duration::from_millis(50),
            read_cookies: Arc::new(move |dir, _site| {
                use futures::FutureExt;
                reads.lock().unwrap().push(dir.clone());
                let cookies = cookies.clone();
                async move {
                    // The window's profile is still there to read.
                    assert!(dir.is_dir());
                    cookies
                }
                .boxed()
            }),
        };
        Window { tools: Arc::new(tools), seen, urls, watched, quits, quit_pids }
    }

    const LONG: Duration = Duration::from_secs(600);

    /// Waits for the sign-in window to end: the site now signed in to, and
    /// why it failed; the note is kept in `NOTE`.
    async fn signin_ended(
        events: &mut broadcast::Receiver<BrowserEvent>,
    ) -> (Option<String>, Option<String>) {
        let (site, note, error) = signin_closed(events).await;
        let _ = note;
        (site, error)
    }

    /// Waits for the sign-in window to end: its site, note and error.
    async fn signin_closed(
        events: &mut broadcast::Receiver<BrowserEvent>,
    ) -> (Option<String>, Option<String>, Option<String>) {
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                if let Ok(BrowserEvent::SignIn { open: false, site, note, error, .. }) = events.recv().await {
                    return (site, note, error);
                }
            }
        })
        .await
        .expect("the sign-in window closes")
    }

    fn known(cookies: Vec<Value>) -> super::super::signin_watch::Import {
        super::super::signin_watch::Import { signed_in: !cookies.is_empty(), cookies, known: true }
    }

    fn unknown(cookies: Vec<Value>) -> super::super::signin_watch::Import {
        super::super::signin_watch::Import { cookies, known: false, signed_in: false }
    }

    fn x_login() -> Value {
        json!({ "name": "auth_token", "value": "t", "domain": ".x.com", "path": "/",
            "expires": 1_900_000_000.0, "size": 4, "session": false, "httpOnly": true,
            "partitionKey": { "topLevelSite": "https://x.com", "hasCrossSiteAncestor": false } })
    }

    /// The window opens at the tab's site; once its cookies show a login it
    /// is quit by itself, its cookies go into the shared context and jar,
    /// its profile is deleted and the tab reloads.
    #[tokio::test]
    async fn the_sign_in_window_finishes_by_itself_once_logged_in() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("signin");
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc.open(TabOwner::Personal, Some("https://x.com/i/flow/login")).await.unwrap();
        let w = window(&root, Ok(known(vec![x_login()])), LONG);
        svc.keep_signin(w.tools.clone());
        let mut events = svc.subscribe();

        svc.open_signin(&tab.id).await.unwrap();
        assert!(svc.signing_in());
        assert!(svc.signin_auto());
        assert_eq!(svc.signin_site().as_deref(), Some("x.com"));
        assert_eq!(svc.signin_browser().as_deref(), Some("Brave"));
        assert_eq!(w.urls.lock().unwrap().as_slice(), ["https://x.com/"]);
        let profile = w.seen.lock().unwrap()[0].clone();
        assert!(profile.starts_with(&root));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&profile).unwrap().permissions().mode() & 0o777, 0o700);
        }
        // The browser carries on meanwhile; asking again changes nothing.
        svc.open(session("s1"), None).await.unwrap();
        svc.open_signin(&tab.id).await.unwrap();
        assert_eq!(w.seen.lock().unwrap().len(), 1);
        let reloads = fake.calls("Page.reload").len();
        let ours: u32 = std::fs::read_to_string(profile.join("pid")).unwrap().parse().unwrap();

        // The person logs in: X's login cookie appears in the window.
        w.watched.lock().unwrap().push(DbCookie {
            host: ".x.com".into(),
            name: "auth_token".into(),
            value: "t".into(),
            http_only: true,
        });
        assert_eq!(
            signin_closed(&mut events).await,
            (Some("x.com".into()), Some("Signed in to x.com.".into()), None)
        );
        assert_eq!(w.quits.load(std::sync::atomic::Ordering::SeqCst), 1, "quit as ⌘Q does");
        // Only the window's own process: never the person's other windows.
        assert_eq!(w.quit_pids.lock().unwrap().as_slice(), [ours]);
        assert_eq!(w.seen.lock().unwrap().as_slice(), [profile.clone(), profile.clone()]);
        assert!(!profile.exists(), "its profile is deleted");
        let shared = shared_ctx(&svc).await;
        assert_eq!(jar(&fake, &shared), pairs(&[(".x.com", "t")]));
        let kept = fake.lock().cookies[&shared][0].clone();
        assert!(kept.get("size").is_none() && kept.get("session").is_none(), "read-only fields go");
        assert_eq!(kept["partitionKey"]["topLevelSite"], "https://x.com");
        assert_eq!(saved(&dir), pairs(&[(".x.com", "t")]));
        tokio::time::timeout(Duration::from_secs(5), async {
            while fake.calls("Page.reload").len() == reloads {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the tab reloads");
    }

    /// Done quits it the same way, and the person quitting it (⌘Q) ends it
    /// too: either way its sign-in comes in.
    #[tokio::test]
    async fn done_or_quitting_the_window_finishes_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("signin");
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc.open(TabOwner::Personal, Some("https://app.example/")).await.unwrap();
        let w = window(&root, Ok(unknown(vec![cookie("sid", "s", "app.example")])), LONG);
        svc.keep_signin(w.tools.clone());
        let mut events = svc.subscribe();

        svc.open_signin(&tab.id).await.unwrap();
        assert!(!svc.signin_auto(), "an unknown site waits for Done");
        svc.finish_signin();
        assert_eq!(
            signin_closed(&mut events).await,
            (None, Some("Imported 1 cookie from app.example.".into()), None)
        );
        assert_eq!(w.quits.load(std::sync::atomic::Ordering::SeqCst), 1);

        svc.open_signin(&tab.id).await.unwrap();
        let profile = w.seen.lock().unwrap().last().unwrap().clone();
        let pid: i32 = std::fs::read_to_string(profile.join("pid")).unwrap().parse().unwrap();
        // SAFETY: signalling the process this test started.
        unsafe { libc::kill(pid, libc::SIGTERM) };
        assert_eq!(signin_closed(&mut events).await.1.as_deref(), Some("Imported 1 cookie from app.example."));
        assert!(!profile.exists());
    }

    /// Cancel kills it and takes nothing; so does the timeout, which says
    /// so. Both delete its profile; the next Host sweeps any left.
    #[tokio::test]
    async fn cancel_and_the_timeout_take_nothing_and_leftovers_are_swept() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("signin");
        std::fs::create_dir_all(root.join("signin-left-behind/Default")).unwrap();
        std::fs::create_dir_all(root.join("other")).unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc.open(TabOwner::Personal, Some("https://x.com/")).await.unwrap();
        let w = window(&root, Ok(known(vec![x_login()])), LONG);
        svc.keep_signin(w.tools.clone());
        assert!(!root.join("signin-left-behind").exists());
        assert!(root.join("other").exists(), "only sign-in profiles go");
        let mut events = svc.subscribe();

        svc.open_signin(&tab.id).await.unwrap();
        let profile = w.seen.lock().unwrap()[0].clone();
        svc.cancel_signin();
        assert_eq!(signin_ended(&mut events).await, (None, None));
        assert_eq!(w.seen.lock().unwrap().len(), 1, "nothing is read");
        assert!(!profile.exists());
        assert!(jar(&fake, &shared_ctx(&svc).await).is_empty());

        let svc = start_with_personal(&FakeEngine::default(), &dir).await;
        let tab = svc.open(TabOwner::Personal, Some("https://x.com/")).await.unwrap();
        let w = window(&root, Ok(known(vec![x_login()])), Duration::from_millis(200));
        svc.keep_signin(w.tools.clone());
        let mut events = svc.subscribe();
        svc.open_signin(&tab.id).await.unwrap();
        let profile = w.seen.lock().unwrap()[0].clone();
        let (site, error) = signin_ended(&mut events).await;
        assert_eq!(site, None);
        assert!(error.unwrap().contains("called off"));
        assert!(!profile.exists());
        assert_eq!(w.seen.lock().unwrap().len(), 1, "nothing is read");
    }

    /// One that cannot be brought in is tried once more, then its profile
    /// goes and the person is told why.
    #[tokio::test]
    async fn a_sign_in_that_cannot_come_in_keeps_its_profile_and_says_why() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("signin");
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc.open(TabOwner::Personal, Some("https://x.com/")).await.unwrap();
        let w = window(&root, Err("no cookies to read".into()), LONG);
        let tries = w.seen.clone();
        svc.keep_signin(w.tools.clone());
        let mut events = svc.subscribe();
        svc.open_signin(&tab.id).await.unwrap();
        let profile = w.seen.lock().unwrap()[0].clone();
        svc.finish_signin();
        let (site, error) = signin_ended(&mut events).await;
        assert_eq!(site, None);
        assert!(error.unwrap().contains("no cookies to read"));
        // Opened, then read twice: once more after a pause.
        assert_eq!(tries.lock().unwrap().len(), 3);
        assert!(!profile.exists(), "then deleted, not left to the next start");
        assert!(!svc.signing_in());
    }

    #[test]
    fn chromes_cache_mirror_of_a_sign_in_profile_is_found() {
        let home = std::path::Path::new("/Users/me");
        assert_eq!(
            super::cache_mirror(home, &home.join("Library/Application Support/zwiim/browser/signin/signin-1")),
            Some(home.join("Library/Caches/zwiim/browser/signin/signin-1"))
        );
        assert_eq!(super::cache_mirror(home, std::path::Path::new("/tmp/zwiim/signin-1")), None);
    }

    /// A known site the person did not log in to imports nothing and says
    /// so; the tab is not reloaded.
    #[tokio::test]
    async fn a_known_site_not_logged_in_imports_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("signin");
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc.open(TabOwner::Personal, Some("https://x.com/")).await.unwrap();
        let w = window(&root, Ok(known(Vec::new())), LONG);
        svc.keep_signin(w.tools.clone());
        let mut events = svc.subscribe();
        // Anonymous cookies a first page sets do not finish it.
        w.watched.lock().unwrap().push(DbCookie {
            host: ".x.com".into(),
            name: "__cf_bm".into(),
            value: "x".into(),
            http_only: true,
        });
        svc.open_signin(&tab.id).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(svc.signing_in(), "still open");
        let reloads = fake.calls("Page.reload").len();
        svc.finish_signin();
        assert_eq!(
            signin_closed(&mut events).await,
            (None, Some("Not logged in to x.com: nothing was imported.".into()), None)
        );
        assert!(jar(&fake, &shared_ctx(&svc).await).is_empty());
        assert_eq!(fake.calls("Page.reload").len(), reloads);
    }

    /// The Host's shutdown closes an open window and deletes its profile;
    /// a start never sweeps the profile of a window still running.
    #[tokio::test]
    async fn shutdown_closes_the_window_and_a_live_ones_profile_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("signin");
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        let tab = svc.open(TabOwner::Personal, Some("https://x.com/")).await.unwrap();
        let w = window(&root, Ok(known(vec![x_login()])), LONG);
        svc.keep_signin(w.tools.clone());
        svc.open_signin(&tab.id).await.unwrap();
        let profile = w.seen.lock().unwrap()[0].clone();
        assert!(profile.join(SIGNIN_PID).is_file());
        sweep_signins(&root);
        assert!(profile.is_dir(), "its window is still running");
        svc.close_signin().await;
        assert!(!svc.signing_in());
        assert!(!profile.exists());
        // A profile whose window is gone is swept.
        let left = root.join("signin-left");
        std::fs::create_dir_all(&left).unwrap();
        std::fs::write(left.join(SIGNIN_PID), "999999").unwrap();
        sweep_signins(&root);
        assert!(!left.exists());
    }

    /// A workspace's own profile has no sign-in window in this version, a
    /// tab on no site has nothing to sign in to, and a window that cannot
    /// open leaves nothing behind.
    #[tokio::test]
    async fn the_sign_in_window_is_for_a_site_in_the_shared_profile() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let (_, mine) = workspace_chat(&db, dir.path(), "own", true).await;
        let svc = service(&fake, &db.conn).await;
        let tab = svc.open(session(&mine), Some("https://x.com/")).await.unwrap();
        let root = dir.path().join("signin");
        let mut w = window(&root, Ok(unknown(Vec::new())), LONG);
        Arc::get_mut(&mut w.tools).unwrap().window = Arc::new(|_, _| Err(std::io::Error::other("never")));
        svc.keep_signin(w.tools.clone());
        assert_eq!(svc.open_signin(&tab.id).await.unwrap_err().code, "signin_unsupported");
        let blank = svc.open(TabOwner::Personal, None).await.unwrap();
        assert_eq!(svc.open_signin(&blank.id).await.unwrap_err().code, "no_site");
        let mine = svc.open(TabOwner::Personal, Some("https://x.com/")).await.unwrap();
        assert_eq!(svc.open_signin(&mine.id).await.unwrap_err().code, "engine_error");
        assert!(!svc.signing_in());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
    }

    /// The workspaces' saved logins from before move into the shared jar
    /// once, the person's cookie winning, and are gone.
    #[tokio::test]
    async fn saved_logins_move_into_the_shared_jar_once() {
        let dir = tempfile::tempdir().unwrap();
        personal_snapshot(&dir)
            .save(&snapshot::Contents {
                cookies: vec![
                    cookie("sid", "person", "a.example"),
                    cookie("bank", "keep", "bank.example"),
                ],
                ..Default::default()
            })
            .unwrap();
        let login = personal_snapshot(&dir).login("ws-1").unwrap();
        login
            .save(&snapshot::Contents {
                cookies: vec![
                    cookie("sid", "workspace", "a.example"),
                    cookie("w", "from-workspace", "w.example"),
                ],
                sites: vec!["a.example".into(), "w.example".into()],
                storage: vec![snapshot::OriginStorage {
                    origin: "https://w.example".into(),
                    items: vec![("token".into(), "t".into())],
                }],
            })
            .unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        svc.open(TabOwner::Personal, None).await.unwrap();

        let want = pairs(&[
            ("a.example", "person"),
            ("bank.example", "keep"),
            ("w.example", "from-workspace"),
        ]);
        let shared = shared_ctx(&svc).await;
        assert_eq!(jar(&fake, &shared), want);
        assert_eq!(saved(&dir), want);
        // Cookies only: the shared jar keeps no site storage.
        assert!(fake.lock().local_storage.is_empty());
        assert!(personal_snapshot(&dir).load().unwrap().storage.is_empty());
        assert!(personal_snapshot(&dir).logins().is_empty());
        assert!(personal_snapshot(&dir).beside_exists(MOVED_MARKER));

        // A login an own workspace saves later stays its own.
        login
            .save(&snapshot::Contents {
                cookies: vec![cookie("o", "own", "o.example")],
                ..Default::default()
            })
            .unwrap();
        svc.stop_engine().await;
        svc.open(TabOwner::Personal, None).await.unwrap();
        assert_eq!(personal_snapshot(&dir).logins().len(), 1);
        assert_eq!(saved(&dir), want);
    }

    /// Site storage an earlier jar held is never applied, and the next save
    /// drops it.
    #[tokio::test]
    async fn the_shared_jar_keeps_cookies_only() {
        let dir = tempfile::tempdir().unwrap();
        personal_snapshot(&dir)
            .save(&snapshot::Contents {
                cookies: vec![cookie("sid", "v", "x.example")],
                storage: vec![snapshot::OriginStorage {
                    origin: "https://w.example".into(),
                    items: vec![("token".into(), "stale".into())],
                }],
                ..Default::default()
            })
            .unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        svc.open(TabOwner::Personal, None).await.unwrap();
        assert!(fake.lock().local_storage.is_empty());
        assert!(svc.save_shared().await);
        let kept = personal_snapshot(&dir).load().unwrap();
        assert!(kept.storage.is_empty());
        assert_eq!(saved(&dir), pairs(&[("x.example", "v")]));
    }

    /// Saves from every side (page loads, the timer, lanes, sign-ins) take
    /// one lock: many at once all end with the jar the context holds.
    #[tokio::test]
    async fn concurrent_saves_leave_the_last_cookies() {
        let dir = tempfile::tempdir().unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        svc.open(TabOwner::Personal, None).await.unwrap();
        let shared = shared_ctx(&svc).await;
        fake.lock()
            .cookies
            .insert(shared, vec![cookie("sid", "now", "x.example")]);
        let saves: Vec<_> = (0..8).map(|_| svc.save_shared()).collect();
        assert!(futures::future::join_all(saves).await.into_iter().all(|ok| ok));
        assert_eq!(saved(&dir), pairs(&[("x.example", "now")]));
    }

    /// A jar that cannot be opened (the keychain key replaced) is left as
    /// it is, for the next start, and never saved over.
    #[tokio::test]
    async fn a_jar_that_cannot_be_read_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("personal.snapshot");
        Snapshot::with_key(path.clone(), [1; 32])
            .save(&snapshot::Contents {
                cookies: vec![cookie("sid", "v", "x.example")],
                ..Default::default()
            })
            .unwrap();
        let before = std::fs::read(&path).unwrap();
        let fake = FakeEngine::default();
        let svc = start_with_personal(&fake, &dir).await;
        svc.open(TabOwner::Personal, None).await.unwrap();
        let shared = shared_ctx(&svc).await;
        fake.lock()
            .cookies
            .insert(shared, vec![cookie("new", "n", "y.example")]);
        svc.save_shared().await;
        svc.stop_engine().await;
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[tokio::test]
    async fn only_web_addresses_open() {
        let fake = FakeEngine::default();
        let db = fresh_in_memory_db().await;
        let svc = service(&fake, &db.conn).await;
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "chrome://settings",
            "not a url",
        ] {
            let err = svc.open(session("s1"), Some(url)).await.unwrap_err();
            assert_eq!(err.code, "unsupported_url", "{url}");
        }
        assert_eq!(fake.lock().starts, 0);
    }

    /// The service against real Chromium: titles, history and contexts.
    /// Point `ZWIIM_TEST_ENGINE` at the Chrome for Testing binary.
    /// The real engine freezes, wakes and discards a tab, and its tree is
    /// measured. Point `ZWIIM_TEST_ENGINE` at the Chrome for Testing binary.
    /// On the real engine a dropped file reaches the page's drop handler
    /// with its contents, and a print is a PDF.
    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "needs ZWIIM_TEST_ENGINE"]
    async fn the_real_engine_takes_dropped_files_and_prints() {
        use crate::db::test_helpers::{seed_conversation, seed_worktree_folder};
        use sea_orm::EntityTrait;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        const PAGE: &str = "<title>Drop test</title><body style=margin:0>\
            <div id=z style='width:400px;height:300px'>drop here</div><script>\
            z.addEventListener('dragover', e => e.preventDefault());\
            z.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0];\
            f.text().then(t => document.title = 'got ' + f.name + ' ' + t); });</script>";
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = server.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = server.accept().await {
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf).await;
                let reply = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{PAGE}",
                    PAGE.len()
                );
                let _ = s.write_all(reply.as_bytes()).await;
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let wt = dir.path().join("wt");
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(wt.join("a.txt"), "hello").unwrap();
        let db = fresh_in_memory_db().await;
        let folder = seed_worktree_folder(&db, wt.to_str().unwrap()).await;
        let conv =
            seed_conversation(&db, folder, crate::models::agent::AgentType::ClaudeCode).await;
        let sid = crate::db::entities::conversation::Entity::find_by_id(conv)
            .one(&db.conn)
            .await
            .unwrap()
            .unwrap()
            .session_id
            .unwrap();
        let start = super::super::engine::fake::real_engine(dir.path().join("profile"));
        let svc = BrowserService::start(EngineManager::new(start), db.conn.clone(), None)
            .await
            .unwrap();
        let url = format!("http://127.0.0.1:{port}/");
        let tab = svc.open(session(&sid), Some(&url)).await.unwrap().id;
        let (cdp, cdp_session) = svc.session(&tab).await.unwrap();
        let title = || async {
            cdp.call(
                "Runtime.evaluate",
                json!({"expression": "document.title", "returnByValue": true}),
                Some(&cdp_session),
            )
            .await
            .map(|r| {
                r["result"]["value"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string()
            })
            .unwrap_or_default()
        };
        for _ in 0..50 {
            if title().await == "Drop test" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(title().await, "Drop test");

        svc.drop_files(&tab, 50.0, 50.0, &[wt.join("a.txt")])
            .await
            .unwrap();
        let mut got = String::new();
        for _ in 0..50 {
            got = title().await;
            if got.starts_with("got") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(got, "got a.txt hello");

        let name = svc.print(&tab).await.unwrap();
        let folder = svc.files_folder(&session(&sid)).await.unwrap();
        let pdf = std::fs::read(folder.join(&name)).unwrap();
        assert!(pdf.starts_with(b"%PDF-"), "{name}");
        assert!(pdf.len() > 500);
        svc.stop_engine().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "needs ZWIIM_TEST_ENGINE"]
    async fn the_real_engine_is_eased_by_the_governor() {
        let dir = tempfile::tempdir().unwrap();
        let start = super::super::engine::fake::real_engine(dir.path().join("profile"));
        let db = fresh_in_memory_db().await;
        let svc = BrowserService::start(EngineManager::new(start), db.conn.clone(), None)
            .await
            .unwrap();
        let a = svc.open(session("s1"), None).await.unwrap().id;
        let b = svc.open(session("s1"), None).await.unwrap().id;
        let pid = svc.engine.pid().await.expect("the real engine has a pid");
        #[cfg(target_os = "macos")]
        {
            let (bytes, count) = governor::sys::usage(pid);
            assert!(
                bytes > 10 << 20 && count >= 2,
                "{bytes} bytes in {count} processes"
            );
        }
        let _ = pid;
        {
            let old = tokio::time::Instant::now() - Duration::from_secs(600);
            let mut usage = svc.usage_mut();
            usage.last_used.insert(a.clone(), old);
            usage
                .last_used
                .insert(b.clone(), old - Duration::from_secs(60));
        }
        svc.ease(86, 100, governor::Pressure::Normal).await;
        assert!(svc.tab(&b).await.unwrap().discarded);
        assert!(svc.usage_mut().frozen.contains(&a));
        // A frozen page runs no script; woken, it does.
        let (cdp, session) = svc.session(&a).await.unwrap();
        let answer = cdp
            .call_with_timeout(
                "Runtime.evaluate",
                json!({"expression": "1 + 1", "returnByValue": true}),
                Some(&session),
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(answer["result"]["value"], 2);
        // A discarded tab loads again when used.
        svc.session(&b).await.unwrap();
        assert!(!svc.tab(&b).await.unwrap().discarded);
        svc.govern_once().await;
    }

    #[cfg(unix)]
    /// The engine says it is Chrome, with its own client hints, to the
    /// server and the page alike. Point `ZWIIM_TEST_ENGINE` at the Chrome
    /// for Testing binary.
    #[tokio::test]
    #[ignore = "needs ZWIIM_TEST_ENGINE"]
    async fn the_real_engine_sends_chrome_with_its_client_hints() {
        let dir = tempfile::tempdir().unwrap();
        let start = super::super::engine::fake::real_engine(dir.path().join("profile"));
        // A page titled with the request's Sec-CH-UA and User-Agent.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            loop {
                let (mut sock, _) = listener.accept().await.unwrap();
                tokio::spawn(async move {
                    let mut buf = [0u8; 8192];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let header = |name: &str| {
                        req.lines()
                            .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case(name)))
                            .map(|(_, v)| v.trim().replace('"', "'"))
                            .unwrap_or_default()
                    };
                    let body = format!("<title>{}|{}</title>", header("sec-ch-ua"), header("user-agent"));
                    let resp = format!("HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });
        let db = fresh_in_memory_db().await;
        let svc = BrowserService::start(EngineManager::new(start), db.conn.clone(), None)
            .await
            .unwrap();
        let tab = svc
            .open(session("s1"), Some(&format!("http://127.0.0.1:{port}/")))
            .await
            .unwrap();
        let tab = until(&svc, &tab.id, |t| t.title.contains('|')).await;
        let (hints, ua) = tab.title.split_once('|').unwrap();
        assert!(hints.contains("'Chromium';v='157'"), "{hints}");
        assert!(ua.contains(" Chrome/157.0.0.0 ") && !ua.contains("Headless"), "{ua}");

        let (cdp, s) = svc.session(&tab.id).await.unwrap();
        let page = cdp
            .call(
                "Runtime.evaluate",
                json!({ "expression": "[navigator.userAgentData.brands[0].brand, navigator.userAgentData.platform, navigator.webdriver]", "returnByValue": true }),
                Some(&s),
            )
            .await
            .unwrap();
        // Automation is not hidden: `webdriver` stays true.
        assert_eq!(page["result"]["value"], json!(["Chromium", "macOS", true]));
        svc.stop_engine().await;
    }

    #[tokio::test]
    #[ignore = "needs ZWIIM_TEST_ENGINE"]
    async fn the_real_engine_reports_pages_and_shares_one_profile() {
        let dir = tempfile::tempdir().unwrap();
        let start = super::super::engine::fake::real_engine(dir.path().join("profile"));

        // A page that sets a cookie and its title.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            loop {
                let (mut sock, _) = listener.accept().await.unwrap();
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                    let body = format!(
                        "<title>Page {path}</title><script>document.cookie='seen=1'</script>"
                    );
                    let resp = format!("HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });
        let url = |p: &str| format!("http://127.0.0.1:{port}{p}");

        let db = fresh_in_memory_db().await;
        let svc = BrowserService::start(EngineManager::new(start), db.conn.clone(), None)
            .await
            .unwrap();
        let a = svc.open(session("s1"), Some(&url("/one"))).await.unwrap();
        until(&svc, &a.id, |t| t.title == "Page /one" && !t.loading).await;
        svc.navigate(&a.id, Navigation::Url(url("/two")))
            .await
            .unwrap();
        until(&svc, &a.id, |t| t.title == "Page /two").await;
        svc.navigate(&a.id, Navigation::Back).await.unwrap();
        until(&svc, &a.id, |t| t.url == url("/one")).await;

        // s1 and s2 share the one profile: s2 sees s1's cookie, and
        // deleting it there deletes it for both.
        let b = svc.open(session("s2"), Some(&url("/three"))).await.unwrap();
        until(&svc, &b.id, |t| t.title == "Page /three").await;
        let cookies = |id: String| {
            let svc = svc.clone();
            async move {
                let (cdp, s) = svc.session(&id).await.unwrap();
                cdp.call("Network.getCookies", json!({}), Some(&s))
                    .await
                    .unwrap()["cookies"]
                    .as_array()
                    .unwrap()
                    .len()
            }
        };
        assert_eq!(cookies(a.id.clone()).await, 1);
        assert_eq!(cookies(b.id.clone()).await, 1);
        let (cdp, s) = svc.session(&b.id).await.unwrap();
        cdp.call(
            "Network.deleteCookies",
            json!({ "name": "seen", "url": url("/") }),
            Some(&s),
        )
        .await
        .unwrap();
        assert_eq!(cookies(b.id.clone()).await, 0);
        assert_eq!(cookies(a.id.clone()).await, 0, "one profile");

        // window.open from s1's page becomes an s1 tab that shares its cookie.
        let (cdp, s) = svc.session(&a.id).await.unwrap();
        let popup_url = url("/popup");
        cdp.call(
            "Runtime.evaluate",
            json!({ "expression": format!("window.open('{popup_url}')"), "userGesture": true }),
            Some(&s),
        )
        .await
        .unwrap();
        let popup = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(t) = svc
                    .list(Some("s1"))
                    .await
                    .into_iter()
                    .find(|t| t.id != a.id)
                {
                    return t;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the popup became a tab");
        until(&svc, &popup.id, |t| t.title == "Page /popup").await;
        assert_eq!(
            cookies(popup.id.clone()).await,
            1,
            "same context as its opener"
        );

        svc.close(&a.id).await.unwrap();
        assert_eq!(svc.list(None).await.len(), 2);
        svc.engine().stop().await;
    }
}
