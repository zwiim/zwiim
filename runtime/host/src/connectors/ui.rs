//! Connector UI (design `~/zwiim-plans/2026-12-05-connector-ui-design.md`
//! §5.1, §5.2): the MCP Apps shown in chats.
//!
//! Each agent call of a tool with an app becomes one instance, kept with its
//! conversation and never updated: the tool input and result the app was
//! shown, so it draws the same after a reload. Calls the app makes itself
//! create no instance. The app's HTML is cached once per (connector, uri,
//! hash) and goes with the last instance that uses it.

use chrono::{DateTime, Utc};
use sea_orm::sea_query::{Expr, OnConflict};
use sea_orm::{
    ColumnTrait, ConnectionTrait, DatabaseConnection, DbErr, EntityTrait, Order, QueryFilter,
    QueryOrder, QuerySelect, Set, TransactionTrait,
};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::connectors::upstream::UiCsp;
use crate::db::entities::{connector_ui_instance, connector_ui_resource};

/// The most an app's HTML, or its tool input and result together, may take.
pub const MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum UiError {
    #[error("the app is too large to keep")]
    TooLarge,
    #[error("stored app data is unreadable: {0}")]
    Corrupt(String),
    #[error("database: {0}")]
    Db(#[from] DbErr),
}

/// An app as it was shown, to keep.
#[derive(Clone, Copy, Debug)]
pub struct NewInstance<'a> {
    pub conversation_id: i32,
    pub connector_id: &'a str,
    /// The call that showed it.
    pub execution_id: &'a str,
    pub tool_name: &'a str,
    pub title: Option<&'a str>,
    pub resource_uri: &'a str,
    pub html: &'a str,
    pub input: &'a Map<String, Value>,
    /// The tool result as the service sent it.
    pub result: &'a Value,
    /// The domains its page declared.
    pub csp: &'a UiCsp,
}

/// An app's place in its chat, without what it draws.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UiCard {
    pub id: String,
    pub connector_id: String,
    pub tool_name: String,
    pub title: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// An app a call just showed, kept for conversation `conversation_id`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShownApp {
    pub conversation_id: i32,
    pub card: UiCard,
}

/// Everything an app needs to draw again.
#[derive(Clone, Debug, PartialEq)]
pub struct OpenedUi {
    pub id: String,
    pub conversation_id: i32,
    pub connector_id: String,
    pub tool_name: String,
    pub resource_uri: String,
    pub html: String,
    pub input: Value,
    pub result: Value,
    /// The domains its page declared, before any is allowed.
    pub csp: UiCsp,
}

fn html_hash(html: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(html.as_bytes()))
}

/// Keeps an app shown in a chat, and its HTML if not already cached.
pub async fn record(conn: &DatabaseConnection, new: NewInstance<'_>) -> Result<UiCard, UiError> {
    let input = serde_json::to_string(new.input).expect("JSON values serialize");
    let result = serde_json::to_string(new.result).expect("JSON values serialize");
    if new.html.len() > MAX_BYTES || input.len() + result.len() > MAX_BYTES {
        return Err(UiError::TooLarge);
    }
    let hash = html_hash(new.html);
    let now = Utc::now();
    let txn = conn.begin().await?;
    connector_ui_resource::Entity::insert(connector_ui_resource::ActiveModel {
        connector_id: Set(new.connector_id.into()),
        resource_uri: Set(new.resource_uri.into()),
        html_hash: Set(hash.clone()),
        html: Set(new.html.into()),
        created_at: Set(now),
    })
    .on_conflict(
        OnConflict::columns([
            connector_ui_resource::Column::ConnectorId,
            connector_ui_resource::Column::ResourceUri,
            connector_ui_resource::Column::HtmlHash,
        ])
        .do_nothing()
        .to_owned(),
    )
    .do_nothing()
    .exec(&txn)
    .await?;
    let row = connector_ui_instance::ActiveModel {
        id: Set(uuid::Uuid::new_v4().to_string()),
        conversation_id: Set(new.conversation_id),
        connector_id: Set(new.connector_id.into()),
        execution_id: Set(new.execution_id.into()),
        tool_name: Set(new.tool_name.into()),
        title: Set(new.title.map(Into::into)),
        resource_uri: Set(new.resource_uri.into()),
        html_hash: Set(hash),
        input_json: Set(input),
        result_json: Set(result),
        csp_json: Set(Some(
            serde_json::to_string(new.csp).expect("domain lists serialize"),
        )),
        created_at: Set(now),
    };
    let row = connector_ui_instance::Entity::insert(row)
        .exec_with_returning(&txn)
        .await?;
    txn.commit().await?;
    Ok(card(row))
}

fn card(row: connector_ui_instance::Model) -> UiCard {
    UiCard {
        id: row.id,
        connector_id: row.connector_id,
        tool_name: row.tool_name,
        title: row.title,
        created_at: row.created_at,
    }
}

/// The turn each card goes after: the last turn, in order, that started at
/// or before the app was shown, so an app shown mid-turn goes after its
/// whole turn. `None` goes before every turn. Turns are (id, start).
pub fn after_turns(turns: &[(&str, DateTime<Utc>)], cards: &[UiCard]) -> Vec<Option<String>> {
    cards
        .iter()
        .map(|card| {
            turns
                .iter()
                .rev()
                .find(|(_, started)| *started <= card.created_at)
                .map(|(id, _)| id.to_string())
        })
        .collect()
}

/// Conversation `conversation_id`'s apps, in the order they were shown.
pub async fn cards(
    conn: &DatabaseConnection,
    conversation_id: i32,
) -> Result<Vec<UiCard>, UiError> {
    Ok(connector_ui_instance::Entity::find()
        .filter(connector_ui_instance::Column::ConversationId.eq(conversation_id))
        .order_by_asc(connector_ui_instance::Column::CreatedAt)
        .order_by(Expr::cust("rowid"), Order::Asc)
        .all(conn)
        .await?
        .into_iter()
        .map(card)
        .collect())
}

/// App `id` with its HTML, input and result; `None` if it is gone.
pub async fn open(conn: &DatabaseConnection, id: &str) -> Result<Option<OpenedUi>, UiError> {
    let Some(row) = connector_ui_instance::Entity::find_by_id(id)
        .one(conn)
        .await?
    else {
        return Ok(None);
    };
    let html = connector_ui_resource::Entity::find_by_id((
        row.connector_id.clone(),
        row.resource_uri.clone(),
        row.html_hash.clone(),
    ))
    .one(conn)
    .await?
    .ok_or_else(|| UiError::Corrupt(format!("app {id} has no HTML")))?
    .html;
    let json = |text: &str, what: &str| {
        serde_json::from_str(text).map_err(|e| UiError::Corrupt(format!("app {what}: {e}")))
    };
    Ok(Some(OpenedUi {
        input: json(&row.input_json, "input")?,
        result: json(&row.result_json, "result")?,
        csp: csp_of(row.csp_json.as_deref())?,
        id: row.id,
        conversation_id: row.conversation_id,
        connector_id: row.connector_id,
        tool_name: row.tool_name,
        resource_uri: row.resource_uri,
        html,
    }))
}

/// An app's kept `csp_json`: none (an app kept before it was) is no
/// domain.
fn csp_of(text: Option<&str>) -> Result<UiCsp, UiError> {
    match text {
        Some(text) => {
            serde_json::from_str(text).map_err(|e| UiError::Corrupt(format!("app csp: {e}")))
        }
        None => Ok(UiCsp::default()),
    }
}

/// App `id`'s connector and the domains its page declared, without its
/// page, input or result.
pub async fn declared(
    conn: &DatabaseConnection,
    id: &str,
) -> Result<Option<(String, UiCsp)>, UiError> {
    let row: Option<(String, Option<String>)> = connector_ui_instance::Entity::find_by_id(id)
        .select_only()
        .column(connector_ui_instance::Column::ConnectorId)
        .column(connector_ui_instance::Column::CspJson)
        .into_tuple()
        .one(conn)
        .await?;
    row.map(|(connector_id, csp)| Ok((connector_id, csp_of(csp.as_deref())?)))
        .transpose()
}

/// App `id`'s conversation and connector, if it is still kept.
pub async fn owner(conn: &DatabaseConnection, id: &str) -> Result<Option<(i32, String)>, UiError> {
    Ok(connector_ui_instance::Entity::find_by_id(id)
        .one(conn)
        .await?
        .map(|row| (row.conversation_id, row.connector_id)))
}

/// Deletes conversation `conversation_id`'s apps, and the HTML no app uses
/// any more. Conversations are soft-deleted, so their cascade never fires.
pub async fn remove_for_conversation(
    conn: &DatabaseConnection,
    conversation_id: i32,
) -> Result<u64, UiError> {
    let txn = conn.begin().await?;
    let removed = connector_ui_instance::Entity::delete_many()
        .filter(connector_ui_instance::Column::ConversationId.eq(conversation_id))
        .exec(&txn)
        .await?
        .rows_affected;
    txn.execute_unprepared(
        "DELETE FROM connector_ui_resources WHERE NOT EXISTS (SELECT 1 FROM \
         connector_ui_instances i WHERE i.connector_id = connector_ui_resources.connector_id \
         AND i.resource_uri = connector_ui_resources.resource_uri AND i.html_hash = \
         connector_ui_resources.html_hash)",
    )
    .await?;
    txn.commit().await?;
    Ok(removed)
}

/// What of `declared` an app may reach: each domain that is one of
/// `origins` (its connector's own and those the person allowed), as that
/// origin. A pattern (`*`) or a name that isn't an origin is dropped: the
/// spec bars undeclared domains, and Zwiim also bars unallowed ones.
pub fn allowed_csp(declared: &UiCsp, origins: &[String]) -> UiCsp {
    let keep = |list: &[String]| -> Vec<String> {
        let mut kept: Vec<String> = Vec::new();
        for domain in list {
            if domain.contains('*') {
                continue;
            }
            let Ok(url) = url::Url::parse(domain) else {
                continue;
            };
            let origin = url.origin().ascii_serialization();
            if origins.contains(&web_origin(&url)) && !kept.contains(&origin) {
                kept.push(origin);
            }
        }
        kept
    };
    UiCsp {
        connect_domains: keep(&declared.connect_domains),
        resource_domains: keep(&declared.resource_domains),
        frame_domains: keep(&declared.frame_domains),
        base_uri_domains: keep(&declared.base_uri_domains),
    }
}

/// `url`'s origin as a connector reaches it: a websocket's is its http(s)
/// one, so allowing `https://host` lets an app reach `wss://host` too.
fn web_origin(url: &url::Url) -> String {
    let origin = url.origin().ascii_serialization();
    match url.scheme() {
        "wss" => origin.replacen("wss://", "https://", 1),
        "ws" => origin.replacen("ws://", "http://", 1),
        _ => origin,
    }
}

/// `origin` as the web origin the person would allow, if app `declared` it
/// and its connector may not reach it yet (`origins`): one the person could
/// allow so the app reaches it. Anything else the app was refused stays
/// unallowable, so unrecorded.
pub fn allowable(declared: &UiCsp, origins: &[String], origin: &str) -> Option<String> {
    let origin = url::Url::parse(origin).ok()?.origin().ascii_serialization();
    let all = [
        &declared.connect_domains,
        &declared.resource_domains,
        &declared.frame_domains,
        &declared.base_uri_domains,
    ];
    let named = all.iter().flat_map(|list| list.iter()).find_map(|domain| {
        let url = url::Url::parse(domain)
            .ok()
            .filter(|_| !domain.contains('*'))?;
        (url.origin().ascii_serialization() == origin).then(|| web_origin(&url))
    })?;
    (origin != "null" && !origins.contains(&named)).then_some(named)
}

#[cfg(test)]
mod tests;
