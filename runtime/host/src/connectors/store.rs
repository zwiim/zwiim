//! Connector records in the Host database: definitions, connectors, the
//! endpoints each connector may reach and each connector's tool snapshot. A
//! local connector also keeps its approved folders, the hosts it was refused
//! and its install lock here. Credentials are never here; they
//! live in the OS keychain.

use std::path::PathBuf;

use chrono::{DateTime, Utc};
use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DbErr, EntityTrait,
    QueryFilter, QueryOrder, Set, TransactionTrait,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use super::budget;
use super::definition::{
    Auth, ConnectorDefinition, DefinitionError, Endpoint, Purpose, Runtime, Trust,
};
use super::egress::{EndpointRule, NetworkClass};
use super::upstream::ToolDefinition;
use crate::db::entities::{
    connector, connector_blocked_host, connector_definition, connector_endpoint, connector_folder,
    connector_grant, connector_install, connector_tool, grant_tool_policy,
};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Definition(#[from] DefinitionError),
    #[error("no connector definition {0}")]
    DefinitionNotFound(String),
    #[error("no connector {0}")]
    ConnectorNotFound(String),
    #[error("a label is 1-40 characters")]
    InvalidLabel,
    #[error("this service already has a connector labelled {0:?}")]
    LabelTaken(String),
    #[error("a {from} connector can't become {to}")]
    InvalidTransition {
        from: ConnectorStatus,
        to: ConnectorStatus,
    },
    #[error("the connector lists no tool {0:?}")]
    ToolNotFound(String),
    #[error("this tool needs about {needs} of the connector's {budget}; {left} are left")]
    OverBudget { needs: u32, left: u32, budget: u32 },
    #[error("a connector's tool limit is {min}-{max}", min = budget::MIN, max = budget::MAX)]
    BudgetOutOfRange(u32),
    #[error("its tools that are on take about {used}; turn some off first")]
    BudgetBelowUse { used: u32 },
    #[error("stored connector data is unreadable: {0}")]
    Corrupt(String),
    #[error("database: {0}")]
    Db(#[from] DbErr),
}

/// Stores `definition`, replacing an earlier one with the same id. Only a
/// definition that passes [`ConnectorDefinition::validate`] is written.
pub async fn save_definition(
    conn: &impl ConnectionTrait,
    definition: &ConnectorDefinition,
) -> Result<(), StoreError> {
    definition.validate()?;
    let json = serde_json::to_string(definition)
        .map_err(|e| DefinitionError::Invalid(format!("can't encode the definition: {e}")))?;
    let now = Utc::now();
    let existing = connector_definition::Entity::find_by_id(definition.id.clone())
        .one(conn)
        .await?;
    let mut row = connector_definition::ActiveModel {
        id: Set(definition.id.clone()),
        zcd_version: Set(definition.zcd_version as i32),
        version: Set(definition.version.clone()),
        trust: Set(trust(definition.trust).into()),
        runtime_kind: Set(runtime_kind(&definition.runtime).into()),
        definition_json: Set(json),
        hash: Set(definition.hash()),
        created_at: Set(now),
        updated_at: Set(now),
    };
    match existing {
        Some(existing) => {
            row.created_at = Set(existing.created_at);
            row.update(conn).await?;
        }
        None => {
            row.insert(conn).await?;
        }
    }
    Ok(())
}

/// How stored definition `id` authenticates, read without validating the
/// rest, so a connector whose definition no longer passes the rules can
/// still have its secrets deleted.
pub async fn definition_auth(
    conn: &DatabaseConnection,
    id: &str,
) -> Result<Option<super::definition::Auth>, StoreError> {
    let Some(row) = connector_definition::Entity::find_by_id(id.to_string())
        .one(conn)
        .await?
    else {
        return Ok(None);
    };
    let record: serde_json::Value = serde_json::from_str(&row.definition_json)
        .map_err(|e| StoreError::Corrupt(format!("definition: {e}")))?;
    serde_json::from_value(record["auth"].clone())
        .map(Some)
        .map_err(|e| StoreError::Corrupt(format!("definition auth: {e}")))
}

/// The stored definition `id`, validated again on the way out: a record
/// written before a rule existed is refused, not used.
pub async fn definition(
    conn: &impl ConnectionTrait,
    id: &str,
) -> Result<Option<ConnectorDefinition>, StoreError> {
    let Some(row) = connector_definition::Entity::find_by_id(id.to_string())
        .one(conn)
        .await?
    else {
        return Ok(None);
    };
    Ok(Some(ConnectorDefinition::parse(&row.definition_json)?))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorStatus {
    /// Created; the first listing hasn't succeeded yet.
    Validating,
    Active,
    NeedsReauth,
    Error,
    /// Being revoked: unusable from the first step on (design r3 §4.4).
    Revoking,
    Revoked,
}

impl ConnectorStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Validating => "validating",
            Self::Active => "active",
            Self::NeedsReauth => "needs_reauth",
            Self::Error => "error",
            Self::Revoking => "revoking",
            Self::Revoked => "revoked",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        serde_json::from_value(serde_json::Value::String(value.into())).ok()
    }

    /// Revocation only moves forward: once it starts, the connector never
    /// becomes usable again.
    fn can_become(self, next: Self) -> bool {
        match self {
            Self::Revoking => next == Self::Revoked,
            Self::Revoked => false,
            _ => true,
        }
    }
}

impl std::fmt::Display for ConnectorStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Where a connector's credentials are kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialStore {
    Keychain,
    /// A headless Host's plaintext `tokens.json`; shown as unencrypted.
    File,
}

impl CredentialStore {
    fn as_str(self) -> &'static str {
        match self {
            Self::Keychain => "keychain",
            Self::File => "file",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Connector {
    pub id: String,
    pub definition_id: String,
    /// The definition hash the user confirmed when connecting.
    pub definition_hash: String,
    pub label: String,
    /// The MCP server name agents see, e.g. `linear_work`.
    pub slug: String,
    pub status: ConnectorStatus,
    pub store: CredentialStore,
    pub last_error: Option<String>,
    pub last_validated_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    /// The revocation steps finished so far, in order.
    pub revocation: Vec<RevocationStep>,
    /// The most its enabled tools may take, about, in token-equivalents.
    pub tool_budget: u32,
    /// The user's switch: off, agents are shown none of its tools and its
    /// calls are refused. Its key, tools and grants are kept.
    pub enabled: bool,
    /// The authorization server its OAuth tokens belong to, once it has
    /// signed in.
    pub oauth_issuer: Option<String>,
}

/// One step of revoking a connector (design r3 §4.4). Each is recorded once
/// done, so a revocation interrupted by a Host exit resumes after the last.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RevocationStep {
    /// Marked `revoking`: refused from here on.
    Blocked,
    /// Its live upstreams are closed.
    Stopped,
    /// The service was told, where it has a way to be (OAuth, later).
    UpstreamRevoked,
    /// Its secrets are gone from the credential store.
    SecretsDeleted,
    /// A local connector's files (install, session homes) are deleted.
    FilesWiped,
}

#[derive(Serialize, Deserialize)]
struct Revocation {
    done: Vec<RevocationStep>,
}

/// `connector_endpoint.source` of an origin the definition lists, of one a
/// sign-in found, and of one the user allowed a local server to reach.
const DEFINITION_SOURCE: &str = "definition";
const DISCOVERED_SOURCE: &str = "discovered";
const USER_SOURCE: &str = "user";
/// The most refused hosts kept per connector; a server that tries many
/// replaces the oldest.
const MAX_BLOCKED_HOSTS: usize = 100;

const MAX_LABEL: usize = 40;
const MAX_SLUG: usize = 32;

/// A new connector of the stored definition `definition_id`, in
/// `validating`, with the definition's endpoints as its own. The definition
/// is confirmed as it is now: its hash is recorded with the connector.
pub async fn create_connector(
    conn: &DatabaseConnection,
    definition_id: &str,
    label: &str,
    store: CredentialStore,
) -> Result<Connector, StoreError> {
    let definition = definition(conn, definition_id)
        .await?
        .ok_or_else(|| StoreError::DefinitionNotFound(definition_id.into()))?;
    let label = label.trim();
    if label.is_empty() || label.chars().count() > MAX_LABEL {
        return Err(StoreError::InvalidLabel);
    }
    let txn = conn.begin().await?;
    let taken = connector::Entity::find()
        .filter(connector::Column::DefinitionId.eq(definition_id))
        .filter(connector::Column::Label.eq(label))
        .one(&txn)
        .await?;
    if taken.is_some() {
        return Err(StoreError::LabelTaken(label.into()));
    }
    let base = slug(&format!("{} {label}", definition.display.name));
    let mut slug = base.clone();
    for n in 2.. {
        let used = connector::Entity::find()
            .filter(connector::Column::Slug.eq(&slug))
            .one(&txn)
            .await?;
        if used.is_none() {
            break;
        }
        let suffix = format!("_{n}");
        slug = format!("{}{suffix}", truncate(&base, MAX_SLUG - suffix.len()));
    }
    let now = Utc::now();
    let row = connector::ActiveModel {
        id: Set(uuid::Uuid::new_v4().simple().to_string()),
        definition_id: Set(definition_id.into()),
        definition_hash: Set(definition.hash()),
        label: Set(label.into()),
        slug: Set(slug),
        status: Set(ConnectorStatus::Validating.as_str().into()),
        store: Set(store.as_str().into()),
        revocation_json: Set(None),
        last_error: Set(None),
        last_validated_at: Set(None),
        created_at: Set(now),
        updated_at: Set(now),
        tool_budget: Set(budget::DEFAULT as i32),
        enabled: Set(true),
        oauth_issuer: Set(None),
    }
    .insert(&txn)
    .await?;
    for endpoint in &definition.security.endpoints {
        let origin = Url::parse(&endpoint.origin)
            .map(|url| url.origin().ascii_serialization())
            .map_err(|_| StoreError::Corrupt(format!("endpoint {:?}", endpoint.origin)))?;
        connector_endpoint::ActiveModel {
            connector_id: Set(row.id.clone()),
            origin: Set(origin),
            purpose: Set(name_of(&endpoint.purpose)?),
            credentials: Set(endpoint.credentials),
            network_class: Set(name_of(&definition.security.network_class)?),
            source: Set(DEFINITION_SOURCE.into()),
            confirmed_at: Set(now),
            ..Default::default()
        }
        .insert(&txn)
        .await?;
    }
    txn.commit().await?;
    to_connector(row)
}

pub async fn connector(
    conn: &DatabaseConnection,
    id: &str,
) -> Result<Option<Connector>, StoreError> {
    connector::Entity::find_by_id(id.to_string())
        .one(conn)
        .await?
        .map(to_connector)
        .transpose()
}

/// Every connector, oldest first.
pub async fn connectors(conn: &DatabaseConnection) -> Result<Vec<Connector>, StoreError> {
    connector::Entity::find()
        .order_by_asc(connector::Column::CreatedAt)
        .order_by_asc(connector::Column::Id)
        .all(conn)
        .await?
        .into_iter()
        .map(to_connector)
        .collect()
}

/// Deletes definition `definition_id` with its connectors, their endpoints
/// and tool snapshots. Only for undoing a connector that failed while it
/// was being created: nothing has used it yet.
pub async fn discard_definition(
    conn: &DatabaseConnection,
    definition_id: &str,
) -> Result<(), StoreError> {
    let txn = conn.begin().await?;
    connector::Entity::delete_many()
        .filter(connector::Column::DefinitionId.eq(definition_id))
        .exec(&txn)
        .await?;
    connector_definition::Entity::delete_by_id(definition_id.to_string())
        .exec(&txn)
        .await?;
    txn.commit().await?;
    Ok(())
}

/// Moves connector `id` to `status`. `last_error` must already be
/// redacted; it is cleared when the connector becomes active.
pub async fn set_status(
    conn: &DatabaseConnection,
    id: &str,
    status: ConnectorStatus,
    last_error: Option<&str>,
) -> Result<Connector, StoreError> {
    let current = connector(conn, id)
        .await?
        .ok_or_else(|| StoreError::ConnectorNotFound(id.into()))?;
    if !current.status.can_become(status) {
        return Err(StoreError::InvalidTransition {
            from: current.status,
            to: status,
        });
    }
    let now = Utc::now();
    let mut row = connector::ActiveModel {
        id: Set(id.into()),
        status: Set(status.as_str().into()),
        last_error: Set(last_error.map(str::to_string)),
        updated_at: Set(now),
        ..Default::default()
    };
    if status == ConnectorStatus::Active {
        row.last_validated_at = Set(Some(now));
    }
    to_connector(row.update(conn).await?)
}

/// The egress rules for connector `id`'s endpoints.
pub async fn endpoint_rules(
    conn: &DatabaseConnection,
    id: &str,
) -> Result<Vec<EndpointRule>, StoreError> {
    let rows = connector_endpoint::Entity::find()
        .filter(connector_endpoint::Column::ConnectorId.eq(id))
        .order_by_asc(connector_endpoint::Column::Id)
        .all(conn)
        .await?;
    rules_of(rows)
}

fn rules_of(rows: Vec<connector_endpoint::Model>) -> Result<Vec<EndpointRule>, StoreError> {
    rows.into_iter()
        .map(|row| {
            let class: NetworkClass = parse_name(&row.network_class)?;
            let _: Purpose = parse_name(&row.purpose)?;
            EndpointRule::new(&row.origin, row.credentials, class)
                .map_err(|e| StoreError::Corrupt(e.to_string()))
        })
        .collect()
}

/// Records the origins a sign-in found (`source = discovered`) as connector
/// `id`'s own, confirmed now, in place of any it found before. Each is
/// checked as a rule, in the connector's network class, before anything is
/// written. Only sign-in endpoints are taken, and one the definition already
/// lists is left as it is.
pub async fn save_discovered_endpoints(
    conn: &DatabaseConnection,
    id: &str,
    endpoints: &[Endpoint],
) -> Result<(), StoreError> {
    let txn = conn.begin().await?;
    connector_in(&txn, id).await?;
    let existing = connector_endpoint::Entity::find()
        .filter(connector_endpoint::Column::ConnectorId.eq(id))
        .all(&txn)
        .await?;
    let class = existing
        .iter()
        .find(|row| row.source == DEFINITION_SOURCE)
        .map(|row| parse_name::<NetworkClass>(&row.network_class))
        .transpose()?
        .ok_or_else(|| StoreError::Corrupt("a connector without endpoints".into()))?;
    let mut rows = Vec::new();
    for endpoint in endpoints {
        if !matches!(
            endpoint.purpose,
            Purpose::OauthMetadata | Purpose::Authorize | Purpose::OauthToken
        ) {
            return Err(
                DefinitionError::Invalid("discovery finds sign-in endpoints only".into()).into(),
            );
        }
        EndpointRule::new(&endpoint.origin, endpoint.credentials, class)
            .map_err(DefinitionError::Endpoint)?;
        let origin = Url::parse(&endpoint.origin)
            .map(|url| url.origin().ascii_serialization())
            .map_err(|_| StoreError::Corrupt(format!("endpoint {:?}", endpoint.origin)))?;
        let purpose = name_of(&endpoint.purpose)?;
        let listed =
            |row: &connector_endpoint::Model| row.origin == origin && row.purpose == purpose;
        let kept = existing
            .iter()
            .any(|row| row.source == DEFINITION_SOURCE && listed(row));
        if !kept && !rows.iter().any(|(o, p, _)| *o == origin && *p == purpose) {
            rows.push((origin, purpose, endpoint.credentials));
        }
    }
    connector_endpoint::Entity::delete_many()
        .filter(connector_endpoint::Column::ConnectorId.eq(id))
        .filter(connector_endpoint::Column::Source.eq(DISCOVERED_SOURCE))
        .exec(&txn)
        .await?;
    let now = Utc::now();
    for (origin, purpose, credentials) in rows {
        connector_endpoint::ActiveModel {
            connector_id: Set(id.into()),
            origin: Set(origin),
            purpose: Set(purpose),
            credentials: Set(credentials),
            network_class: Set(name_of(&class)?),
            source: Set(DISCOVERED_SOURCE.into()),
            confirmed_at: Set(now),
            ..Default::default()
        }
        .insert(&txn)
        .await?;
    }
    txn.commit().await?;
    Ok(())
}

/// What a new listing changed in a connector's snapshot, by tool name.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SnapshotChanges {
    /// New, or listed again after being removed.
    pub added: Vec<String>,
    /// Listed with a different hash.
    pub changed: Vec<String>,
    /// No longer listed.
    pub removed: Vec<String>,
}

impl SnapshotChanges {
    pub fn is_empty(&self) -> bool {
        self.added.is_empty() && self.changed.is_empty() && self.removed.is_empty()
    }
}

const TOOL_ACTIVE: &str = "active";
const TOOL_REMOVED: &str = "removed";

/// Records `tools` as connector `id`'s current listing, in one
/// transaction. A tool no longer listed stays as `removed`, so a grant
/// pinned to it isn't silently lost.
pub async fn save_tool_snapshot(
    conn: &DatabaseConnection,
    id: &str,
    tools: &[ToolDefinition],
) -> Result<SnapshotChanges, StoreError> {
    let txn = conn.begin().await?;
    let existing = connector_tool::Entity::find()
        .filter(connector_tool::Column::ConnectorId.eq(id))
        .all(&txn)
        .await?;
    let now = Utc::now();
    let mut changes = SnapshotChanges::default();
    // A connector's first listing starts with what fits on; any tool that
    // appears later starts off, for the user to turn on.
    let first_on = if existing.is_empty() {
        let row = connector::Entity::find_by_id(id.to_string())
            .one(&txn)
            .await?
            .ok_or_else(|| StoreError::ConnectorNotFound(id.into()))?;
        let budget = u32::try_from(row.tool_budget).unwrap_or(budget::DEFAULT);
        budget::first_on(tools, budget)
            .into_iter()
            .map(str::to_string)
            .collect()
    } else {
        Vec::new()
    };
    for tool in tools {
        let hash = tool.hash();
        let mut row = connector_tool::ActiveModel {
            connector_id: Set(id.into()),
            name: Set(tool.name.clone()),
            title: Set(tool.title.clone()),
            description: Set(tool.description.clone()),
            input_schema_json: Set(tool.input_schema.to_string()),
            output_schema_json: Set(tool.output_schema.as_ref().map(|v| v.to_string())),
            annotations_json: Set(tool.annotations.as_ref().map(|v| v.to_string())),
            // `null` for none: no ui_json at all is a row kept before
            // Zwiim read tools' apps.
            ui_json: Set(serde_json::to_string(&tool.ui).ok()),
            schema_hash: Set(hash.clone()),
            status: Set(TOOL_ACTIVE.into()),
            last_seen_at: Set(now),
            ..Default::default()
        };
        match existing.iter().find(|r| r.name == tool.name) {
            None => {
                row.first_seen_at = Set(now);
                row.enabled = Set(first_on.contains(&tool.name));
                row.insert(&txn).await?;
                changes.added.push(tool.name.clone());
            }
            Some(old) => {
                if old.status == TOOL_REMOVED {
                    changes.added.push(tool.name.clone());
                }
                // Kept before apps were read, so hashed without its app:
                // listed again with only that app, it is the same tool, and
                // the allows pinned to it move to its new hash.
                let before_apps = old.ui_json.is_none()
                    && old.schema_hash
                        == ToolDefinition {
                            ui: None,
                            ..tool.clone()
                        }
                        .hash();
                if before_apps && old.schema_hash != hash {
                    let grant_ids: Vec<i32> = connector_grant::Entity::find()
                        .filter(connector_grant::Column::ConnectorId.eq(id))
                        .all(&txn)
                        .await?
                        .into_iter()
                        .map(|g| g.id)
                        .collect();
                    grant_tool_policy::Entity::update_many()
                        .col_expr(
                            grant_tool_policy::Column::SchemaHash,
                            Expr::value(hash.clone()),
                        )
                        .filter(grant_tool_policy::Column::GrantId.is_in(grant_ids))
                        .filter(grant_tool_policy::Column::ToolName.eq(tool.name.as_str()))
                        .filter(grant_tool_policy::Column::SchemaHash.eq(old.schema_hash.as_str()))
                        .exec(&txn)
                        .await?;
                } else if old.schema_hash != hash {
                    row.changed_at = Set(Some(now));
                    if old.status != TOOL_REMOVED {
                        changes.changed.push(tool.name.clone());
                    }
                }
                row.id = Set(old.id);
                row.update(&txn).await?;
            }
        }
    }
    for old in &existing {
        if old.status != TOOL_REMOVED && !tools.iter().any(|t| t.name == old.name) {
            connector_tool::ActiveModel {
                id: Set(old.id),
                status: Set(TOOL_REMOVED.into()),
                ..Default::default()
            }
            .update(&txn)
            .await?;
            changes.removed.push(old.name.clone());
        }
    }
    txn.commit().await?;
    Ok(changes)
}

/// Connector `id`'s currently listed tools, by name.
pub async fn tools(conn: &DatabaseConnection, id: &str) -> Result<Vec<ToolDefinition>, StoreError> {
    Ok(listed(conn, id)
        .await?
        .into_iter()
        .map(|t| t.tool)
        .collect())
}

/// One tool a connector lists now, as the user set it.
#[derive(Clone, Debug, PartialEq)]
pub struct ListedTool {
    pub tool: ToolDefinition,
    pub first_seen_at: DateTime<Utc>,
    /// Agents are shown it.
    pub enabled: bool,
    /// About what it takes of an agent's context.
    pub estimate: u32,
}

/// Connector `id`'s currently listed tools, by name.
pub async fn listed(conn: &impl ConnectionTrait, id: &str) -> Result<Vec<ListedTool>, StoreError> {
    let rows = connector_tool::Entity::find()
        .filter(connector_tool::Column::ConnectorId.eq(id))
        .filter(connector_tool::Column::Status.eq(TOOL_ACTIVE))
        .order_by_asc(connector_tool::Column::Name)
        .all(conn)
        .await?;
    let json = |text: &str| {
        serde_json::from_str(text).map_err(|e| StoreError::Corrupt(format!("tool schema: {e}")))
    };
    rows.into_iter()
        .map(|row| {
            let tool = ToolDefinition {
                input_schema: json(&row.input_schema_json)?,
                output_schema: row.output_schema_json.as_deref().map(json).transpose()?,
                annotations: row.annotations_json.as_deref().map(json).transpose()?,
                ui: row
                    .ui_json
                    .as_deref()
                    .map(|text| {
                        serde_json::from_str::<Option<_>>(text)
                            .map_err(|e| StoreError::Corrupt(format!("tool app: {e}")))
                    })
                    .transpose()?
                    .flatten(),
                name: row.name,
                title: row.title,
                description: row.description,
            };
            Ok(ListedTool {
                estimate: budget::estimate(&tool),
                tool,
                first_seen_at: row.first_seen_at,
                enabled: row.enabled,
            })
        })
        .collect()
}

/// What connector `id`'s tools on for agents take together, about.
pub fn used(tools: &[ListedTool]) -> u32 {
    tools
        .iter()
        .filter(|t| t.enabled && t.tool.for_agents())
        .map(|t| t.estimate)
        .sum()
}

/// Turns connector `id`'s tool `tool` on or off for agents. Turning one on
/// is refused if it doesn't fit in what the connector's limit leaves.
pub async fn set_tool_enabled(
    conn: &DatabaseConnection,
    id: &str,
    tool: &str,
    enabled: bool,
) -> Result<(), StoreError> {
    let txn = conn.begin().await?;
    let budget = connector_in(&txn, id).await?.tool_budget;
    let tools = listed(&txn, id).await?;
    let target = tools
        .iter()
        .find(|t| t.tool.name == tool && t.tool.for_agents())
        .ok_or_else(|| StoreError::ToolNotFound(tool.into()))?;
    if enabled && !target.enabled {
        let left = budget.saturating_sub(used(&tools));
        if target.estimate > left {
            return Err(StoreError::OverBudget {
                needs: target.estimate,
                left,
                budget,
            });
        }
    }
    connector_tool::Entity::update_many()
        .col_expr(connector_tool::Column::Enabled, Expr::value(enabled))
        .filter(connector_tool::Column::ConnectorId.eq(id))
        .filter(connector_tool::Column::Name.eq(tool))
        .filter(connector_tool::Column::Status.eq(TOOL_ACTIVE))
        .exec(&txn)
        .await?;
    txn.commit().await?;
    Ok(())
}

/// Connector `id`, which must exist.
async fn connector_in(conn: &impl ConnectionTrait, id: &str) -> Result<Connector, StoreError> {
    connector::Entity::find_by_id(id.to_string())
        .one(conn)
        .await?
        .map(to_connector)
        .transpose()?
        .ok_or_else(|| StoreError::ConnectorNotFound(id.into()))
}

/// Sets connector `id`'s tool limit. Refused outside the allowed range, or
/// below what its enabled tools already take.
pub async fn set_tool_budget(
    conn: &DatabaseConnection,
    id: &str,
    tool_budget: u32,
) -> Result<Connector, StoreError> {
    if !(budget::MIN..=budget::MAX).contains(&tool_budget) {
        return Err(StoreError::BudgetOutOfRange(tool_budget));
    }
    let txn = conn.begin().await?;
    connector_in(&txn, id).await?;
    let used = used(&listed(&txn, id).await?);
    if used > tool_budget {
        return Err(StoreError::BudgetBelowUse { used });
    }
    connector::Entity::update_many()
        .col_expr(
            connector::Column::ToolBudget,
            Expr::value(tool_budget as i32),
        )
        .col_expr(connector::Column::UpdatedAt, Expr::value(Utc::now()))
        .filter(connector::Column::Id.eq(id))
        .exec(&txn)
        .await?;
    txn.commit().await?;
    connector_in(conn, id).await
}

/// Turns connector `id` on or off.
pub async fn set_enabled(
    conn: &DatabaseConnection,
    id: &str,
    enabled: bool,
) -> Result<Connector, StoreError> {
    let done = connector::Entity::update_many()
        .col_expr(connector::Column::Enabled, Expr::value(enabled))
        .col_expr(connector::Column::UpdatedAt, Expr::value(Utc::now()))
        .filter(connector::Column::Id.eq(id))
        .exec(conn)
        .await?;
    if done.rows_affected == 0 {
        return Err(StoreError::ConnectorNotFound(id.into()));
    }
    connector_in(conn, id).await
}

/// Records the authorization server connector `id` signed in with, or
/// clears it.
pub async fn set_oauth_issuer(
    conn: &DatabaseConnection,
    id: &str,
    issuer: Option<&str>,
) -> Result<Connector, StoreError> {
    let done = connector::Entity::update_many()
        .col_expr(
            connector::Column::OauthIssuer,
            Expr::value(issuer.map(str::to_string)),
        )
        .col_expr(connector::Column::UpdatedAt, Expr::value(Utc::now()))
        .filter(connector::Column::Id.eq(id))
        .exec(conn)
        .await?;
    if done.rows_affected == 0 {
        return Err(StoreError::ConnectorNotFound(id.into()));
    }
    connector_in(conn, id).await
}

/// Changes connector `id`, which was added with no key, to sign in with
/// OAuth, in place: the same connector with its slug, grants and tool
/// policies, its definition now an OAuth one, its mcp endpoint taking
/// credentials, and the new definition confirmed (its hash recorded with the
/// connector) as the person asked for this by signing in. All or nothing. A
/// connector that already signs in is left as it is; one that takes a key,
/// or shares its definition with another connector, is refused.
pub async fn switch_to_oauth(conn: &DatabaseConnection, id: &str) -> Result<(), StoreError> {
    let txn = conn.begin().await?;
    let current = connector_in(&txn, id).await?;
    let mut definition = definition(&txn, &current.definition_id)
        .await?
        .ok_or_else(|| StoreError::DefinitionNotFound(current.definition_id.clone()))?;
    match definition.auth {
        Auth::Oauth { .. } => return Ok(()),
        Auth::None => {}
        Auth::Static { .. } => {
            return Err(DefinitionError::Invalid("the connector takes a key".into()).into())
        }
    }
    let sharing = connector::Entity::find()
        .filter(connector::Column::DefinitionId.eq(current.definition_id.as_str()))
        .all(&txn)
        .await?
        .len();
    if sharing > 1 {
        return Err(
            DefinitionError::Invalid("another connector uses this definition".into()).into(),
        );
    }
    definition.sign_in_with_oauth();
    save_definition(&txn, &definition).await?;
    connector::ActiveModel {
        id: Set(id.into()),
        definition_hash: Set(definition.hash()),
        updated_at: Set(Utc::now()),
        ..Default::default()
    }
    .update(&txn)
    .await?;
    for endpoint in &definition.security.endpoints {
        let origin = Url::parse(&endpoint.origin)
            .map(|url| url.origin().ascii_serialization())
            .map_err(|_| StoreError::Corrupt(format!("endpoint {:?}", endpoint.origin)))?;
        connector_endpoint::Entity::update_many()
            .col_expr(
                connector_endpoint::Column::Credentials,
                Expr::value(endpoint.credentials),
            )
            .filter(connector_endpoint::Column::ConnectorId.eq(id))
            .filter(connector_endpoint::Column::Source.eq(DEFINITION_SOURCE))
            .filter(connector_endpoint::Column::Origin.eq(origin))
            .filter(connector_endpoint::Column::Purpose.eq(name_of(&endpoint.purpose)?))
            .exec(&txn)
            .await?;
    }
    txn.commit().await?;
    Ok(())
}

/// When connector `id` first listed `tool`, if it lists it now.
pub async fn first_seen(
    conn: &DatabaseConnection,
    id: &str,
    tool: &str,
) -> Result<Option<DateTime<Utc>>, StoreError> {
    Ok(connector_tool::Entity::find()
        .filter(connector_tool::Column::ConnectorId.eq(id))
        .filter(connector_tool::Column::Name.eq(tool))
        .filter(connector_tool::Column::Status.eq(TOOL_ACTIVE))
        .one(conn)
        .await?
        .map(|row| row.first_seen_at))
}

/// Records the revocation steps connector `id` has finished, and why the
/// next one waits, if it does. The status stays as it is.
pub async fn record_revocation(
    conn: &DatabaseConnection,
    id: &str,
    done: &[RevocationStep],
    waiting: Option<&str>,
) -> Result<(), StoreError> {
    let json = serde_json::to_string(&Revocation {
        done: done.to_vec(),
    })
    .map_err(|e| StoreError::Corrupt(e.to_string()))?;
    connector::ActiveModel {
        id: Set(id.into()),
        revocation_json: Set(Some(json)),
        last_error: Set(waiting.map(str::to_string)),
        updated_at: Set(Utc::now()),
        ..Default::default()
    }
    .update(conn)
    .await?;
    Ok(())
}

/// A folder the user approved for a local connector's slot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApprovedFolder {
    pub name: String,
    pub path: PathBuf,
    pub write: bool,
}

/// Replaces connector `id`'s approved folders with `folders`, as
/// `(slot name, path, write)`. The caller has approved each path.
pub async fn set_folders(
    conn: &DatabaseConnection,
    id: &str,
    folders: &[(String, PathBuf, bool)],
) -> Result<(), StoreError> {
    let txn = conn.begin().await?;
    connector_in(&txn, id).await?;
    connector_folder::Entity::delete_many()
        .filter(connector_folder::Column::ConnectorId.eq(id))
        .exec(&txn)
        .await?;
    for (name, path, write) in folders {
        let path = path
            .to_str()
            .ok_or_else(|| StoreError::Corrupt("a folder path isn't text".into()))?;
        connector_folder::ActiveModel {
            connector_id: Set(id.into()),
            name: Set(name.clone()),
            path: Set(path.into()),
            write: Set(*write),
        }
        .insert(&txn)
        .await?;
    }
    txn.commit().await?;
    Ok(())
}

/// Connector `id`'s approved folders, by slot name.
pub async fn folders(
    conn: &impl ConnectionTrait,
    id: &str,
) -> Result<Vec<ApprovedFolder>, StoreError> {
    let rows = connector_folder::Entity::find()
        .filter(connector_folder::Column::ConnectorId.eq(id))
        .order_by_asc(connector_folder::Column::Name)
        .all(conn)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| ApprovedFolder {
            name: row.name,
            path: PathBuf::from(row.path),
            write: row.write,
        })
        .collect())
}

/// An origin a local connector's server tried to reach and was refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BlockedHost {
    pub origin: String,
    pub count: u32,
    pub last_at: DateTime<Utc>,
}

/// Counts one more refusal of `origin` for connector `id`.
pub async fn record_blocked(
    conn: &DatabaseConnection,
    id: &str,
    origin: &str,
) -> Result<(), StoreError> {
    record_blocked_times(conn, id, origin, 1).await
}

/// Counts `times` refusals of `origin` for connector `id` in one write.
pub async fn record_blocked_times(
    conn: &DatabaseConnection,
    id: &str,
    origin: &str,
    times: u32,
) -> Result<(), StoreError> {
    let times = i32::try_from(times).unwrap_or(i32::MAX);
    let origin = normal_origin(origin)?;
    let txn = conn.begin().await?;
    connector_in(&txn, id).await?;
    let now = Utc::now();
    let row = connector_blocked_host::Entity::find_by_id((id.to_string(), origin.clone()))
        .one(&txn)
        .await?;
    match row {
        Some(row) => {
            let count = row.count.saturating_add(times);
            let mut row: connector_blocked_host::ActiveModel = row.into();
            row.count = Set(count);
            row.last_at = Set(now);
            row.update(&txn).await?;
        }
        None => {
            connector_blocked_host::ActiveModel {
                connector_id: Set(id.into()),
                origin: Set(origin),
                count: Set(times),
                last_at: Set(now),
            }
            .insert(&txn)
            .await?;
        }
    }
    let all = connector_blocked_host::Entity::find()
        .filter(connector_blocked_host::Column::ConnectorId.eq(id))
        .order_by_desc(connector_blocked_host::Column::LastAt)
        .all(&txn)
        .await?;
    for old in all.into_iter().skip(MAX_BLOCKED_HOSTS) {
        connector_blocked_host::Entity::delete_by_id((old.connector_id, old.origin))
            .exec(&txn)
            .await?;
    }
    txn.commit().await?;
    Ok(())
}

/// The origins connector `id`'s server was refused, latest first.
pub async fn blocked_hosts(
    conn: &impl ConnectionTrait,
    id: &str,
) -> Result<Vec<BlockedHost>, StoreError> {
    let rows = connector_blocked_host::Entity::find()
        .filter(connector_blocked_host::Column::ConnectorId.eq(id))
        .order_by_desc(connector_blocked_host::Column::LastAt)
        .all(conn)
        .await?;
    rows.into_iter()
        .map(|row| {
            Ok(BlockedHost {
                origin: row.origin,
                count: u32::try_from(row.count)
                    .map_err(|_| StoreError::Corrupt(format!("blocked count {}", row.count)))?,
                last_at: row.last_at,
            })
        })
        .collect()
}

/// Whether [`allow_endpoint`] would take `origin` for connector `id`: an
/// origin its network class may reach (public ones are https).
pub async fn can_allow(
    conn: &DatabaseConnection,
    id: &str,
    origin: &str,
) -> Result<bool, StoreError> {
    let current = connector_in(conn, id).await?;
    let definition = definition(conn, &current.definition_id)
        .await?
        .ok_or_else(|| StoreError::DefinitionNotFound(current.definition_id.clone()))?;
    Ok(EndpointRule::new(origin, false, definition.security.network_class).is_ok())
}

/// The user lets local connector `id` reach `origin`: an endpoint rule of its
/// own (`source = user`), in the definition's network class, that takes no
/// credentials. It is no longer listed as blocked. An origin the connector
/// already may reach is left as it is.
pub async fn allow_endpoint(
    conn: &DatabaseConnection,
    id: &str,
    origin: &str,
) -> Result<(), StoreError> {
    let txn = conn.begin().await?;
    let current = connector_in(&txn, id).await?;
    let definition = definition(&txn, &current.definition_id)
        .await?
        .ok_or_else(|| StoreError::DefinitionNotFound(current.definition_id.clone()))?;
    let class = definition.security.network_class;
    EndpointRule::new(origin, false, class).map_err(DefinitionError::Endpoint)?;
    let origin_text = normal_origin(origin)?;
    let known = connector_endpoint::Entity::find()
        .filter(connector_endpoint::Column::ConnectorId.eq(id))
        .filter(connector_endpoint::Column::Origin.eq(origin_text.as_str()))
        .one(&txn)
        .await?;
    if known.is_none() {
        connector_endpoint::ActiveModel {
            connector_id: Set(id.into()),
            origin: Set(origin_text.clone()),
            purpose: Set(name_of(&Purpose::Api)?),
            credentials: Set(false),
            network_class: Set(name_of(&class)?),
            source: Set(USER_SOURCE.into()),
            confirmed_at: Set(Utc::now()),
            ..Default::default()
        }
        .insert(&txn)
        .await?;
    }
    connector_blocked_host::Entity::delete_many()
        .filter(connector_blocked_host::Column::ConnectorId.eq(id))
        .filter(connector_blocked_host::Column::Origin.eq(origin_text))
        .exec(&txn)
        .await?;
    txn.commit().await?;
    Ok(())
}

/// What connector `id`'s server is reached under: its endpoint rules. A
/// remote connector's user-allowed hosts are for its MCP Apps alone, so the
/// Host's own requests to its server never go there.
pub async fn service_rules(
    conn: &DatabaseConnection,
    id: &str,
) -> Result<Vec<EndpointRule>, StoreError> {
    let current = connector_in(conn, id).await?;
    let definition = definition(conn, &current.definition_id)
        .await?
        .ok_or_else(|| StoreError::DefinitionNotFound(current.definition_id.clone()))?;
    let mut rows = connector_endpoint::Entity::find()
        .filter(connector_endpoint::Column::ConnectorId.eq(id))
        .order_by_asc(connector_endpoint::Column::Id);
    if !matches!(definition.runtime, Runtime::McpStdio(_)) {
        rows = rows.filter(connector_endpoint::Column::Source.ne(USER_SOURCE));
    }
    rules_of(rows.all(conn).await?)
}

/// Every origin connector `id` may reach: its own and those the user
/// allowed, in the order they were added.
pub async fn endpoint_origins(
    conn: &impl ConnectionTrait,
    id: &str,
) -> Result<Vec<String>, StoreError> {
    let rows = connector_endpoint::Entity::find()
        .filter(connector_endpoint::Column::ConnectorId.eq(id))
        .order_by_asc(connector_endpoint::Column::Id)
        .all(conn)
        .await?;
    Ok(rows.into_iter().map(|row| row.origin).collect())
}

/// The origins the user allowed connector `id` to reach, in the order they
/// were allowed.
pub async fn allowed_hosts(
    conn: &impl ConnectionTrait,
    id: &str,
) -> Result<Vec<String>, StoreError> {
    let rows = connector_endpoint::Entity::find()
        .filter(connector_endpoint::Column::ConnectorId.eq(id))
        .filter(connector_endpoint::Column::Source.eq(USER_SOURCE))
        .order_by_asc(connector_endpoint::Column::Id)
        .all(conn)
        .await?;
    Ok(rows.into_iter().map(|row| row.origin).collect())
}

/// Takes back what [`allow_endpoint`] allowed. The connector's definition
/// origins stay.
pub async fn remove_allowed(
    conn: &DatabaseConnection,
    id: &str,
    origin: &str,
) -> Result<(), StoreError> {
    connector_endpoint::Entity::delete_many()
        .filter(connector_endpoint::Column::ConnectorId.eq(id))
        .filter(connector_endpoint::Column::Source.eq(USER_SOURCE))
        .filter(connector_endpoint::Column::Origin.eq(normal_origin(origin)?))
        .exec(conn)
        .await?;
    Ok(())
}

/// What was installed for a local connector: the package manager's lock of
/// the whole tree, so a reinstall gets the same files or fails.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstallLock {
    pub text: String,
    /// `sha256:<hex>` of `text`.
    pub sha256: String,
    pub installed_at: DateTime<Utc>,
}

/// Records `lock_text` as connector `id`'s install lock, replacing any.
pub async fn save_lock(
    conn: &DatabaseConnection,
    id: &str,
    lock_text: &str,
) -> Result<(), StoreError> {
    let txn = conn.begin().await?;
    connector_in(&txn, id).await?;
    connector_install::Entity::delete_by_id(id)
        .exec(&txn)
        .await?;
    connector_install::ActiveModel {
        connector_id: Set(id.into()),
        lock_text: Set(lock_text.into()),
        lock_sha256: Set(lock_hash(lock_text)),
        installed_at: Set(Utc::now()),
    }
    .insert(&txn)
    .await?;
    txn.commit().await?;
    Ok(())
}

/// Connector `id`'s install lock, if it was installed. A lock that no longer
/// matches its recorded hash is corrupt, not used.
pub async fn lock(
    conn: &impl ConnectionTrait,
    id: &str,
) -> Result<Option<InstallLock>, StoreError> {
    let Some(row) = connector_install::Entity::find_by_id(id).one(conn).await? else {
        return Ok(None);
    };
    if lock_hash(&row.lock_text) != row.lock_sha256 {
        return Err(StoreError::Corrupt("the install lock was changed".into()));
    }
    Ok(Some(InstallLock {
        text: row.lock_text,
        sha256: row.lock_sha256,
        installed_at: row.installed_at,
    }))
}

/// `scheme://host:port` as stored, so one origin is one row however it was
/// written.
fn normal_origin(origin: &str) -> Result<String, StoreError> {
    Url::parse(origin)
        .map(|url| url.origin().ascii_serialization())
        .map_err(|_| DefinitionError::Invalid(format!("{origin:?} isn't an origin")).into())
}

fn lock_hash(text: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(text.as_bytes()))
}

fn to_connector(row: connector::Model) -> Result<Connector, StoreError> {
    let status = ConnectorStatus::parse(&row.status)
        .ok_or_else(|| StoreError::Corrupt(format!("status {:?}", row.status)))?;
    let revocation = match row.revocation_json.as_deref() {
        None => Vec::new(),
        Some(json) => {
            serde_json::from_str::<Revocation>(json)
                .map_err(|e| StoreError::Corrupt(format!("revocation: {e}")))?
                .done
        }
    };
    Ok(Connector {
        revocation,
        status,
        store: parse_name(&row.store)?,
        id: row.id,
        definition_id: row.definition_id,
        definition_hash: row.definition_hash,
        label: row.label,
        slug: row.slug,
        last_error: row.last_error,
        last_validated_at: row.last_validated_at,
        created_at: row.created_at,
        tool_budget: u32::try_from(row.tool_budget)
            .map_err(|_| StoreError::Corrupt(format!("tool budget {}", row.tool_budget)))?,
        enabled: row.enabled,
        oauth_issuer: row.oauth_issuer,
    })
}

/// The serde name of a unit enum value (`Purpose::OauthToken` → `oauth_token`).
fn name_of<T: Serialize>(value: &T) -> Result<String, StoreError> {
    match serde_json::to_value(value) {
        Ok(serde_json::Value::String(name)) => Ok(name),
        _ => Err(StoreError::Corrupt("not a named value".into())),
    }
}

fn parse_name<T: serde::de::DeserializeOwned>(name: &str) -> Result<T, StoreError> {
    serde_json::from_value(serde_json::Value::String(name.into()))
        .map_err(|_| StoreError::Corrupt(format!("value {name:?}")))
}

/// `Linear Work!` → `linear_work`: lowercase ASCII letters, digits and
/// single underscores, at most 32 characters, cut at a word, never empty.
fn slug(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('_') {
            out.push('_');
        }
    }
    let full = out.trim_end_matches('_');
    let mut out = truncate(full, MAX_SLUG);
    // Cut at a word, not inside one, when there is a word to cut at.
    if out.len() < full.len() && !full[out.len()..].starts_with('_') {
        if let Some(end) = out.rfind('_') {
            out.truncate(end);
        }
    }
    if out.is_empty() {
        "connector".into()
    } else {
        out
    }
}

fn truncate(text: &str, max: usize) -> String {
    text.chars()
        .take(max)
        .collect::<String>()
        .trim_end_matches('_')
        .to_string()
}

fn trust(trust: Trust) -> &'static str {
    match trust {
        Trust::CatalogVerified => "catalog_verified",
        Trust::Registry => "registry",
        Trust::User => "user",
    }
}

fn runtime_kind(runtime: &Runtime) -> &'static str {
    match runtime {
        Runtime::McpHttp { .. } => "mcp_http",
        Runtime::McpStdio(_) => "mcp_stdio",
    }
}

#[cfg(test)]
mod tests;
