//! Zwiim-owned: the connector platform's `/zwiim/v1` operations (connector
//! design r3 §10). `connector.list`, `connector.create`,
//! `connector.validate`, `connector.set_secret`, `connector.revoke`,
//! `connector.sign_in.start`, `connector.sign_in.cancel`, `connector.tools`,
//! `connector.catalog.list`, `connector.registry.search`,
//! `connector.import.scan`, `connector.import.apply`, and the grants that say which sessions may use a
//! connector: `connector.grant.list`, `connector.grant.set`,
//! `connector.grant.remove`, `connector.tool_policy.set` and
//! `connector.grant.allow_all`.
//!
//! A connector is named by `connector_id`. It is answered as a
//! [`ConnectorView`], never its rows: the
//! definition, its credential field names and the credential store's
//! secret names stay in the Host. Secrets go in with
//! `connector.create` or `connector.set_secret` and never come back out.

use std::path::PathBuf;
use std::sync::Arc;

use axum::{extract::Extension, http::StatusCode, Json};
use serde::{Deserialize, Serialize};

use crate::app_state::AppState;
use crate::connectors::budget;
use crate::connectors::catalog::{self, CatalogAuth};
use crate::connectors::credentials::CredentialError;
use crate::connectors::definition::{
    approve_folder, Auth, DefinitionError, EnvVar, FolderSlot, LocalConnector, Package, Runtime,
    SourceKind, StateScope, StdioRuntime, Trust, UserAuth, UserConnector,
};
use crate::connectors::egress::NetworkClass;
use crate::connectors::executions::{self, Execution, ExecutionError, ExecutionState};
use crate::connectors::grants::{self, Fallback, Grant, GrantError, Scope, ToolPolicy};
use crate::connectors::import::stdio::kind_name;
use crate::connectors::import::{self, Taken};
use crate::connectors::local::{
    seatbelt, InstallState, LocalHost, PackageError, PackageKind, Resolved, RuntimeKind,
    RuntimeReport, RuntimeState,
};
use crate::connectors::oauth::{ManualClient, OauthError};
use crate::connectors::registry::RegistryError;
use crate::connectors::runtime::{
    AnswerError, ApprovalAnswer, CreateError, Created, FolderChoice, LocalChoices, RevokeError,
    SignInError, ValidateError,
};
use crate::connectors::store::{
    self, Connector, CredentialStore, ListedTool, SnapshotChanges, StoreError,
};
use crate::models::AgentType;
use crate::protocol::error::{ZJson, ZwiimError};
use crate::web::auth::Principal;

type ZResult<T> = Result<Json<T>, ZwiimError>;

// ── shapes ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectorView {
    pub connector_id: String,
    /// The service's name, from its definition, e.g. `Linear`.
    pub name: String,
    /// The user's name for this connector, e.g. `Work`.
    pub label: String,
    /// The server name agents see, e.g. `linear_work`.
    pub slug: String,
    pub url: String,
    /// How it signs in: `none`, `key` or `oauth` (revision 60).
    pub auth: String,
    /// The sign-in server an `oauth` connector signed in with; null before
    /// it has (revision 60).
    pub issuer: Option<String>,
    /// `validating`, `active`, `needs_reauth`, `error`, `revoking` or `revoked`.
    pub status: String,
    /// Why the connector is `error` or `needs_reauth` (its service refused
    /// the key), or what its revocation waits for.
    pub error: Option<String>,
    pub last_validated_at: Option<String>,
    pub created_at: String,
    /// Where its key is kept, `keychain` or `file` (unencrypted, on a
    /// headless Host); null when the server takes no key.
    pub credentials: Option<String>,
    /// The origins it may reach and whether its key goes to each.
    pub endpoints: Vec<EndpointView>,
    /// Tools its server listed at the last validation.
    pub tool_count: usize,
    /// The most its tools that are on may take of an agent's context,
    /// about, in token-equivalents (revision 50).
    pub tool_budget: u32,
    /// What its tools that are on take now, about (revision 50).
    pub tools_used: u32,
    /// The user's switch: off, agents are shown none of its tools
    /// (revision 51).
    pub enabled: bool,
    /// What only a local connector has (revision 62); null for a remote one.
    pub local: Option<LocalView>,
    /// Origins its server or its MCP Apps tried to reach and were refused,
    /// latest first (revision 63; `local.blocked_hosts` is the same list).
    pub blocked_hosts: Vec<BlockedHostView>,
    /// Origins the user allowed it to reach, beside its definition's own. A
    /// remote connector's are for its MCP Apps alone (revision 63).
    pub allowed_hosts: Vec<String>,
}

/// An npm or PyPI package, without the hashes the Host pins it by.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackageView {
    /// `npm` or `pypi`.
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub version: String,
}

fn package_view(package: &Package) -> PackageView {
    match package {
        Package::Npm { name, version, .. } => PackageView {
            kind: "npm".into(),
            name: name.clone(),
            version: version.clone(),
        },
        Package::Pypi { name, version, .. } => PackageView {
            kind: "pypi".into(),
            name: name.clone(),
            version: version.clone(),
        },
    }
}

/// A local connector (revision 62): a program from a package, run in Zwiim's
/// sandbox on the Host's computer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalView {
    pub package: PackageView,
    /// The executable it runs, when the definition names one.
    pub bin: Option<String>,
    /// `session` (one child per Zwiim session) or `connection`.
    pub state_scope: String,
    /// `none`, `installing`, `installed` or `failed`.
    pub install: String,
    /// Why it is `failed`.
    pub install_error: Option<String>,
    pub folders: Vec<FolderView>,
    /// The names of its keys (environment variables), never their values.
    pub keys: Vec<String>,
    /// Origins its server tried to reach and was refused, latest first.
    pub blocked_hosts: Vec<BlockedHostView>,
    /// Origins the user allowed it to reach, beside its definition's own.
    pub allowed_hosts: Vec<String>,
    /// Set while the Node or uv it runs on isn't ready.
    pub runtime_needed: Option<RuntimeNeededView>,
}

/// A folder the server asks for, and where the user approved it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderView {
    pub name: String,
    /// The approved folder, as the Host resolved it; null until approved.
    pub path: Option<String>,
    /// Whether it may be written: the user's choice once approved, else what
    /// the server asks for.
    pub write: bool,
    /// The server may write to it; when false the switch has nothing to do.
    pub can_write: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockedHostView {
    pub origin: String,
    pub count: u32,
    pub last_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeNeededView {
    /// `node` or `uv`.
    pub runtime: String,
    /// What it needs, e.g. `Node 22.21 or later`.
    pub need: String,
    /// The user's own version when it is too old.
    pub found: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EndpointView {
    pub origin: String,
    pub credentials: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolView {
    pub name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub input_schema: serde_json::Value,
    pub output_schema: Option<serde_json::Value>,
    /// The server's own hints (`readOnlyHint`, …), as it sent them.
    pub annotations: Option<serde_json::Value>,
    /// Agents are shown it (revision 50).
    pub enabled: bool,
    /// About what it takes of an agent's context, in token-equivalents
    /// (revision 50).
    pub estimate: u32,
}

impl From<ListedTool> for ToolView {
    fn from(listed: ListedTool) -> Self {
        let tool = listed.tool;
        Self {
            name: tool.name,
            title: tool.title,
            description: tool.description,
            input_schema: tool.input_schema,
            output_schema: tool.output_schema,
            annotations: tool.annotations,
            enabled: listed.enabled,
            estimate: listed.estimate,
        }
    }
}

/// What a validation changed in the connector's tools, by name.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangesView {
    pub added: Vec<String>,
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

impl From<SnapshotChanges> for ChangesView {
    fn from(changes: SnapshotChanges) -> Self {
        Self {
            added: changes.added,
            changed: changes.changed,
            removed: changes.removed,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProblemView {
    pub code: String,
    pub message: String,
}

impl From<ZwiimError> for ProblemView {
    fn from(e: ZwiimError) -> Self {
        Self {
            code: e.code.into(),
            message: e.message,
        }
    }
}

async fn view(state: &AppState, connector: Connector) -> Result<ConnectorView, ZwiimError> {
    let local = state.connectors().await.local();
    view_in(&state.db.conn, local.as_deref(), connector).await
}

/// What a local connector shows: its package, folders, blocked hosts and
/// what it waits for.
async fn local_view(
    conn: &sea_orm::DatabaseConnection,
    local: Option<&LocalHost>,
    id: &str,
    stdio: &StdioRuntime,
    slots: &[FolderSlot],
    auth: &Auth,
    (blocked_hosts, allowed_hosts): (Vec<BlockedHostView>, Vec<String>),
) -> Result<LocalView, ZwiimError> {
    let approved = store::folders(conn, id).await.map_err(internal)?;
    let folders = slots
        .iter()
        .map(|slot| {
            let chosen = approved.iter().find(|f| f.name == slot.name);
            FolderView {
                name: slot.name.clone(),
                path: chosen.map(|f| f.path.to_string_lossy().into_owned()),
                write: chosen.map_or(slot.write, |f| f.write && slot.write),
                can_write: slot.write,
            }
        })
        .collect();
    let (mut install, mut install_error, mut runtime_needed) = ("none", None, None);
    if let Some(local) = local {
        match local.install_state(id).await {
            InstallState::None => {}
            InstallState::Installing => install = "installing",
            InstallState::Installed => install = "installed",
            InstallState::Failed(why) => {
                install = "failed";
                install_error = Some(why);
            }
        }
        let kind = LocalHost::runtime_kind(&stdio.package);
        runtime_needed = match local.runtimes.state(kind).await {
            RuntimeState::Ready(_) => None,
            RuntimeState::Missing { need, found } => Some(RuntimeNeededView {
                runtime: kind.name().into(),
                need,
                found,
            }),
            RuntimeState::Installing { .. } | RuntimeState::Paused { .. } => {
                Some(RuntimeNeededView {
                    runtime: kind.name().into(),
                    need: kind.need().into(),
                    found: None,
                })
            }
        };
    }
    Ok(LocalView {
        package: package_view(&stdio.package),
        bin: stdio.bin.clone(),
        state_scope: match stdio.state_scope {
            StateScope::Session => "session",
            StateScope::Connection => "connection",
        }
        .into(),
        install: install.into(),
        install_error,
        folders,
        keys: match auth {
            Auth::Static { fields } => fields.iter().map(|f| f.name.clone()).collect(),
            Auth::None | Auth::Oauth { .. } => Vec::new(),
        },
        blocked_hosts,
        allowed_hosts,
        runtime_needed,
    })
}

/// Connector `id`'s refused origins, latest first, and the ones the user
/// allowed.
async fn hosts(
    conn: &sea_orm::DatabaseConnection,
    id: &str,
) -> Result<(Vec<BlockedHostView>, Vec<String>), ZwiimError> {
    let blocked = store::blocked_hosts(conn, id)
        .await
        .map_err(internal)?
        .into_iter()
        .map(|b| BlockedHostView {
            origin: b.origin,
            count: b.count,
            last_at: b.last_at.to_rfc3339(),
        })
        .collect();
    let allowed = store::allowed_hosts(conn, id).await.map_err(internal)?;
    Ok((blocked, allowed))
}

/// `connector` as clients see it. `local` is this Host's local connectors,
/// where it has them.
pub async fn view_in(
    conn: &sea_orm::DatabaseConnection,
    local: Option<&LocalHost>,
    connector: Connector,
) -> Result<ConnectorView, ZwiimError> {
    let definition = store::definition(conn, &connector.definition_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| internal("a connector's definition is gone"))?;
    let tools = store::listed(conn, &connector.id).await.map_err(internal)?;
    let url = match &definition.runtime {
        Runtime::McpHttp { url, .. } => url.clone(),
        Runtime::McpStdio(_) => String::new(),
    };
    let auth = match &definition.auth {
        Auth::None => "none",
        Auth::Static { .. } => "key",
        Auth::Oauth { .. } => "oauth",
    };
    let credentials = match &definition.auth {
        Auth::Static { .. } => Some(
            match connector.store {
                CredentialStore::Keychain => "keychain",
                CredentialStore::File => "file",
            }
            .to_string(),
        ),
        Auth::None | Auth::Oauth { .. } => None,
    };
    let (blocked_hosts, allowed_hosts) = hosts(conn, &connector.id).await?;
    let local_view = match &definition.runtime {
        Runtime::McpStdio(stdio) => Some(
            local_view(
                conn,
                local,
                &connector.id,
                stdio,
                &definition.security.filesystem,
                &definition.auth,
                (blocked_hosts.clone(), allowed_hosts.clone()),
            )
            .await?,
        ),
        Runtime::McpHttp { .. } => None,
    };
    Ok(ConnectorView {
        connector_id: connector.id,
        name: definition.display.name,
        label: connector.label,
        slug: connector.slug,
        url,
        auth: auth.into(),
        issuer: connector.oauth_issuer,
        status: connector.status.as_str().into(),
        error: connector.last_error,
        last_validated_at: connector.last_validated_at.map(|t| t.to_rfc3339()),
        created_at: connector.created_at.to_rfc3339(),
        credentials,
        endpoints: definition
            .security
            .endpoints
            .into_iter()
            .map(|e| EndpointView {
                origin: e.origin,
                credentials: e.credentials,
            })
            .collect(),
        tool_count: tools.len(),
        tool_budget: connector.tool_budget,
        tools_used: store::used(&tools),
        enabled: connector.enabled,
        local: local_view,
        blocked_hosts,
        allowed_hosts,
    })
}

async fn view_of(state: &AppState, id: &str) -> Result<ConnectorView, ZwiimError> {
    let connector = store::connector(&state.db.conn, id)
        .await
        .map_err(internal)?
        .ok_or_else(not_found)?;
    view(state, connector).await
}

// ── errors ────────────────────────────────────────────────────────────────

fn internal(e: impl std::fmt::Display) -> ZwiimError {
    tracing::warn!(error = %e, "[zwiim] connector error translated to `internal`");
    ZwiimError::internal()
}

fn not_found() -> ZwiimError {
    ZwiimError::not_found("No such connector")
}

fn credential_error(e: &CredentialError) -> ZwiimError {
    match e {
        CredentialError::Missing(_) => ZwiimError::invalid_input("Enter the server's key"),
        CredentialError::Unknown(_) => ZwiimError::invalid_input("This server takes no key"),
        CredentialError::Invalid(_) => {
            ZwiimError::invalid_input("The key can't be sent in a header")
        }
        CredentialError::StoreUnavailable(cause) => {
            tracing::warn!("[connectors] credential store unavailable: {cause}");
            ZwiimError::keychain_unavailable()
        }
        CredentialError::NeedsReauth => ZwiimError::new(
            StatusCode::BAD_GATEWAY,
            "connection_failed",
            "The sign-in has ended; sign in again",
        ),
        CredentialError::Refresh(_) => ZwiimError::new(
            StatusCode::BAD_GATEWAY,
            "connection_failed",
            "Couldn't renew the sign-in; try again",
        ),
    }
}

fn validate_error(e: ValidateError) -> ZwiimError {
    match e {
        ValidateError::NotFound(_) => not_found(),
        ValidateError::Unavailable(status) => ZwiimError::new(
            StatusCode::CONFLICT,
            "connector_unavailable",
            format!("The connector is {status}"),
        ),
        ValidateError::DefinitionChanged => ZwiimError::new(
            StatusCode::CONFLICT,
            "definition_changed",
            "The connector's definition changed since it was connected; connect it again",
        ),
        ValidateError::Credential(e) => credential_error(&e),
        // Already redacted, and recorded on the connector.
        ValidateError::Failed(message) => {
            ZwiimError::new(StatusCode::BAD_GATEWAY, "connection_failed", message)
        }
        // Recorded on the connector as `needs_reauth`.
        ValidateError::KeyRefused => ZwiimError::new(
            StatusCode::BAD_GATEWAY,
            "connection_failed",
            "The server refused the key; paste a new one",
        ),
        // Recorded on the connector as `needs_reauth`.
        ValidateError::SignInRequired => ZwiimError::new(
            StatusCode::BAD_GATEWAY,
            "connection_failed",
            "The service needs a sign-in",
        ),
        // A local connector that needs something set up first; recorded on
        // the connector as `error`.
        ValidateError::Local { code, message } => {
            ZwiimError::new(StatusCode::CONFLICT, code, message)
        }
        ValidateError::Store(e) => internal(e),
    }
}

fn create_error(e: CreateError) -> ZwiimError {
    match e {
        CreateError::Definition(DefinitionError::StdioRequiresSandbox) => ZwiimError::new(
            StatusCode::CONFLICT,
            "stdio_requires_sandbox",
            seatbelt::supported()
                .err()
                .map_or("Local connectors aren't available on this Host", |why| {
                    why.0
                }),
        ),
        CreateError::Folder(e) => ZwiimError::invalid_input(e.to_string()),
        CreateError::Definition(e) | CreateError::Store(StoreError::Definition(e)) => {
            ZwiimError::invalid_input(e.to_string())
        }
        CreateError::Store(StoreError::InvalidLabel) => {
            ZwiimError::invalid_input("A label is 1 to 40 characters")
        }
        CreateError::Credential(e) => credential_error(&e),
        CreateError::Store(e) => internal(e),
    }
}

fn oauth_error(e: &OauthError) -> ZwiimError {
    let (status, message) = match e {
        OauthError::StoreUnavailable(cause) => {
            tracing::warn!("[connectors] credential store unavailable: {cause}");
            return ZwiimError::keychain_unavailable();
        }
        OauthError::Internal(cause) => return internal(cause),
        OauthError::ClientNeeded => (StatusCode::CONFLICT, e.to_string()),
        _ => (StatusCode::BAD_GATEWAY, e.to_string()),
    };
    ZwiimError::new(status, e.code(), message)
}

fn sign_in_error(e: SignInError) -> ZwiimError {
    match e {
        SignInError::NotFound(_) => not_found(),
        SignInError::Unavailable(status) => ZwiimError::new(
            StatusCode::CONFLICT,
            "connector_unavailable",
            format!("The connector is {status}"),
        ),
        SignInError::NotOauth => ZwiimError::invalid_input("This connector doesn't sign in"),
        SignInError::Oauth(e) => oauth_error(&e),
        SignInError::Store(e) => internal(e),
    }
}

/// A key is entered on the Host's computer, where it is kept.
fn host_only(principal: Option<Extension<Principal>>) -> Result<(), ZwiimError> {
    match principal {
        Some(Extension(Principal::Device(_))) => Err(ZwiimError::permission_denied(
            "Keys for connectors are entered on the Host's computer",
        )),
        _ => Ok(()),
    }
}

// ── connector.list ───────────────────────────────────────────────────────

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListParams {}

#[derive(Debug, Serialize, Deserialize)]
pub struct ListResult {
    pub connectors: Vec<ConnectorView>,
}

/// `connector.list {}` → `{connectors}`, oldest first.
pub async fn connector_list(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(_): ZJson<ListParams>,
) -> ZResult<ListResult> {
    let mut connectors = Vec::new();
    for connector in store::connectors(&state.db.conn).await.map_err(internal)? {
        connectors.push(view(&state, connector).await?);
    }
    Ok(Json(ListResult { connectors }))
}

// ── connector.create ─────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AuthParams {
    None,
    /// `Authorization: Bearer <secret>`.
    Bearer,
    /// The secret as the whole value of `header`.
    Header {
        header: String,
    },
    /// A sign-in finished in a browser on the Host's computer (revision 60).
    Oauth,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkParams {
    #[default]
    Public,
    /// A server on the user's own machine or network.
    Local,
}

/// Either the form's fields (`name`, `url`, `auth`, `label`, `network`),
/// `catalog_id` or `registry` (revision 61), or `package` (revision 62),
/// never a mix.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateParams {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub auth: Option<AuthParams>,
    #[serde(default)]
    pub network: Option<NetworkParams>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub catalog_id: Option<String>,
    #[serde(default)]
    pub registry: Option<RegistryRef>,
    /// A local server from npm or PyPI (revision 62).
    #[serde(default)]
    pub package: Option<PackageParams>,
    /// Which command of the package to run, when it has several.
    #[serde(default)]
    pub bin: Option<String>,
    #[serde(default)]
    pub args: Option<Vec<String>>,
    /// Plain environment settings; keys go in `secrets`.
    #[serde(default)]
    pub env: Option<Vec<EnvParams>>,
    /// The folders it asks for. With `package` they also name its slots.
    #[serde(default)]
    pub folders: Option<Vec<FolderParams>>,
    /// Keys by the environment variable each is given as. With `package` they
    /// also name its key fields.
    #[serde(default)]
    pub secrets: Option<std::collections::HashMap<String, String>>,
}

/// A server version in the MCP Registry, as `connector.registry.search` listed it.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RegistryRef {
    pub name: String,
    pub version: String,
}

/// A package to run, by name and exact version. The Host looks the hashes
/// up itself; a client never sends one.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageParams {
    #[serde(rename = "type")]
    pub kind: PackageType,
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PackageType {
    Npm,
    Pypi,
}

impl From<PackageType> for PackageKind {
    fn from(kind: PackageType) -> Self {
        match kind {
            PackageType::Npm => PackageKind::Npm,
            PackageType::Pypi => PackageKind::Pypi,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EnvParams {
    pub name: String,
    pub value: String,
}

/// A folder for a slot: where the user approved it, and whether the server
/// may write to it. Without `path` the slot waits for approval.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FolderParams {
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default = "yes")]
    pub write: bool,
}

fn yes() -> bool {
    true
}

/// What a catalog entry's connector is labelled when the client names none.
const DEFAULT_LABEL: &str = "Default";

#[derive(Debug, Serialize, Deserialize)]
pub struct CreateResult {
    pub connector: ConnectorView,
    /// Why connecting failed; null when it succeeded. The connector is
    /// kept either way.
    pub validation_error: Option<ProblemView>,
}

/// What connector `folders` and `secrets` come to, bounded.
fn local_choices(
    folders: Option<&[FolderParams]>,
    secrets: Option<&std::collections::HashMap<String, String>>,
) -> Result<LocalChoices, ZwiimError> {
    let folders = folders.unwrap_or_default();
    if folders.len() > MAX_LOCAL_ITEMS || secrets.is_some_and(|s| s.len() > MAX_LOCAL_ITEMS) {
        return Err(ZwiimError::invalid_input(
            "That is too many folders or keys",
        ));
    }
    Ok(LocalChoices {
        folders: folders
            .iter()
            .map(|f| FolderChoice {
                name: f.name.clone(),
                path: f
                    .path
                    .as_deref()
                    .map(str::trim)
                    .filter(|p| !p.is_empty())
                    .map(PathBuf::from),
                write: f.write,
            })
            .collect(),
        secrets: secrets.cloned().unwrap_or_default(),
    })
}

/// The most folders, keys, arguments and settings a local connector is given.
const MAX_LOCAL_ITEMS: usize = 64;
/// The longest an argument or a setting's value is.
const MAX_LOCAL_TEXT: usize = 2000;

/// What a local connector is told: its own name or a package's.
fn default_name(package: &str) -> String {
    package.rsplit('/').next().unwrap_or(package).to_string()
}

/// What a client sees of a failed package lookup.
fn package_error(e: PackageError) -> ZwiimError {
    match e {
        PackageError::BadName(_) | PackageError::BadVersion(_) => {
            ZwiimError::invalid_input(e.to_string())
        }
        PackageError::NotFound => ZwiimError::not_found("The registry has no such package"),
        PackageError::NoWheel | PackageError::NoIntegrity => ZwiimError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "package_unsupported",
            e.to_string(),
        ),
        e => {
            tracing::warn!("[connectors] looking a package up failed: {e}");
            ZwiimError::new(
                StatusCode::BAD_GATEWAY,
                "package_unavailable",
                "Can't reach the package registry right now",
            )
        }
    }
}

/// Local connectors where this Host has them, else why not.
fn sandbox_unavailable() -> ZwiimError {
    create_error(DefinitionError::StdioRequiresSandbox.into())
}

async fn local_host(state: &AppState) -> Result<Arc<LocalHost>, ZwiimError> {
    state
        .connectors()
        .await
        .local()
        .ok_or_else(sandbox_unavailable)
}

/// What a local server added from `package` (already pinned by the Host) is
/// made of.
struct LocalSetup<'a> {
    name: String,
    resolved: Resolved,
    bin: Option<String>,
    args: Vec<String>,
    env: Vec<EnvVar>,
    choices: &'a LocalChoices,
}

/// What `connector.create {package}` and a Registry package make: a local
/// connector, its folders' slots named by the choices.
fn local_server(setup: LocalSetup<'_>) -> LocalConnector {
    let mut keys: Vec<String> = setup.choices.secrets.keys().cloned().collect();
    keys.sort();
    LocalConnector {
        name: setup.name,
        description: setup.resolved.description,
        package: setup.resolved.package,
        bin: setup.bin,
        args: setup.args,
        env: setup.env,
        folders: setup
            .choices
            .folders
            .iter()
            .map(|f| FolderSlot {
                name: f.name.clone(),
                write: f.write,
            })
            .collect(),
        keys,
        trust: Trust::User,
        source: SourceKind::User,
        source_ref: None,
    }
}

/// `connector.create {name, url, auth, network?, label, secret?}`,
/// `{catalog_id, label?, secret?, folders?}`, `{registry: {name, version},
/// label?, secret?, folders?, secrets?}` or `{package: {type, name, version},
/// name?, label?, bin?, args?, env?, folders?, secrets?}` →
/// `{connector, validation_error}`. The Host builds a catalog or Registry
/// definition itself (a Registry one from a fresh fetch of that version), and
/// pins a package by looking its hashes up, so adding fields of the form, or
/// `catalog_id` with `registry`, is `invalid_input`. A local connector is
/// kept when it can't start yet (`runtime_missing`, `folders_needed`,
/// `credential_missing`, `install_failed` come back as `validation_error`).
/// Only on the Host itself: a key is entered where it is kept.
pub async fn connector_create(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<CreateParams>,
) -> ZResult<CreateResult> {
    host_only(principal)?;
    let has_form_fields = p.url.is_some() || p.auth.is_some() || p.network.is_some();
    let local_fields = p.bin.is_some() || p.args.is_some() || p.env.is_some();
    let choices = local_choices(p.folders.as_deref(), p.secrets.as_ref())?;
    let label = p.label.as_deref().unwrap_or(DEFAULT_LABEL);
    let created = if let Some(package) = &p.package {
        if has_form_fields || p.catalog_id.is_some() || p.registry.is_some() || p.secret.is_some() {
            return Err(ZwiimError::invalid_input(
                "A package is added by its name and version, with its own settings",
            ));
        }
        let (args, env) = (
            p.args.clone().unwrap_or_default(),
            p.env.as_deref().unwrap_or_default(),
        );
        if args.len() > MAX_LOCAL_ITEMS
            || env.len() > MAX_LOCAL_ITEMS
            || args.iter().any(|a| a.len() > MAX_LOCAL_TEXT)
            || env.iter().any(|e| e.value.len() > MAX_LOCAL_TEXT)
        {
            return Err(ZwiimError::invalid_input("That is too many settings"));
        }
        let local = local_host(&state).await?;
        let kind = PackageKind::from(package.kind);
        let resolved = local
            .resolve(kind, package.name.trim(), Some(package.version.trim()))
            .await
            .map_err(package_error)?;
        if let Some(bin) = &p.bin {
            if kind == PackageKind::Npm && !resolved.bins.contains(bin) {
                return Err(ZwiimError::invalid_input(format!(
                    "The package has no command {bin:?}"
                )));
            }
        }
        let server = local_server(LocalSetup {
            name: p
                .name
                .clone()
                .unwrap_or_else(|| default_name(&resolved_name(&resolved))),
            resolved,
            bin: p.bin.clone(),
            args,
            env: env
                .iter()
                .map(|e| EnvVar {
                    name: e.name.clone(),
                    value: e.value.clone(),
                })
                .collect(),
            choices: &choices,
        });
        state
            .connectors()
            .await
            .create_local(server, label, choices)
            .await
    } else if local_fields {
        return Err(ZwiimError::invalid_input(
            "A command, arguments and settings are for a package",
        ));
    } else if let Some(reference) = &p.registry {
        if has_form_fields || p.name.is_some() || p.catalog_id.is_some() {
            return Err(ZwiimError::invalid_input(
                "A Registry server is added by its name and version alone",
            ));
        }
        let (name, version) = (reference.name.trim(), reference.version.trim());
        if name.is_empty() || name.len() > 200 || version.is_empty() || version.len() > 100 {
            return Err(ZwiimError::invalid_input(
                "Name a Registry server and version",
            ));
        }
        let entry = state
            .connector_registry()
            .await
            .fetch(name, version)
            .await
            .map_err(registry_error)?;
        if let Some(info) = &entry.local {
            let local = local_host(&state).await?;
            if let Some(reason) = entry.unavailable_reason(chrono::Utc::now()) {
                return Err(ZwiimError::invalid_input(reason));
            }
            let resolved = local
                .resolve(info.kind, &info.name, Some(&info.version))
                .await
                .map_err(package_error)?;
            let given: Vec<String> = choices.secrets.keys().cloned().collect();
            let server = entry
                .local_connector(resolved.package, &given)
                .map_err(ZwiimError::invalid_input)?;
            state
                .connectors()
                .await
                .create_local(server, label, choices)
                .await
        } else {
            if p.folders.is_some() || p.secrets.is_some() {
                return Err(ZwiimError::invalid_input(
                    "Folders and environment keys are for a local server",
                ));
            }
            state
                .connectors()
                .await
                .create_from_registry(&entry, label, p.secret.as_deref())
                .await
        }
    } else if let Some(id) = &p.catalog_id {
        if has_form_fields || p.name.is_some() {
            return Err(ZwiimError::invalid_input(
                "A catalog service is added by its id alone",
            ));
        }
        let entry = catalog::entry(id)
            .ok_or_else(|| ZwiimError::not_found("No such service in the catalog"))?;
        if entry.local.is_none() && (p.folders.is_some() || p.secrets.is_some()) {
            return Err(ZwiimError::invalid_input(
                "Folders and environment keys are for a local server",
            ));
        }
        state
            .connectors()
            .await
            .create_from_catalog(entry, label, p.secret.as_deref(), choices)
            .await
    } else {
        if p.folders.is_some() || p.secrets.is_some() {
            return Err(ZwiimError::invalid_input(
                "Folders and environment keys are for a local server",
            ));
        }
        let (Some(name), Some(url), Some(auth), Some(label)) = (p.name, p.url, p.auth, p.label)
        else {
            return Err(ZwiimError::invalid_request(
                "name, url, auth and label are required",
            ));
        };
        let server = UserConnector {
            name,
            url,
            auth: match auth {
                AuthParams::None => UserAuth::None,
                AuthParams::Bearer => UserAuth::Bearer,
                AuthParams::Header { header } => UserAuth::Header { header },
                AuthParams::Oauth => UserAuth::Oauth,
            },
            network: match p.network.unwrap_or_default() {
                NetworkParams::Public => NetworkClass::Public,
                NetworkParams::Local => NetworkClass::Local,
            },
        };
        state
            .connectors()
            .await
            .create(server, &label, p.secret.as_deref())
            .await
    }
    .map_err(create_error)?;
    let validation_error = created.validation.err().map(|e| validate_error(e).into());
    Ok(Json(CreateResult {
        connector: view_of(&state, &created.id).await?,
        validation_error,
    }))
}

fn resolved_name(resolved: &Resolved) -> String {
    match &resolved.package {
        Package::Npm { name, .. } | Package::Pypi { name, .. } => name.clone(),
    }
}

// ── connector.catalog.list ───────────────────────────────────────────────

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogParams {}

#[derive(Debug, Serialize, Deserialize)]
pub struct CatalogEntryView {
    /// What `connector.create` takes as `catalog_id`: `linear`.
    pub catalog_id: String,
    pub name: String,
    pub description: String,
    pub url: String,
    /// `oauth`, `key` or `none`.
    pub auth: String,
    /// Where the key goes and where to get one; only for `key`.
    pub key: Option<CatalogKeyView>,
    /// A connector that isn't revoked was added from this entry.
    pub added: bool,
    /// A server that runs on the Host's computer (revision 62), whose `url`
    /// is empty; null for a remote service.
    pub local: Option<CatalogLocalView>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CatalogLocalView {
    pub package: PackageView,
    /// The folders it asks for, to approve when adding it.
    pub folders: Vec<CatalogFolderView>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CatalogFolderView {
    pub name: String,
    pub write: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CatalogKeyView {
    pub header: String,
    pub format: String,
    pub hint: String,
    pub hint_url: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CatalogResult {
    pub entries: Vec<CatalogEntryView>,
}

/// `connector.catalog.list {}` → `{entries}`, in the order to show them.
/// Open to paired devices too: it lists what the Host can add and holds
/// nothing of the user's.
pub async fn connector_catalog_list(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(_): ZJson<CatalogParams>,
) -> ZResult<CatalogResult> {
    let mut added = std::collections::HashSet::new();
    for connector in store::connectors(&state.db.conn).await.map_err(internal)? {
        if connector.status == store::ConnectorStatus::Revoked {
            continue;
        }
        let definition = store::definition(&state.db.conn, &connector.definition_id)
            .await
            .map_err(internal)?;
        if let Some(source) = definition.map(|d| d.source) {
            if source.kind == SourceKind::Catalog {
                added.extend(source.reference);
            }
        }
    }
    let entries = catalog::entries()
        .iter()
        .map(|e| {
            let (auth, key) = match &e.auth {
                CatalogAuth::Oauth => ("oauth", None),
                CatalogAuth::None => ("none", None),
                CatalogAuth::Key {
                    header,
                    format,
                    hint,
                    hint_url,
                } => (
                    "key",
                    Some(CatalogKeyView {
                        header: header.clone(),
                        format: format.clone(),
                        hint: hint.clone(),
                        hint_url: hint_url.clone(),
                    }),
                ),
            };
            CatalogEntryView {
                catalog_id: e.id.clone(),
                name: e.name.clone(),
                description: e.description.clone(),
                url: e.url.clone(),
                auth: auth.into(),
                key,
                added: added.contains(&e.id),
                local: e.local.as_ref().map(|l| CatalogLocalView {
                    package: package_view(&l.package),
                    folders: l
                        .folders
                        .iter()
                        .map(|f| CatalogFolderView {
                            name: f.name.clone(),
                            write: f.write,
                        })
                        .collect(),
                }),
            }
        })
        .collect();
    Ok(Json(CatalogResult { entries }))
}

// ── connector.registry.search ────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RegistrySearchParams {
    pub query: String,
    #[serde(default)]
    pub cursor: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RegistryEntryView {
    /// The Registry's name for it (`ai.exa/exa`); with `version`, what
    /// `connector.create` takes as `registry`.
    pub name: String,
    pub title: Option<String>,
    pub description: String,
    pub version: String,
    /// The address Zwiim would connect to, if it lists one.
    pub url: Option<String>,
    pub website_url: Option<String>,
    /// The headers that address asks for. A `secret` one is the key.
    pub headers: Vec<RegistryHeaderView>,
    /// Whether Zwiim can add it.
    pub available: bool,
    /// Why not, in plain words.
    pub reason: Option<String>,
    /// The package it runs on the Host's computer (revision 62), when it has
    /// no address; `url` is then null.
    pub local: Option<RegistryLocalView>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RegistryLocalView {
    pub package: PackageView,
    /// The settings to ask for: each is a key, by the variable's name.
    pub env: Vec<RegistryEnvView>,
    /// The folders it asks for, to approve when adding it.
    pub folders: Vec<CatalogFolderView>,
    /// Settings of the entry that Zwiim doesn't pass on.
    pub note: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RegistryEnvView {
    pub name: String,
    pub required: bool,
    pub secret: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RegistryHeaderView {
    pub name: String,
    pub required: bool,
    pub secret: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RegistrySearchResult {
    pub entries: Vec<RegistryEntryView>,
    pub next_cursor: Option<String>,
}

/// `connector.registry.search {query, cursor?}` → `{entries, next_cursor}`:
/// the latest version of each server in the official MCP Registry matching
/// `query`. The Host asks the Registry; the Cloud is never involved. Open to
/// paired devices too, like the catalog: it holds nothing of the user's.
pub async fn connector_registry_search(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<RegistrySearchParams>,
) -> ZResult<RegistrySearchResult> {
    let query = p.query.trim();
    if query.is_empty() || query.chars().count() > 100 {
        return Err(ZwiimError::invalid_input("Search for 1 to 100 characters"));
    }
    if p.cursor
        .as_ref()
        .is_some_and(|c| c.is_empty() || c.len() > 256)
    {
        return Err(ZwiimError::invalid_input(
            "That isn't a place in the results",
        ));
    }
    let page = state
        .connector_registry()
        .await
        .search(query, p.cursor.as_deref())
        .await
        .map_err(registry_error)?;
    let now = chrono::Utc::now();
    // A package runs only where this Host has local connectors.
    let no_sandbox = match state.connectors().await.local() {
        Some(_) => None,
        None => Some(
            seatbelt::supported()
                .err()
                .map_or("Local connectors aren't available on this Host", |why| {
                    why.0
                }),
        ),
    };
    let entries = page
        .entries
        .into_iter()
        .map(|e| {
            let mut reason = e.unavailable_reason(now);
            if let (None, Some(_), Some(why)) = (&reason, &e.local, no_sandbox) {
                reason = Some(why.to_string());
            }
            let local = e.local.as_ref().map(|l| RegistryLocalView {
                package: PackageView {
                    kind: kind_name(l.kind).into(),
                    name: l.name.clone(),
                    version: l.version.clone(),
                },
                env: l
                    .env
                    .iter()
                    .filter(|v| v.asked())
                    .map(|v| RegistryEnvView {
                        name: v.name.clone(),
                        required: v.required,
                        secret: v.secret,
                    })
                    .collect(),
                folders: l
                    .folders
                    .iter()
                    .map(|name| CatalogFolderView {
                        name: name.clone(),
                        write: true,
                    })
                    .collect(),
                note: l.note.clone(),
            });
            RegistryEntryView {
                local,
                available: reason.is_none(),
                reason,
                headers: e
                    .headers
                    .into_iter()
                    .map(|h| RegistryHeaderView {
                        name: h.name,
                        required: h.required,
                        secret: h.secret,
                    })
                    .collect(),
                name: e.name,
                title: e.title,
                description: e.description,
                version: e.version,
                url: e.url,
                website_url: e.website_url,
            }
        })
        .collect();
    Ok(Json(RegistrySearchResult {
        entries,
        next_cursor: page.next_cursor,
    }))
}

fn registry_error(e: RegistryError) -> ZwiimError {
    match e {
        RegistryError::NotFound => ZwiimError::not_found("The MCP Registry has no such server"),
        RegistryError::Unavailable(reason) => ZwiimError::new(
            StatusCode::BAD_GATEWAY,
            "registry_unavailable",
            format!("Can't search the MCP Registry right now: {reason}"),
        ),
    }
}

// ── connector.import ─────────────────────────────────────────────────────

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportScanParams {}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportCandidateView {
    /// What `connector.import.apply` takes.
    pub key: String,
    /// The agents whose settings have it, as people know them.
    pub agents: Vec<String>,
    pub name: String,
    /// Its address, without a query or a user name.
    pub url: Option<String>,
    /// `http`, `sse` or `stdio`.
    pub transport: String,
    /// `none`, `key`, `env` or `unsupported`.
    pub credential: String,
    pub importable: bool,
    /// Why not, in plain words.
    pub reason: Option<String>,
    /// The connector that already reaches this address.
    pub added_as: Option<String>,
    /// What a program started with `npx` or `uvx` would be added as
    /// (revision 62).
    pub local: Option<ImportLocalView>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportLocalView {
    /// `version` is null when the settings name none: look up the latest with
    /// `connector.package.resolve` and show it to confirm.
    pub package: ImportPackageView,
    /// Its arguments, with `{folder:<name>}` for each folder.
    pub args: Vec<String>,
    /// The folders it was given, to approve (path as the settings have it).
    pub folders: Vec<ImportFolderView>,
    /// The environment settings it takes, each kept as a key.
    pub keys: Vec<ImportKeyView>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportPackageView {
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub version: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportFolderView {
    pub name: String,
    pub path: String,
    pub write: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportKeyView {
    pub name: String,
    /// The settings have a value, which goes to the keychain. When false the
    /// user types one in, and sends it as `secrets`.
    pub has_value: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportWarningView {
    pub agent: String,
    pub message: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportScanResult {
    pub servers: Vec<ImportCandidateView>,
    pub warnings: Vec<ImportWarningView>,
}

/// Servers are imported on the Host's computer, from its own files.
fn import_host_only(principal: Option<Extension<Principal>>) -> Result<(), ZwiimError> {
    match principal {
        Some(Extension(Principal::Device(_))) => Err(ZwiimError::permission_denied(
            "Servers are imported on the Host's computer, from its own files",
        )),
        _ => Ok(()),
    }
}

/// The connectors that aren't revoked, by the address each reaches.
async fn taken(state: &AppState) -> Result<Vec<Taken>, ZwiimError> {
    let mut taken = Vec::new();
    for connector in store::connectors(&state.db.conn).await.map_err(internal)? {
        if connector.status == store::ConnectorStatus::Revoked {
            continue;
        }
        let Some(definition) = store::definition(&state.db.conn, &connector.definition_id)
            .await
            .map_err(internal)?
        else {
            continue;
        };
        match &definition.runtime {
            Runtime::McpHttp { url, .. } => {
                if let Some(address) = import::normalize(url) {
                    taken.push(Taken {
                        address: Some(address),
                        package: None,
                        name: definition.display.name,
                    });
                }
            }
            Runtime::McpStdio(stdio) => {
                let (kind, name) = match &stdio.package {
                    Package::Npm { name, .. } => ("npm", name),
                    Package::Pypi { name, .. } => ("pypi", name),
                };
                taken.push(Taken {
                    address: None,
                    package: Some((kind, name.clone(), stdio.args.clone())),
                    name: definition.display.name,
                });
            }
        }
    }
    Ok(taken)
}

/// Reads the agents' files on a blocking thread.
async fn read_agents(state: &AppState) -> Result<import::Read, ZwiimError> {
    let taken = taken(state).await?;
    // Local servers can be added where this Host runs them.
    let sandbox = match state.connectors().await.local() {
        Some(_) => Ok(()),
        None => Err(seatbelt::supported()
            .err()
            .map_or("Local connectors aren't available on this Host", |why| {
                why.0
            })),
    };
    tokio::task::spawn_blocking(move || import::read(&taken, sandbox))
        .await
        .map_err(internal)
}

/// `connector.import.scan {}` → `{servers, warnings}`: the MCP servers in the
/// Host user's agents' settings (Claude Code, Codex, Gemini, OpenCode and the
/// rest Zwiim reads), and why each can't be imported when it can't. No key
/// is in the answer. Only on the Host itself, because it reads the Host
/// user's files.
pub async fn connector_import_scan(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(_): ZJson<ImportScanParams>,
) -> ZResult<ImportScanResult> {
    import_host_only(principal)?;
    let read = read_agents(&state).await?;
    Ok(Json(ImportScanResult {
        servers: read
            .found
            .into_iter()
            .map(|f| {
                let c = f.candidate;
                ImportCandidateView {
                    key: c.key,
                    agents: c.agents,
                    name: c.name,
                    url: c.url,
                    transport: c.transport.as_str().into(),
                    credential: c.credential.as_str().into(),
                    importable: c.importable,
                    reason: c.reason,
                    added_as: c.added_as,
                    local: c.local.map(|l| ImportLocalView {
                        package: ImportPackageView {
                            kind: l.kind.into(),
                            name: l.name,
                            version: l.version,
                        },
                        args: l.args,
                        folders: l
                            .folders
                            .into_iter()
                            .map(|f| ImportFolderView {
                                name: f.name,
                                path: f.path,
                                write: f.write,
                            })
                            .collect(),
                        keys: l
                            .keys
                            .into_iter()
                            .map(|(name, has_value)| ImportKeyView { name, has_value })
                            .collect(),
                    }),
                }
            })
            .collect(),
        warnings: read
            .warnings
            .into_iter()
            .map(|w| ImportWarningView {
                agent: w.agent,
                message: w.message,
            })
            .collect(),
    }))
}

/// Adds a program found in an agent's settings as a local connector: the
/// package at the version the settings pin, or the one the user confirmed,
/// looked up again for its hashes.
async fn import_local(
    state: &AppState,
    found: &import::Found,
    plan: &import::stdio::LocalPlan,
    item: &ImportItem,
) -> Result<Created, ZwiimError> {
    let version = match (&plan.version, &item.version) {
        (Some(pinned), Some(asked)) if pinned != asked => {
            return Err(ZwiimError::invalid_input(
                "The settings pin another version than that",
            ))
        }
        (Some(pinned), _) => Some(pinned.clone()),
        (None, asked) => asked.clone(),
    };
    let local = local_host(state).await?;
    let resolved = local
        .resolve(plan.kind, &plan.name, version.as_deref())
        .await
        .map_err(package_error)?;
    if let Some(bin) = &plan.bin {
        if plan.kind == PackageKind::Npm && !resolved.bins.contains(bin) {
            return Err(ZwiimError::invalid_input(format!(
                "The package has no command {bin:?}"
            )));
        }
    }
    let mut choices = local_choices(item.folders.as_deref(), item.secrets.as_ref())?;
    for folder in &choices.folders {
        if !plan.folders.iter().any(|f| f.name == folder.name) {
            return Err(ZwiimError::invalid_input(format!(
                "The server has no folder named {:?}",
                folder.name
            )));
        }
    }
    // What the settings hold, then what the user typed over or beside it.
    let typed = std::mem::take(&mut choices.secrets);
    for key in &plan.keys {
        if let Some(value) = &key.value {
            choices
                .secrets
                .insert(key.name.clone(), value.expose().to_string());
        }
    }
    for (name, value) in typed {
        if !plan.keys.iter().any(|key| key.name == name) {
            return Err(ZwiimError::invalid_input(format!(
                "The server takes no key named {name}"
            )));
        }
        choices.secrets.insert(name, value);
    }
    let server = LocalConnector {
        name: found.candidate.name.clone(),
        description: resolved.description,
        package: resolved.package,
        bin: plan.bin.clone(),
        args: plan.args.clone(),
        env: plan.env.clone(),
        folders: plan
            .folders
            .iter()
            .map(|f| FolderSlot {
                name: f.name.clone(),
                // The agent's file doesn't say whether the server writes, so
                // it may be allowed to. What it is allowed is the person's
                // choice, which starts as read-only.
                write: true,
            })
            .collect(),
        keys: plan.keys.iter().map(|k| k.name.clone()).collect(),
        trust: Trust::User,
        source: SourceKind::User,
        source_ref: Some(found.source_ref()),
    };
    state
        .connectors()
        .await
        .create_local(
            server,
            item.label.as_deref().unwrap_or(DEFAULT_LABEL),
            choices,
        )
        .await
        .map_err(create_error)
}

/// The most servers one `connector.import.apply` takes.
const MAX_IMPORTS: usize = 100;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportApplyParams {
    pub imports: Vec<ImportItem>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportItem {
    pub key: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub remove_from_agents: bool,
    /// For a program started with `npx` or `uvx` whose settings name no
    /// version: the one the user confirmed (revision 62).
    #[serde(default)]
    pub version: Option<String>,
    /// Where the user approved each folder it was given (revision 62).
    #[serde(default)]
    pub folders: Option<Vec<FolderParams>>,
    /// The keys the settings don't hold, by variable name; one the settings
    /// do hold may be replaced (revision 62).
    #[serde(default)]
    pub secrets: Option<std::collections::HashMap<String, String>>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportResultView {
    pub key: String,
    /// The connector made; null when the import failed.
    pub connector_id: Option<String>,
    pub error: Option<ProblemView>,
    /// Why it couldn't connect at once; the connector is kept.
    pub validation_error: Option<ProblemView>,
    /// The agents whose settings it was taken out of, when asked.
    pub removed_from: Option<Vec<String>>,
    /// Why taking it out of an agent's settings failed. The import stands.
    pub removal_error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ImportApplyResult {
    pub results: Vec<ImportResultView>,
}

fn import_failed(key: String, code: &str, message: impl Into<String>) -> ImportResultView {
    ImportResultView {
        key,
        connector_id: None,
        error: Some(ProblemView {
            code: code.into(),
            message: message.into(),
        }),
        validation_error: None,
        removed_from: None,
        removal_error: None,
    }
}

/// `connector.import.apply {imports: [{key, label?, remove_from_agents?}]}` →
/// `{results}`. Reads the agents' files again and finds each `key` there, so a
/// client names a server and never sends an address or a key. Each is added
/// as `trust: user`, from `agent:<agent>`, like one added by address (`label`
/// is `Default` when left out; nothing is granted to any session); a literal
/// key goes to the keychain. Each import stands alone: one failing (`error`)
/// doesn't stop the rest. With `remove_from_agents` the server is then taken
/// out of each agent's settings that had it, and only that server; if that
/// fails the connector stays and `removal_error` says why. Only on the Host.
pub async fn connector_import_apply(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<ImportApplyParams>,
) -> ZResult<ImportApplyResult> {
    import_host_only(principal)?;
    if p.imports.is_empty() || p.imports.len() > MAX_IMPORTS {
        return Err(ZwiimError::invalid_input(format!(
            "Import 1 to {MAX_IMPORTS} servers at a time"
        )));
    }
    let read = read_agents(&state).await?;
    let connectors = state.connectors().await;
    let mut done = std::collections::HashSet::new();
    let mut results = Vec::new();
    for item in p.imports {
        let key = item.key.clone();
        let Some(found) = read.find(&key) else {
            results.push(import_failed(
                key,
                "not_found",
                "That server isn't in your agents' settings any more",
            ));
            continue;
        };
        if !found.candidate.importable {
            let reason = found
                .candidate
                .reason
                .clone()
                .unwrap_or_else(|| "Zwiim can't import that server".into());
            results.push(import_failed(key, "not_importable", reason));
            continue;
        }
        // Two servers at one address in one import would be one connector twice.
        if found
            .address
            .as_ref()
            .is_some_and(|address| !done.insert(address.clone()))
        {
            results.push(import_failed(
                key,
                "not_importable",
                "Another server in this import has the same address",
            ));
            continue;
        }
        let created = if let Some(local) = &found.local {
            import_local(&state, found, local, &item).await
        } else if let Some(plan) = &found.plan {
            if item.version.is_some() || item.folders.is_some() || item.secrets.is_some() {
                Err(ZwiimError::invalid_input(
                    "Versions, folders and keys are for a local server",
                ))
            } else {
                connectors
                    .create_imported(
                        plan.server.clone(),
                        &found.source_ref(),
                        item.label.as_deref().unwrap_or(DEFAULT_LABEL),
                        plan.secret.as_ref().map(import::Secret::expose),
                    )
                    .await
                    .map_err(create_error)
            }
        } else {
            Err(ZwiimError::invalid_input("Zwiim can't import that server"))
        };
        let created = match created {
            Ok(created) => created,
            Err(e) => {
                results.push(import_failed(key, e.code, e.message));
                continue;
            }
        };
        let (removed_from, removal_error) = if item.remove_from_agents {
            match tokio::task::spawn_blocking({
                let (server_id, agents) = (found.server_id.clone(), found.agents.clone());
                move || import::remove(&server_id, &agents)
            })
            .await
            {
                Ok(removal) => (Some(removal.removed_from), removal.error),
                Err(e) => {
                    tracing::warn!("[connectors] removing an imported server failed: {e}");
                    (
                        Some(Vec::new()),
                        Some("Couldn't change the agents' settings".to_string()),
                    )
                }
            }
        } else {
            (None, None)
        };
        results.push(ImportResultView {
            key,
            connector_id: Some(created.id),
            error: None,
            validation_error: created.validation.err().map(|e| validate_error(e).into()),
            removed_from,
            removal_error,
        });
    }
    Ok(Json(ImportApplyResult { results }))
}

// ── local connectors (revision 62) ───────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageResolveParams {
    #[serde(rename = "type")]
    pub kind: PackageType,
    pub name: String,
    /// An exact version; the latest when left out.
    #[serde(default)]
    pub version: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PackageResolveResult {
    /// The version looked up (the pin's hashes stay in the Host).
    pub package: PackageView,
    /// The commands the package offers, to pick from. For a PyPI package, one
    /// named like it: the registry doesn't list a release's commands.
    pub bins: Vec<String>,
    pub description: Option<String>,
}

/// `connector.package.resolve {type, name, version?}` →
/// `{package, bins, description}`: looks the package up in npm or PyPI, so a
/// form can show the version it would add. `not_found` for no such package or
/// version, `package_unsupported` for a PyPI package with no wheel,
/// `package_unavailable` when the registry can't be reached,
/// `stdio_requires_sandbox` where local connectors aren't offered. Paired
/// devices may ask: it changes nothing.
pub async fn connector_package_resolve(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<PackageResolveParams>,
) -> ZResult<PackageResolveResult> {
    let name = p.name.trim();
    if name.is_empty() || name.len() > 214 {
        return Err(ZwiimError::invalid_input("Name a package"));
    }
    let local = local_host(&state).await?;
    let resolved = local
        .resolve(p.kind.into(), name, p.version.as_deref().map(str::trim))
        .await
        .map_err(package_error)?;
    Ok(Json(PackageResolveResult {
        package: package_view(&resolved.package),
        bins: resolved.bins,
        description: resolved.description,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FoldersSetParams {
    pub connector_id: String,
    pub folders: Vec<FolderParams>,
}

/// `connector.folders.set {connector_id, folders: [{name, path?, write?}]}` →
/// `{connector}`: the folders the user approves for the connector's slots,
/// replacing what it had (a slot left out, or with no `path`, is no longer
/// approved). Each path is made absolute and its links resolved; the disk, the
/// user's home folder, keys, system files and Zwiim's own data are refused
/// with `invalid_input` and the reason. Running servers keep the folders they
/// started with; validate the connector to start it afresh. Only on the Host
/// itself: it decides what a program may read.
pub async fn connector_folders_set(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<FoldersSetParams>,
) -> ZResult<ConnectorResult> {
    host_only(principal)?;
    let connector = store::connector(&state.db.conn, &p.connector_id)
        .await
        .map_err(internal)?
        .ok_or_else(not_found)?;
    if matches!(
        connector.status,
        store::ConnectorStatus::Revoking | store::ConnectorStatus::Revoked
    ) {
        return Err(ZwiimError::new(
            StatusCode::CONFLICT,
            "connector_unavailable",
            format!("The connector is {}", connector.status),
        ));
    }
    let definition = store::definition(&state.db.conn, &connector.definition_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| internal("a connector's definition is gone"))?;
    if !matches!(definition.runtime, Runtime::McpStdio(_)) {
        return Err(ZwiimError::invalid_input(
            "Only a local connector has folders",
        ));
    }
    let choices = local_choices(Some(&p.folders), None)?;
    let mut approved: Vec<(String, PathBuf, bool)> = Vec::new();
    for choice in &choices.folders {
        if !definition
            .security
            .filesystem
            .iter()
            .any(|slot| slot.name == choice.name)
        {
            return Err(ZwiimError::invalid_input(format!(
                "The server has no folder named {:?}",
                choice.name
            )));
        }
        if approved.iter().any(|(name, _, _)| name == &choice.name) {
            return Err(ZwiimError::invalid_input(format!(
                "{:?} is chosen twice",
                choice.name
            )));
        }
        if let Some(path) = &choice.path {
            let path =
                approve_folder(path).map_err(|e| ZwiimError::invalid_input(e.to_string()))?;
            approved.push((choice.name.clone(), path, choice.write));
        }
    }
    store::set_folders(&state.db.conn, &p.connector_id, &approved)
        .await
        .map_err(internal)?;
    state.connectors().await.announce(&p.connector_id);
    Ok(Json(ConnectorResult {
        connector: view_of(&state, &p.connector_id).await?,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EndpointParams {
    pub connector_id: String,
    pub origin: String,
}

/// An origin changed for a local connector: refused as `invalid_input` when it
/// isn't one the connector may be given.
async fn endpoint_change(
    state: &AppState,
    p: EndpointParams,
    allow: bool,
) -> ZResult<ConnectorResult> {
    let connectors = state.connectors().await;
    let changed = if allow {
        connectors.allow_endpoint(&p.connector_id, &p.origin).await
    } else {
        connectors
            .remove_allowed_endpoint(&p.connector_id, &p.origin)
            .await
    };
    match changed {
        Ok(()) => {}
        Err(StoreError::ConnectorNotFound(_)) => return Err(not_found()),
        Err(StoreError::Definition(e)) => return Err(ZwiimError::invalid_input(e.to_string())),
        Err(e) => return Err(internal(e)),
    }
    Ok(Json(ConnectorResult {
        connector: view_of(state, &p.connector_id).await?,
    }))
}

/// `connector.endpoint.allow {connector_id, origin}` → `{connector}`: lets a
/// local connector's server, or a connector's MCP Apps, reach `origin` (a refused one from its
/// `blocked_hosts`), from its next connection on, without credentials. The
/// origin leaves `blocked_hosts` and is listed in `allowed_hosts`. A remote
/// connector's is for its MCP Apps alone: its server's own requests never go
/// there. Only on the Host itself: it
/// decides where a program may connect.
pub async fn connector_endpoint_allow(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<EndpointParams>,
) -> ZResult<ConnectorResult> {
    host_only(principal)?;
    endpoint_change(&state, p, true).await
}

/// `connector.endpoint.remove {connector_id, origin}` → `{connector}`: takes
/// back an origin `connector.endpoint.allow` allowed; one the definition lists
/// stays. Only on the Host itself.
pub async fn connector_endpoint_remove(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<EndpointParams>,
) -> ZResult<ConnectorResult> {
    host_only(principal)?;
    endpoint_change(&state, p, false).await
}

/// A runtime a local connector runs on: Node for npm packages, uv for PyPI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeView {
    /// `ready`, `missing`, `installing` (downloading for Zwiim) or `paused`
    /// (the download stopped; install again to resume).
    pub state: String,
    /// The version in use, when `ready`.
    pub version: Option<String>,
    /// `user` (the computer's own) or `zwiim` (Zwiim's private copy), when
    /// `ready`.
    pub source: Option<String>,
    /// What it needs, e.g. `Node 22.21 or later`, when `missing`.
    pub need: Option<String>,
    /// The user's version when it is too old, when `missing`.
    pub found: Option<String>,
    /// Bytes downloaded, when `installing` or `paused`.
    pub done: Option<u64>,
    /// Bytes to download, when known.
    pub total: Option<u64>,
    /// Why the last install failed, when `missing`.
    pub error: Option<String>,
}

pub fn runtime_view(kind: RuntimeKind, report: RuntimeReport) -> RuntimeView {
    let mut view = RuntimeView {
        state: String::new(),
        version: None,
        source: None,
        need: None,
        found: None,
        done: None,
        total: None,
        error: report.error,
    };
    match report.state {
        RuntimeState::Ready(found) => {
            view.state = "ready".into();
            view.version = Some(found.version.to_string());
            view.source = Some(if found.private { "zwiim" } else { "user" }.into());
        }
        RuntimeState::Missing { need, found } => {
            view.state = "missing".into();
            view.need = Some(need);
            view.found = found;
        }
        RuntimeState::Installing { done, total } => {
            view.state = "installing".into();
            view.need = Some(kind.need().into());
            (view.done, view.total) = (Some(done), total);
        }
        RuntimeState::Paused { done, total } => {
            view.state = "paused".into();
            view.need = Some(kind.need().into());
            (view.done, view.total) = (Some(done), total);
        }
    }
    view
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuntimeStatusParams {}

#[derive(Debug, Serialize, Deserialize)]
pub struct RuntimeStatusResult {
    /// Whether this Host runs local connectors at all.
    pub supported: bool,
    /// Why not, when it doesn't.
    pub reason: Option<String>,
    pub node: RuntimeView,
    pub uv: RuntimeView,
}

/// `connector.runtime.status {}` → `{supported, reason, node, uv}`: the
/// runtimes local connectors run on, the computer's own when new enough, else
/// Zwiim's private copy if it has installed one. Paired devices may ask.
pub async fn connector_runtime_status(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(_): ZJson<RuntimeStatusParams>,
) -> ZResult<RuntimeStatusResult> {
    let local = state.connectors().await.local();
    let report = |kind: RuntimeKind| {
        let local = local.clone();
        async move {
            match local {
                Some(local) => runtime_view(kind, local.runtime_report(kind).await),
                None => runtime_view(
                    kind,
                    RuntimeReport {
                        state: RuntimeState::Missing {
                            need: kind.need().into(),
                            found: None,
                        },
                        error: None,
                    },
                ),
            }
        }
    };
    Ok(Json(RuntimeStatusResult {
        supported: local.is_some(),
        reason: seatbelt::supported().err().map(|why| why.0.to_string()),
        node: report(RuntimeKind::Node).await,
        uv: report(RuntimeKind::Uv).await,
    }))
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeName {
    Node,
    Uv,
}

impl From<RuntimeName> for RuntimeKind {
    fn from(name: RuntimeName) -> Self {
        match name {
            RuntimeName::Node => RuntimeKind::Node,
            RuntimeName::Uv => RuntimeKind::Uv,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuntimeInstallParams {
    pub runtime: RuntimeName,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RuntimeInstallResult {
    pub runtime: String,
    pub state: RuntimeView,
}

/// `connector.runtime.install {runtime: "node" | "uv"}` →
/// `{runtime, state}`: starts downloading Zwiim's own pinned copy, checked
/// against its hash, into Zwiim's data folder; or continues a `paused`
/// download. It answers at once (`state` is `installing`); progress and the
/// end come as `connector.runtime.updated {runtime, state}` on the host feed.
/// Nothing starts for a runtime that is `ready` or already `installing`. Only
/// on the Host itself: it downloads software onto the computer.
pub async fn connector_runtime_install(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<RuntimeInstallParams>,
) -> ZResult<RuntimeInstallResult> {
    host_only(principal)?;
    let local = local_host(&state).await?;
    let kind = RuntimeKind::from(p.runtime);
    let report = local.start_runtime_install(kind).await;
    Ok(Json(RuntimeInstallResult {
        runtime: kind.name().into(),
        state: runtime_view(kind, report),
    }))
}

// ── connector.validate ───────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectorParams {
    pub connector_id: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ValidateResult {
    pub connector: ConnectorView,
    pub changes: ChangesView,
}

/// `connector.validate {connector_id}` → `{connector, changes}`.
/// Connects afresh and lists the server's tools.
pub async fn connector_validate(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ConnectorParams>,
) -> ZResult<ValidateResult> {
    let changes = state
        .connectors()
        .await
        .validate(&p.connector_id)
        .await
        .map_err(validate_error)?;
    Ok(Json(ValidateResult {
        connector: view_of(&state, &p.connector_id).await?,
        changes: changes.into(),
    }))
}

// ── connector.set_secret ─────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetSecretParams {
    pub connector_id: String,
    pub secret: String,
    /// Which key to replace, by its name in `local.keys`; a connector with
    /// one key needs none.
    #[serde(default)]
    pub field: Option<String>,
}

/// `connector.set_secret {connector_id, secret, field?}` →
/// `{connector, validation_error}`, like `connector.create`. Replaces a
/// wrong, expired or rotated key and connects again; the connector, its
/// label and tools are kept. `field` picks one of a local connector's keys;
/// the others stay. Only on the Host itself.
pub async fn connector_set_secret(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<SetSecretParams>,
) -> ZResult<CreateResult> {
    host_only(principal)?;
    let connectors = state.connectors().await;
    connectors
        .set_secret(&p.connector_id, &p.secret, p.field.as_deref())
        .await
        .map_err(validate_error)?;
    let validation_error = connectors
        .validate(&p.connector_id)
        .await
        .err()
        .map(|e| validate_error(e).into());
    Ok(Json(CreateResult {
        connector: view_of(&state, &p.connector_id).await?,
        validation_error,
    }))
}

// ── connector.revoke ─────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct ConnectorResult {
    pub connector: ConnectorView,
}

/// `connector.revoke {connector_id}` → `{connector}`. The connector is
/// unusable at once; one still `revoking` waits for the keychain to delete
/// its key, and revoking it again retries.
pub async fn connector_revoke(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ConnectorParams>,
) -> ZResult<ConnectorResult> {
    match state.connectors().await.revoke(&p.connector_id).await {
        Ok(()) | Err(RevokeError::WaitingForStore(_) | RevokeError::WaitingForFiles(_)) => {}
        Err(RevokeError::NotFound(_)) => return Err(not_found()),
        Err(RevokeError::Store(e)) => return Err(internal(e)),
    }
    Ok(Json(ConnectorResult {
        connector: view_of(&state, &p.connector_id).await?,
    }))
}

// ── connector.sign_in ────────────────────────────────────────────────────

/// A client the user registered with the sign-in server by hand.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientParams {
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SignInStartParams {
    pub connector_id: String,
    /// For a sign-in server that registers no client by itself
    /// (`oauth_client_needed`).
    #[serde(default)]
    pub client: Option<ClientParams>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SignInResult {
    /// The address to open in a browser on the Host's computer.
    pub authorize_url: String,
    pub issuer: String,
    /// Every origin the sign-in contacts, each once.
    pub origins: Vec<String>,
    /// When the Host stops waiting for the browser (RFC 3339).
    pub expires_at: String,
}

/// Sign-in is finished in a browser on the Host's own computer.
fn sign_in_host_only(principal: Option<Extension<Principal>>) -> Result<(), ZwiimError> {
    match principal {
        Some(Extension(Principal::Device(_))) => Err(ZwiimError::permission_denied(
            "Sign in on the Host's computer",
        )),
        _ => Ok(()),
    }
}

/// `connector.sign_in.start {connector_id, client?: {client_id,
/// client_secret?}}` → `{authorize_url, issuer, origins, expires_at}`. The
/// client opens `authorize_url` on the Host's computer; the connector goes
/// `active` when the browser finishes, or its `error` says why not (watch
/// `connector.updated`). A connector added with no key signs in too, and is
/// an OAuth connector from then on; one that takes a key doesn't. Starting
/// again ends the earlier sign-in. Only on the Host itself.
pub async fn connector_sign_in_start(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<SignInStartParams>,
) -> ZResult<SignInResult> {
    sign_in_host_only(principal)?;
    let manual = match p.client {
        Some(client) if client.client_id.trim().is_empty() => {
            return Err(ZwiimError::invalid_input("Enter the client ID"));
        }
        Some(client) => Some(ManualClient {
            client_id: client.client_id.trim().to_string(),
            client_secret: client.client_secret.filter(|secret| !secret.is_empty()),
        }),
        None => None,
    };
    let started = state
        .connectors()
        .await
        .sign_in_start(&p.connector_id, manual)
        .await
        .map_err(sign_in_error)?;
    Ok(Json(SignInResult {
        authorize_url: started.authorize_url,
        issuer: started.issuer,
        origins: started.origins,
        expires_at: started.expires_at.to_rfc3339(),
    }))
}

/// `connector.sign_in.cancel {connector_id}` → `{}`. Ends the sign-in that
/// waits for a browser and closes its listener; none waiting is fine. Only on
/// the Host itself.
pub async fn connector_sign_in_cancel(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<ConnectorParams>,
) -> ZResult<Empty> {
    sign_in_host_only(principal)?;
    store::connector(&state.db.conn, &p.connector_id)
        .await
        .map_err(internal)?
        .ok_or_else(not_found)?;
    state
        .connectors()
        .await
        .sign_in_cancel(&p.connector_id)
        .await;
    Ok(Json(Empty {}))
}

// ── connector.tools ──────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct ToolsResult {
    pub tools: Vec<ToolView>,
}

/// `connector.tools {connector_id}` → `{tools}`: what its server listed at
/// the last validation, by name.
pub async fn connector_tools(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ConnectorParams>,
) -> ZResult<ToolsResult> {
    store::connector(&state.db.conn, &p.connector_id)
        .await
        .map_err(internal)?
        .ok_or_else(not_found)?;
    Ok(Json(ToolsResult {
        tools: tools_of(&state, &p.connector_id).await?,
    }))
}

async fn tools_of(state: &AppState, id: &str) -> Result<Vec<ToolView>, ZwiimError> {
    // The agents' tools: an app-only one is its app's, with no switch.
    let tools = store::listed(&state.db.conn, id).await.map_err(internal)?;
    Ok(tools
        .into_iter()
        .filter(|t| t.tool.for_agents())
        .map(ToolView::from)
        .collect())
}

// ── tool switches ────────────────────────────────────────────────────────

/// Who may change which tools agents see: only the Host's own computer.
fn switches_host_only(principal: Option<Extension<Principal>>) -> Result<(), ZwiimError> {
    match principal {
        Some(Extension(Principal::Device(_))) => Err(ZwiimError::permission_denied(
            "Connector switches and limits are changed on the Host's computer",
        )),
        _ => Ok(()),
    }
}

fn switch_error(e: StoreError) -> ZwiimError {
    match e {
        StoreError::ConnectorNotFound(_) => not_found(),
        StoreError::ToolNotFound(tool) => {
            ZwiimError::not_found(format!("The connector lists no tool {tool:?}"))
        }
        StoreError::OverBudget {
            needs,
            left,
            budget,
        } => {
            let mut e = ZwiimError::new(
                StatusCode::CONFLICT,
                "over_budget",
                format!(
                    "This tool needs about {needs} of the connector's {budget}; {left} are \
                     left. Turn another tool off or raise the limit"
                ),
            );
            e.details = Some(serde_json::json!({
                "needs": needs, "left": left, "tool_budget": budget,
            }));
            e
        }
        StoreError::BudgetBelowUse { used } => {
            let mut e = ZwiimError::new(
                StatusCode::CONFLICT,
                "over_budget",
                format!("Its tools that are on take about {used}; turn some off first"),
            );
            e.details = Some(serde_json::json!({ "used": used }));
            e
        }
        StoreError::BudgetOutOfRange(_) => ZwiimError::invalid_input(format!(
            "A connector's tool limit is {} to {}",
            budget::MIN,
            budget::MAX
        )),
        e => internal(e),
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolSetEnabledParams {
    pub connector_id: String,
    pub tool: String,
    pub enabled: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ToolSwitchResult {
    pub connector: ConnectorView,
    pub tools: Vec<ToolView>,
}

/// `connector.tool.set_enabled {connector_id, tool, enabled}` →
/// `{connector, tools}`. Turning a tool on that doesn't fit in what the
/// connector's limit leaves is refused (`over_budget`).
pub async fn connector_tool_set_enabled(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<ToolSetEnabledParams>,
) -> ZResult<ToolSwitchResult> {
    switches_host_only(principal)?;
    store::set_tool_enabled(&state.db.conn, &p.connector_id, &p.tool, p.enabled)
        .await
        .map_err(switch_error)?;
    state.connectors().await.exposure_changed();
    Ok(Json(ToolSwitchResult {
        connector: view_of(&state, &p.connector_id).await?,
        tools: tools_of(&state, &p.connector_id).await?,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetEnabledParams {
    pub connector_id: String,
    pub enabled: bool,
}

/// `connector.set_enabled {connector_id, enabled}` → `{connector}`. One that
/// is off keeps its key, tools and grants; agents are shown none of its
/// tools and its calls are refused.
pub async fn connector_set_enabled(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<SetEnabledParams>,
) -> ZResult<ConnectorResult> {
    switches_host_only(principal)?;
    let connector = store::set_enabled(&state.db.conn, &p.connector_id, p.enabled)
        .await
        .map_err(switch_error)?;
    state.connectors().await.exposure_changed();
    Ok(Json(ConnectorResult {
        connector: view(&state, connector).await?,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolBudgetSetParams {
    pub connector_id: String,
    pub tool_budget: u32,
}

/// `connector.tool_budget.set {connector_id, tool_budget}` → `{connector}`.
/// Refused outside 1,000 to 100,000 (`invalid_input`), or below what its
/// tools that are on take (`over_budget`).
pub async fn connector_tool_budget_set(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<ToolBudgetSetParams>,
) -> ZResult<ConnectorResult> {
    switches_host_only(principal)?;
    let connector = store::set_tool_budget(&state.db.conn, &p.connector_id, p.tool_budget)
        .await
        .map_err(switch_error)?;
    Ok(Json(ConnectorResult {
        connector: view(&state, connector).await?,
    }))
}

// ── grants ────────────────────────────────────────────────────────────────

/// One grant: which sessions may use the connector, and how its tools are
/// treated there.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrantView {
    pub grant_id: i32,
    /// A root workspace; null for every workspace.
    pub workspace_id: Option<String>,
    /// One agent; null for any.
    pub agent: Option<AgentType>,
    /// `ask` or `deny`, for tools with no row.
    pub default_policy: Fallback,
    /// `ask` or `deny`, for tools first seen after the grant was made.
    pub new_tools: Fallback,
    pub created_at: String,
    pub tools: Vec<ToolPolicyView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolPolicyView {
    pub name: String,
    pub policy: ToolPolicy,
    /// An `allow` given for an earlier version of the tool, or for a tool
    /// no longer listed: it asks again.
    pub changed: bool,
}

async fn grant_view(state: &AppState, grant: Grant) -> Result<GrantView, ZwiimError> {
    let current: std::collections::HashMap<String, String> =
        store::tools(&state.db.conn, &grant.connector_id)
            .await
            .map_err(internal)?
            .into_iter()
            .map(|tool| {
                let hash = tool.hash();
                (tool.name, hash)
            })
            .collect();
    Ok(GrantView {
        grant_id: grant.id,
        workspace_id: grant.scope.workspace_id,
        agent: grant
            .scope
            .agent
            .map(|agent| serde_json::from_value(serde_json::Value::String(agent)))
            .transpose()
            .map_err(internal)?,
        default_policy: grant.default_policy,
        new_tools: grant.new_tools,
        created_at: grant.created_at.to_rfc3339(),
        tools: grant
            .tools
            .into_iter()
            .map(|row| ToolPolicyView {
                changed: row.policy == ToolPolicy::Allow
                    && current.get(&row.tool) != row.schema_hash.as_ref(),
                name: row.tool,
                policy: row.policy,
            })
            .collect(),
    })
}

fn grant_error(e: GrantError) -> ZwiimError {
    match e {
        GrantError::ConnectorNotFound(_) => not_found(),
        GrantError::GrantNotFound(_) => ZwiimError::not_found("No such grant"),
        GrantError::ToolNotFound(tool) => {
            ZwiimError::not_found(format!("The connector lists no tool {tool:?}"))
        }
        e @ (GrantError::Corrupt(_) | GrantError::Db(_)) => internal(e),
    }
}

/// Who may change what agents can do: only the Host's own computer.
fn grants_host_only(principal: Option<Extension<Principal>>) -> Result<(), ZwiimError> {
    match principal {
        Some(Extension(Principal::Device(_))) => Err(ZwiimError::permission_denied(
            "Grants are changed on the Host's computer",
        )),
        _ => Ok(()),
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GrantsResult {
    pub grants: Vec<GrantView>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GrantResult {
    pub grant: GrantView,
}

/// `connector.grant.list {connector_id}` → `{grants}`.
pub async fn connector_grant_list(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ConnectorParams>,
) -> ZResult<GrantsResult> {
    let mut views = Vec::new();
    store::connector(&state.db.conn, &p.connector_id)
        .await
        .map_err(internal)?
        .ok_or_else(not_found)?;
    for grant in grants::grants(&state.db.conn, &p.connector_id)
        .await
        .map_err(grant_error)?
    {
        views.push(grant_view(&state, grant).await?);
    }
    Ok(Json(GrantsResult { grants: views }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GrantSetParams {
    pub connector_id: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub agent: Option<AgentType>,
    pub default_policy: Fallback,
    pub new_tools: Fallback,
}

/// `connector.grant.set {connector_id, workspace_id?, agent?,
/// default_policy, new_tools}` → `{grant}`: grants the connector to that
/// scope, or changes the scope's grant, keeping its tool rows. A workspace
/// must be a root workspace; its worktrees go with it.
pub async fn connector_grant_set(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<GrantSetParams>,
) -> ZResult<GrantResult> {
    grants_host_only(principal)?;
    if let Some(workspace_id) = &p.workspace_id {
        crate::workspace::root_path(&state.db.conn, workspace_id).await?;
    }
    let agent = p
        .agent
        .map(|agent| match serde_json::to_value(agent) {
            Ok(serde_json::Value::String(name)) => Ok(name),
            _ => Err(internal("an agent type isn't a name")),
        })
        .transpose()?;
    let scope = Scope {
        workspace_id: p.workspace_id,
        agent,
    };
    let grant = grants::set_grant(
        &state.db.conn,
        &p.connector_id,
        scope,
        p.default_policy,
        p.new_tools,
    )
    .await
    .map_err(grant_error)?;
    state.connectors().await.exposure_changed();
    Ok(Json(GrantResult {
        grant: grant_view(&state, grant).await?,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GrantParams {
    pub grant_id: i32,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Empty {}

/// `connector.grant.remove {grant_id}` → `{}`. Sessions in its scope stop
/// being able to use the connector.
pub async fn connector_grant_remove(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<GrantParams>,
) -> ZResult<Empty> {
    grants_host_only(principal)?;
    grants::remove_grant(&state.db.conn, p.grant_id)
        .await
        .map_err(grant_error)?;
    state.connectors().await.exposure_changed();
    Ok(Json(Empty {}))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolPolicySetParams {
    pub grant_id: i32,
    pub tool: String,
    /// `allow`, `ask` or `deny`; null removes the row.
    pub policy: Option<ToolPolicy>,
}

/// `connector.tool_policy.set {grant_id, tool, policy}` → `{grant}`. An
/// `allow` holds for the tool as it is listed now.
pub async fn connector_tool_policy_set(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<ToolPolicySetParams>,
) -> ZResult<GrantResult> {
    grants_host_only(principal)?;
    let grant = grants::set_tool_policy(&state.db.conn, p.grant_id, &p.tool, p.policy)
        .await
        .map_err(grant_error)?;
    state.connectors().await.exposure_changed();
    Ok(Json(GrantResult {
        grant: grant_view(&state, grant).await?,
    }))
}

/// `connector.grant.allow_all {grant_id}` → `{grant}`: allows every tool
/// the connector lists now, each as it is now. Denied tools stay denied.
pub async fn connector_grant_allow_all(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<GrantParams>,
) -> ZResult<GrantResult> {
    grants_host_only(principal)?;
    let grant = grants::allow_all(&state.db.conn, p.grant_id)
        .await
        .map_err(grant_error)?;
    state.connectors().await.exposure_changed();
    Ok(Json(GrantResult {
        grant: grant_view(&state, grant).await?,
    }))
}

// ── executions ────────────────────────────────────────────────────────────

/// One tool call an agent made through the connector. Its arguments are
/// never kept, only their top-level keys.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionView {
    pub execution_id: String,
    pub tool: String,
    /// `received`, `rejected`, `cancelled_before_dispatch`, `dispatched`,
    /// `succeeded`, `tool_error`, `failed` or `outcome_unknown`, and the
    /// approval states once approvals land.
    pub state: ExecutionState,
    /// Why it was rejected, or why its outcome is unknown.
    pub reason: Option<String>,
    /// What the agent was told, for a call that didn't succeed.
    pub detail: Option<String>,
    pub arg_keys: Vec<String>,
    pub received_at: String,
    /// When it reached the service; null if it never did.
    pub dispatched_at: Option<String>,
    pub finished_at: Option<String>,
    /// The service's round trip.
    pub upstream_ms: Option<i64>,
    /// The rest of the call's time in the Host.
    pub overhead_ms: Option<i64>,
}

impl From<Execution> for ExecutionView {
    fn from(e: Execution) -> Self {
        Self {
            execution_id: e.id,
            tool: e.tool_name,
            state: e.state,
            reason: e.reason,
            detail: e.detail.as_deref().map(super::events::scrub),
            arg_keys: e.arg_keys,
            received_at: e.received_at.to_rfc3339(),
            dispatched_at: e.dispatched_at.map(|t| t.to_rfc3339()),
            finished_at: e.finished_at.map(|t| t.to_rfc3339()),
            upstream_ms: e.upstream_ms,
            overhead_ms: e.overhead_ms,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExecutionsParams {
    pub connector_id: String,
    /// The `next_cursor` of the previous page.
    #[serde(default)]
    pub cursor: Option<String>,
    #[serde(default)]
    pub limit: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ExecutionsResult {
    pub executions: Vec<ExecutionView>,
    pub next_cursor: Option<String>,
}

const DEFAULT_PAGE: u64 = 50;
const MAX_PAGE: u64 = 200;

fn execution_error(e: ExecutionError) -> ZwiimError {
    internal(e)
}

/// `connector.executions {connector_id, cursor?, limit?}` →
/// `{executions, next_cursor}`: its calls, newest first.
pub async fn connector_executions(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ExecutionsParams>,
) -> ZResult<ExecutionsResult> {
    let conn = &state.db.conn;
    store::connector(conn, &p.connector_id)
        .await
        .map_err(internal)?
        .ok_or_else(not_found)?;
    if let Some(cursor) = &p.cursor {
        let known = executions::execution(conn, cursor)
            .await
            .map_err(execution_error)?
            .is_some_and(|e| e.connector_id == p.connector_id);
        if !known {
            return Err(ZwiimError::invalid_input("Unknown cursor"));
        }
    }
    let limit = p.limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE);
    // One extra row tells whether a next page exists.
    let mut page = executions::executions(conn, &p.connector_id, limit + 1, p.cursor.as_deref())
        .await
        .map_err(execution_error)?;
    let next_cursor = if page.len() as u64 > limit {
        page.truncate(limit as usize);
        page.last().map(|e| e.id.clone())
    } else {
        None
    };
    Ok(Json(ExecutionsResult {
        executions: page.into_iter().map(ExecutionView::from).collect(),
        next_cursor,
    }))
}

// ── approvals ─────────────────────────────────────────────────────────────

/// `session.respond {session_id, request_id, kind: "connector_approval",
/// answer: {decision, binding_hash}}`: the user's answer to a connector
/// call waiting in that session. `always` and `always_deny` change a grant,
/// so only the Host itself may give them.
pub async fn connector_respond(
    state: &Arc<AppState>,
    principal: Option<Extension<Principal>>,
    session_id: &str,
    approval_id: &str,
    decision: ApprovalAnswer,
    binding_hash: &str,
) -> Result<(), ZwiimError> {
    let decided_by = match &principal {
        Some(Extension(Principal::Device(device_id))) => format!("device:{device_id}"),
        _ => "host".to_string(),
    };
    if decision.changes_grant() {
        grants_host_only(principal)?;
    }
    let live =
        crate::session::live_connection_id(&state.db.conn, &state.connection_manager, session_id)
            .await?
            .ok_or_else(ZwiimError::session_not_live)?;
    state
        .connectors()
        .await
        .answer_approval(&live, approval_id, binding_hash, decision, &decided_by)
        .await
        .map_err(answer_error)
}

fn answer_error(e: AnswerError) -> ZwiimError {
    match e {
        AnswerError::NotFound => ZwiimError::not_found("No such request"),
        AnswerError::Mismatch => ZwiimError::new(
            StatusCode::CONFLICT,
            "approval_mismatch",
            "This answer is for another call",
        ),
        AnswerError::AlreadyResolved { status, decided_by } => {
            let mut e = ZwiimError::new(
                StatusCode::CONFLICT,
                "already_resolved",
                "This call was already answered",
            );
            // Who answered, without device ids: "Answered on another device".
            let by = decided_by.map(|by| if by == "host" { "host" } else { "device" });
            e.details = Some(serde_json::json!({ "status": status, "decided_by": by }));
            e
        }
        AnswerError::Expired => ZwiimError::new(
            StatusCode::CONFLICT,
            "approval_expired",
            "No one answered in time",
        ),
        AnswerError::Store(message) => internal(message),
    }
}

// ── connector.ui ─────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UiParams {
    pub instance_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UiBlockedParams {
    pub instance_id: String,
    /// What the app was refused: a URL or an origin.
    pub origin: String,
}

/// Apps show on the Host's computer only (spec §7, slice 5): a paired
/// device neither draws one, nor reports for it, nor calls for it.
fn on_the_host(principal: &Option<Extension<Principal>>) -> Result<(), ZwiimError> {
    match principal {
        Some(Extension(Principal::Device(_))) => Err(ZwiimError::permission_denied(
            "Apps run on the Host's computer",
        )),
        _ => Ok(()),
    }
}

/// `connector.ui.blocked {instance_id, origin}` → `{}`: the desktop saw app
/// `instance_id` refused `origin`. One the app declared and its connector
/// may not reach yet joins the connector's `blocked_hosts`, for the person
/// to allow; anything else is dropped, as allowing it couldn't help. Not
/// from a paired device.
pub async fn connector_ui_blocked(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<UiBlockedParams>,
) -> ZResult<serde_json::Value> {
    on_the_host(&principal)?;
    let conn = &state.db.conn;
    let (connector_id, csp) = crate::connectors::ui::declared(conn, &p.instance_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| ZwiimError::not_found("No such app"))?;
    let origins = crate::connectors::store::endpoint_origins(conn, &connector_id)
        .await
        .map_err(internal)?;
    if let Some(origin) = crate::connectors::ui::allowable(&csp, &origins, &p.origin) {
        state
            .connectors()
            .await
            .app_blocked(&connector_id, &origin)
            .await
            .map_err(internal)?;
    }
    Ok(Json(serde_json::json!({})))
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UiOpened {
    pub instance_id: String,
    pub session_id: String,
    pub connector_id: String,
    pub tool_name: String,
    pub resource_uri: String,
    pub html: String,
    pub input: serde_json::Value,
    pub result: serde_json::Value,
    /// The domains the app may reach: those its page declared that are its
    /// connector's own or that the person allowed (ADR 0002).
    pub csp: crate::connectors::upstream::UiCsp,
}

/// `connector.ui.open {instance_id}` → `{instance_id, session_id,
/// connector_id, tool_name, resource_uri, html, input, result, csp}`:
/// everything an MCP App shown in a chat needs to draw again, and the
/// domains it may reach. Not to a paired device.
pub async fn connector_ui_open(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<UiParams>,
) -> ZResult<UiOpened> {
    on_the_host(&principal)?;
    let conn = &state.db.conn;
    let app = crate::connectors::ui::open(conn, &p.instance_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| ZwiimError::not_found("No such app"))?;
    let session_id = public_session_id(conn, app.conversation_id)
        .await
        .ok_or_else(|| ZwiimError::not_found("No such app"))?;
    let origins = crate::connectors::store::endpoint_origins(conn, &app.connector_id)
        .await
        .map_err(internal)?;
    Ok(Json(UiOpened {
        csp: crate::connectors::ui::allowed_csp(&app.csp, &origins),
        instance_id: app.id,
        session_id,
        connector_id: app.connector_id,
        tool_name: app.tool_name,
        resource_uri: app.resource_uri,
        html: app.html,
        input: app.input,
        result: app.result,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UiCallParams {
    pub instance_id: String,
    /// `tools/call` or `resources/read`, as the app sent it.
    pub method: String,
    #[serde(default)]
    pub params: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct AppToolCall {
    name: String,
    #[serde(default)]
    arguments: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct AppRead {
    uri: String,
}

/// `connector.ui.call {instance_id, method, params}` → `{result}`: an MCP
/// App's `tools/call` or `resources/read`, to its own connector, answered
/// as MCP answers it. A tool call is decided as the agent's calls are, by
/// the chat's running session (`session_not_live` without one), and only
/// for tools the server shares with apps. A paired device shows no app, so
/// it makes none of their calls.
pub async fn connector_ui_call(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<UiCallParams>,
) -> ZResult<serde_json::Value> {
    on_the_host(&principal)?;
    let (conversation_id, connector_id) =
        crate::connectors::ui::owner(&state.db.conn, &p.instance_id)
            .await
            .map_err(internal)?
            .ok_or_else(|| ZwiimError::not_found("No such app"))?;
    let bad = |e: serde_json::Error| ZwiimError::invalid_input(format!("Bad {}: {e}", p.method));
    enum Call {
        Tool(AppToolCall),
        Read(AppRead),
    }
    let call = match p.method.as_str() {
        "tools/call" => Call::Tool(serde_json::from_value(p.params.clone()).map_err(bad)?),
        "resources/read" => Call::Read(serde_json::from_value(p.params.clone()).map_err(bad)?),
        other => {
            return Err(ZwiimError::invalid_request(format!(
                "An app can't send {other:?} to its connector"
            )))
        }
    };
    let session = crate::acp::connector_cards::ConnectorSessions::new(
        state.db.conn.clone(),
        state.connection_manager.clone_ref(),
    )
    .for_conversation(conversation_id)
    .await
    .ok_or_else(ZwiimError::session_not_live)?;
    let connectors = state.connectors().await;
    let result = match call {
        Call::Tool(t) => serde_json::to_value(
            connectors
                .call_from_app(&session, &connector_id, &t.name, t.arguments)
                .await,
        )
        .map_err(internal)?,
        Call::Read(r) => {
            let read = connectors
                .read_for_app(&session, &connector_id, &r.uri)
                .await
                .map_err(ZwiimError::invalid_input)?;
            serde_json::json!({ "contents": [{
                "uri": r.uri,
                "mimeType": read.mime_type,
                "text": read.text,
            }] })
        }
    };
    Ok(Json(serde_json::json!({ "result": result })))
}

/// The public id of conversation `conversation_id`'s session, if it has
/// one.
pub(crate) async fn public_session_id(
    conn: &sea_orm::DatabaseConnection,
    conversation_id: i32,
) -> Option<String> {
    use sea_orm::EntityTrait;
    crate::db::entities::conversation::Entity::find_by_id(conversation_id)
        .one(conn)
        .await
        .ok()
        .flatten()
        .and_then(|row| row.session_id)
}
