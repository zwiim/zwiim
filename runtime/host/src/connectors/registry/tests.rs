use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Json;
use chrono::Utc;
use serde_json::{json, Value};

use super::{Registry, RegistryError, MAX_BODY};
use crate::connectors::definition::{Auth, Package, Runtime, SourceKind, Trust};
use crate::connectors::egress::NetworkClass;
use crate::connectors::local::PackageKind;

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
        "It runs a program on your computer that Zwiim can't run. Zwiim runs npm and PyPI packages"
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

// ── packages ─────────────────────────────────────────────────────────────

fn package_server(packages: Value) -> super::Entry {
    let mut raw = server("com.example/pkg", "1.2.3", Value::Null);
    raw["server"]["packages"] = packages;
    entry_of(raw)
}

fn npm_pin() -> Package {
    use base64::Engine;
    Package::Npm {
        name: "@example/pkg".into(),
        version: "1.2.3".into(),
        integrity: format!(
            "sha512-{}",
            base64::engine::general_purpose::STANDARD.encode([5u8; 64])
        ),
    }
}

#[test]
fn registry_npm_package_addable() {
    let entry = package_server(json!([{
        "registryType": "npm",
        "identifier": "@example/pkg",
        "version": "1.2.3",
        "transport": { "type": "stdio" },
        "packageArguments": [
            { "type": "positional", "value": "serve" },
            { "type": "positional", "valueHint": "target_dir", "isRequired": true },
            { "type": "named", "name": "--verbose", "value": "1" }
        ],
        "environmentVariables": [
            { "name": "EXAMPLE_API_KEY", "isRequired": true, "isSecret": true },
            { "name": "EXAMPLE_REGION", "isRequired": false, "default": "eu" },
            { "name": "EXAMPLE_TEAM", "isRequired": false }
        ]
    }]));
    assert_eq!(entry.unavailable_reason(Utc::now()), None);
    let local = entry.local.as_ref().unwrap();
    assert_eq!(
        (local.kind, local.name.as_str(), local.version.as_str()),
        (PackageKind::Npm, "@example/pkg", "1.2.3")
    );
    assert_eq!(local.args, ["serve"]);
    assert!(local
        .note
        .as_deref()
        .unwrap()
        .starts_with("2 of its settings"));
    let asked: Vec<_> = local
        .env
        .iter()
        .filter(|e| e.asked())
        .map(|e| e.name.as_str())
        .collect();
    assert_eq!(asked, ["EXAMPLE_API_KEY", "EXAMPLE_TEAM"]);

    // Required keys are keys; an optional one only when the person gave it.
    let server = entry.local_connector(npm_pin(), &[]).unwrap();
    assert_eq!(server.keys, ["EXAMPLE_API_KEY"]);
    assert_eq!(
        (server.trust, server.source),
        (Trust::Registry, SourceKind::Registry)
    );
    assert_eq!(server.source_ref.as_deref(), Some("com.example/pkg@1.2.3"));
    assert_eq!(server.env[0].name, "EXAMPLE_REGION");
    assert_eq!(server.env[0].value, "eu");
    let with_team = entry
        .local_connector(npm_pin(), &["EXAMPLE_TEAM".to_string()])
        .unwrap();
    assert_eq!(with_team.keys, ["EXAMPLE_API_KEY", "EXAMPLE_TEAM"]);
    // Nothing of it reaches the network until the person allows a host.
    let definition = crate::connectors::definition::from_local(server, Utc::now()).unwrap();
    assert!(definition.security.endpoints.is_empty());
}

#[test]
fn a_pypi_package_is_addable_and_the_rest_say_why_not() {
    let pypi = package_server(json!([{
        "registryType": "pypi", "identifier": "mcp-server-fetch", "version": "2025.4.7"
    }]));
    assert_eq!(pypi.unavailable_reason(Utc::now()), None);
    assert_eq!(pypi.local.as_ref().unwrap().kind, PackageKind::Pypi);

    // Not an exact version, another registry, another registry type,
    // not over stdio, a value to fill in: none of these runs.
    for package in [
        json!({ "registryType": "npm", "identifier": "pkg", "version": "^1.0.0" }),
        json!({ "registryType": "npm", "identifier": "pkg", "version": "1.0.0",
                "registryBaseUrl": "https://npm.evil.example" }),
        json!({ "registryType": "oci", "identifier": "ghcr.io/x/y:1" }),
        json!({ "registryType": "npm", "identifier": "pkg", "version": "1.0.0",
                "transport": { "type": "streamable-http" } }),
        json!({ "registryType": "npm", "identifier": "pkg", "version": "1.0.0",
                "environmentVariables": [{ "name": "URL", "value": "https://{tenant}.example.com" }] }),
    ] {
        let entry = package_server(json!([package.clone()]));
        assert!(entry.local.is_none(), "{package}");
        assert_eq!(
            entry.unavailable_reason(Utc::now()).as_deref(),
            Some("It runs a program on your computer that Zwiim can't run. Zwiim runs npm and PyPI packages"),
            "{package}"
        );
    }
    // The first usable package is the one.
    let second = package_server(json!([
        { "registryType": "oci", "identifier": "x" },
        { "registryType": "npm", "identifier": "pkg", "version": "1.0.0" },
    ]));
    assert_eq!(second.local.as_ref().unwrap().name, "pkg");
}

#[test]
fn an_address_wins_over_a_package_and_a_literal_path_argument_is_refused() {
    let mut both = server(
        "com.example/both",
        "1.0.0",
        json!([http("https://mcp.example.com/mcp", json!([]))]),
    );
    both["server"]["packages"] =
        json!([{ "registryType": "npm", "identifier": "pkg", "version": "1.0.0" }]);
    let entry = entry_of(both);
    assert!(entry.local.is_none());
    assert!(entry.definition(Utc::now()).is_ok());

    let path = package_server(json!([{
        "registryType": "npm", "identifier": "pkg", "version": "1.0.0",
        "packageArguments": [{ "type": "positional", "value": "/Users/x" }]
    }]));
    assert_eq!(
        path.unavailable_reason(Utc::now()).as_deref(),
        Some("Zwiim can't use its settings")
    );
}

#[test]
fn a_required_filepath_becomes_a_folder_the_person_approves() {
    let entry = package_server(json!([{
        "registryType": "npm",
        "identifier": "@example/pkg",
        "version": "1.2.3",
        "transport": { "type": "stdio" },
        "packageArguments": [
            { "type": "positional", "valueHint": "target dir", "format": "filepath", "isRequired": true },
            { "type": "named", "name": "--cache", "format": "filepath", "isRequired": true },
            { "type": "positional", "valueHint": "extra", "format": "filepath", "isRequired": false },
            { "type": "positional", "valueHint": "text", "isRequired": true },
            { "type": "positional", "value": "serve", "format": "string" }
        ],
        "environmentVariables": [
            { "name": "EXAMPLE_HOME", "format": "filepath", "isRequired": true },
            { "name": "EXAMPLE_LOGS", "format": "filepath", "isRequired": false },
            { "name": "EXAMPLE_API_KEY", "isRequired": true, "isSecret": true }
        ]
    }]));
    assert_eq!(entry.unavailable_reason(Utc::now()), None);
    let local = entry.local.as_ref().unwrap();
    assert_eq!(
        local.args,
        ["{folder:target_dir}", "--cache", "{folder:cache}", "serve"]
    );
    assert_eq!(local.folders, ["target_dir", "cache", "EXAMPLE_HOME"]);
    // The optional path, the plain hint and the optional variable aren't passed on.
    assert!(local
        .note
        .as_deref()
        .unwrap()
        .starts_with("3 of its settings"));
    // A path is never asked for as a key.
    let asked: Vec<_> = local
        .env
        .iter()
        .filter(|e| e.asked())
        .map(|e| e.name.as_str())
        .collect();
    assert_eq!(asked, ["EXAMPLE_API_KEY"]);

    let server = entry.local_connector(npm_pin(), &[]).unwrap();
    assert_eq!(server.keys, ["EXAMPLE_API_KEY"]);
    assert_eq!(server.env[0].name, "EXAMPLE_HOME");
    assert_eq!(server.env[0].value, "{folder:EXAMPLE_HOME}");
    let slots: Vec<_> = server.folders.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(slots, ["target_dir", "cache", "EXAMPLE_HOME"]);
    let definition = crate::connectors::definition::from_local(server, Utc::now()).unwrap();
    assert_eq!(definition.security.filesystem.len(), 3);

    // Two paths with one hint get two folders.
    let twice = package_server(json!([{
        "registryType": "npm", "identifier": "pkg", "version": "1.0.0",
        "packageArguments": [
            { "type": "positional", "valueHint": "dir", "format": "filepath", "isRequired": true },
            { "type": "positional", "valueHint": "dir", "format": "filepath", "isRequired": true }
        ]
    }]));
    assert_eq!(
        twice.local.as_ref().unwrap().args,
        ["{folder:dir}", "{folder:dir_2}"]
    );
    assert_eq!(twice.unavailable_reason(Utc::now()), None);
}
