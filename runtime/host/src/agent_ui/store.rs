//! The Agent UI surfaces kept with each chat (design §6.3): each as the
//! agent last set it, so it draws again after a reload. A call's changes
//! are kept together or not at all.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use sea_orm::sea_query::Expr;
use sea_orm::{
    ColumnTrait, ConnectionTrait, DatabaseConnection, DbErr, EntityTrait, Order, PaginatorTrait,
    QueryFilter, QueryOrder, Set, TransactionTrait,
};
use serde_json::{Map, Value};

use super::validate::Change;
use crate::db::entities::agent_ui_surface;

/// The most surfaces one chat keeps.
pub const MAX_SURFACES: u64 = 20;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("this chat already has {MAX_SURFACES} UIs")]
    TooMany,
    #[error("surface {0} is gone")]
    Gone(String),
    #[error("stored surface is unreadable: {0}")]
    Corrupt(String),
    #[error("database: {0}")]
    Db(#[from] DbErr),
}

/// A surface's place in its chat, without what it draws.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SurfaceCard {
    pub surface_id: String,
    pub title: String,
    pub version: i64,
    pub created_at: DateTime<Utc>,
}

/// Everything a surface needs to draw again.
#[derive(Clone, Debug, PartialEq)]
pub struct OpenedSurface {
    pub surface_id: String,
    pub conversation_id: i32,
    pub title: String,
    pub version: i64,
    pub components: Value,
    pub data_model: Value,
}

/// One change a call made, for the clients.
#[derive(Clone, Debug, PartialEq)]
pub struct Applied {
    pub surface_id: String,
    pub title: String,
    pub version: i64,
    /// `shown`, `updated` or `deleted`.
    pub change: &'static str,
    /// An update's messages, as the agent sent them.
    pub messages: Option<Value>,
}

fn corrupt(what: &str, e: impl std::fmt::Display) -> StoreError {
    StoreError::Corrupt(format!("{what}: {e}"))
}

fn json(text: &str, what: &str) -> Result<Value, StoreError> {
    serde_json::from_str(text).map_err(|e| corrupt(what, e))
}

/// Conversation `conversation_id`'s kept surfaces' components, by surface id.
pub async fn components_by_surface(
    conn: &DatabaseConnection,
    conversation_id: i32,
) -> Result<HashMap<String, Value>, StoreError> {
    agent_ui_surface::Entity::find()
        .filter(agent_ui_surface::Column::ConversationId.eq(conversation_id))
        .all(conn)
        .await?
        .into_iter()
        .map(|row| Ok((row.surface_id, json(&row.components_json, "components")?)))
        .collect()
}

async fn row(
    conn: &impl ConnectionTrait,
    conversation_id: i32,
    surface_id: &str,
) -> Result<Option<agent_ui_surface::Model>, DbErr> {
    agent_ui_surface::Entity::find()
        .filter(agent_ui_surface::Column::ConversationId.eq(conversation_id))
        .filter(agent_ui_surface::Column::SurfaceId.eq(surface_id))
        .one(conn)
        .await
}

/// Keeps a valid call's changes for conversation `conversation_id`, all or
/// none, titled `title`.
pub async fn apply(
    conn: &DatabaseConnection,
    conversation_id: i32,
    title: &str,
    changes: Vec<Change>,
) -> Result<Vec<Applied>, StoreError> {
    let title = title.trim();
    let now = Utc::now();
    let txn = conn.begin().await?;
    let mut applied = Vec::new();
    for change in changes {
        match change {
            Change::Create {
                surface_id,
                components,
                data_model,
            } => {
                let kept = agent_ui_surface::Entity::find()
                    .filter(agent_ui_surface::Column::ConversationId.eq(conversation_id))
                    .count(&txn)
                    .await?;
                if kept >= MAX_SURFACES {
                    return Err(StoreError::TooMany);
                }
                agent_ui_surface::Entity::insert(agent_ui_surface::ActiveModel {
                    id: Set(uuid::Uuid::new_v4().to_string()),
                    conversation_id: Set(conversation_id),
                    surface_id: Set(surface_id.clone()),
                    title: Set(title.to_string()),
                    components_json: Set(Value::Array(components).to_string()),
                    data_model_json: Set(data_model.to_string()),
                    version: Set(1),
                    created_at: Set(now),
                    updated_at: Set(now),
                })
                .exec(&txn)
                .await?;
                applied.push(Applied {
                    surface_id,
                    title: title.to_string(),
                    version: 1,
                    change: "shown",
                    messages: None,
                });
            }
            Change::Update {
                surface_id,
                messages,
            } => {
                let Some(row) = row(&txn, conversation_id, &surface_id).await? else {
                    return Err(StoreError::Gone(surface_id));
                };
                let mut components = json(&row.components_json, "components")?;
                let mut data = json(&row.data_model_json, "data model")?;
                for message in &messages {
                    if let Some(update) = message.get("updateComponents") {
                        replace_components(&mut components, &update["components"]);
                    } else if let Some(update) = message.get("updateDataModel") {
                        let pointer = update.get("path").and_then(Value::as_str).unwrap_or("");
                        set_pointer(&mut data, pointer, update.get("value").cloned());
                    }
                }
                let version = row.version + 1;
                let mut active: agent_ui_surface::ActiveModel = row.into();
                active.title = Set(title.to_string());
                active.components_json = Set(components.to_string());
                active.data_model_json = Set(data.to_string());
                active.version = Set(version);
                active.updated_at = Set(now);
                agent_ui_surface::Entity::update(active).exec(&txn).await?;
                applied.push(Applied {
                    surface_id,
                    title: title.to_string(),
                    version,
                    change: "updated",
                    messages: Some(Value::Array(messages)),
                });
            }
            Change::Delete { surface_id } => {
                let Some(row) = row(&txn, conversation_id, &surface_id).await? else {
                    return Err(StoreError::Gone(surface_id));
                };
                agent_ui_surface::Entity::delete_by_id(row.id)
                    .exec(&txn)
                    .await?;
                applied.push(Applied {
                    surface_id,
                    title: row.title,
                    version: row.version + 1,
                    change: "deleted",
                    messages: None,
                });
            }
        }
    }
    txn.commit().await?;
    Ok(applied)
}

/// Replaces the components named in `updates` by id, and adds new ones.
fn replace_components(components: &mut Value, updates: &Value) {
    let Value::Array(list) = components else {
        *components = updates.clone();
        return;
    };
    for update in updates.as_array().into_iter().flatten() {
        match list.iter_mut().find(|c| c["id"] == update["id"]) {
            Some(slot) => *slot = update.clone(),
            None => list.push(update.clone()),
        }
    }
}

/// Sets JSON Pointer `pointer` in `data` (removes it for `None`), making
/// parents as needed; `""` or `"/"` is the whole data model.
fn set_pointer(data: &mut Value, pointer: &str, value: Option<Value>) {
    let tokens: Vec<String> = pointer
        .trim_start_matches('/')
        .split('/')
        .filter(|_| !pointer.is_empty() && pointer != "/")
        .map(|t| t.replace("~1", "/").replace("~0", "~"))
        .collect();
    let Some((last, parents)) = tokens.split_last() else {
        *data = value.unwrap_or_else(|| Value::Object(Map::new()));
        return;
    };
    let mut at = data;
    for token in parents {
        if !at.is_object() && !at.is_array() {
            *at = Value::Object(Map::new());
        }
        at = match at {
            Value::Array(items) => match token.parse::<usize>() {
                Ok(i) if i < items.len() => &mut items[i],
                _ => return,
            },
            Value::Object(map) => map
                .entry(token.clone())
                .or_insert_with(|| Value::Object(Map::new())),
            _ => return,
        };
    }
    match (at, value) {
        (Value::Object(map), Some(v)) => {
            map.insert(last.clone(), v);
        }
        (Value::Object(map), None) => {
            map.remove(last);
        }
        (Value::Array(items), value) => {
            let index = if last == "-" {
                items.len()
            } else {
                match last.parse::<usize>() {
                    Ok(i) if i <= items.len() => i,
                    _ => return,
                }
            };
            match value {
                Some(v) if index == items.len() => items.push(v),
                Some(v) => items[index] = v,
                None if index < items.len() => {
                    items.remove(index);
                }
                None => {}
            }
        }
        (at, Some(v)) => {
            let mut map = Map::new();
            map.insert(last.clone(), v);
            *at = Value::Object(map);
        }
        (_, None) => {}
    }
}

/// Conversation `conversation_id`'s surfaces, in the order they were shown.
pub async fn cards(
    conn: &DatabaseConnection,
    conversation_id: i32,
) -> Result<Vec<SurfaceCard>, StoreError> {
    Ok(agent_ui_surface::Entity::find()
        .filter(agent_ui_surface::Column::ConversationId.eq(conversation_id))
        .order_by_asc(agent_ui_surface::Column::CreatedAt)
        .order_by(Expr::cust("rowid"), Order::Asc)
        .all(conn)
        .await?
        .into_iter()
        .map(|row| SurfaceCard {
            surface_id: row.surface_id,
            title: row.title,
            version: row.version,
            created_at: row.created_at,
        })
        .collect())
}

/// Surface `surface_id` of conversation `conversation_id`; `None` if it is gone.
pub async fn open(
    conn: &DatabaseConnection,
    conversation_id: i32,
    surface_id: &str,
) -> Result<Option<OpenedSurface>, StoreError> {
    let Some(row) = row(conn, conversation_id, surface_id).await? else {
        return Ok(None);
    };
    Ok(Some(OpenedSurface {
        components: json(&row.components_json, "components")?,
        data_model: json(&row.data_model_json, "data model")?,
        surface_id: row.surface_id,
        conversation_id: row.conversation_id,
        title: row.title,
        version: row.version,
    }))
}

/// Deletes conversation `conversation_id`'s surfaces. Conversations are
/// soft-deleted, so their cascade never fires.
pub async fn remove_for_conversation(
    conn: &DatabaseConnection,
    conversation_id: i32,
) -> Result<u64, StoreError> {
    Ok(agent_ui_surface::Entity::delete_many()
        .filter(agent_ui_surface::Column::ConversationId.eq(conversation_id))
        .exec(conn)
        .await?
        .rows_affected)
}

#[cfg(test)]
mod tests;
