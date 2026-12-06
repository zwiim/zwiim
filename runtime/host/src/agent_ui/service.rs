//! Agent UI's service (design §6.2, §6.3, §6.5): takes an agent's
//! `show_ui` call, keeps what is valid and tells the clients; turns a
//! person's click into a message to the chat's agent.

use serde_json::{json, Value};
use tokio::sync::broadcast;

use super::store::{self, Applied, StoreError};
use super::validate::validate;
use super::A2uiError;
use crate::acp::types::PromptInputBlock;
use crate::follow_ups::FollowUp;

/// A change to a chat's surfaces, for the clients.
#[derive(Clone, Debug, PartialEq)]
pub struct SurfaceChange {
    pub conversation_id: i32,
    pub applied: Applied,
}

/// What `show_ui` answers the agent.
#[derive(Clone, Debug, PartialEq)]
pub enum ShowUiAck {
    Shown { surface_id: String },
    Refused { errors: Vec<A2uiError> },
}

impl ShowUiAck {
    /// `{"shown": true, "surface_id"}` or `{"shown": false, "errors": [...]}`.
    pub fn to_json(&self) -> Value {
        match self {
            Self::Shown { surface_id } => json!({ "shown": true, "surface_id": surface_id }),
            Self::Refused { errors } => json!({ "shown": false, "errors": errors }),
        }
    }

    fn refused(code: &'static str, path: &str, message: impl Into<String>) -> Self {
        Self::Refused {
            errors: vec![A2uiError {
                code,
                surface_id: String::new(),
                path: path.to_string(),
                message: message.into(),
            }],
        }
    }
}

pub struct AgentUi {
    conn: sea_orm::DatabaseConnection,
    changes: broadcast::Sender<SurfaceChange>,
}

impl AgentUi {
    pub fn new(conn: sea_orm::DatabaseConnection) -> Self {
        Self {
            conn,
            changes: broadcast::channel(64).0,
        }
    }

    /// Changes to every chat's surfaces, as they are kept.
    pub fn subscribe(&self) -> broadcast::Receiver<SurfaceChange> {
        self.changes.subscribe()
    }

    /// Checks `show_ui`'s arguments for conversation `conversation_id`,
    /// keeps them when valid, and tells the clients.
    pub async fn show(&self, conversation_id: i32, args: &Value) -> ShowUiAck {
        let existing = match store::components_by_surface(&self.conn, conversation_id).await {
            Ok(existing) => existing,
            Err(e) => {
                tracing::warn!("[agent_ui] couldn't read a chat's surfaces: {e}");
                return ShowUiAck::refused(
                    "VALIDATION_FAILED",
                    "",
                    "Zwiim couldn't keep this UI; try again.",
                );
            }
        };
        let changes = match validate(args, &existing) {
            Ok(changes) => changes,
            Err(errors) => return ShowUiAck::Refused { errors },
        };
        let title = args["title"].as_str().unwrap_or_default();
        let applied = match store::apply(&self.conn, conversation_id, title, changes).await {
            Ok(applied) => applied,
            Err(StoreError::TooMany) => {
                return ShowUiAck::refused(
                    "VALIDATION_FAILED",
                    "/messages",
                    format!(
                        "This chat already shows {} UIs; update or delete one instead.",
                        store::MAX_SURFACES
                    ),
                )
            }
            Err(StoreError::Gone(surface_id)) => {
                return ShowUiAck::refused(
                    "VALIDATION_FAILED",
                    "/messages",
                    format!("Surface {surface_id} is gone; create it again."),
                )
            }
            Err(e) => {
                tracing::warn!("[agent_ui] couldn't keep a surface: {e}");
                return ShowUiAck::refused(
                    "VALIDATION_FAILED",
                    "",
                    "Zwiim couldn't keep this UI; try again.",
                );
            }
        };
        let surface_id = applied
            .last()
            .map(|a| a.surface_id.clone())
            .unwrap_or_default();
        for applied in applied {
            let _ = self.changes.send(SurfaceChange {
                conversation_id,
                applied,
            });
        }
        ShowUiAck::Shown { surface_id }
    }
}

/// The message a click on a surface's button sends the chat's agent: the
/// person sees `label`; the agent also gets which UI it came from and the
/// values in it now, in a notice the transcript doesn't show.
pub fn action_follow_up(
    label: &str,
    title: &str,
    surface_id: &str,
    name: &str,
    context: &Value,
) -> FollowUp {
    let notice = format!(
        "The person clicked \"{label}\" in the UI \"{title}\" (show_ui surface `{surface_id}`, event `{name}`). Its values: {context}"
    );
    let rest: Vec<PromptInputBlock> = crate::harness::compose_turn(Vec::new(), None, &[notice]);
    FollowUp::new(label.to_string(), rest, 0)
}

#[cfg(test)]
mod tests;
