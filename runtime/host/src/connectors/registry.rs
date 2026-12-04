//! The official MCP Registry: searched and read by the Host, so a client
//! never sends an address it claims came from there (design r3 §4.5). The
//! Host builds the definition itself, with `trust: registry`.
//!
//! The Registry is outside Zwiim's control. Its answers are size-capped and
//! time-limited, and only what the Host can honour is used: one
//! Streamable HTTP address, at most one key. An entry may name an address,
//! never a network class or extra endpoints, so it can't reach a private
//! address (the definition's own validation and the egress rules see to that).

use std::time::Duration;

use chrono::{DateTime, Utc};
use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;
use serde_json::Value;

use super::definition::{
    static_auth, Auth, ConnectorDefinition, DefinitionError, Display, Endpoint, Purpose, Runtime,
    Security, Source, SourceKind, Trust, ZCD_VERSION,
};
use super::egress::NetworkClass;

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
        let remote = remotes.iter().find(|r| r.kind == "streamable-http");
        let mapped = match remote {
            Some(remote) => map_remote(remote),
            None if remotes.iter().any(|r| r.kind == "sse") => Err(
                "It only speaks an older connection style (SSE) that Zwiim doesn't support yet"
                    .to_string(),
            ),
            None if !server.packages.unwrap_or_default().is_empty() => {
                Err("It runs a program on your computer, which Zwiim doesn't support yet".into())
            }
            None => Err("It lists no address Zwiim can connect to".into()),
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
            version: server.version,
            website_url: server
                .website_url
                .filter(|u| u.starts_with("https://") || u.starts_with("http://")),
            url: remote.map(|r| r.url.clone()),
            headers,
            mapped,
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

fn truncate(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

impl Entry {
    /// Why Zwiim can't add this server, if it can't. A server is unavailable
    /// when its definition wouldn't pass [`ConnectorDefinition::validate`].
    pub fn unavailable_reason(&self, now: DateTime<Utc>) -> Option<String> {
        self.definition(now).err()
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
