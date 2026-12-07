//! Agent UI over the Zwiim protocol (design §6.5, §6.6): a desktop reads a
//! surface shown in a session, and sends the person's clicks to its agent.
//! Both on the Host's computer only, as MCP Apps are.

use std::sync::Arc;

use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use super::connector::on_the_host;
use super::error::{ZJson, ZwiimError};
use crate::app_state::AppState;
use crate::session::RuntimeLauncher;
use crate::web::auth::Principal;

type ZResult<T> = Result<Json<T>, ZwiimError>;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OpenParams {
    pub session_id: String,
    pub surface_id: String,
}

/// The surface a session's request names, or `not_found`.
async fn surface(
    state: &AppState,
    session_id: &str,
    surface_id: &str,
) -> Result<crate::agent_ui::store::OpenedSurface, ZwiimError> {
    let gone = || ZwiimError::not_found("No such UI");
    let row = crate::session::resolve(&state.db.conn, session_id)
        .await
        .map_err(|_| gone())?;
    crate::agent_ui::store::open(&state.db.conn, row.id, surface_id)
        .await
        .map_err(|e| {
            tracing::warn!(error = %e, "[agent_ui] couldn't read a surface");
            ZwiimError::internal()
        })?
        .ok_or_else(gone)
}

/// `agent_ui.open {session_id, surface_id}` → `{surface_id, title, version,
/// components, data_model}`: the surface as the agent last set it.
pub async fn agent_ui_open(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<OpenParams>,
) -> ZResult<Value> {
    on_the_host(&principal)?;
    let opened = surface(&state, &p.session_id, &p.surface_id).await?;
    Ok(Json(json!({
        "surface_id": opened.surface_id,
        "title": opened.title,
        "version": opened.version,
        "components": opened.components,
        "data_model": opened.data_model,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActionParams {
    pub session_id: String,
    pub surface_id: String,
    pub name: String,
    #[serde(default)]
    pub context: serde_json::Map<String, Value>,
    #[serde(default)]
    pub user_message: Option<String>,
}

/// `agent_ui.action {session_id, surface_id, name, context, user_message?}`
/// → `{}`: a click on a surface's button, sent to the session's agent as a
/// message the person sees (`user_message`, else `name`), with the values
/// attached for the agent. Sent now, or queued behind a running turn.
pub async fn agent_ui_action(
    Extension(state): Extension<Arc<AppState>>,
    principal: Option<Extension<Principal>>,
    ZJson(p): ZJson<ActionParams>,
) -> ZResult<Value> {
    on_the_host(&principal)?;
    let opened = surface(&state, &p.session_id, &p.surface_id).await?;
    let label = p
        .user_message
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or(&p.name);
    let follow_up = crate::agent_ui::service::action_follow_up(
        label,
        &opened.title,
        &opened.surface_id,
        &p.name,
        &Value::Object(p.context),
    );
    crate::follow_ups::add(
        &state.db,
        &state.connection_manager,
        &RuntimeLauncher { state: &state },
        &state.emitter,
        &p.session_id,
        follow_up,
        None,
    )
    .await?;
    Ok(Json(json!({})))
}
