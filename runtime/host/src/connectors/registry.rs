//! The official MCP Registry: searched and read by the Host, so a client
//! never sends an address it claims came from there (design r3 §4.5). The
//! Host builds the definition itself, with `trust: registry`.
//!
//! The Registry is outside Zwiim's control. Its answers are size-capped and
//! time-limited, and only what the Host can honour is used: one
//! Streamable HTTP address, at most one key; or, when there is no such
//! address, an npm or PyPI package to run as a local connector, its
//! environment variables as keys and its literal arguments as they are. An entry may name an address,
//! never a network class or extra endpoints, so it can't reach a private
//! address (the definition's own validation and the egress rules see to that).

use std::time::Duration;

use chrono::{DateTime, Utc};
use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;
use serde_json::Value;

use super::definition::{
    exact_pep440, exact_semver, npm_name, pypi_name, static_auth, Auth, ConnectorDefinition,
    DefinitionError, Display, Endpoint, EnvVar, FolderSlot, Package, Purpose, Runtime, Security,
    Source, SourceKind, Trust, ZCD_VERSION,
};
use super::egress::NetworkClass;
use super::local::PackageKind;

/// The Registry Zwiim searches.
pub const OFFICIAL: &str = "https://registry.modelcontextprotocol.io";

/// Entries asked for per page.
const PAGE: u32 = 30;
/// The most of a response that is read. The Registry's pages are far smaller.
const MAX_BODY: usize = 2 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_NAME: usize = 80;
const MAX_DESCRIPTION: usize = 300;
/// The longest a folder's name is, as a slot's name may be.
const MAX_SLOT: usize = 40;

/// Why the Registry couldn't answer.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum RegistryError {
    /// Not reachable, too slow, too large, or not an answer Zwiim understands.
    #[error("{0}")]
    Unavailable(String),
    /// The Registry has no such server version.
    #[error("The Registry has no such server")]
    NotFound,
}

/// A client for one Registry.
pub struct Registry {
    base: String,
    client: Result<Client, String>,
}

/// One server in the Registry, as far as Zwiim can use it.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub name: String,
    pub title: Option<String>,
    pub description: String,
    pub version: String,
    pub website_url: Option<String>,
    /// The first Streamable HTTP address, if there is one.
    pub url: Option<String>,
    /// The headers that address asks for, as listed.
    pub headers: Vec<HeaderInfo>,
    /// What it needs, or why Zwiim can't use it.
    mapped: Result<Mapped, String>,
    /// The package it runs, when it has no address to connect to.
    pub local: Option<LocalEntry>,
}

/// An npm or PyPI package a Registry server runs, as far as Zwiim can use it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalEntry {
    pub kind: PackageKind,
    pub name: String,
    pub version: String,
    /// Literal arguments, in order, and `{folder:<name>}` for a path the
    /// person approves.
    pub args: Vec<String>,
    /// The folders the entry asks for (a `filepath` argument or variable),
    /// by the names `args` and `env` values give them.
    pub folders: Vec<String>,
    /// What it takes in its environment, fixed or to be asked for.
    pub env: Vec<EnvInfo>,
    /// Settings of the entry Zwiim doesn't pass on, in plain words.
    pub note: Option<String>,
}

/// One environment variable of a package.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EnvInfo {
    pub name: String,
    pub required: bool,
    pub secret: bool,
    /// A fixed value, or the default one; the person isn't asked.
    pub value: Option<String>,
}

impl EnvInfo {
    /// The person gives its value.
    pub fn asked(&self) -> bool {
        self.value.is_none()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeaderInfo {
    pub name: String,
    pub required: bool,
    pub secret: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct Mapped {
    url: String,
    auth: Auth,
}

/// One page of search results.
#[derive(Debug)]
pub struct Page {
    pub entries: Vec<Entry>,
    pub next_cursor: Option<String>,
}

impl Registry {
    pub fn new(base: &str) -> Self {
        let client = Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(TIMEOUT)
            // A Registry that redirects isn't one Zwiim knows.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("zwiim-host/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("couldn't set up the connection: {e}"));
        Self {
            base: base.trim_end_matches('/').to_string(),
            client,
        }
    }

    pub fn official() -> Self {
        Self::new(OFFICIAL)
    }

    /// The latest version of each server matching `query`.
    pub async fn search(&self, query: &str, cursor: Option<&str>) -> Result<Page, RegistryError> {
        let mut url = Url::parse(&format!("{}/v0/servers", self.base))
            .map_err(|_| unavailable("the Registry's address isn't a URL"))?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs
                .append_pair("search", query)
                .append_pair("version", "latest")
                .append_pair("limit", &PAGE.to_string());
            if let Some(cursor) = cursor {
                pairs.append_pair("cursor", cursor);
            }
        }
        let body = self.get(url).await?;
        let servers = body
            .get("servers")
            .and_then(Value::as_array)
            .ok_or_else(|| unavailable("the Registry's answer has no list of servers"))?;
        let entries = servers
            .iter()
            .filter_map(|raw| serde_json::from_value::<Wire>(raw.clone()).ok())
            .filter(Wire::is_active)
            .filter_map(Wire::entry)
            .collect();
        let next_cursor = body
            .pointer("/metadata/nextCursor")
            .and_then(Value::as_str)
            .filter(|c| !c.is_empty() && c.len() <= 256)
            .map(str::to_string);
        Ok(Page {
            entries,
            next_cursor,
        })
    }

    /// Exactly `version` of server `name`.
    pub async fn fetch(&self, name: &str, version: &str) -> Result<Entry, RegistryError> {
        let url = Url::parse(&format!(
            "{}/v0/servers/{}/versions/{}",
            self.base,
            urlencoding::encode(name),
            urlencoding::encode(version)
        ))
        .map_err(|_| unavailable("the Registry's address isn't a URL"))?;
        let body = self.get(url).await?;
        let wire: Wire = serde_json::from_value(body)
            .map_err(|_| unavailable("the Registry's answer isn't a server"))?;
        let entry = wire
            .is_active()
            .then(|| wire.entry())
            .flatten()
            .ok_or(RegistryError::NotFound)?;
        // What was asked for, not whatever the Registry chose to send.
        if entry.name != name || entry.version != version {
            return Err(unavailable("the Registry answered with another server"));
        }
        Ok(entry)
    }

    async fn get(&self, url: Url) -> Result<Value, RegistryError> {
        let client = self
            .client
            .as_ref()
            .map_err(|e| RegistryError::Unavailable(e.clone()))?;
        let mut response = client.get(url).send().await.map_err(|e| {
            if e.is_timeout() {
                unavailable("the Registry took too long to answer")
            } else {
                unavailable("couldn't reach the Registry")
            }
        })?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::NOT_FOUND => return Err(RegistryError::NotFound),
            status => {
                return Err(RegistryError::Unavailable(format!(
                    "the Registry answered {}",
                    status.as_u16()
                )))
            }
        }
        if response
            .content_length()
            .is_some_and(|n| n > MAX_BODY as u64)
        {
            return Err(too_large());
        }
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| unavailable("the Registry's answer was cut off"))?
        {
            if body.len() + chunk.len() > MAX_BODY {
                return Err(too_large());
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&body).map_err(|_| unavailable("the Registry's answer isn't JSON"))
    }
}

fn unavailable(reason: &str) -> RegistryError {
    RegistryError::Unavailable(reason.into())
}

fn too_large() -> RegistryError {
    unavailable("the Registry's answer is larger than Zwiim reads")
}

// ── What the Registry sends ──────────────────────────────────────────────

#[derive(Deserialize)]
struct Wire {
    server: Server,
    #[serde(default, rename = "_meta")]
    meta: Option<Value>,
}

#[derive(Deserialize)]
struct Server {
    name: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    description: Option<String>,
    version: String,
    #[serde(default, rename = "websiteUrl")]
    website_url: Option<String>,
    #[serde(default)]
    remotes: Option<Vec<Remote>>,
    #[serde(default)]
    packages: Option<Vec<Value>>,
}

#[derive(Deserialize)]
struct Remote {
    #[serde(rename = "type")]
    kind: String,
    url: String,
    #[serde(default)]
    headers: Option<Vec<Header>>,
}

#[derive(Deserialize)]
struct Header {
    name: String,
    #[serde(default, rename = "isRequired")]
    required: Option<bool>,
    #[serde(default, rename = "isSecret")]
    secret: Option<bool>,
    #[serde(default)]
    value: Option<String>,
}

impl Wire {
    /// A server the Registry has withdrawn isn't offered.
    fn is_active(&self) -> bool {
        self.meta
            .as_ref()
            .and_then(|m| m.pointer("/io.modelcontextprotocol.registry~1official/status"))
            .and_then(Value::as_str)
            .is_none_or(|status| status == "active")
    }

    fn entry(self) -> Option<Entry> {
        let server = self.server;
        if server.name.trim().is_empty() || server.version.trim().is_empty() {
            return None;
        }
        let remotes = server.remotes.unwrap_or_default();
        let packages = server.packages.unwrap_or_default();
        let remote = remotes.iter().find(|r| r.kind == "streamable-http");
        let mapped = match remote {
            Some(remote) => map_remote(remote),
            None if remotes.iter().any(|r| r.kind == "sse") => Err(
                "It only speaks an older connection style (SSE) that Zwiim doesn't support yet"
                    .to_string(),
            ),
            None if !packages.is_empty() => Err("It runs a program on your computer that \
                 Zwiim can't run. Zwiim runs npm and PyPI packages"
                .into()),
            None => Err("It lists no address Zwiim can connect to".into()),
        };
        let local = match remote {
            Some(_) => None,
            None => packages
                .iter()
                .find_map(|p| local_entry(p, &server.version)),
        };
        let headers = remote
            .and_then(|r| r.headers.as_ref())
            .map(|headers| {
                headers
                    .iter()
                    .map(|h| HeaderInfo {
                        name: h.name.clone(),
                        required: h.required.unwrap_or(false),
                        secret: h.secret.unwrap_or(false),
                    })
                    .collect()
            })
            .unwrap_or_default();
        Some(Entry {
            name: server.name,
            title: server
                .title
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty()),
            description: truncate(
                server.description.as_deref().unwrap_or("").trim(),
                MAX_DESCRIPTION,
            ),
            version: server.version.clone(),
            website_url: server
                .website_url
                .filter(|u| u.starts_with("https://") || u.starts_with("http://")),
            url: remote.map(|r| r.url.clone()),
            headers,
            mapped,
            local,
        })
    }
}

/// How a Streamable HTTP remote is reached, or why it can't be.
///
/// - No secret header: no key (a sign-in challenge is handled like any
///   connector's).
/// - One secret header: a key in that header. Its value template (`Bearer
///   {token}`) gives the format with one `{}` where the key goes; with no
///   template, `Authorization` takes `Bearer {}` and any other header the
///   bare key.
/// - Anything else the entry asks Zwiim to send isn't something a connector
///   can carry, so the entry is unavailable rather than half-working.
fn map_remote(remote: &Remote) -> Result<Mapped, String> {
    if remote.url.contains(['{', '}']) {
        return Err("Its address has a part you'd fill in, which Zwiim can't ask for yet".into());
    }
    let headers = remote.headers.as_deref().unwrap_or_default();
    let secrets: Vec<&Header> = headers.iter().filter(|h| h.secret == Some(true)).collect();
    let cannot_send = || "It needs settings Zwiim can't send yet".to_string();
    for header in headers.iter().filter(|h| h.secret != Some(true)) {
        let fixed = header.value.as_deref().is_some_and(|v| !v.is_empty());
        if fixed || header.required == Some(true) {
            return Err(cannot_send());
        }
    }
    let auth = match secrets.as_slice() {
        [] => Auth::None,
        [header] => {
            let format = match header.value.as_deref().filter(|v| !v.is_empty()) {
                Some(template) => key_format(template).ok_or_else(cannot_send)?,
                None if header.name.eq_ignore_ascii_case("authorization") => "Bearer {}".into(),
                None => "{}".into(),
            };
            static_auth(header.name.trim(), &format)
        }
        _ => return Err("It needs more than one key, which Zwiim can't take yet".into()),
    };
    Ok(Mapped {
        url: remote.url.clone(),
        auth,
    })
}

/// `Bearer {token}` → `Bearer {}`: a template with exactly one placeholder.
fn key_format(template: &str) -> Option<String> {
    let start = template.find('{')?;
    let end = start + template[start..].find('}')?;
    let (before, after) = (&template[..start], &template[end + 1..]);
    if after.contains(['{', '}']) || before.contains('}') {
        return None;
    }
    Some(format!("{before}{{}}{after}"))
}

/// The registries a package may come from: a package that names another
/// registry isn't one Zwiim installs from.
const PACKAGE_REGISTRIES: [(&str, &str); 2] = [
    ("npm", "https://registry.npmjs.org"),
    ("pypi", "https://pypi.org"),
];

/// A package entry Zwiim can run: npm or PyPI at its own registry, over
/// stdio, at one exact version.
fn local_entry(raw: &Value, server_version: &str) -> Option<LocalEntry> {
    let text = |value: &Value, key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
    };
    let (kind, registry) = match text(raw, "registryType")?.as_str() {
        "npm" => (PackageKind::Npm, PACKAGE_REGISTRIES[0].1),
        "pypi" => (PackageKind::Pypi, PACKAGE_REGISTRIES[1].1),
        _ => return None,
    };
    if let Some(base) = text(raw, "registryBaseUrl") {
        if base.trim_end_matches('/') != registry {
            return None;
        }
    }
    if let Some(transport) = raw.pointer("/transport/type").and_then(Value::as_str) {
        if transport != "stdio" {
            return None;
        }
    }
    let name = text(raw, "identifier")?;
    let version = text(raw, "version").unwrap_or_else(|| server_version.to_string());
    let (name_ok, version_ok) = match kind {
        PackageKind::Npm => (npm_name(&name), exact_semver(&version)),
        PackageKind::Pypi => (pypi_name(&name), exact_pep440(&version)),
    };
    if !name_ok || !version_ok {
        return None;
    }

    let list = |key: &str| {
        raw.get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let mut args = Vec::new();
    let mut folders = Vec::new();
    let mut left_out = 0;
    for arg in list("packageArguments") {
        let kind = text(&arg, "type");
        if asks_for_folder(&arg) {
            let hint = text(&arg, "valueHint").or_else(|| text(&arg, "name"));
            match (kind.as_deref(), text(&arg, "name")) {
                (Some("positional"), _) => args.push(folder_placeholder(&mut folders, hint)),
                (Some("named"), Some(flag)) if !flag.contains(['{', '}']) => {
                    args.push(flag);
                    args.push(folder_placeholder(&mut folders, hint));
                }
                _ => left_out += 1,
            }
            continue;
        }
        match (kind.as_deref(), text(&arg, "value")) {
            (Some("positional"), Some(value)) if !value.contains(['{', '}']) => args.push(value),
            _ => left_out += 1,
        }
    }
    // Runtime arguments are for the program that starts the package.
    left_out += list("runtimeArguments").len();

    let mut env = Vec::new();
    for var in list("environmentVariables") {
        let name = text(&var, "name")?;
        let secret = var.get("isSecret").and_then(Value::as_bool) == Some(true);
        let required = var.get("isRequired").and_then(Value::as_bool) == Some(true);
        if var.get("format").and_then(Value::as_str) == Some("filepath")
            && text(&var, "value").is_none()
        {
            // A path is never typed in as a key: a required one is a folder
            // the person approves, an optional one isn't passed on.
            if required {
                let value = folder_placeholder(&mut folders, Some(name.clone()));
                env.push(EnvInfo {
                    name,
                    required,
                    secret: false,
                    value: Some(value),
                });
            } else {
                left_out += 1;
            }
            continue;
        }
        let fixed = text(&var, "value").or_else(|| text(&var, "default"));
        if fixed.as_deref().is_some_and(|v| v.contains(['{', '}'])) {
            return None;
        }
        env.push(EnvInfo {
            name,
            required,
            secret,
            value: fixed.filter(|_| !secret),
        });
    }
    Some(LocalEntry {
        kind,
        name,
        version,
        args,
        folders,
        env,
        note: (left_out > 0).then(|| {
            format!(
                "{left_out} of its settings aren't passed on: Zwiim only passes literal \
                 arguments"
            )
        }),
    })
}

/// Whether an argument that is required and has no value is a path, as the
/// schema's `format: filepath` says.
fn asks_for_folder(arg: &Value) -> bool {
    let field = |key: &str| arg.get(key).and_then(Value::as_str).map(str::trim);
    field("format") == Some("filepath")
        && field("value").is_none_or(str::is_empty)
        && arg.get("isRequired").and_then(Value::as_bool) == Some(true)
}

/// A new folder named after `hint` (1-40 of a-z, A-Z, 0-9, _ and -, one not
/// used yet), as the `{folder:<name>}` an argument or variable holds.
fn folder_placeholder(folders: &mut Vec<String>, hint: Option<String>) -> String {
    let mut base: String = hint
        .unwrap_or_default()
        .trim_start_matches('-')
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(MAX_SLOT - 3)
        .collect();
    if base.is_empty() {
        base = "folder".into();
    }
    let mut name = base.clone();
    let mut n = 1;
    while folders.contains(&name) {
        n += 1;
        name = format!("{base}_{n}");
    }
    folders.push(name.clone());
    format!("{{folder:{name}}}")
}

fn truncate(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

impl Entry {
    /// Why Zwiim can't add this server, if it can't. A server is unavailable
    /// when its definition wouldn't pass [`ConnectorDefinition::validate`].
    pub fn unavailable_reason(&self, now: DateTime<Utc>) -> Option<String> {
        match &self.local {
            // Its package isn't pinned until it is added; any pin shows
            // whether the rest of the entry makes a definition.
            Some(local) => {
                let stand_in = match local.kind {
                    PackageKind::Npm => Package::Npm {
                        name: local.name.clone(),
                        version: local.version.clone(),
                        integrity: format!("sha512-{}", "A".repeat(86) + "=="),
                    },
                    PackageKind::Pypi => Package::Pypi {
                        name: local.name.clone(),
                        version: local.version.clone(),
                        sha256: vec!["0".repeat(64)],
                    },
                };
                self.local_server(local, stand_in, &[])
                    .and_then(|server| {
                        super::definition::from_local(server, now)
                            .map_err(|_| "Zwiim can't use its settings".to_string())
                    })
                    .err()
            }
            None => self.definition(now).err(),
        }
    }

    /// What a local connector is made of for this server, its package pinned
    /// by the Host. `given` names the optional variables the person gave a
    /// value; every required one is a key too. Each key is the variable's own
    /// name.
    pub fn local_connector(
        &self,
        package: Package,
        given: &[String],
    ) -> Result<super::definition::LocalConnector, String> {
        let local = self.local.as_ref().ok_or("It runs no package")?;
        self.local_server(local, package, given)
    }

    fn local_server(
        &self,
        local: &LocalEntry,
        package: Package,
        given: &[String],
    ) -> Result<super::definition::LocalConnector, String> {
        let mut env = Vec::new();
        let mut keys = Vec::new();
        for var in &local.env {
            match &var.value {
                Some(value) => env.push(EnvVar {
                    name: var.name.clone(),
                    value: value.clone(),
                }),
                None if var.required || given.contains(&var.name) => keys.push(var.name.clone()),
                None => {}
            }
        }
        Ok(super::definition::LocalConnector {
            name: truncate(self.title.as_deref().unwrap_or(&self.name), MAX_NAME),
            description: Some(self.description.clone()).filter(|d| !d.is_empty()),
            package,
            bin: None,
            args: local.args.clone(),
            env,
            // Whether it writes isn't said: the person decides when approving.
            folders: local
                .folders
                .iter()
                .map(|name| FolderSlot {
                    name: name.clone(),
                    write: true,
                })
                .collect(),
            keys,
            trust: Trust::Registry,
            source: SourceKind::Registry,
            source_ref: Some(format!("{}@{}", self.name, self.version)),
        })
    }

    /// A new definition for this server: `trust: registry`, the one address,
    /// and a key only if the entry asked for one. Each connector gets its own
    /// (`registry_<hex>`).
    pub fn definition(&self, now: DateTime<Utc>) -> Result<ConnectorDefinition, String> {
        let mapped = self.mapped.clone()?;
        let url = Url::parse(&mapped.url)
            .ok()
            .filter(|u| u.scheme() == "https")
            .ok_or("Its address isn't a secure (https) one")?;
        let definition = ConnectorDefinition {
            zcd_version: ZCD_VERSION,
            id: format!("registry_{}", uuid::Uuid::new_v4().simple()),
            version: "1".into(),
            display: Display {
                name: truncate(self.title.as_deref().unwrap_or(&self.name), MAX_NAME),
                description: Some(self.description.clone()).filter(|d| !d.is_empty()),
                icon: None,
            },
            publisher: None,
            trust: Trust::Registry,
            runtime: Runtime::McpHttp {
                url: url.to_string(),
                protocol: None,
            },
            security: Security {
                endpoints: vec![Endpoint {
                    origin: url.origin().ascii_serialization(),
                    purpose: Purpose::Mcp,
                    credentials: !matches!(mapped.auth, Auth::None),
                }],
                filesystem: Vec::new(),
                // Never `local`: a Registry entry can't reach a private address.
                network_class: NetworkClass::Public,
            },
            auth: mapped.auth,
            source: Source {
                kind: SourceKind::Registry,
                reference: Some(format!("{}@{}", self.name, self.version)),
                imported_at: now,
            },
        };
        definition.validate().map_err(|e| match e {
            DefinitionError::Endpoint(_) => {
                "Its address is private or can't be reached from the internet".to_string()
            }
            _ => "Zwiim can't use its settings".to_string(),
        })?;
        Ok(definition)
    }
}

#[cfg(test)]
pub(crate) mod tests;
