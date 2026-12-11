//! A scriptable OAuth authorization server for tests, written by hand like
//! the MCP fake. [`FakeAuthServer`] serves the authorization server on one
//! loopback origin and the fake MCP server, as its protected resource, on
//! another, so discovery crosses origins like it does against real services:
//!
//! ```text
//! resource origin   /mcp                                     401 + resource_metadata until a valid token
//!                   /.well-known/oauth-protected-resource[/mcp]
//!                   /moved/as-metadata                        the metadata, when it is moved here
//! server origin     /.well-known/oauth-authorization-server
//!                   /authorize  /token  /register
//! ```
//!
//! Its [`Switches`] change what the metadata offers and how grants behave.
//! It records every token request and registration it gets.

use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::task::JoinHandle;
use url::Url;

use super::{FakeMcp, HttpServer};

/// What the callback's `iss` parameter does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IssParam {
    /// Not sent, and not advertised.
    Off,
    /// Sent, correct, and advertised.
    On,
    /// Sent with another server's name, and advertised.
    Wrong,
}

/// Whether the metadata offers a revocation endpoint (RFC 7009), and where.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Revocation {
    /// No `revocation_endpoint`.
    Off,
    /// One that revokes the token it is sent.
    On,
    /// One at an address nothing listens on.
    Unreachable,
}

#[derive(Clone, Debug)]
pub struct Switches {
    /// The metadata says it takes a client ID metadata document.
    pub cimd: bool,
    /// The metadata has a `registration_endpoint`.
    pub dcr: bool,
    /// Registration issues a client secret even when asked for a public
    /// client, as Supabase does.
    pub dcr_secret: bool,
    /// `token_endpoint_auth_methods_supported`, if not empty. A client with
    /// a secret must prove it in a way listed (Basic when none is).
    pub token_auth: Vec<&'static str>,
    /// The `token_endpoint_auth_method` a registration answers with.
    pub dcr_auth: Option<&'static str>,
    /// The metadata and `iss` name the issuer with a trailing `/`, which the
    /// resource's metadata doesn't.
    pub issuer_slash: bool,
    /// The metadata lists `S256` (else only `plain`).
    pub s256: bool,
    pub iss: IssParam,
    /// A refresh answers with a new refresh token and ends the old one.
    pub rotate_refresh: bool,
    /// The next refresh is refused with `invalid_grant`.
    pub fail_next_refresh: bool,
    /// The metadata moves to the resource's origin, where it names this issuer.
    pub redirect_metadata: Option<String>,
    /// Lifetime of the access tokens it issues, in seconds.
    pub expires_in: u64,
    /// The person says no at the authorization endpoint.
    pub deny_consent: bool,
    pub revocation: Revocation,
    /// The authorization server's metadata is never answered.
    pub stall_metadata: bool,
    /// The token endpoint takes a request and never answers it.
    pub stall_token: bool,
}

impl Default for Switches {
    fn default() -> Self {
        Self {
            cimd: false,
            dcr: true,
            dcr_secret: false,
            token_auth: Vec::new(),
            dcr_auth: None,
            issuer_slash: false,
            s256: true,
            iss: IssParam::On,
            rotate_refresh: true,
            fail_next_refresh: false,
            redirect_metadata: None,
            expires_in: 3600,
            deny_consent: false,
            revocation: Revocation::Off,
            stall_metadata: false,
            stall_token: false,
        }
    }
}

/// One request to `/token`: its form, and the `Authorization` header.
#[derive(Clone, Debug)]
pub struct TokenRequest {
    pub form: HashMap<String, String>,
    pub authorization: Option<String>,
}

struct Grant {
    client_id: String,
    redirect_uri: String,
    challenge: String,
}

struct Server {
    switches: Mutex<Switches>,
    issuer: String,
    resource_origin: Mutex<String>,
    codes: Mutex<HashMap<String, Grant>>,
    refresh_tokens: Mutex<HashSet<String>>,
    access_tokens: Mutex<HashSet<String>>,
    next: AtomicU64,
    token_requests: Mutex<Vec<TokenRequest>>,
    revocations: Mutex<Vec<TokenRequest>>,
    registrations: Mutex<Vec<Value>>,
    /// The secret each client registered with one was issued.
    client_secrets: Mutex<HashMap<String, String>>,
    /// Told when a request starts to stall, and when one may go on.
    stalled: tokio::sync::Notify,
    released: tokio::sync::Notify,
}

impl Server {
    fn id(&self, prefix: &str) -> String {
        format!("{prefix}-{}", self.next.fetch_add(1, Ordering::Relaxed))
    }

    fn metadata(&self, issuer: &str) -> Value {
        let switches = self.switches.lock().unwrap().clone();
        let mut metadata = json!({
            "issuer": issuer,
            "authorization_endpoint": format!("{}/authorize", self.issuer),
            "token_endpoint": format!("{}/token", self.issuer),
            "code_challenge_methods_supported": if switches.s256 { ["S256"] } else { ["plain"] },
            "client_id_metadata_document_supported": switches.cimd,
            "authorization_response_iss_parameter_supported": switches.iss != IssParam::Off,
        });
        if !switches.token_auth.is_empty() {
            metadata["token_endpoint_auth_methods_supported"] = json!(switches.token_auth);
        }
        if switches.dcr {
            metadata["registration_endpoint"] = json!(format!("{}/register", self.issuer));
        }
        match switches.revocation {
            Revocation::Off => {}
            Revocation::On => {
                metadata["revocation_endpoint"] = json!(format!("{}/revoke", self.issuer));
            }
            Revocation::Unreachable => {
                metadata["revocation_endpoint"] = json!("http://127.0.0.1:9/revoke");
            }
        }
        metadata
    }
}

type Shared = Arc<Server>;

/// The authorization server and the protected resource it guards.
pub struct FakeAuthServer {
    state: Shared,
    mcp: HttpServer,
    server_addr: SocketAddr,
    task: JoinHandle<()>,
}

impl FakeAuthServer {
    /// Serves `fake` over HTTP behind sign-in, with an authorization server
    /// beside it.
    pub async fn start(fake: &FakeMcp) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind loopback");
        let server_addr = listener.local_addr().expect("local addr");
        let state: Shared = Arc::new(Server {
            switches: Mutex::default(),
            issuer: format!("http://{server_addr}"),
            resource_origin: Mutex::default(),
            codes: Mutex::default(),
            refresh_tokens: Mutex::default(),
            access_tokens: Mutex::default(),
            next: AtomicU64::new(1),
            token_requests: Mutex::default(),
            revocations: Mutex::default(),
            registrations: Mutex::default(),
            client_secrets: Mutex::default(),
            stalled: tokio::sync::Notify::new(),
            released: tokio::sync::Notify::new(),
        });
        let server = Router::new()
            .route(
                "/.well-known/oauth-authorization-server",
                get(server_metadata),
            )
            .route("/authorize", get(authorize))
            .route("/token", post(token))
            .route("/register", post(register))
            .route("/revoke", post(revoke))
            .with_state(state.clone());
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, server).await;
        });

        let resource = Router::new()
            .route(
                "/.well-known/oauth-protected-resource",
                get(resource_metadata),
            )
            .route(
                "/.well-known/oauth-protected-resource/mcp",
                get(resource_metadata),
            )
            .route("/moved/as-metadata", get(moved_metadata))
            .with_state(state.clone());
        let mcp = fake.serve_http_with(resource).await;
        let origin = format!("http://{}", mcp.addr());
        *state.resource_origin.lock().unwrap() = origin.clone();
        let valid = state.clone();
        mcp.require_token(
            &format!(
                "Bearer resource_metadata=\"{origin}/.well-known/oauth-protected-resource/mcp\""
            ),
            move |token| valid.access_tokens.lock().unwrap().contains(token),
        );
        Self {
            state,
            mcp,
            server_addr,
            task,
        }
    }

    /// The MCP endpoint, which answers 401 until it gets a token this server
    /// issued.
    pub fn mcp_url(&self) -> String {
        self.mcp.url()
    }

    pub fn mcp(&self) -> &HttpServer {
        &self.mcp
    }

    /// The resource server's origin.
    pub fn resource_origin(&self) -> String {
        self.state.resource_origin.lock().unwrap().clone()
    }

    /// The authorization server's issuer, which is also its origin.
    pub fn issuer(&self) -> String {
        self.state.issuer.clone()
    }

    pub fn server_addr(&self) -> SocketAddr {
        self.server_addr
    }

    /// Completes once a request is stalling (see the `stall_` switches).
    pub async fn stalled(&self) {
        self.state.stalled.notified().await;
    }

    /// Lets a stalled request go on, and be answered as if it hadn't stalled.
    pub fn release_stalled(&self) {
        self.state.released.notify_one();
    }

    pub fn configure(&self, change: impl FnOnce(&mut Switches)) {
        change(&mut self.state.switches.lock().unwrap());
    }

    /// What a browser does after the person agrees: opens `authorize_url`
    /// and reads where the server sends it back to.
    pub async fn consent(&self, authorize_url: &str) -> String {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let response = client.get(authorize_url).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::FOUND, "authorize refused");
        response.headers()[header::LOCATION]
            .to_str()
            .unwrap()
            .to_string()
    }

    /// Makes every access token issued so far stop working.
    pub fn expire_access_tokens(&self) {
        self.state.access_tokens.lock().unwrap().clear();
    }

    pub fn token_requests(&self) -> Vec<TokenRequest> {
        self.state.token_requests.lock().unwrap().clone()
    }

    /// Each request to `/revoke`, with the form it sent.
    pub fn revocations(&self) -> Vec<TokenRequest> {
        self.state.revocations.lock().unwrap().clone()
    }

    /// The JSON body of each registration.
    pub fn registrations(&self) -> Vec<Value> {
        self.state.registrations.lock().unwrap().clone()
    }
}

impl Drop for FakeAuthServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn server_metadata(State(state): State<Shared>) -> Response {
    if state.switches.lock().unwrap().stall_metadata {
        state.stalled.notify_one();
        state.released.notified().await;
    }
    let moved = state.switches.lock().unwrap().redirect_metadata.is_some();
    if moved {
        let origin = state.resource_origin.lock().unwrap().clone();
        return (
            StatusCode::TEMPORARY_REDIRECT,
            [(header::LOCATION, format!("{origin}/moved/as-metadata"))],
        )
            .into_response();
    }
    let slash = state.switches.lock().unwrap().issuer_slash;
    let issuer = format!("{}{}", state.issuer, if slash { "/" } else { "" });
    Json(state.metadata(&issuer)).into_response()
}

/// The metadata, as served from where it moved to.
async fn moved_metadata(State(state): State<Shared>) -> Response {
    let claimed = state.switches.lock().unwrap().redirect_metadata.clone();
    match claimed {
        Some(issuer) => Json(state.metadata(&issuer)).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn resource_metadata(State(state): State<Shared>) -> Json<Value> {
    let origin = state.resource_origin.lock().unwrap().clone();
    Json(json!({
        "resource": format!("{origin}/mcp"),
        "authorization_servers": [state.issuer],
        "scopes_supported": ["read"],
    }))
}

async fn authorize(
    State(state): State<Shared>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let get = |name: &str| query.get(name).cloned().unwrap_or_default();
    if get("response_type") != "code" || get("code_challenge_method") != "S256" {
        return (StatusCode::BAD_REQUEST, "needs response_type=code and S256").into_response();
    }
    let Ok(mut back) = Url::parse(&get("redirect_uri")) else {
        return (StatusCode::BAD_REQUEST, "bad redirect_uri").into_response();
    };
    let slash = state.switches.lock().unwrap().issuer_slash;
    let iss = match state.switches.lock().unwrap().iss {
        IssParam::Off => None,
        IssParam::On => Some(format!("{}{}", state.issuer, if slash { "/" } else { "" })),
        IssParam::Wrong => Some("https://evil.example".to_string()),
    };
    if state.switches.lock().unwrap().deny_consent {
        {
            let mut pairs = back.query_pairs_mut();
            pairs.append_pair("error", "access_denied");
            pairs.append_pair("state", &get("state"));
            if let Some(iss) = &iss {
                pairs.append_pair("iss", iss);
            }
        }
        return (StatusCode::FOUND, [(header::LOCATION, back.to_string())]).into_response();
    }
    let code = state.id("code");
    state.codes.lock().unwrap().insert(
        code.clone(),
        Grant {
            client_id: get("client_id"),
            redirect_uri: get("redirect_uri"),
            challenge: get("code_challenge"),
        },
    );
    {
        let mut pairs = back.query_pairs_mut();
        pairs.append_pair("code", &code);
        pairs.append_pair("state", &get("state"));
        if let Some(iss) = iss {
            pairs.append_pair("iss", &iss);
        }
    }
    (StatusCode::FOUND, [(header::LOCATION, back.to_string())]).into_response()
}

async fn token(State(state): State<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    let form: HashMap<String, String> = url::form_urlencoded::parse(&body)
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    state.token_requests.lock().unwrap().push(TokenRequest {
        form: form.clone(),
        authorization: headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string),
    });
    if state.switches.lock().unwrap().stall_token {
        state.stalled.notify_one();
        state.released.notified().await;
    }
    let get = |name: &str| form.get(name).map(String::as_str).unwrap_or_default();
    let refused = || {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_grant" })),
        )
            .into_response()
    };
    let switches = state.switches.lock().unwrap().clone();
    let mut refresh = None;
    match get("grant_type") {
        "authorization_code" => {
            let Some(grant) = state.codes.lock().unwrap().remove(get("code")) else {
                return refused();
            };
            let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(get("code_verifier")));
            if challenge != grant.challenge
                || get("redirect_uri") != grant.redirect_uri
                || get("client_id") != grant.client_id
            {
                return refused();
            }
            // A client issued a secret must prove it, in a way the metadata lists.
            let secret = state
                .client_secrets
                .lock()
                .unwrap()
                .get(get("client_id"))
                .cloned();
            if let Some(secret) = secret {
                let listed = |method| {
                    switches.token_auth.contains(&method)
                        || (switches.token_auth.is_empty() && method == "client_secret_basic")
                };
                let pair = format!("{}:{secret}", get("client_id"));
                let basic = format!("Basic {}", STANDARD.encode(pair));
                let by_basic = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    == Some(basic.as_str());
                let by_post = form.get("client_secret") == Some(&secret);
                if !(by_basic && listed("client_secret_basic")
                    || by_post && listed("client_secret_post"))
                {
                    return (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({ "error": "invalid_client" })),
                    )
                        .into_response();
                }
            }
            let token = state.id("refresh");
            state.refresh_tokens.lock().unwrap().insert(token.clone());
            refresh = Some(token);
        }
        "refresh_token" => {
            let mut refresh_tokens = state.refresh_tokens.lock().unwrap();
            let mut switches_now = state.switches.lock().unwrap();
            if std::mem::take(&mut switches_now.fail_next_refresh)
                || !refresh_tokens.contains(get("refresh_token"))
            {
                return refused();
            }
            if switches.rotate_refresh {
                refresh_tokens.remove(get("refresh_token"));
                let token = state.id("refresh");
                refresh_tokens.insert(token.clone());
                refresh = Some(token);
            }
        }
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "unsupported_grant_type" })),
            )
                .into_response()
        }
    }
    let access = state.id("access");
    state.access_tokens.lock().unwrap().insert(access.clone());
    let mut body = json!({
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": switches.expires_in,
        "scope": "read",
    });
    if let Some(refresh) = refresh {
        body["refresh_token"] = json!(refresh);
    }
    Json(body).into_response()
}

async fn register(State(state): State<Shared>, Json(body): Json<Value>) -> Response {
    let switches = state.switches.lock().unwrap().clone();
    if !switches.dcr {
        return StatusCode::NOT_FOUND.into_response();
    }
    state.registrations.lock().unwrap().push(body);
    let client_id = state.id("client");
    let mut answer = json!({ "client_id": client_id });
    if switches.dcr_secret {
        let secret = state.id("secret");
        answer["client_secret"] = json!(secret);
        state
            .client_secrets
            .lock()
            .unwrap()
            .insert(client_id, secret);
    }
    if let Some(method) = switches.dcr_auth {
        answer["token_endpoint_auth_method"] = json!(method);
    }
    (StatusCode::CREATED, Json(answer)).into_response()
}

/// RFC 7009: forgets the token it is sent and answers 200.
async fn revoke(State(state): State<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    let form: HashMap<String, String> = url::form_urlencoded::parse(&body)
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    state.revocations.lock().unwrap().push(TokenRequest {
        form: form.clone(),
        authorization: headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string),
    });
    if let Some(token) = form.get("token") {
        state.refresh_tokens.lock().unwrap().remove(token);
        state.access_tokens.lock().unwrap().remove(token);
    }
    StatusCode::OK.into_response()
}
