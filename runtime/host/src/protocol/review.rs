//! `review.*`: what agents changed in a workspace and the person has not
//! decided on. See [`crate::git_harness::review`].

use std::path::Path;
use std::sync::Arc;

use axum::http::StatusCode;
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use super::error::{ZJson, ZwiimError};
use crate::app_state::AppState;
use crate::git_harness::review_decide::{
    self, Decided, Decision, ReviewChange, ReviewDetail, ReviewError, ReviewList, Target,
};
use crate::git_harness::{GitError, GitErrorCode};
use crate::review::Reviewed;
use crate::workspace;

impl From<ReviewError> for ZwiimError {
    fn from(e: ReviewError) -> Self {
        match e {
            ReviewError::Moved => Self::new(
                StatusCode::CONFLICT,
                "review_moved",
                "This change moved while you read it. Look again.",
            ),
            ReviewError::Git(e) => e.into(),
        }
    }
}

type ZResult<T> = Result<Json<T>, ZwiimError>;

/// Live workspace `workspace_id`, as one with a review.
async fn place(state: &AppState, workspace_id: &str) -> Result<Reviewed, ZwiimError> {
    let row = workspace::resolve(&state.db.conn, workspace_id).await?;
    Reviewed::of(row).ok_or_else(|| {
        GitError::new(GitErrorCode::NotAGitRepository, "The workspace is not a git repository")
            .into()
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReviewListParams {
    pub workspace_id: String,
}

/// Reading takes no lock: a save or a prompt never waits for a list.
pub async fn review_list(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ReviewListParams>,
) -> ZResult<ReviewList> {
    let at = place(&state, &p.workspace_id).await?;
    let base = at.base().await;
    Ok(Json(review_decide::list(&at.root, &at.id, base.as_deref()).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReviewFileParams {
    pub workspace_id: String,
    pub file: String,
}

pub async fn review_file(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ReviewFileParams>,
) -> ZResult<ReviewDetail> {
    let at = place(&state, &p.workspace_id).await?;
    let base = at.base().await;
    let mut detail = review_decide::detail(&at.root, &at.id, base.as_deref(), &p.file).await?;
    if !crate::settings::explain_changes(&state.db.conn).await {
        detail.reasons.clear();
    }
    Ok(Json(detail))
}

/// The two sides of the file the person decided on, from `review.file`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Seen {
    pub kept_id: Option<String>,
    pub now_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReviewDecideParams {
    pub workspace_id: String,
    /// All there is to review when absent.
    #[serde(default)]
    pub file: Option<String>,
    /// One change of `file`, as `review.file` gave it. Needs `seen`.
    #[serde(default)]
    pub change: Option<ReviewChange>,
    #[serde(default)]
    pub seen: Option<Seen>,
    /// With no file: `list_id` of the `review.list` the person saw.
    #[serde(default)]
    pub list_id: Option<String>,
}

async fn decide(
    state: &AppState,
    p: ReviewDecideParams,
    decision: Decision,
) -> Result<Decided, ZwiimError> {
    if p.file.is_none() && (p.change.is_some() || p.seen.is_some()) {
        return Err(ZwiimError::invalid_request("Name the file"));
    }
    if p.change.is_some() && p.seen.is_none() {
        return Err(ZwiimError::invalid_request("A change needs `seen`"));
    }
    let at = place(state, &p.workspace_id).await?;
    if decision == Decision::Undo && p.file.is_none() {
        let row = workspace::resolve(&state.db.conn, &p.workspace_id).await?;
        let (busy, session_ids) =
            workspace::busy_agents(&state.db.conn, &state.connection_manager, &row, None).await?;
        if busy > 0 {
            return Err(ZwiimError::workspace_busy(busy, 0, session_ids));
        }
    }
    let target = Target {
        file: p.file,
        change: p.change,
        seen: p.seen.map(|s| (s.kept_id, s.now_id)),
        list_id: p.list_id,
    };
    let decided = {
        let _held = state.reviews().hold(&at.id).await;
        let base = at.base().await;
        review_decide::decide(&at.root, &at.id, base.as_deref(), &target, decision).await?
    };
    state.host_feed.review_changed(&p.workspace_id);
    Ok(decided)
}

pub async fn review_keep(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ReviewDecideParams>,
) -> ZResult<Value> {
    let done = decide(&state, p, Decision::Keep).await?;
    Ok(Json(json!({ "put_back": done.put_back })))
}

pub async fn review_undo(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ReviewDecideParams>,
) -> ZResult<Decided> {
    Ok(Json(decide(&state, p, Decision::Undo).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReviewPutBackParams {
    pub workspace_id: String,
    /// From the last `review.keep` or `review.undo`.
    pub put_back: String,
}

pub async fn review_put_back(
    Extension(state): Extension<Arc<AppState>>,
    ZJson(p): ZJson<ReviewPutBackParams>,
) -> ZResult<Value> {
    let at = place(&state, &p.workspace_id).await?;
    {
        let _held = state.reviews().hold(&at.id).await;
        let base = at.base().await;
        let root: &Path = &at.root;
        review_decide::put_back(root, &at.id, base.as_deref(), &p.put_back).await?;
    }
    state.host_feed.review_changed(&p.workspace_id);
    Ok(Json(json!({})))
}
