//! Servers already set up in the user's agents' config files (Claude Code,
//! Codex, Gemini, OpenCode and the rest the MCP manager reads), offered as
//! connectors. Import copies; it never moves: the agent's file is only
//! touched when the user asks, and then only to remove that one server.
//!
//! Only what a connector can carry is importable: a Streamable HTTP server at
//! a public https address that takes no key or one literal key, or a program
//! started with `npx` or `uvx` (see [`stdio`]). Anything else is listed with
//! the reason, so the user sees why. No secret value leaves
//! this module except into [`Plan`], which goes straight to the keychain;
//! what a client sees is a [`Candidate`], and a key in an address is never
//! shown.

use std::collections::BTreeMap;

use chrono::Utc;
use serde_json::Value;
use url::Url;

use super::definition::{self, DefinitionError, UserAuth, UserConnector};
use stdio::{LocalCandidate, LocalPlan};

pub mod stdio;
use super::egress::NetworkClass;
use crate::commands::mcp::{self, EntryTable, McpAppType};

/// The longest a server's name is, as a connector's name is.
const MAX_NAME: usize = 80;
/// The longest a reason or warning is.
const MAX_MESSAGE: usize = 200;

/// How a server is reached.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transport {
    Http,
    Sse,
    Stdio,
}

impl Transport {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Sse => "sse",
            Self::Stdio => "stdio",
        }
    }
}

/// What the server is set up to send as its key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Credential {
    /// Nothing.
    None,
    /// One literal key, which Zwiim keeps in the keychain.
    Key,
    /// A key read from an environment variable, which Zwiim can't read.
    Env,
    /// More than one setting, or one that isn't a key.
    Unsupported,
}

impl Credential {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Key => "key",
            Self::Env => "env",
            Self::Unsupported => "unsupported",
        }
    }
}

/// A server found, as a client sees it. Holds no secret.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    /// The server's name and a short mark of exactly what was found: its
    /// address and which agents' settings hold it, where. Stable between scans
    /// while that holds, and gone when it doesn't, so a key from an earlier
    /// scan finds the server it showed or nothing, never another one of the
    /// same name. The mark can't be turned back into the address.
    pub key: String,
    /// The agents whose settings have it, as people know them.
    pub agents: Vec<String>,
    pub name: String,
    /// Its address, without a query, a fragment or a user name.
    pub url: Option<String>,
    pub transport: Transport,
    pub credential: Credential,
    pub importable: bool,
    pub reason: Option<String>,
    /// The connector that already reaches this address.
    pub added_as: Option<String>,
    /// What an `npx` or `uvx` server would be added as.
    pub local: Option<LocalCandidate>,
}

/// An agent whose settings couldn't be read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Warning {
    pub agent: String,
    pub message: String,
}

/// A key. Never printed.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(..)")
    }
}

/// What to create for an importable server.
#[derive(Clone, Debug)]
pub struct Plan {
    pub server: UserConnector,
    pub secret: Option<Secret>,
}

/// An agent whose settings have a server, and where in them it sits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Holder {
    pub app: McpAppType,
    /// The agent as people know it.
    pub agent: &'static str,
    /// The table it was read from, for an agent that has more than one.
    pub table: Option<EntryTable>,
}

/// A server found, with what importing it needs.
#[derive(Debug)]
pub struct Found {
    pub candidate: Candidate,
    /// Its name in each agent's file (the same in all of them).
    pub server_id: String,
    pub agents: Vec<Holder>,
    /// `Some` when `candidate.importable` and it is a remote server.
    pub plan: Option<Plan>,
    /// `Some` when `candidate.importable` and it is a local one.
    pub local: Option<LocalPlan>,
    /// The address, normalized, for telling a second import of it apart.
    pub address: Option<String>,
}

impl Found {
    /// `agent:codex`: where a connector made from this came from.
    pub fn source_ref(&self) -> String {
        let app = self.agents.first().map(|holder| holder.app);
        let wire = app
            .and_then(|app| serde_json::to_value(app).ok())
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "unknown".into());
        format!("agent:{wire}")
    }
}

#[derive(Debug, Default)]
pub struct Read {
    pub found: Vec<Found>,
    pub warnings: Vec<Warning>,
}

impl Read {
    pub fn find(&self, key: &str) -> Option<&Found> {
        self.found.iter().find(|f| f.candidate.key == key)
    }
}

/// A connector that isn't revoked, by the address it reaches or, for a local
/// one, the package it runs.
#[derive(Clone, Debug)]
pub struct Taken {
    pub address: Option<String>,
    /// `(kind as [`stdio::kind_name`], package name, arguments)`.
    pub package: Option<(&'static str, String, Vec<String>)>,
    pub name: String,
}

/// `url` as one string for comparing addresses: scheme and host in lower
/// case, the default port and a trailing slash dropped, no fragment.
pub fn normalize(url: &str) -> Option<String> {
    let mut url = Url::parse(url.trim()).ok()?;
    url.set_fragment(None);
    let path = url.path().trim_end_matches('/').to_string();
    url.set_path(&path);
    Some(url.to_string())
}

/// Reads every agent's settings and sorts out what could be imported.
/// `sandbox` says why local servers can't run here, when they can't.
/// Blocking: it reads files.
pub fn read(taken: &[Taken], sandbox: Result<(), &'static str>) -> Read {
    struct Variant {
        classified: Classified,
        agents: Vec<Holder>,
    }
    let mut warnings = Vec::new();
    let mut by_name: BTreeMap<String, BTreeMap<String, Variant>> = BTreeMap::new();
    for agent in mcp::scan_each_agent() {
        if let Some(message) = &agent.warning {
            warnings.push(Warning {
                agent: agent.agent.into(),
                message: scrub(message),
            });
        }
        for (id, scanned) in &agent.servers {
            let classified = classify(&scanned.spec);
            by_name
                .entry(id.clone())
                .or_default()
                .entry(classified.identity.clone())
                .or_insert_with(|| Variant {
                    classified,
                    agents: Vec::new(),
                })
                .agents
                .push(Holder {
                    app: agent.app,
                    agent: agent.agent,
                    table: scanned.table,
                });
        }
    }

    let mut found = Vec::new();
    for (id, variants) in by_name {
        for variant in variants.into_values() {
            let key = key_of(&id, &variant.classified.identity, &variant.agents);
            let Classified {
                transport,
                url,
                address,
                credential,
                outcome,
                local,
                ..
            } = variant.classified;
            let (mut plan, mut reason) = match outcome {
                Ok(plan) => (Some(plan), None),
                Err(reason) => (None, Some(reason)),
            };
            let local_candidate = local.as_ref().map(LocalPlan::candidate);
            let mut local = local;
            if local.is_some() {
                reason = None;
            }
            if let (Some(_), Err(why)) = (&local, sandbox) {
                local = None;
                reason = Some(why.to_string());
            }
            let added_as = taken
                .iter()
                .find(|t| {
                    let same_address = address.is_some() && t.address == address;
                    let same_package = match (&local_candidate, &t.package) {
                        (Some(c), Some((kind, name, args))) => {
                            c.kind == *kind && &c.name == name && &c.args == args
                        }
                        _ => false,
                    };
                    same_address || same_package
                })
                .map(|t| t.name.clone());
            if let Some(name) = &added_as {
                plan = None;
                local = None;
                reason = Some(format!("Already added as {name}"));
            }
            let name: String = id.chars().take(MAX_NAME).collect();
            if let Some(plan) = &mut plan {
                plan.server.name = name.clone();
            }
            found.push(Found {
                candidate: Candidate {
                    key,
                    agents: variant.agents.iter().map(|h| h.agent.to_string()).collect(),
                    name,
                    url,
                    transport,
                    credential,
                    importable: plan.is_some() || local.is_some(),
                    reason,
                    added_as,
                    local: local_candidate,
                },
                server_id: id.clone(),
                agents: variant.agents,
                plan,
                local,
                address,
            });
        }
    }
    Read { found, warnings }
}

/// What taking a server out of its agents' settings did.
#[derive(Debug, Default)]
pub struct Removal {
    pub removed_from: Vec<String>,
    pub error: Option<String>,
}

/// Removes server `server_id` from each of `agents`, and from nothing
/// else. A failure on one agent doesn't stop the next. Blocking.
pub fn remove(server_id: &str, agents: &[Holder]) -> Removal {
    let mut removal = Removal::default();
    let mut errors = Vec::new();
    for Holder { app, agent, table } in agents {
        match mcp::remove_server_from_agent(*app, server_id, *table) {
            Ok(true) => removal.removed_from.push((*agent).to_string()),
            Ok(false) => {}
            Err(e) => {
                let text = match &e.detail {
                    Some(detail) => format!("{}: {detail}", e.message),
                    None => e.message.clone(),
                };
                errors.push(format!("{agent}: {}", scrub(&text)));
            }
        }
    }
    if !errors.is_empty() {
        removal.error = Some(errors.join("; "));
    }
    removal
}

/// `name#` and twelve hex digits made from the name, what the server is and
/// where each agent holds it. The address may carry a key, so it only goes in
/// salted with something that lives as long as this process: the mark is
/// stable while the Host runs, which is as long as a scan and its import need.
fn key_of(name: &str, identity: &str, holders: &[Holder]) -> String {
    use sha2::{Digest, Sha256};
    use std::sync::OnceLock;
    static SALT: OnceLock<[u8; 16]> = OnceLock::new();
    let mut hash = Sha256::new();
    hash.update(SALT.get_or_init(rand::random));
    for part in [name, identity] {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    for holder in holders {
        hash.update(format!("{:?}/{:?}", holder.app, holder.table).as_bytes());
        hash.update([0]);
    }
    let mark: String = hash.finalize()[..6]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{name}#{mark}")
}

// ── one server ───────────────────────────────────────────────────────────

struct Classified {
    transport: Transport,
    url: Option<String>,
    address: Option<String>,
    credential: Credential,
    /// What two entries must share to be one server.
    identity: String,
    /// What a remote server is added as, or why it can't be.
    outcome: Result<Plan, String>,
    /// What an `npx` or `uvx` server is added as.
    local: Option<LocalPlan>,
}

fn classify(spec: &Value) -> Classified {
    let text = |key: &str| spec.get(key).and_then(Value::as_str).map(str::trim);
    let raw_url = text("url").filter(|u| !u.is_empty());
    let transport = match (text("type"), raw_url) {
        (Some("sse"), Some(_)) => Transport::Sse,
        (Some("stdio"), _) | (_, None) => Transport::Stdio,
        _ => Transport::Http,
    };
    if transport == Transport::Stdio {
        let (local, outcome) = match stdio::plan(spec) {
            Ok(plan) => (Some(plan), Err(String::new())),
            Err(reason) => (None, Err(reason)),
        };
        return Classified {
            transport,
            url: None,
            address: None,
            credential: Credential::None,
            identity: stdio::identity(spec),
            outcome,
            local,
        };
    }
    let raw_url = raw_url.unwrap_or_default();
    let (credential, sends) = credential_of(spec);

    // An address with a part filled in from the environment isn't an address.
    if has_env_ref(raw_url) {
        return Classified {
            transport,
            url: None,
            address: None,
            credential: Credential::Env,
            identity: format!("{}:{raw_url}", transport.as_str()),
            outcome: Err(
                "Its address comes from an environment variable. Add it by address \
                 instead"
                    .into(),
            ),
            local: None,
        };
    }
    let Ok(parsed) = Url::parse(raw_url) else {
        return Classified {
            transport,
            url: None,
            address: None,
            credential,
            identity: format!("{}:{raw_url}", transport.as_str()),
            outcome: Err("Its address isn't a valid one".into()),
            local: None,
        };
    };
    let embeds_something = !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some();
    let shown = {
        let mut shown = parsed.clone();
        let _ = shown.set_username("");
        let _ = shown.set_password(None);
        shown.set_query(None);
        shown.set_fragment(None);
        normalize(shown.as_str())
    };
    let identity = format!(
        "{}:{}",
        transport.as_str(),
        normalize(raw_url).unwrap_or_default()
    );
    // An address with something built in is never kept: it may be a key.
    let address = if embeds_something {
        None
    } else {
        normalize(raw_url)
    };

    let outcome = (|| {
        if transport == Transport::Sse {
            return Err("It uses an older connection style Zwiim doesn't support yet".to_string());
        }
        if embeds_something {
            return Err(
                "Its address has a key or setting built in. Add it by address instead".to_string(),
            );
        }
        match credential {
            Credential::Env => {
                return Err(
                    "Its key comes from an environment variable, which Zwiim can't \
                     read. Add it by address and paste the key"
                        .to_string(),
                )
            }
            Credential::Unsupported => {
                return Err("It sends settings Zwiim can't send yet".to_string())
            }
            Credential::None | Credential::Key => {}
        }
        if parsed.scheme() != "https" {
            return Err(
                "Its address isn't a secure (https) one. Add a server on your own \
                 network by address"
                    .to_string(),
            );
        }
        let (auth, secret) = match sends {
            Some((header, value)) => {
                let token = value
                    .get(..7)
                    .filter(|p| p.eq_ignore_ascii_case("bearer "))
                    .map(|_| value[7..].trim());
                match token {
                    Some(token) if header.eq_ignore_ascii_case("authorization") => {
                        (UserAuth::Bearer, Some(token.to_string()))
                    }
                    _ => (UserAuth::Header { header }, Some(value)),
                }
            }
            None => (UserAuth::None, None),
        };
        if secret.as_deref().is_some_and(str::is_empty) {
            return Err("It sends settings Zwiim can't send yet".to_string());
        }
        let plan = Plan {
            server: UserConnector {
                name: "Imported".into(),
                url: raw_url.to_string(),
                auth,
                network: NetworkClass::Public,
            },
            secret: secret.map(Secret),
        };
        // The same gate as adding by address.
        definition::from_user(plan.server.clone(), Utc::now()).map_err(|e| match e {
            DefinitionError::Endpoint(_) => {
                "Its address is private or can't be reached from the internet".to_string()
            }
            _ => "Zwiim can't use its settings".to_string(),
        })?;
        Ok(plan)
    })();

    Classified {
        transport,
        url: shown,
        address,
        credential,
        identity,
        outcome,
        local: None,
    }
}

/// What the server is set up to send, and the one header it sends when that
/// is a single literal key. Reads no environment and holds no value that
/// isn't the file's own.
fn credential_of(spec: &Value) -> (Credential, Option<(String, String)>) {
    // Literal headers, then settings that name an environment variable.
    let mut sends: Vec<(String, String, bool)> = Vec::new();
    if let Some(headers) = spec.get("headers").and_then(Value::as_object) {
        for (name, value) in headers {
            if let Some(value) = value.as_str() {
                sends.push((name.clone(), value.to_string(), has_env_ref(value)));
            }
        }
    }
    if let Some(object) = spec.as_object() {
        for (key, value) in object {
            let lower = key.to_ascii_lowercase().replace('_', "");
            let non_empty = match value {
                Value::String(s) => !s.trim().is_empty(),
                Value::Object(o) => !o.is_empty(),
                _ => false,
            };
            if !non_empty {
                continue;
            }
            if lower == "bearertokenenvvar" {
                sends.push(("Authorization".into(), String::new(), true));
            } else if lower == "envhttpheaders" {
                match value {
                    Value::Object(o) => {
                        sends.extend(o.keys().map(|name| (name.clone(), String::new(), true)))
                    }
                    _ => sends.push((key.clone(), String::new(), true)),
                }
            }
        }
    }
    match sends.as_slice() {
        [] => (Credential::None, None),
        [(_, _, true)] => (Credential::Env, None),
        [(name, value, false)] if looks_secret(name) => {
            (Credential::Key, Some((name.clone(), value.clone())))
        }
        _ => (Credential::Unsupported, None),
    }
}

/// A header whose name says it carries a key, not a fixed setting.
fn looks_secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    [
        "auth",
        "key",
        "token",
        "secret",
        "password",
        "credential",
        "bearer",
        "cookie",
    ]
    .iter()
    .any(|word| name.contains(word))
}

/// `${NAME}`, `$NAME` or `{env:NAME}`: a value filled in from the environment.
fn has_env_ref(value: &str) -> bool {
    if value.contains("${") || value.contains("{env:") {
        return true;
    }
    let bytes = value.as_bytes();
    bytes
        .windows(2)
        .any(|w| w[0] == b'$' && (w[1].is_ascii_alphabetic() || w[1] == b'_'))
}

/// A reader's message for a client: its first line, with the user's home
/// folder as `~`. A parser's later lines can quote the file.
fn scrub(message: &str) -> String {
    let mut line = message.lines().next().unwrap_or_default().to_string();
    if let Some(home) = zwiim_platform::paths::home().and_then(|h| h.to_str().map(str::to_string)) {
        if !home.is_empty() && home != "/" {
            line = line.replace(&home, "~");
        }
    }
    line.chars().take(MAX_MESSAGE).collect()
}

#[cfg(test)]
pub(crate) mod tests;
