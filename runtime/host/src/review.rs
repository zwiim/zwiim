//! When a workspace's review moves: with its turns, and with what the person
//! writes. The record itself is [`crate::git_harness::review`].
//!
//! A review never stops a prompt, a save or a turn's end. A step that fails
//! is logged, and what was to review stays to review.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use sea_orm::{DatabaseConnection, EntityTrait};
use tokio::sync::OwnedMutexGuard;

use crate::db::entities::{conversation, folder};
use crate::git_harness::checkpoint::SkipReason;
use crate::git_harness::review;
use crate::git_harness::review_reasons::{self, Explanation};

/// Every workspace's place, by `workspace_id`. Clones share it.
#[derive(Clone, Default)]
pub struct Reviews {
    places: Arc<Mutex<HashMap<String, Place>>>,
}

#[derive(Clone, Default)]
struct Place {
    /// Held over every step that reads and then stores the record.
    lock: Arc<tokio::sync::Mutex<()>>,
    /// The turns under way.
    turns: Arc<Mutex<usize>>,
}

/// A turn in a workspace, from before its prompt went out. Dropped without
/// [`Reviews::turn_ended`], its changes simply stay to review.
pub(crate) struct ReviewTurn {
    at: Reviewed,
    turns: Arc<Mutex<usize>>,
}

impl Drop for ReviewTurn {
    fn drop(&mut self) {
        let mut turns = self.turns.lock().unwrap_or_else(|p| p.into_inner());
        *turns = turns.saturating_sub(1);
    }
}

/// A workspace that has a review.
#[derive(Clone)]
pub(crate) struct Reviewed {
    pub id: String,
    pub root: PathBuf,
    row: folder::Model,
}

impl Reviewed {
    /// `row` as one: a live repository the user sees.
    pub(crate) fn of(row: folder::Model) -> Option<Self> {
        let root = PathBuf::from(&row.path);
        (row.kind == folder::FolderKind::Regular && crate::git_repo::is_git_repo(&root)).then_some(
            Self {
                id: row.workspace_id.clone()?,
                root,
                row,
            },
        )
    }

    /// The base branch's tip, for a worktree that has one.
    pub(crate) async fn base(&self) -> Option<String> {
        crate::workspace_diff::base_tip(&self.row).await
    }
}

impl Reviews {
    fn place(&self, id: &str) -> Place {
        let mut places = self.places.lock().unwrap_or_else(|p| p.into_inner());
        places.entry(id.to_string()).or_default().clone()
    }

    /// Nothing else reads or stores workspace `id`'s record while held.
    pub(crate) async fn hold(&self, id: &str) -> OwnedMutexGuard<()> {
        self.place(id).lock.lock_owned().await
    }

    /// A turn of `conversation_id` in `root` is about to begin.
    pub(crate) async fn turn_started(
        &self,
        db: &DatabaseConnection,
        conversation_id: i32,
        root: &Path,
    ) -> Option<ReviewTurn> {
        let at = workspace_of(db, conversation_id, root).await?;
        let place = self.place(&at.id);
        let _held = place.lock.lock().await;
        let first = {
            let mut turns = place.turns.lock().unwrap_or_else(|p| p.into_inner());
            *turns += 1;
            *turns == 1
        };
        // From here on dropping it counts the turn out again.
        let turn = ReviewTurn {
            at,
            turns: place.turns.clone(),
        };
        if first {
            let base = turn.at.base().await;
            log("start", review::start(&turn.at.root, &turn.at.id, base.as_deref()).await);
        }
        Some(turn)
    }

    /// `turn` ended, however it did.
    pub(crate) async fn turn_ended(&self, turn: ReviewTurn) {
        let place = self.place(&turn.at.id);
        let _held = place.lock.lock().await;
        let at = turn.at.clone();
        drop(turn);
        if *place.turns.lock().unwrap_or_else(|p| p.into_inner()) > 0 {
            return;
        }
        let base = at.base().await;
        log("end", review::end(&at.root, &at.id, base.as_deref()).await);
    }

    /// Run `write`, which the person asked for and which touches the paths it
    /// answers with (or `paths` alone): theirs, even while an agent works.
    pub(crate) async fn write<T, E>(
        &self,
        row: &folder::Model,
        paths: &[&str],
        write: impl std::future::Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        let Some(at) = Reviewed::of(row.clone()) else {
            return write.await;
        };
        let _held = self.hold(&at.id).await;
        let before = match review::before_write(&at.root, &at.id).await {
            Ok(before) => before,
            Err(reason) => {
                log("write", Err(reason));
                None
            }
        };
        let done = write.await?;
        if let Some(before) = before {
            let paths: Vec<String> = paths.iter().flat_map(|p| names(&at.root, p)).collect();
            log("write", review::wrote(&at.root, &at.id, &before, &paths).await);
        }
        Ok(done)
    }

    /// Run `rename`, which the person asked for, of `from` to `to`: what is
    /// to review in it stays so, under its new name.
    pub(crate) async fn rename<T, E>(
        &self,
        row: &folder::Model,
        from: &str,
        to: &str,
        rename: impl std::future::Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        let Some(at) = Reviewed::of(row.clone()) else {
            return rename.await;
        };
        let _held = self.hold(&at.id).await;
        let named = |path: &str| names(&at.root, path).pop().unwrap_or_default();
        let (from, to) = (named(from), named(to));
        let before = match review::before_rename(&at.root, &at.id).await {
            Ok(before) => before,
            Err(reason) => {
                log("rename", Err(reason));
                None
            }
        };
        let done = rename.await?;
        if let Some(before) = before {
            log("rename", review::renamed(&at.root, &at.id, &before, &from, &to).await);
        }
        Ok(done)
    }
}

/// What an agent is told that has nothing to explain.
pub(crate) const NOTHING_TO_EXPLAIN: &str =
    "Not recorded: this session has no changes to review.";

/// What an agent is told in a session from before the person turned it off.
pub(crate) const EXPLAIN_OFF: &str =
    "Not recorded: the person turned this off. Don't call it again in this session.";

/// Keeps what agents say of their changes, for `explain_changes`.
pub struct Explainer {
    db: DatabaseConnection,
    reviews: Reviews,
    feed: Arc<crate::host_feed::HostFeed>,
}

impl Explainer {
    pub fn new(
        db: DatabaseConnection,
        reviews: Reviews,
        feed: Arc<crate::host_feed::HostFeed>,
    ) -> Self {
        Self { db, reviews, feed }
    }

    /// Keep `said` beside the changes in the workspace of `conversation_id`.
    /// What to tell the agent, when not all of it was of a change there.
    pub(crate) async fn explain(
        &self,
        conversation_id: i32,
        mut said: Vec<Explanation>,
    ) -> Option<String> {
        if !crate::settings::explain_changes(&self.db).await {
            return Some(EXPLAIN_OFF.into());
        }
        let Some((agent, at)) = chat_of(&self.db, conversation_id).await else {
            return Some(NOTHING_TO_EXPLAIN.into());
        };
        for e in &mut said {
            e.file = in_workspace(&at.root, &e.file);
        }
        let done = {
            let _held = self.reviews.hold(&at.id).await;
            let base = at.base().await;
            review_reasons::explain(&at.root, &at.id, base.as_deref(), &agent, &said).await
        };
        let done = match done {
            Ok(done) => done,
            Err(reason) => {
                log("explain", Err(reason));
                return Some("Not recorded: the changes could not be read.".into());
            }
        };
        if done.recorded > 0 {
            self.feed.review_changed(&at.id);
        }
        if done.missed.is_empty() {
            return None;
        }
        let missed = done.missed.iter().map(|n| match &said[*n].near {
            Some(near) => format!("{} near \"{near}\"", said[*n].file),
            None => said[*n].file.clone(),
        });
        let missed = missed.collect::<Vec<_>>().join("; ");
        Some(format!("Recorded, except where no change to review was found: {missed}. No need to call again."))
    }
}

/// An agent's `path` as Git names it: it may give a whole one, or go by a
/// linked folder.
fn in_workspace(root: &Path, path: &str) -> String {
    let given = Path::new(path);
    let real = zwiim_platform::paths::resolve(root).unwrap_or_else(|_| root.to_path_buf());
    let inside = [root, real.as_path()].iter().find_map(|r| given.strip_prefix(r).ok());
    let path = inside.unwrap_or(given).to_string_lossy();
    names(root, &path).pop().unwrap_or_default()
}

/// The names `path` may have for Git: as given, and where a linked folder on
/// the way leads.
fn names(root: &Path, path: &str) -> Vec<String> {
    let path = tidy(path);
    let real = || {
        let full = root.join(&path);
        let dir = zwiim_platform::paths::resolve(full.parent()?).ok()?;
        let dir = dir.strip_prefix(zwiim_platform::paths::resolve(root).ok()?).ok()?;
        Some(zwiim_platform::paths::with_slashes(dir.join(full.file_name()?).to_str()?).into_owned())
    };
    let real = real().filter(|real| *real != path);
    [Some(path), real].into_iter().flatten().collect()
}

/// A client's path as Git names it.
fn tidy(path: &str) -> String {
    let path = zwiim_platform::paths::with_slashes(path);
    path.split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect::<Vec<_>>()
        .join("/")
}

/// The workspace `conversation_id` works in, when `root` is its folder.
async fn workspace_of(
    db: &DatabaseConnection,
    conversation_id: i32,
    root: &Path,
) -> Option<Reviewed> {
    let (_, at) = chat_of(db, conversation_id).await?;
    Some(at).filter(|at| at.root == root)
}

/// Whose chat `conversation_id` is, and the workspace it works in.
async fn chat_of(db: &DatabaseConnection, conversation_id: i32) -> Option<(String, Reviewed)> {
    let row = conversation::Entity::find_by_id(conversation_id)
        .one(db)
        .await
        .ok()??;
    let folder = folder::Entity::find_by_id(row.folder_id)
        .one(db)
        .await
        .ok()??;
    Some((row.agent_type, Reviewed::of(folder)?))
}

fn log(step: &'static str, done: Result<(), SkipReason>) {
    match done {
        Ok(()) | Err(SkipReason::NotGit) => {}
        Err(reason) => tracing::info!(
            step,
            reason = reason.as_str(),
            "[zwiim] review not updated"
        ),
    }
}
