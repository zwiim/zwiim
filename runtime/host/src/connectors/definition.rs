//! The Zwiim Connector Definition (ZCD; design r3 §4.5, ADR-14): the one
//! normalized, stored record of what a service is, how to reach it and how
//! it authenticates; a connector is made from one. It is a stored record, not a protocol, and never goes to
//! agents. Importers (the user's form here; catalog and `server.json` later)
//! all produce one, and [`ConnectorDefinition::validate`] is the single gate
//! every definition passes before it is stored or used.
//!
//! A definition holds no secret: a static credential is only described (which
//! header or environment variable, in which format); its value lives in the
//! OS keychain.

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, Utc};
use http::HeaderName;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use url::Url;

use super::egress::{EgressError, EndpointRule, NetworkClass};
use super::upstream::sha256_of;

pub const ZCD_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectorDefinition {
    pub zcd_version: u32,
    /// `custom_<hex>` for one the user added, or the catalog entry's id and a
    /// random suffix (`linear_<hex>`). Never shared by two connectors.
    pub id: String,
    /// The definition's own version, not the service's.
    pub version: String,
    pub display: Display,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publisher: Option<Publisher>,
    pub trust: Trust,
    pub runtime: Runtime,
    pub auth: Auth,
    pub security: Security,
    pub source: Source,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Display {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Publisher {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registry_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_by: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Trust {
    CatalogVerified,
    Registry,
    User,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Runtime {
    McpHttp {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        protocol: Option<ProtocolRange>,
    },
    /// A local server from npm or PyPI, run in Zwiim's sandbox.
    McpStdio(StdioRuntime),
}

/// How to run a local server (design: connector stdio sandbox §6.1). The
/// package is pinned: an exact version and the hash the registry published.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StdioRuntime {
    pub package: Package,
    /// Which executable to run when the package has several.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bin: Option<String>,
    /// Literal strings, or `{folder:<name>}` for an approved folder.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub env: Vec<EnvVar>,
    #[serde(default)]
    pub state_scope: StateScope,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Package {
    Npm {
        name: String,
        version: String,
        /// `sha512-…`, the tarball's `dist.integrity`.
        integrity: String,
    },
    Pypi {
        name: String,
        version: String,
        /// Hex digests of the version's published files.
        sha256: Vec<String>,
    },
}

/// A plain environment variable for the child. Values may hold folder
/// placeholders; secrets go through `auth` instead.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EnvVar {
    pub name: String,
    pub value: String,
}

/// How long a local server's own state lives.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StateScope {
    /// One shared child for the connector. Catalog entries only.
    Connection,
    /// One child per Zwiim session, its home wiped when the session ends.
    #[default]
    Session,
}

/// The MCP versions the definition allows, inclusive.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProtocolRange {
    pub min: String,
    pub max: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Auth {
    None,
    /// API keys or bearer tokens the user pastes in.
    Static {
        fields: Vec<StaticField>,
    },
    /// A sign-in the person finishes in a browser; the tokens live in the
    /// credential store.
    Oauth {
        #[serde(flatten)]
        rest: Map<String, Value>,
    },
}

/// One static credential. A `header` field goes on each request to a
/// `credentials` endpoint, `format` holding `{}` where the secret goes
/// (`Bearer {}`); an `env` field is an environment variable of a local
/// server's child.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StaticField {
    pub name: String,
    pub placement: Placement,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
    Header,
    Env,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Security {
    pub endpoints: Vec<Endpoint>,
    /// The folders a local server may be given. Stdio only. Slots only: the
    /// paths the user approves are the connector's own, never part of the
    /// definition.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub filesystem: Vec<FolderSlot>,
    pub network_class: NetworkClass,
}

/// A folder a local server asks for, named in `{folder:<name>}`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FolderSlot {
    pub name: String,
    pub write: bool,
}

/// One origin the connector may reach, and whether credentials go there.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Endpoint {
    pub origin: String,
    pub purpose: Purpose,
    pub credentials: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Purpose {
    Mcp,
    OauthMetadata,
    OauthToken,
    Authorize,
    Api,
}

/// Where the definition came from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub kind: SourceKind,
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    pub imported_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Catalog,
    Registry,
    User,
}

/// Why a definition can't be stored or used. `code()` is the stable name
/// clients see.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum DefinitionError {
    #[error("connector definition version {0} isn't supported")]
    UnsupportedVersion(u32),
    #[error("local connectors need Zwiim's sandbox, which this computer doesn't have")]
    StdioRequiresSandbox,
    #[error("the version {0:?} isn't one exact version")]
    PackageUnpinned(String),
    #[error("{0}")]
    PackageHashMissing(String),
    #[error("only a catalog connector can keep one child for every session")]
    StateScopeNotAllowed,
    #[error("{{folder:{0}}} names a folder the definition doesn't list")]
    UnknownFolderPlaceholder(String),
    #[error("{0:?} is a path; local connectors get paths only from approved folders")]
    LiteralPath(String),
    #[error("{0}")]
    StdioAuthUnsupported(String),
    #[error("invalid endpoint: {0}")]
    Endpoint(EgressError),
    #[error("{0}")]
    Invalid(String),
}

impl DefinitionError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnsupportedVersion(_) => "unsupported_zcd_version",
            Self::StdioRequiresSandbox => "stdio_requires_sandbox",
            Self::PackageUnpinned(_) => "package_unpinned",
            Self::PackageHashMissing(_) => "package_hash_missing",
            Self::StateScopeNotAllowed => "state_scope_not_allowed",
            Self::UnknownFolderPlaceholder(_) => "unknown_folder_placeholder",
            Self::LiteralPath(_) => "literal_path",
            Self::StdioAuthUnsupported(_) => "stdio_auth_unsupported",
            Self::Endpoint(_) => "invalid_endpoint",
            Self::Invalid(_) => "invalid_definition",
        }
    }
}

fn invalid(reason: impl Into<String>) -> DefinitionError {
    DefinitionError::Invalid(reason.into())
}

/// Headers the MCP client sets itself; a key in one would break the request.
/// `HeaderName` lowercases, so these are compared lowercase.
const RESERVED_HEADERS: [&str; 9] = [
    "host",
    "content-type",
    "content-length",
    "transfer-encoding",
    "connection",
    "accept",
    "last-event-id",
    "mcp-session-id",
    "mcp-protocol-version",
];

const MAX_ID: usize = 64;
const MAX_NAME: usize = 80;
const MAX_SLOT: usize = 40;

impl ConnectorDefinition {
    /// Reads a stored or imported definition and validates it.
    pub fn parse(json: &str) -> Result<Self, DefinitionError> {
        let definition: Self =
            serde_json::from_str(json).map_err(|e| invalid(format!("not a definition: {e}")))?;
        definition.validate()?;
        Ok(definition)
    }

    /// `sha256:<hex>` over `runtime`, `auth` and `security`: the parts the
    /// user confirmed when connecting. A change to any of them needs their
    /// confirmation again; a new name or description doesn't.
    pub fn hash(&self) -> String {
        sha256_of(&json!({
            "runtime": self.runtime,
            "auth": self.auth,
            "security": self.security,
        }))
    }

    /// Makes this definition one that signs in with OAuth: a server added
    /// without a key whose service then asked for a sign-in. Its mcp
    /// endpoint now takes credentials.
    pub fn sign_in_with_oauth(&mut self) {
        self.auth = oauth_auth();
        for endpoint in &mut self.security.endpoints {
            if endpoint.purpose == Purpose::Mcp {
                endpoint.credentials = true;
            }
        }
    }

    /// The egress rules for this definition's endpoints.
    pub fn endpoint_rules(&self) -> Result<Vec<EndpointRule>, DefinitionError> {
        self.security
            .endpoints
            .iter()
            .map(|e| {
                EndpointRule::new(&e.origin, e.credentials, self.security.network_class)
                    .map_err(DefinitionError::Endpoint)
            })
            .collect()
    }

    pub fn validate(&self) -> Result<(), DefinitionError> {
        if self.zcd_version != ZCD_VERSION {
            return Err(DefinitionError::UnsupportedVersion(self.zcd_version));
        }
        let id_chars = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "_-".contains(c);
        if self.id.is_empty() || self.id.len() > MAX_ID || !self.id.chars().all(id_chars) {
            return Err(invalid("the id must be 1-64 of a-z, 0-9, _ and -"));
        }
        if self.version.trim().is_empty() {
            return Err(invalid("the definition has no version"));
        }
        let name = self.display.name.trim();
        if name.is_empty() || name.chars().count() > MAX_NAME {
            return Err(invalid("the name must be 1-80 characters"));
        }
        let url = match &self.runtime {
            Runtime::McpStdio(stdio) => return self.validate_stdio(stdio),
            Runtime::McpHttp { url, protocol } => {
                if let Some(range) = protocol {
                    let date = |v: &str| {
                        v.len() == 10 && v.chars().all(|c| c.is_ascii_digit() || c == '-')
                    };
                    if !date(&range.min) || !date(&range.max) || range.min > range.max {
                        return Err(invalid(
                            "the protocol range must be two versions, min ≤ max",
                        ));
                    }
                }
                Url::parse(url).map_err(|_| invalid("the server URL isn't a URL"))?
            }
        };
        if !matches!(url.scheme(), "http" | "https") {
            return Err(invalid("the server URL must be http or https"));
        }
        if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
            return Err(invalid(
                "the server URL can't carry credentials or a fragment",
            ));
        }
        if !self.security.filesystem.is_empty() {
            return Err(invalid("filesystem paths are only for local connectors"));
        }
        if self.security.endpoints.is_empty() {
            return Err(invalid("the definition has no endpoints"));
        }
        let rules = self.checked_rules()?;
        let mcp = rules
            .iter()
            .zip(&self.security.endpoints)
            .find(|(rule, e)| e.purpose == Purpose::Mcp && rule.matches(&url))
            .map(|(_, endpoint)| endpoint)
            .ok_or_else(|| invalid("the server URL's origin isn't an mcp endpoint"))?;
        if let Auth::Oauth { .. } = &self.auth {
            if !mcp.credentials {
                return Err(invalid(
                    "a sign-in needs an mcp endpoint that may receive credentials",
                ));
            }
        }
        if let Auth::Static { fields } = &self.auth {
            // Egress sends one credential header per request.
            if fields.len() != 1 {
                return Err(invalid("static auth has exactly one credential field"));
            }
            for (i, field) in fields.iter().enumerate() {
                if field.name.trim().is_empty() || fields[..i].iter().any(|f| f.name == field.name)
                {
                    return Err(invalid("each credential field needs its own name"));
                }
                if field.placement == Placement::Env {
                    return Err(DefinitionError::StdioAuthUnsupported(
                        "an environment variable is for a local connector, not a remote one".into(),
                    ));
                }
                let (Some(name), Some(format), None) = (&field.header, &field.format, &field.env)
                else {
                    return Err(invalid("a header credential names its header and format"));
                };
                let Ok(header) = HeaderName::try_from(name.as_str()) else {
                    return Err(invalid(format!("{name:?} isn't a header name")));
                };
                if RESERVED_HEADERS.contains(&header.as_str()) {
                    return Err(invalid(format!(
                        "{name:?} is set by the MCP client and can't carry a key"
                    )));
                }
                if format.matches("{}").count() != 1 {
                    return Err(invalid("a credential format holds {} exactly once"));
                }
            }
            if !mcp.credentials {
                return Err(invalid(
                    "credentials need an mcp endpoint that may receive them",
                ));
            }
        }
        Ok(())
    }

    /// The egress rules of the endpoints, each origin and purpose once.
    fn checked_rules(&self) -> Result<Vec<EndpointRule>, DefinitionError> {
        let rules = self.endpoint_rules()?;
        let mut seen = Vec::new();
        for endpoint in &self.security.endpoints {
            // Already parsed by its rule; compared as the normalized origin.
            let origin = Url::parse(&endpoint.origin)
                .map(|u| u.origin().ascii_serialization())
                .unwrap_or_default();
            if seen.contains(&(origin.clone(), endpoint.purpose)) {
                return Err(invalid("an endpoint is listed twice"));
            }
            seen.push((origin, endpoint.purpose));
        }
        Ok(rules)
    }

    /// The rules for a local server. It reaches the network only through
    /// the endpoints it lists, so it may list none.
    fn validate_stdio(&self, stdio: &StdioRuntime) -> Result<(), DefinitionError> {
        check_package(&stdio.package)?;
        if let Some(bin) = &stdio.bin {
            let plain = |c: char| c.is_ascii_alphanumeric() || "_-.".contains(c);
            if bin.is_empty()
                || bin.len() > MAX_NAME
                || bin.starts_with(['-', '.'])
                || !bin.chars().all(plain)
            {
                return Err(invalid("the executable name isn't a plain file name"));
            }
        }
        if stdio.state_scope == StateScope::Connection && self.trust != Trust::CatalogVerified {
            return Err(DefinitionError::StateScopeNotAllowed);
        }
        let slots = &self.security.filesystem;
        for (i, slot) in slots.iter().enumerate() {
            let plain = |c: char| c.is_ascii_alphanumeric() || "_-".contains(c);
            if slot.name.is_empty()
                || slot.name.len() > MAX_SLOT
                || !slot.name.chars().all(plain)
                || slots[..i].iter().any(|s| s.name == slot.name)
            {
                return Err(invalid(
                    "each folder needs its own name of 1-40 of a-z, A-Z, 0-9, _ and -",
                ));
            }
        }
        for arg in &stdio.args {
            check_value(arg, slots)?;
        }
        let mut names = Vec::new();
        for var in &stdio.env {
            check_env_name(&var.name, &names)?;
            check_value(&var.value, slots)?;
            names.push(var.name.as_str());
        }
        match &self.auth {
            Auth::None => {}
            Auth::Oauth { .. } => {
                return Err(DefinitionError::StdioAuthUnsupported(
                    "signing in isn't offered for a local connector".into(),
                ))
            }
            Auth::Static { fields } => {
                if fields.is_empty() {
                    return Err(invalid("static auth needs a credential field"));
                }
                for (i, field) in fields.iter().enumerate() {
                    if field.name.trim().is_empty()
                        || fields[..i].iter().any(|f| f.name == field.name)
                    {
                        return Err(invalid("each credential field needs its own name"));
                    }
                    if field.placement != Placement::Env {
                        return Err(DefinitionError::StdioAuthUnsupported(
                            "a local connector takes its key as an environment variable".into(),
                        ));
                    }
                    let (None, None, Some(env)) = (&field.header, &field.format, &field.env) else {
                        return Err(invalid("an environment credential names only its variable"));
                    };
                    check_env_name(env, &names)?;
                    names.push(env.as_str());
                }
            }
        }
        self.checked_rules()?;
        Ok(())
    }
}

/// Checks the package's name, exact version and hashes.
fn check_package(package: &Package) -> Result<(), DefinitionError> {
    match package {
        Package::Npm {
            name,
            version,
            integrity,
        } => {
            if !npm_name(name) {
                return Err(invalid(format!("{name:?} isn't an npm package name")));
            }
            if !exact_semver(version) {
                return Err(DefinitionError::PackageUnpinned(version.clone()));
            }
            // `sha512-` and the base64 of the tarball's 64-byte digest.
            let digest = integrity
                .strip_prefix("sha512-")
                .and_then(|b64| BASE64.decode(b64).ok());
            if digest.is_none_or(|d| d.len() != 64) {
                return Err(DefinitionError::PackageHashMissing(
                    "the package needs its sha512 integrity".into(),
                ));
            }
        }
        Package::Pypi {
            name,
            version,
            sha256,
        } => {
            if !pypi_name(name) {
                return Err(invalid(format!("{name:?} isn't a PyPI package name")));
            }
            if !exact_pep440(version) {
                return Err(DefinitionError::PackageUnpinned(version.clone()));
            }
            let hex = |d: &String| {
                d.len() == 64
                    && d.chars()
                        .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
            };
            if sha256.is_empty() || !sha256.iter().all(hex) {
                return Err(DefinitionError::PackageHashMissing(
                    "the package needs the sha256 of its files".into(),
                ));
            }
        }
    }
    Ok(())
}

/// npm's rules for a new package name: lowercase, optionally scoped.
pub(crate) fn npm_name(name: &str) -> bool {
    let part = |p: &str| {
        p.chars().next().is_some_and(|c| c != '.' && c != '_')
            && p.chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "-._~".contains(c))
    };
    let ok = match name.strip_prefix('@') {
        Some(scoped) => scoped
            .split_once('/')
            .is_some_and(|(scope, rest)| part(scope) && part(rest)),
        None => part(name),
    };
    ok && name.len() <= 214
}

/// PyPI's rules: letters and digits, with `.`, `_` and `-` between them.
pub(crate) fn pypi_name(name: &str) -> bool {
    let edge = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    edge(name.chars().next())
        && edge(name.chars().last())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// `1.2.3`, with an optional `-pre.release` and `+build`: one version, no
/// range, no tag.
pub(crate) fn exact_semver(version: &str) -> bool {
    let (rest, build) = match version.split_once('+') {
        Some((rest, build)) => (rest, Some(build)),
        None => (version, None),
    };
    let (core, pre) = match rest.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (rest, None),
    };
    let number = |n: &str| {
        !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) && (n == "0" || !n.starts_with('0'))
    };
    let identifiers = |ids: &str| {
        ids.split('.')
            .all(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
    };
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|p| number(p))
        && pre.is_none_or(identifiers)
        && build.is_none_or(identifiers)
}

/// A PEP 440 version in its normal form: `[N!]N(.N)*[{a|b|rc}N][.postN]
/// [.devN][+local]`, which is one release and no specifier.
pub(crate) fn exact_pep440(version: &str) -> bool {
    let (public, local) = match version.split_once('+') {
        Some((public, local)) => (public, Some(local)),
        None => (version, None),
    };
    let lower_digit = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    if local.is_some_and(|l| {
        l.split('.')
            .any(|p| p.is_empty() || !p.chars().all(lower_digit))
    }) {
        return false;
    }
    let digits = |n: &str| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit());
    let public = match public.split_once('!') {
        Some((epoch, rest)) if digits(epoch) => rest,
        Some(_) => return false,
        None => public,
    };
    let mut release_end = public
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(public.len());
    // The dot before `.post` and `.dev` belongs to them.
    if public[..release_end].ends_with('.') && release_end < public.len() {
        release_end -= 1;
    }
    let (release, mut tail) = public.split_at(release_end);
    if !release.split('.').all(digits) {
        return false;
    }
    // An optional pre-release, post-release and dev number, in this order.
    for tags in [&["a", "b", "rc"][..], &[".post"], &[".dev"]] {
        tail = skip_tagged_number(tail, tags);
    }
    tail.is_empty()
}

/// `tail` without a leading `<tag><digits>`, or as it is when it has none.
fn skip_tagged_number<'a>(tail: &'a str, tags: &[&str]) -> &'a str {
    for tag in tags {
        if let Some(n) = tail.strip_prefix(tag) {
            let end = n.find(|c: char| !c.is_ascii_digit()).unwrap_or(n.len());
            if end > 0 {
                return &n[end..];
            }
        }
    }
    tail
}

/// Checks a value in `args` or `env`: `{folder:<name>}` must name a listed
/// slot, and nothing may be a path of its own, so every path the child is
/// told about went through folder approval.
fn check_value(value: &str, slots: &[FolderSlot]) -> Result<(), DefinitionError> {
    if value.contains('\0') {
        return Err(invalid("a value can't hold a NUL"));
    }
    if value.starts_with(['/', '~']) {
        return Err(DefinitionError::LiteralPath(value.into()));
    }
    let mut rest = value;
    while let Some((_, after)) = rest.split_once("{folder:") {
        let Some((name, next)) = after.split_once('}') else {
            break;
        };
        if !slots.iter().any(|s| s.name == name) {
            return Err(DefinitionError::UnknownFolderPlaceholder(name.into()));
        }
        rest = next;
    }
    Ok(())
}

/// What the child's environment fixes for itself: where it looks for
/// programs, its home, and the way out to the network.
fn reserved_env(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "PATH" | "HOME" | "TMPDIR" | "NODE_OPTIONS" | "NODE_USE_ENV_PROXY" | "NODE_EXTRA_CA_CERTS"
    ) || upper.ends_with("_PROXY")
        || upper.starts_with("DYLD_")
        || upper.starts_with("LD_")
}

pub(crate) fn check_env_name(name: &str, taken: &[&str]) -> Result<(), DefinitionError> {
    let valid = name
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !valid || name.len() > MAX_NAME {
        return Err(invalid(format!(
            "{name:?} isn't an environment variable name"
        )));
    }
    if reserved_env(name) {
        return Err(invalid(format!("{name} is set by Zwiim for the child")));
    }
    if taken.contains(&name) {
        return Err(invalid(format!("{name} is set twice")));
    }
    Ok(())
}

/// Why a folder can't be approved for a local server.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum FolderError {
    #[error("that folder doesn't exist")]
    Missing,
    #[error("that isn't a folder")]
    NotAFolder,
    #[error("a connector can't use a folder that holds keys, sign-ins, app data, system files or Zwiim's own data, or is your home folder or the disk")]
    Refused,
}

/// The folder the user picked, as a local server may be given it: `~`
/// expanded and symlinks resolved, so what is checked is where the server
/// would really read and write. Refused when it is the disk, the user's home
/// folder, anything in `~/Library` (browser profiles, keychains), the folders
/// tools keep keys and sign-ins in (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`,
/// `~/.config`, `~/.docker`, `~/.kube`, `~/.claude`, `~/.codex`,
/// `~/.gemini`), Zwiim's data, the system, or any folder that holds one of
/// those, or lies inside one.
pub fn approve_folder(path: &Path) -> Result<PathBuf, FolderError> {
    let home = zwiim_platform::paths::home().ok_or(FolderError::Refused)?;
    approve_folder_in(path, &home, &zwiim_data_dirs())
}

/// Where Zwiim keeps its own data.
pub(crate) fn zwiim_data_dirs() -> Vec<PathBuf> {
    let mut data = vec![crate::paths::zwiim_home_dir()];
    data.extend(std::env::var_os("ZWIIM_DATA_DIR").map(PathBuf::from));
    // Where the desktop app and a headless Host keep it by default.
    data.extend(zwiim_platform::paths::data_dir().map(|d| d.join("app.zwiim")));
    data.extend(zwiim_platform::paths::data_dir().map(|d| d.join("com.zwiim.app")));
    data
}

/// Folders of the user's home that hold keys, sign-ins or app data: what a
/// server must never be given, whatever it asks for.
const SEALED_IN_HOME: &[&str] = &[
    ".ssh", ".gnupg", ".aws", ".azure", ".config", ".docker", ".kube", ".claude", ".codex",
    ".gemini", "Library",
];

pub(crate) fn approve_folder_in(
    path: &Path,
    home: &Path,
    data: &[PathBuf],
) -> Result<PathBuf, FolderError> {
    let expanded = match path.strip_prefix("~") {
        Ok(rest) => home.join(rest),
        Err(_) => path.to_path_buf(),
    };
    if !expanded.is_absolute() {
        return Err(FolderError::Missing);
    }
    let folder = zwiim_platform::paths::resolve(&expanded).map_err(|_| FolderError::Missing)?;
    if !folder.is_dir() {
        return Err(FolderError::NotAFolder);
    }
    // A path that doesn't exist (yet) is compared as written.
    let real = |p: PathBuf| zwiim_platform::paths::resolve(&p).unwrap_or(p);
    let home = real(home.to_path_buf());
    let sealed: Vec<PathBuf> = SEALED_IN_HOME
        .iter()
        .map(|name| home.join(name))
        .chain([PathBuf::from("/System"), PathBuf::from("/private/var/db")])
        .chain(data.iter().cloned().map(real))
        .collect();
    // Inside a sealed folder, or holding one (reading a folder reads what is
    // in it), or the home folder or something that holds it, including the disk.
    let refused = sealed
        .iter()
        .any(|s| contains(s, &folder) || contains(&folder, s))
        || contains(&folder, &home);
    if refused {
        return Err(FolderError::Refused);
    }
    Ok(folder)
}

/// Whether `inner` is `outer` or inside it. Names compare without regard to
/// case, as the Mac's disk usually does.
fn contains(outer: &Path, inner: &Path) -> bool {
    let names = |p: &Path| -> Vec<String> {
        p.components()
            .filter(|c| !matches!(c, Component::CurDir))
            .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
            .collect()
    };
    let (outer, inner) = (names(outer), names(inner));
    inner.starts_with(&outer)
}

/// What the user enters to add a remote MCP server.
#[derive(Clone, Debug, PartialEq)]
pub struct UserConnector {
    pub name: String,
    pub url: String,
    pub auth: UserAuth,
    /// `Local` for a server on the user's own machine or network.
    pub network: NetworkClass,
}

#[derive(Clone, Debug, PartialEq)]
pub enum UserAuth {
    None,
    /// `Authorization: Bearer <token>`.
    Bearer,
    /// The key as the whole value of `header`.
    Header {
        header: String,
    },
    /// A sign-in the person finishes in a browser.
    Oauth,
}

/// The definition for a server the user added by URL.
pub fn from_user(
    input: UserConnector,
    now: DateTime<Utc>,
) -> Result<ConnectorDefinition, DefinitionError> {
    let url = Url::parse(input.url.trim()).map_err(|_| invalid("the server URL isn't a URL"))?;
    let (credentials, auth) = match input.auth {
        UserAuth::None => (false, Auth::None),
        UserAuth::Bearer => (true, static_auth("Authorization", "Bearer {}")),
        UserAuth::Header { header } => (true, static_auth(header.trim(), "{}")),
        UserAuth::Oauth => (true, oauth_auth()),
    };
    let definition = ConnectorDefinition {
        zcd_version: ZCD_VERSION,
        id: format!("custom_{}", uuid::Uuid::new_v4().simple()),
        version: "1".into(),
        display: Display {
            name: input.name.trim().to_string(),
            description: None,
            icon: None,
        },
        publisher: None,
        trust: Trust::User,
        runtime: Runtime::McpHttp {
            url: url.to_string(),
            protocol: None,
        },
        auth,
        security: Security {
            endpoints: vec![Endpoint {
                origin: url.origin().ascii_serialization(),
                purpose: Purpose::Mcp,
                credentials,
            }],
            filesystem: Vec::new(),
            network_class: input.network,
        },
        source: Source {
            kind: SourceKind::User,
            reference: None,
            imported_at: now,
        },
    };
    definition.validate()?;
    Ok(definition)
}

/// What the user enters to add a local server from npm or PyPI, or what an
/// import or a Registry entry made of one. The package is already pinned.
#[derive(Clone, Debug, PartialEq)]
pub struct LocalConnector {
    pub name: String,
    pub description: Option<String>,
    pub package: Package,
    pub bin: Option<String>,
    pub args: Vec<String>,
    pub env: Vec<EnvVar>,
    /// The folders the server may be given, by name.
    pub folders: Vec<FolderSlot>,
    /// Environment variables whose values the user keeps in the keychain.
    pub keys: Vec<String>,
    pub trust: Trust,
    pub source: SourceKind,
    pub source_ref: Option<String>,
}

/// The definition for a local server. It starts with no network at all: the
/// hosts it asks for are shown as blocked and allowed one by one.
pub fn from_local(
    input: LocalConnector,
    now: DateTime<Utc>,
) -> Result<ConnectorDefinition, DefinitionError> {
    let auth = if input.keys.is_empty() {
        Auth::None
    } else {
        Auth::Static {
            fields: input
                .keys
                .iter()
                .map(|name| StaticField {
                    name: name.clone(),
                    placement: Placement::Env,
                    header: None,
                    format: None,
                    env: Some(name.clone()),
                })
                .collect(),
        }
    };
    let definition = ConnectorDefinition {
        zcd_version: ZCD_VERSION,
        id: format!("local_{}", uuid::Uuid::new_v4().simple()),
        version: "1".into(),
        display: Display {
            name: input.name.trim().to_string(),
            description: input.description,
            icon: None,
        },
        publisher: None,
        trust: input.trust,
        runtime: Runtime::McpStdio(StdioRuntime {
            package: input.package,
            bin: input.bin,
            args: input.args,
            env: input.env,
            state_scope: StateScope::Session,
        }),
        auth,
        security: Security {
            endpoints: Vec::new(),
            filesystem: input.folders,
            network_class: NetworkClass::Public,
        },
        source: Source {
            kind: input.source,
            reference: input.source_ref,
            imported_at: now,
        },
    };
    definition.validate()?;
    Ok(definition)
}

pub(super) fn oauth_auth() -> Auth {
    let mut rest = Map::new();
    rest.insert("oauth".into(), json!({ "discovery": "mcp" }));
    Auth::Oauth { rest }
}

pub(super) fn static_auth(header: &str, format: &str) -> Auth {
    Auth::Static {
        fields: vec![StaticField {
            name: "api_key".into(),
            placement: Placement::Header,
            header: Some(header.into()),
            format: Some(format.into()),
            env: None,
        }],
    }
}

#[cfg(test)]
mod tests;
