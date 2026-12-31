//! `extensions.*` (revision 77): the small helpers a person adds for the code they type in the Editor. See
//! [`crate::extensions`]. Each change answers with the list as it is after it, and sends `extensions.changed`.

use std::sync::Arc;

use axum::http::StatusCode;
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};

use super::error::{ZJson, ZwiimError};
use crate::app_state::AppState;
use crate::extensions::{ExtensionError, Listed, Pack};

impl From<ExtensionError> for ZwiimError {
    fn from(e: ExtensionError) -> Self {
        let message = e.to_string();
        match e {
            ExtensionError::Unknown => Self::not_found(message),
            ExtensionError::Offline => {
                Self::new(StatusCode::BAD_GATEWAY, "extension_offline", message)
            }
            ExtensionError::Changed => {
                Self::new(StatusCode::BAD_GATEWAY, "extension_changed", message)
            }
            // What went wrong may name a folder of the Host's.
            ExtensionError::Download(_)
            | ExtensionError::Unreadable(_)
            | ExtensionError::Disk(_) => {
                tracing::warn!("[extensions] {message}");
                Self::new(
                    StatusCode::BAD_GATEWAY,
                    "extension_failed",
                    "The extension couldn't be added or removed. Try again.",
                )
            }
            ExtensionError::Db(e) => {
                tracing::warn!("[extensions] {e}");
                Self::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal",
                    "Something went wrong on the Host",
                )
            }
        }
    }
}

type ZResult<T> = Result<Json<T>, ZwiimError>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

#[derive(Serialize)]
pub struct ExtensionList {
    pub extensions: Vec<Listed>,
}

async fn listed(state: &AppState) -> ZResult<ExtensionList> {
    let extensions = state.extensions.list().await?;
    Ok(Json(ExtensionList { extensions }))
}

pub async fn extensions_list(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(Empty {}): ZJson<Empty>,
) -> ZResult<ExtensionList> {
    listed(&state).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExtensionParams {
    pub extension_id: String,
}

pub async fn extensions_add(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ExtensionParams>,
) -> ZResult<ExtensionList> {
    state.extensions.add(&p.extension_id).await?;
    listed(&state).await
}

pub async fn extensions_remove(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ExtensionParams>,
) -> ZResult<ExtensionList> {
    state.extensions.remove(&p.extension_id).await?;
    listed(&state).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExtensionSetParams {
    pub extension_id: String,
    pub on: bool,
}

pub async fn extensions_set(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ExtensionSetParams>,
) -> ZResult<ExtensionList> {
    state.extensions.set(&p.extension_id, p.on).await?;
    listed(&state).await
}

#[derive(Serialize)]
pub struct ExtensionSnippets {
    pub packs: Vec<Pack>,
}

pub async fn extensions_snippets(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(Empty {}): ZJson<Empty>,
) -> ZResult<ExtensionSnippets> {
    let packs = state.extensions.snippets().await?;
    Ok(Json(ExtensionSnippets { packs }))
}
