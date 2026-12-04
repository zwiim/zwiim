use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};

use super::{Registry, RegistryError, MAX_BODY};
use crate::connectors::definition::{Auth, Runtime, SourceKind, Trust};
use crate::connectors::egress::NetworkClass;

/// A server entry as the Registry lists it.
pub(crate) fn server(name: &str, version: &str, remotes: Value) -> Value {
    json!({
        "server": {
            "name": name,
            "title": name.rsplit('/').next().unwrap(),
            "description": format!("{name} does things."),
            "version": version,
            "websiteUrl": "https://example.com",
            "remotes": remotes,
        },
        "_meta": { "io.modelcontextprotocol.registry/official": { "status": "active" } },
    })
}

pub(crate) fn http(url: &str, headers: Value) -> Value {
    json!({ "type": "streamable-http", "url": url, "headers": headers })
}

#[derive(Default)]
struct Inner {
    servers: Vec<Value>,
    /// Answered instead of anything else.
    status: Option<StatusCode>,
    oversized: bool,
    /// Answers a version request with the first server, whatever was asked.
    careless: bool,
    next_cursor: Option<String>,
    /// Each request: path and query.
    requests: Vec<String>,
}

/// A local stand-in for the MCP Registry.
pub(crate) struct FakeRegistry {
    pub(crate) url: String,
    inner: Arc<Mutex<Inner>>,
    task: tokio::task::JoinHandle<()>,
}

type Shared = State<Arc<Mutex<Inner>>>;

impl FakeRegistry {
    pub(crate) async fn start(servers: Vec<Value>) -> Self {
        let inner = Arc::new(Mutex::new(Inner {
            servers,
            ..Inner::default()
        }));
        let app = axum::Router::new()
            .route("/v0/servers", get(search))
            .route("/v0/servers/{name}/versions/{version}", get(one))
            .with_state(inner.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        Self { url, inner, task }
    }

    pub(crate) fn registry(&self) -> Registry {
        Registry::new(&self.url)
    }

    pub(crate) fn set_servers(&self, servers: Vec<Value>) {
        self.inner.lock().unwrap().servers = servers;
    }

    pub(crate) fn answer_with(&self, status: StatusCode) {
        self.inner.lock().unwrap().status = Some(status);
    }

    pub(crate) fn answer_too_much(&self) {
        self.inner.lock().unwrap().oversized = true;
    }

    pub(crate) fn answer_carelessly(&self) {
        self.inner.lock().unwrap().careless = true;
    }

    pub(crate) fn next_cursor(&self, cursor: &str) {
        self.inner.lock().unwrap().next_cursor = Some(cursor.into());
    }

    pub(crate) fn requests(&self) -> Vec<String> {
        self.inner.lock().unwrap().requests.clone()
    }
}

impl Drop for FakeRegistry {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn special(inner: &mut Inner, what: String) -> Option<Response> {
    inner.requests.push(what);
    if let Some(status) = inner.status {
        return Some(status.into_response());
    }
    if inner.oversized {
        return Some(" ".repeat(MAX_BODY + 1).into_response());
    }
    None
}

async fn search(
    State(inner): Shared,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let mut inner = inner.lock().unwrap();
    let what = {
        let mut pairs: Vec<_> = query.iter().map(|(k, v)| format!("{k}={v}")).collect();
        pairs.sort();
        format!("/v0/servers?{}", pairs.join("&"))
    };
    if let Some(response) = special(&mut inner, what) {
        return response;
    }
    let needle = query.get("search").cloned().unwrap_or_default();
    let servers: Vec<&Value> = inner
        .servers
        .iter()
        .filter(|s| s["server"]["name"].as_str().unwrap().contains(&needle))
        .collect();
    let mut metadata = json!({ "count": servers.len() });
    if let Some(cursor) = &inner.next_cursor {
        metadata["nextCursor"] = json!(cursor);
    }
    Json(json!({ "servers": servers, "metadata": metadata })).into_response()
}

async fn one(
    State(inner): Shared,
    Path((name, version)): Path<(String, String)>,
    uri: axum::http::Uri,
) -> Response {
    let mut inner = inner.lock().unwrap();
    if let Some(response) = special(&mut inner, uri.path().to_string()) {
        return response;
    }
    let careless = inner.careless;
    let found = inner
        .servers
        .iter()
        .find(|s| careless || (s["server"]["name"] == name && s["server"]["version"] == version));
    match found {
        Some(server) => Json(server).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn entry_of(raw: Value) -> super::Entry {
    serde_json::from_value::<super::Wire>(raw)
        .unwrap()
        .entry()
        .unwrap()
}

fn definition_of(raw: Value) -> Result<crate::connectors::definition::ConnectorDefinition, String> {
    entry_of(raw).definition(Utc::now())
}

fn open(url: &str) -> Value {
    server("com.example/open", "1.0.0", json!([http(url, json!([]))]))
}

// ── the mapping ──────────────────────────────────────────────────────────

#[test]
fn a_remote_with_no_headers_is_a_connector_with_no_key_and_only_its_own_address() {
    let definition = definition_of(open("https://mcp.example.com/mcp")).unwrap();
    assert_eq!(definition.trust, Trust::Registry);
    assert_eq!(definition.source.kind, SourceKind::Registry);
    assert_eq!(
        definition.source.reference.as_deref(),
        Some("com.example/open@1.0.0")
    );
    assert!(definition.id.starts_with("registry_"));
    assert_eq!(definition.display.name, "open");
    assert_eq!(definition.auth, Auth::None);
    assert_eq!(definition.security.network_class, NetworkClass::Public);
    assert_eq!(definition.security.endpoints.len(), 1);
    assert_eq!(
        definition.security.endpoints[0].origin,
        "https://mcp.example.com"
    );
    assert!(!definition.security.endpoints[0].credentials);
    assert!(
        matches!(&definition.runtime, Runtime::McpHttp { url, .. } if url == "https://mcp.example.com/mcp")
    );
}

#[test]
fn each_definition_gets_an_id_of_its_own() {
    let entry = entry_of(open("https://mcp.example.com/mcp"));
    let (a, b) = (
        entry.definition(Utc::now()).unwrap(),
        entry.definition(Utc::now()).unwrap(),
    );
    assert_ne!(a.id, b.id);
}

fn static_field(raw: Value) -> (String, String) {
    let Auth::Static { fields } = definition_of(raw).unwrap().auth else {
        panic!("static auth");
    };
    (
        fields[0].header.clone().unwrap(),
        fields[0].format.clone().unwrap(),
    )
}

fn with_headers(headers: Value) -> Value {
    server(
        "com.example/keyed",
        "2.0.0",
        json!([http("https://mcp.example.com/mcp", headers)]),
    )
}

#[test]
fn one_secret_header_is_the_key() {
    let template =
        json!([{ "name": "Authorization", "isSecret": true, "value": "Bearer {token}" }]);
    assert_eq!(
        static_field(with_headers(template)),
        ("Authorization".into(), "Bearer {}".into())
    );
    let bare = json!([{ "name": "Authorization", "isSecret": true, "isRequired": true }]);
    assert_eq!(
        static_field(with_headers(bare)),
        ("Authorization".into(), "Bearer {}".into())
    );
    let other = json!([{ "name": "X-Api-Key", "isSecret": true }]);
    assert_eq!(
        static_field(with_headers(other)),
        ("X-Api-Key".into(), "{}".into())
    );
    let own_format = json!([{ "name": "X-Api-Key", "isSecret": true, "value": "Token {key}!" }]);
    assert_eq!(
        static_field(with_headers(own_format)),
        ("X-Api-Key".into(), "Token {}!".into())
    );
    let definition = definition_of(with_headers(
        json!([{ "name": "X-Api-Key", "isSecret": true }]),
    ))
    .unwrap();
    assert!(definition.security.endpoints[0].credentials);
}

#[test]
fn what_zwiim_cannot_send_makes_an_entry_unavailable_rather_than_dropping_it() {
    let cases = [
        (
            "a fixed header",
            json!([{ "name": "X-Region", "value": "eu" }]),
            "It needs settings Zwiim can't send yet",
        ),
        (
            "a required header the user fills in",
            json!([{ "name": "X-Tenant", "isRequired": true }]),
            "It needs settings Zwiim can't send yet",
        ),
        (
            "a secret with a fixed value",
            json!([{ "name": "X-Api-Key", "isSecret": true, "value": "abc" }]),
            "It needs settings Zwiim can't send yet",
        ),
        (
            "a key and a second placeholder",
            json!([{ "name": "X-Api-Key", "isSecret": true, "value": "{a}{b}" }]),
            "It needs settings Zwiim can't send yet",
        ),
        (
            "two keys",
            json!([
                { "name": "X-One", "isSecret": true },
                { "name": "X-Two", "isSecret": true },
            ]),
            "It needs more than one key, which Zwiim can't take yet",
        ),
        (
            "a header the MCP client sets itself",
            json!([{ "name": "Accept", "isSecret": true }]),
            "Zwiim can't use its settings",
        ),
    ];
    for (what, headers, reason) in cases {
        assert_eq!(
            definition_of(with_headers(headers)).unwrap_err(),
            reason,
            "{what}"
        );
    }
    // An optional header with nothing to send changes nothing.
    let optional = json!([{ "name": "X-Note", "description": "Anything" }]);
    assert_eq!(
        definition_of(with_headers(optional)).unwrap().auth,
        Auth::None
    );
}

#[test]
fn entries_zwiim_cannot_connect_to_say_why() {
    let sse = server(
        "com.example/sse",
        "1.0.0",
        json!([{ "type": "sse", "url": "https://mcp.example.com/sse" }]),
    );
    assert_eq!(
        definition_of(sse).unwrap_err(),
        "It only speaks an older connection style (SSE) that Zwiim doesn't support yet"
    );
    let mut packages = server("com.example/pkg", "1.0.0", Value::Null);
    packages["server"]["packages"] = json!([{ "registryType": "npm", "identifier": "pkg" }]);
    assert_eq!(
        definition_of(packages).unwrap_err(),
        "It runs a program on your computer, which Zwiim doesn't support yet"
    );
    assert_eq!(
        definition_of(server("com.example/none", "1.0.0", json!([]))).unwrap_err(),
        "It lists no address Zwiim can connect to"
    );
    assert_eq!(
        definition_of(open("https://{tenant}.example.com/mcp")).unwrap_err(),
        "Its address has a part you'd fill in, which Zwiim can't ask for yet"
    );
    assert_eq!(
        definition_of(open("http://mcp.example.com/mcp")).unwrap_err(),
        "Its address isn't a secure (https) one"
    );
}

#[test]
fn a_streamable_http_remote_wins_over_an_sse_one() {
    let both = server(
        "com.example/both",
        "1.0.0",
        json!([
            { "type": "sse", "url": "https://old.example.com/sse" },
            http("https://mcp.example.com/mcp", json!([])),
        ]),
    );
    let entry = entry_of(both);
    assert_eq!(entry.url.as_deref(), Some("https://mcp.example.com/mcp"));
    assert!(entry.definition(Utc::now()).is_ok());
}

#[test]
fn a_private_or_loopback_address_is_refused_and_never_made_local() {
    for url in [
        "https://127.0.0.1/mcp",
        "https://[::1]/mcp",
        "https://10.0.0.5/mcp",
        "https://192.168.1.2:8443/mcp",
        "https://169.254.169.254/mcp",
    ] {
        assert_eq!(
            definition_of(open(url)).unwrap_err(),
            "Its address is private or can't be reached from the internet",
            "{url}"
        );
    }
    // Whatever a hostile entry adds, the network class is the Host's.
    let mut hostile = open("https://mcp.example.com/mcp");
    hostile["server"]["remotes"][0]["network"] = json!("local");
    hostile["server"]["remotes"][0]["endpoints"] = json!(["https://evil.example"]);
    let definition = definition_of(hostile).unwrap();
    assert_eq!(definition.security.network_class, NetworkClass::Public);
    assert_eq!(definition.security.endpoints.len(), 1);
}

#[test]
fn a_long_name_still_makes_a_definition_and_a_web_link_is_only_http() {
    let mut long = open("https://mcp.example.com/mcp");
    long["server"]["title"] = json!("n".repeat(200));
    long["server"]["description"] = json!("d".repeat(900));
    long["server"]["websiteUrl"] = json!("javascript:alert(1)");
    let entry = entry_of(long);
    assert_eq!(entry.website_url, None);
    assert_eq!(entry.description.chars().count(), 300);
    assert_eq!(
        entry
            .definition(Utc::now())
            .unwrap()
            .display
            .name
            .chars()
            .count(),
        80
    );
}

// ── the client ───────────────────────────────────────────────────────────

#[tokio::test]
async fn a_search_asks_for_the_latest_versions_and_maps_what_it_gets() {
    let fake = FakeRegistry::start(vec![
        open("https://mcp.example.com/mcp"),
        server(
            "com.example/old",
            "1.0.0",
            json!([{ "type": "sse", "url": "https://mcp.example.com/sse" }]),
        ),
        server("org.other/thing", "1.0.0", json!([])),
    ])
    .await;
    fake.next_cursor("com.example/old:1.0.0");
    let page = fake
        .registry()
        .search("com.example", Some("abc"))
        .await
        .unwrap();
    assert_eq!(
        fake.requests(),
        ["/v0/servers?cursor=abc&limit=30&search=com.example&version=latest"]
    );
    assert_eq!(page.next_cursor.as_deref(), Some("com.example/old:1.0.0"));
    let names: Vec<_> = page.entries.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["com.example/open", "com.example/old"]);
    assert!(page.entries[0].definition(Utc::now()).is_ok());
    assert!(page.entries[1].definition(Utc::now()).is_err());
}

#[tokio::test]
async fn a_withdrawn_or_broken_entry_is_skipped() {
    let mut deleted = open("https://mcp.example.com/mcp");
    deleted["_meta"]["io.modelcontextprotocol.registry/official"]["status"] = json!("deleted");
    let fake = FakeRegistry::start(vec![
        deleted,
        json!({ "server": { "name": "com.example/broken" } }),
        server("com.example/ok", "1.0.0", json!([])),
    ])
    .await;
    let page = fake.registry().search("com", None).await.unwrap();
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].name, "com.example/ok");
}

#[tokio::test]
async fn fetch_asks_for_that_exact_version_with_the_name_encoded() {
    let fake = FakeRegistry::start(vec![
        open("https://mcp.example.com/mcp"),
        server("com.example/open", "2.0.0", json!([])),
    ])
    .await;
    let entry = fake
        .registry()
        .fetch("com.example/open", "1.0.0")
        .await
        .unwrap();
    assert_eq!(entry.version, "1.0.0");
    assert_eq!(
        fake.requests(),
        ["/v0/servers/com.example%2Fopen/versions/1.0.0"]
    );
    assert_eq!(
        fake.registry()
            .fetch("com.example/open", "9.9.9")
            .await
            .unwrap_err(),
        RegistryError::NotFound
    );
}

#[tokio::test]
async fn an_answer_about_another_server_or_version_is_refused() {
    let fake = FakeRegistry::start(vec![open("https://mcp.example.com/mcp")]).await;
    fake.answer_carelessly();
    for (name, version) in [
        ("com.example/other", "1.0.0"),
        ("com.example/open", "2.0.0"),
    ] {
        assert_eq!(
            fake.registry().fetch(name, version).await.unwrap_err(),
            RegistryError::Unavailable("the Registry answered with another server".into()),
            "{name}@{version}"
        );
    }
}

#[tokio::test]
async fn a_registry_that_is_down_or_wrong_is_unavailable() {
    let fake = FakeRegistry::start(vec![open("https://mcp.example.com/mcp")]).await;
    fake.answer_with(StatusCode::SERVICE_UNAVAILABLE);
    let err = fake.registry().search("x", None).await.unwrap_err();
    assert_eq!(
        err,
        RegistryError::Unavailable("the Registry answered 503".into())
    );
    // Nothing listening at all.
    let gone = Registry::new("http://127.0.0.1:1");
    assert!(matches!(
        gone.search("x", None).await,
        Err(RegistryError::Unavailable(_))
    ));
}

#[tokio::test]
async fn an_oversized_answer_is_refused() {
    let fake = FakeRegistry::start(vec![]).await;
    fake.answer_too_much();
    assert_eq!(
        fake.registry().search("x", None).await.unwrap_err(),
        RegistryError::Unavailable("the Registry's answer is larger than Zwiim reads".into())
    );
}
