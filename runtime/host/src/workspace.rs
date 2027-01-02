//! Zwiim-owned workspace facade over the Folder engine.
//!
//! A workspace is a user-facing Folder row — a root project or a managed git
//! worktree — addressed on the client boundary only by its opaque
//! `workspace_id` (minted in `folder::ActiveModel::before_save`). Chat scratch
//! folders have no `workspace_id` and never appear here. `folder.id` never
//! leaves this module's callers.
//!
//! A removed worktree keeps its row (soft-deleted) and its sessions: they stay
//! listable and readable under the same `workspace_id`, but nothing may run in
//! it again — resolving it for work fails with `workspace_removed`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use sea_orm::{
    ActiveModelTrait, ColumnTrait, DatabaseConnection, EntityTrait, IntoActiveModel,
    PaginatorTrait, QueryFilter, QueryOrder, QuerySelect, Set,
};
use serde::Serialize;
use tokio::sync::{OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock};

use crate::acp::manager::ConnectionManager;
use crate::app_error::{AppCommandError, AppErrorCode};
use crate::commands::folders;
use crate::db::entities::conversation;
use crate::db::entities::folder::{self, FolderKind};
use crate::db::error::DbError;
use crate::db::AppDatabase;
use crate::git_harness::{
    self, checkpoint, GitCaller, GitError, GitErrorCode, GitHost, GitOp, PrLifecycle,
};
use crate::protocol::error::ZwiimError;
use crate::terminal::manager::TerminalManager;
use crate::web::event_bridge::EventEmitter;

pub mod clone;
mod copied_files;
pub mod layout;
mod names;
pub mod ports;
pub mod previews;
mod publish;
mod repo_init;
pub(crate) mod resolve;
pub mod scripts;
pub(crate) mod zwiim_dir;

pub(crate) use publish::check_target;
pub use publish::{inspect, GitState, Inspection, Publish};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceKind {
    Root,
    Worktree,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct WorkspaceInfo {
    pub workspace_id: String,
    pub name: String,
    pub alias: Option<String>,
    /// Absolute host path. Host-internal: never serialized to clients, who
    /// address the workspace by `workspace_id` and use relative paths.
    #[serde(skip_serializing)]
    pub path: String,
    pub kind: WorkspaceKind,
    /// The root workspace a worktree was created from; `None` for roots.
    pub parent_workspace_id: Option<String>,
    /// Git sees a repository here now (`.git` at the workspace's own
    /// folder); `false` for a plain folder, which is still a full workspace,
    /// and once removed. Only a repository has worktrees and branches.
    pub is_git_repo: bool,
    /// Branch checked out now; `None` when detached, not a repo, or removed.
    pub branch: Option<String>,
    /// For a worktree: the root's branch it was created from.
    pub base_branch: Option<String>,
    /// For a worktree: the commit its branch started at.
    pub base_commit: Option<String>,
    /// A removed worktree: its sessions are readable, nothing runs in it.
    pub removed: bool,
    /// A removed worktree that was hidden: its checkout is still on disk.
    pub checkout_kept: bool,
    /// Roots only: `~` or `~/Projects/zwiim` when inside the host user's
    /// home, else `None`. Presentation only; never a host path.
    pub display_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct WorktreeRemoved {
    pub workspace_id: String,
    pub parent_workspace_id: String,
    /// Sessions that stay attached to the removed workspace, readable only.
    pub kept_sessions: u32,
    /// The branch the checkout was on, if any.
    pub branch: Option<String>,
    /// Whether that branch was deleted along with the checkout.
    pub branch_deleted: bool,
    /// Why a branch asked to be deleted was kept, to show the user.
    pub branch_kept_reason: Option<String>,
    /// How the repository's archive script ended, when one ran.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archive_script: Option<scripts::ScriptRun>,
    /// The worktree was hidden: its checkout stays on disk, locked in git.
    pub checkout_kept: bool,
}

fn not_found(workspace_id: &str) -> AppCommandError {
    AppCommandError::not_found("Workspace not found").with_detail(workspace_id.to_string())
}

fn removed(workspace_id: &str) -> AppCommandError {
    AppCommandError::new(AppErrorCode::WorkspaceRemoved, "The workspace was removed")
        .with_detail(workspace_id.to_string())
}

fn db_err(e: sea_orm::DbErr) -> AppCommandError {
    AppCommandError::from(DbError::from(e))
}

/// Whether soft-deleted Folder `row` is a removed worktree workspace (as
/// opposed to a root the legacy surface hid, which simply stops resolving).
fn is_removed_worktree(row: &folder::Model) -> bool {
    crate::db::service::folder_service::is_archived_worktree(row)
}

/// Whether Folder `row` is a hidden worktree: archived, its checkout kept on
/// disk (the folder still has its `.git` entry).
fn is_hidden_worktree(row: &folder::Model) -> bool {
    is_removed_worktree(row) && has_checkout(&row.path)
}

/// Whether folder `path` still holds a checkout (its `.git` entry).
fn has_checkout(path: &str) -> bool {
    Path::new(path).join(".git").symlink_metadata().is_ok()
}

/// Whether checkout `path` is a hidden worktree's, however either is spelled.
pub(crate) async fn is_hidden_worktree_path(conn: &DatabaseConnection, path: &str) -> bool {
    let Some(name) = Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()) else {
        return false;
    };
    let wanted = spelled_canonically(path);
    // Only the rows ending in its folder's name; git and the row may spell
    // the rest differently (`/var` and `/private/var`).
    folder::Entity::find()
        .filter(folder::Column::Kind.eq(FolderKind::Regular))
        .filter(folder::Column::DeletedAt.is_not_null())
        .filter(folder::Column::Path.ends_with(format!("/{name}")))
        .all(conn)
        .await
        .is_ok_and(|rows| {
            rows.iter()
                .any(|row| is_hidden_worktree(row) && spelled_canonically(&row.path) == wanted)
        })
}

/// Refuse Folder `row` when it is a removed worktree workspace.
pub(crate) fn ensure_not_removed(row: &folder::Model) -> Result<(), AppCommandError> {
    match is_removed_worktree(row) {
        true => Err(removed(row.workspace_id.as_deref().unwrap_or_default())),
        false => Ok(()),
    }
}

async fn find(
    conn: &DatabaseConnection,
    workspace_id: &str,
) -> Result<Option<folder::Model>, AppCommandError> {
    folder::Entity::find()
        .filter(folder::Column::WorkspaceId.eq(workspace_id))
        .filter(folder::Column::Kind.eq(FolderKind::Regular))
        .one(conn)
        .await
        .map_err(db_err)
}

/// `workspace_id → Folder row` for work in it. Only live user-facing rows
/// resolve; a removed worktree fails with `WorkspaceRemoved`.
pub async fn resolve(
    conn: &DatabaseConnection,
    workspace_id: &str,
) -> Result<folder::Model, AppCommandError> {
    match find(conn, workspace_id).await? {
        Some(row) if row.deleted_at.is_none() => Ok(row),
        Some(row) if is_removed_worktree(&row) => Err(removed(workspace_id)),
        _ => Err(not_found(workspace_id)),
    }
}

/// `workspace_id → Folder row` for reading its sessions: a live workspace or
/// a removed worktree.
pub async fn resolve_readable(
    conn: &DatabaseConnection,
    workspace_id: &str,
) -> Result<folder::Model, AppCommandError> {
    match find(conn, workspace_id).await? {
        Some(row) if row.deleted_at.is_none() || is_removed_worktree(&row) => Ok(row),
        _ => Err(not_found(workspace_id)),
    }
}

/// The host path of a live root workspace named by `workspace_id`, for
/// `workspace.add` / `workspace.inspect` to re-open by id instead of a host
/// path. A worktree id refuses with `invalid_input` (the Host already knows
/// its path; publishing applies to the root); an unknown or removed id with
/// `not_found`.
pub async fn root_path(
    conn: &DatabaseConnection,
    workspace_id: &str,
) -> Result<String, ZwiimError> {
    match find(conn, workspace_id).await? {
        Some(row) if row.deleted_at.is_none() && row.parent_id.is_none() => Ok(row.path),
        Some(row) if row.deleted_at.is_none() || is_removed_worktree(&row) => Err(
            ZwiimError::invalid_input("Choose a repository, not a worktree"),
        ),
        _ => Err(not_found(workspace_id).into()),
    }
}

/// The `workspace_id` of Folder row `folder_id`, if it is a live user-facing
/// workspace.
pub async fn workspace_id_of(
    conn: &DatabaseConnection,
    folder_id: i32,
) -> Result<Option<String>, AppCommandError> {
    Ok(folder::Entity::find_by_id(folder_id)
        .filter(folder::Column::DeletedAt.is_null())
        .one(conn)
        .await
        .map_err(db_err)?
        .and_then(|f| f.workspace_id))
}

/// The `workspace_id` of the root workspace that live workspace directory
/// `dir` belongs to: a worktree's parent, or the workspace itself.
pub async fn root_workspace_id_for_dir(
    conn: &DatabaseConnection,
    dir: &str,
) -> Result<Option<String>, AppCommandError> {
    let row = folder::Entity::find()
        .filter(folder::Column::Path.eq(dir))
        .filter(folder::Column::Kind.eq(FolderKind::Regular))
        .filter(folder::Column::DeletedAt.is_null())
        .one(conn)
        .await
        .map_err(db_err)?;
    match row {
        Some(row) => match row.parent_id {
            Some(parent) => workspace_id_of(conn, parent).await,
            None => Ok(row.workspace_id),
        },
        None => Ok(None),
    }
}

// ─── launch / removal gate ───────────────────────────────────────────────

/// Per-workspace gate that makes worktree removal atomic with respect to
/// starting work there: agent launches and terminal spawns hold it shared
/// until the new process is registered; removal holds it exclusively from its
/// running-work check through the soft-delete. Keyed by Folder row id.
static GATES: LazyLock<std::sync::Mutex<HashMap<i32, Arc<RwLock<()>>>>> =
    LazyLock::new(Default::default);

fn gate(folder_id: i32) -> Arc<RwLock<()>> {
    let mut gates = GATES.lock().unwrap_or_else(|e| e.into_inner());
    // Drop gates nobody holds or waits on.
    gates.retain(|_, gate| Arc::strong_count(gate) > 1);
    gates.entry(folder_id).or_default().clone()
}

/// Held while an agent or terminal is being started in a workspace.
pub type LaunchGuard = OwnedRwLockReadGuard<()>;

/// Enter Folder row `folder_id` to start an agent or terminal there. Returns
/// the row as it is once no removal can run concurrently; a removed worktree
/// fails with `WorkspaceRemoved`, so nothing is ever started in (or instead
/// of) a removed checkout. Hold the guard until the process is registered.
pub(crate) async fn begin_launch(
    conn: &DatabaseConnection,
    folder_id: i32,
) -> Result<(folder::Model, LaunchGuard), AppCommandError> {
    let guard = gate(folder_id).read_owned().await;
    let row = folder::Entity::find_by_id(folder_id)
        .one(conn)
        .await
        .map_err(db_err)?
        .ok_or_else(|| AppCommandError::not_found("Workspace not found"))?;
    if is_removed_worktree(&row) {
        return Err(removed(row.workspace_id.as_deref().unwrap_or_default()));
    }
    Ok((row, guard))
}

/// Held while a workspace's checkout itself changes under its agents.
pub(crate) type ExclusiveGuard = OwnedRwLockWriteGuard<()>;

/// Hold Folder row `folder_id` exclusively: no agent launch, prompt send or
/// terminal spawn starts there until the guard drops.
pub(crate) async fn enter_exclusive(folder_id: i32) -> ExclusiveGuard {
    gate(folder_id).write_owned().await
}

/// Stop the idle agents in Folder row `folder_id` (path spellings `dirs`),
/// whose folder is being archived. Call holding its gate, after every refusal.
async fn stop_idle_agents(connections: &ConnectionManager, folder_id: i32, dirs: &[&Path]) {
    for id in connections.idle_in_folder(folder_id, dirs).await {
        if let Err(e) = connections.disconnect(&id).await {
            tracing::warn!(error = %e, "[workspace] could not stop an idle agent");
        }
    }
}

/// The agents working in `row`'s workspace (a turn runs or a request waits on
/// the user), leaving out connection `except`: how many, and the sessions they
/// belong to. An agent not bound to a session yet is only counted.
pub(crate) async fn busy_agents(
    conn: &DatabaseConnection,
    connections: &ConnectionManager,
    row: &folder::Model,
    except: Option<&str>,
) -> Result<(usize, Vec<String>), AppCommandError> {
    let path = PathBuf::from(&row.path);
    let canonical = zwiim_platform::paths::resolve(&path).unwrap_or_else(|_| path.clone());
    let spellings = [path.as_path(), canonical.as_path()];
    let busy = connections.busy_in_folder(row.id, &spellings, except).await;
    session_ids_of(conn, &busy)
        .await
        .map(|ids| (busy.len(), ids))
}

/// The session ids of the bound conversations among `agents`.
async fn session_ids_of(
    conn: &DatabaseConnection,
    agents: &[Option<i32>],
) -> Result<Vec<String>, AppCommandError> {
    let bound: Vec<i32> = agents.iter().flatten().copied().collect();
    Ok(conversation::Entity::find()
        .filter(conversation::Column::Id.is_in(bound))
        .filter(conversation::Column::SessionId.is_not_null())
        .all(conn)
        .await
        .map_err(db_err)?
        .into_iter()
        .filter_map(|c| c.session_id)
        .collect())
}

/// [`resolve`] + [`begin_launch`] for a client-addressed workspace.
pub(crate) async fn resolve_for_launch(
    conn: &DatabaseConnection,
    workspace_id: &str,
) -> Result<(folder::Model, LaunchGuard), AppCommandError> {
    let row = resolve(conn, workspace_id).await?;
    begin_launch(conn, row.id).await
}

// ─── projection ──────────────────────────────────────────────────────────

/// Whether the folder is a repository now, and its branch. A repository is
/// the folder holding `.git` itself (a file in a linked worktree), the same
/// test `create_worktree` applies: a plain folder inside some other
/// repository is not one.
async fn live_git(row: &folder::Model) -> (bool, Option<String>) {
    if row.deleted_at.is_some() {
        return (false, None);
    }
    let dot_git = Path::new(&row.path).join(".git");
    if tokio::fs::symlink_metadata(dot_git).await.is_err() {
        return (false, None);
    }
    let branch = folders::resolve_git_head(&row.path)
        .await
        .ok()
        .and_then(|head| head.branch);
    (true, branch)
}

pub(crate) async fn info(
    conn: &DatabaseConnection,
    row: folder::Model,
) -> Result<WorkspaceInfo, AppCommandError> {
    let parent_workspace_id = match row.parent_id {
        Some(parent_id) => workspace_id_of(conn, parent_id).await?,
        None => None,
    };
    let git = live_git(&row).await;
    let checkout_kept = is_hidden_worktree(&row);
    Ok(to_info(row, parent_workspace_id, git, checkout_kept))
}

/// The host user's home directory, canonical; `None` when there is none.
pub(crate) fn home_dir() -> Option<&'static Path> {
    static HOME: LazyLock<Option<PathBuf>> =
        LazyLock::new(|| zwiim_platform::paths::home().and_then(|h| zwiim_platform::paths::resolve(&h).ok()));
    HOME.as_deref()
}

/// `~` or `~/a/b` for a path inside `home`, else `None`. Presentation only.
fn display_path(path: &str, home: Option<&Path>) -> Option<String> {
    let rel = Path::new(path).strip_prefix(home?).ok()?;
    let rel = rel.to_string_lossy();
    let rel = zwiim_platform::paths::with_slashes(&rel);
    Some(if rel.is_empty() {
        "~".to_string()
    } else {
        format!("~/{rel}")
    })
}

fn to_info(
    row: folder::Model,
    parent_workspace_id: Option<String>,
    (is_git_repo, branch): (bool, Option<String>),
    checkout_kept: bool,
) -> WorkspaceInfo {
    let display_path = match row.parent_id {
        None => display_path(&row.path, home_dir()),
        Some(_) => None,
    };
    WorkspaceInfo {
        display_path,
        removed: is_removed_worktree(&row),
        checkout_kept,
        workspace_id: row.workspace_id.unwrap_or_default(),
        name: row.name,
        alias: row.alias,
        path: row.path,
        kind: if row.parent_id.is_some() {
            WorkspaceKind::Worktree
        } else {
            WorkspaceKind::Root
        },
        parent_workspace_id,
        is_git_repo,
        branch,
        base_branch: row.base_branch,
        base_commit: row.base_commit,
    }
}

/// The live workspace a directory belongs to: the one whose root is `dir` or,
/// failing that, the nearest one containing it.
pub fn workspace_for_dir(workspaces: &[WorkspaceInfo], dir: &str) -> Option<String> {
    let dir = std::path::Path::new(dir);
    workspaces
        .iter()
        .filter(|w| !w.removed && zwiim_platform::paths::contains(Path::new(&w.path), dir))
        .max_by_key(|w| w.path.len())
        .map(|w| w.workspace_id.clone())
}

/// Every user-facing workspace the host knows: the live ones, plus removed
/// worktrees of a live root that still hold sessions to read or were hidden
/// (their checkout kept).
pub async fn list(conn: &DatabaseConnection) -> Result<Vec<WorkspaceInfo>, AppCommandError> {
    let live = folder::Entity::find()
        .filter(folder::Column::Kind.eq(FolderKind::Regular))
        .filter(folder::Column::DeletedAt.is_null())
        .filter(folder::Column::WorkspaceId.is_not_null())
        .order_by_asc(folder::Column::Id)
        .all(conn)
        .await
        .map_err(db_err)?;
    let ids: HashMap<i32, String> = live
        .iter()
        .filter_map(|r| r.workspace_id.clone().map(|w| (r.id, w)))
        .collect();

    let removed_rows = folder::Entity::find()
        .filter(folder::Column::Kind.eq(FolderKind::Regular))
        .filter(folder::Column::DeletedAt.is_not_null())
        .filter(folder::Column::ParentId.is_in(ids.keys().copied()))
        .filter(folder::Column::WorkspaceId.is_not_null())
        .order_by_asc(folder::Column::Id)
        .all(conn)
        .await
        .map_err(db_err)?;
    let with_sessions: HashSet<i32> = if removed_rows.is_empty() {
        HashSet::new()
    } else {
        conversation::Entity::find()
            .select_only()
            .column(conversation::Column::FolderId)
            .filter(conversation::Column::FolderId.is_in(removed_rows.iter().map(|r| r.id)))
            .filter(conversation::Column::SessionId.is_not_null())
            .filter(conversation::Column::DeletedAt.is_null())
            .into_tuple::<i32>()
            .all(conn)
            .await
            .map_err(db_err)?
            .into_iter()
            .collect()
    };

    // Each row with whether its checkout was kept, checked once.
    let mut rows: Vec<(folder::Model, bool)> = live.into_iter().map(|r| (r, false)).collect();
    rows.extend(
        removed_rows
            .into_iter()
            .map(|r| {
                let kept = is_hidden_worktree(&r);
                (r, kept)
            })
            .filter(|(r, kept)| *kept || with_sessions.contains(&r.id)),
    );
    rows.sort_by_key(|(r, _)| r.id);
    let gits = futures::future::join_all(rows.iter().map(|(r, _)| live_git(r))).await;
    Ok(rows
        .into_iter()
        .zip(gits)
        .map(|((r, kept), git)| {
            let parent = r.parent_id.and_then(|p| ids.get(&p).cloned());
            to_info(r, parent, git, kept)
        })
        .collect())
}

/// `path` as `add` takes it: absolute, an existing directory, canonical, and
/// not a Host-internal folder.
pub(crate) async fn canonical_for_add(db: &AppDatabase, path: &str) -> Result<PathBuf, ZwiimError> {
    let requested = Path::new(path);
    if !requested.is_absolute() {
        return Err(AppCommandError::invalid_input("Path must be absolute").into());
    }
    let canonical = zwiim_platform::paths::resolve(requested)
        .ok()
        .filter(|p| p.is_dir())
        .ok_or_else(|| AppCommandError::not_found("Directory not found"))?;
    let canonical_str = canonical.to_string_lossy().into_owned();
    // A host-internal scratch folder has no workspace identity: refuse it
    // before touching it.
    let known = folder::Entity::find()
        .filter(folder::Column::Path.eq(canonical_str.as_str()))
        .one(&db.conn)
        .await
        .map_err(db_err)?;
    if known.is_some_and(|r| r.kind != FolderKind::Regular) {
        return Err(not_a_workspace().into());
    }
    Ok(canonical)
}

/// Register the host directory `path` as a workspace through the existing
/// open-folder path. Re-adding a known (or previously removed) directory
/// revives its row, which keeps its original `workspace_id`. A folder with no
/// `.git` is first made a repository with one "Initial Commit", and a
/// repository with no commit yet gets that commit; if it would be large it is
/// refused with `large_folder` unless `allow_large`.
/// `publish`: also create a private GitHub repository, set it as `origin`
/// and push, before registering.
pub async fn add(
    db: &AppDatabase,
    emitter: &EventEmitter,
    path: &str,
    allow_large: bool,
    publish: Option<Publish>,
) -> Result<WorkspaceInfo, ZwiimError> {
    let canonical = canonical_for_add(db, path).await?;

    // Spawned so that it completes, or rolls back, even if the request is
    // dropped mid-way.
    let conn = db.conn.clone();
    let emitter = emitter.clone();
    tokio::spawn(async move {
        let db = AppDatabase { conn };
        init_and_register(&db, &emitter, canonical, allow_large, publish).await
    })
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "[workspace] add: the repository task did not finish");
        ZwiimError::internal()
    })?
}

/// Serializes making repositories Host-wide, so two callers never both see
/// a folder without `.git` and one rolls back the other's repository.
static REPO_INIT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Held by anything that may make a folder a repository (`add`, the startup
/// sweep) from its `has_git` check through registration or rollback.
pub(crate) async fn repo_init_lock() -> tokio::sync::MutexGuard<'static, ()> {
    REPO_INIT.lock().await
}

/// Under the repository-init lock: make `canonical` a repository unless it
/// already has `.git`, or give an unborn one its first commit (refusing a
/// large first commit without `allow_large`; an init the Host stopped in is
/// undone and redone), publish it when asked, then register it, undoing what
/// this call made if registering fails (a repository `publish` already put on
/// GitHub is never undone).
async fn init_and_register(
    db: &AppDatabase,
    emitter: &EventEmitter,
    canonical: PathBuf,
    allow_large: bool,
    publish: Option<Publish>,
) -> Result<WorkspaceInfo, ZwiimError> {
    let _init = repo_init_lock().await;
    if repo_init::recover_interrupted(&canonical).await {
        tracing::info!("[workspace] add: undid an unfinished repository init");
    }
    let repo = canonical.to_string_lossy().into_owned();
    let had_git = repo_init::has_git(&canonical);
    let identity = match &publish {
        Some(p) => {
            check_target(&p.owner, &p.name)?;
            if had_git && has_origin(&repo).await {
                return Err(ZwiimError::invalid_input(
                    "This folder already has a GitHub remote",
                ));
            }
            Some(publish::account(p, &repo).await?)
        }
        None => None,
    };
    let unborn = had_git && repo_init::is_unborn(&canonical, &[]).await;
    if !had_git || unborn {
        let dir = canonical.clone();
        let size = tokio::task::spawn_blocking(move || repo_init::measure_first_commit(&dir))
            .await
            .map_err(|e| {
                tracing::error!(error = %e, "[workspace] add: measuring did not finish");
                ZwiimError::internal()
            })?;
        if size.is_large() && !allow_large {
            return Err(ZwiimError::large_folder(
                size.files,
                size.bytes,
                size.at_least,
            ));
        }
    }
    let mut made = if !had_git {
        let created = match &identity {
            Some(identity) => repo_init::init_published_repository(&canonical, identity).await,
            None => repo_init::init_repository(&canonical).await,
        };
        created
            .map_err(|e| {
                tracing::warn!("[workspace] making a Git repository failed: {e}");
                ZwiimError::repository_init_failed()
            })?
            .map(repo_init::Made::Repository)
    } else if unborn {
        Some(repo_init::Made::FirstCommit(
            repo_init::commit_unborn(&canonical, &[], identity.as_ref())
                .await
                .map_err(|e| {
                    tracing::warn!("[workspace] the first commit failed: {e}");
                    ZwiimError::repository_init_failed()
                })?,
        ))
    } else {
        None
    };
    if let (Some(p), Some(identity)) = (&publish, &identity) {
        // On GitHub once this succeeds: a registration failure must not
        // undo it.
        publish::publish(&canonical, p, identity, made.take()).await?;
    }

    match register(db, repo).await {
        Ok((detail, row)) => {
            folders::emit_folder_upsert(emitter, detail);
            Ok(info(&db.conn, row).await?)
        }
        Err(e) => {
            if let Some(m) = made {
                m.undo(&canonical).await;
            }
            Err(e.into())
        }
    }
}

fn not_a_workspace() -> AppCommandError {
    AppCommandError::invalid_input("Directory cannot be used as a workspace")
}

/// Register (or revive) the folder row; only a `Regular` row with a
/// `workspace_id` is a workspace.
async fn register(
    db: &AppDatabase,
    path: String,
) -> Result<(crate::models::FolderDetail, folder::Model), AppCommandError> {
    let detail = folders::open_folder_core(db, path).await?;
    let row = folder::Entity::find_by_id(detail.id)
        .one(&db.conn)
        .await
        .map_err(db_err)?
        .ok_or_else(|| AppCommandError::not_found("Workspace not found"))?;
    if row.kind != FolderKind::Regular || row.workspace_id.is_none() {
        return Err(not_a_workspace());
    }
    Ok((detail, row))
}

/// Host start: make every live root that is still a plain folder a
/// repository, so a worktree can be made from it. A folder whose first commit
/// would be large is skipped (nobody is there to confirm); a failure is logged
/// and the sweep moves on. An init the Host stopped in is undone first. Clients learn of each through the folder upsert.
/// The repository-init lock is held per folder, so a concurrent `add` never
/// races the sweep on one folder nor waits for the whole sweep.
pub async fn init_plain_roots(db: &AppDatabase, emitter: &EventEmitter) {
    let rows = match folder::Entity::find()
        .filter(folder::Column::Kind.eq(FolderKind::Regular))
        .filter(folder::Column::DeletedAt.is_null())
        .filter(folder::Column::ParentId.is_null())
        .filter(folder::Column::WorkspaceId.is_not_null())
        .all(&db.conn)
        .await
    {
        Ok(rows) => rows,
        Err(e) => {
            tracing::warn!("[workspace] listing roots to make repositories failed: {e}");
            return;
        }
    };
    for row in rows {
        let path = PathBuf::from(&row.path);
        {
            let _init = repo_init_lock().await;
            if repo_init::recover_interrupted(&path).await {
                tracing::info!(
                    "[workspace] host start: undid an unfinished repository init in {}",
                    row.path
                );
            }
            if !path.is_dir() || repo_init::has_git(&path) || !is_live_root(db, row.id).await {
                continue;
            }
            let dir = path.clone();
            let size =
                match tokio::task::spawn_blocking(move || repo_init::measure_first_commit(&dir))
                    .await
                {
                    Ok(size) => size,
                    Err(e) => {
                        tracing::error!(
                            error = %e,
                            "[workspace] host start: measuring {} did not finish",
                            row.path
                        );
                        continue;
                    }
                };
            if size.is_large() {
                tracing::info!(
                    "[workspace] {} stays a plain folder: its first commit is large ({} files, {} bytes{})",
                    row.path,
                    size.files,
                    size.bytes,
                    if size.at_least { " or more" } else { "" }
                );
                continue;
            }
            if let Err(e) = repo_init::init_repository(&path).await {
                tracing::warn!(
                    "[workspace] making {} a Git repository failed: {e}",
                    row.path
                );
                continue;
            }
        }
        match folders::get_folder_core(db, row.id).await {
            Ok(detail) => folders::emit_folder_upsert(emitter, detail),
            Err(e) => tracing::warn!("[workspace] announcing {} failed: {e}", row.path),
        }
    }
}

/// Row `id` is still a live, `Regular` root workspace. The sweep lists its
/// rows once, so it re-reads each under the repository-init lock: a root
/// removed meanwhile is not made a repository.
async fn is_live_root(db: &AppDatabase, id: i32) -> bool {
    match folder::Entity::find_by_id(id).one(&db.conn).await {
        Ok(row) => row.is_some_and(|r| {
            r.deleted_at.is_none()
                && r.kind == FolderKind::Regular
                && r.parent_id.is_none()
                && r.workspace_id.is_some()
        }),
        Err(e) => {
            tracing::warn!("[workspace] re-reading folder {id} failed: {e}");
            false
        }
    }
}

// ─── worktrees ───────────────────────────────────────────────────────────

/// The commit `HEAD` names in `repo`.
async fn head_commit(repo: &str) -> Result<String, AppCommandError> {
    let out = crate::process::tokio_command("git")
        .args(["rev-parse", "--verify", "HEAD^{commit}"])
        .current_dir(repo)
        .output()
        .await
        .map_err(AppCommandError::io)?;
    if !out.status.success() {
        return Err(AppCommandError::invalid_input(
            "The root workspace has no commits yet",
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// The commit of branch `base` — a local branch, else a remote-tracking one
/// (`origin/main`). Only branch refs resolve: never a revision expression.
async fn branch_commit(repo: &str, base: &str) -> Result<String, AppCommandError> {
    for reference in [format!("refs/heads/{base}"), format!("refs/remotes/{base}")] {
        let out = crate::process::tokio_command("git")
            .args([
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("{reference}^{{commit}}"),
            ])
            .current_dir(repo)
            .output()
            .await
            .map_err(AppCommandError::io)?;
        if out.status.success() {
            return Ok(String::from_utf8_lossy(&out.stdout).trim().to_string());
        }
    }
    Err(
        AppCommandError::invalid_input("No such branch to start the worktree from")
            .with_detail(base.to_string()),
    )
}

/// How long a new worktree waits for its base branch to be brought up to date.
const BASE_FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

/// What became of bringing a new worktree's base up to date before it
/// started (`workspace.create_worktree`'s `fetch`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum BaseFetch {
    /// A local base, or no remote to ask: nothing was fetched.
    Skipped,
    /// Remote-tracking branch `branch` is the remote's latest.
    Fetched { branch: String },
    /// The remote couldn't be asked; the worktree starts from the copy of
    /// `branch` already here. `message` says why, never with git's own text
    /// (it can carry the remote's URL).
    Failed { branch: String, message: String },
}

/// Bring remote-tracking branch `base` (`origin/main`) up to date before a
/// worktree starts from it, so the worktree starts from the remote's latest;
/// one not fetched yet (a pull request's branch) is fetched. Offline, a
/// refused sign-in or a slow remote leaves the local copy as it was, and the
/// answer says so. A local branch, or a name whose first part is no remote,
/// is left alone, as is a name Git wouldn't take for a branch.
async fn refresh_remote_base(repo: &str, base: &str) -> BaseFetch {
    let Some((remote, branch)) = base.split_once('/') else {
        return BaseFetch::Skipped;
    };
    if remote.is_empty()
        || remote.starts_with('-')
        || branch.starts_with('-')
        || !is_branch_name(repo, branch).await
        || branch_exists(repo, &format!("refs/heads/{base}")).await
        || !is_remote(repo, remote).await
    {
        return BaseFetch::Skipped;
    }
    let mut cmd = crate::process::tokio_command("git");
    cmd.args([
        "fetch",
        "--quiet",
        "--no-tags",
        remote,
        &format!("+refs/heads/{branch}:refs/remotes/{remote}/{branch}"),
    ])
    .current_dir(repo)
    .env("GIT_TERMINAL_PROMPT", "0")
    .stdin(std::process::Stdio::null())
    .kill_on_drop(true);
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    let failed = |message: String| BaseFetch::Failed {
        branch: base.to_string(),
        message,
    };
    // Only the outcome is logged: git's message can carry the remote URL.
    match tokio::time::timeout(BASE_FETCH_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => BaseFetch::Fetched {
            branch: base.to_string(),
        },
        Ok(Ok(out)) => {
            tracing::warn!(
                "[worktree] fetching {base} failed ({}); starting from the local copy",
                out.status
            );
            failed(format!("Couldn't fetch {base} from {remote}"))
        }
        Ok(Err(e)) => {
            tracing::warn!("[worktree] fetching {base} failed ({e}); starting from the local copy");
            failed(format!("Couldn't fetch {base} from {remote}"))
        }
        Err(_) => {
            tracing::warn!("[worktree] fetching {base} timed out; starting from the local copy");
            failed(format!("Fetching {base} from {remote} timed out"))
        }
    }
}

/// Whether Git takes `name` as a branch name (`refs/heads/<name>`).
async fn is_branch_name(repo: &str, name: &str) -> bool {
    crate::process::tokio_command("git")
        .arg("check-ref-format")
        .arg(format!("refs/heads/{name}"))
        .current_dir(repo)
        .output()
        .await
        .is_ok_and(|o| o.status.success())
}

/// Whether `name` is one of `repo`'s remotes.
pub(crate) async fn is_remote(repo: &str, name: &str) -> bool {
    crate::process::tokio_command("git")
        .arg("config")
        .arg("--get")
        .arg(format!("remote.{name}.url"))
        .current_dir(repo)
        .output()
        .await
        .is_ok_and(|o| o.status.success())
}

async fn branch_exists(repo: &str, reference: &str) -> bool {
    crate::process::tokio_command("git")
        .args([
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{reference}^{{commit}}"),
        ])
        .current_dir(repo)
        .output()
        .await
        .is_ok_and(|o| o.status.success())
}

/// Whether `repo` has an `origin` remote.
async fn has_origin(repo: &str) -> bool {
    crate::process::tokio_command("git")
        .args(["config", "--get", "remote.origin.url"])
        .current_dir(repo)
        .output()
        .await
        .is_ok_and(|o| o.status.success())
}

/// Whether `dir` is a name the Host gives the worktrees it makes (`pune`,
/// `pune-3`).
pub fn is_host_worktree_name(dir: &str) -> bool {
    names::stem(dir).is_some()
}

/// The origin's default branch as a remote-tracking name (`origin/main`):
/// `origin/HEAD`, else `origin/main`, else `origin/master` — whichever
/// remote-tracking branch exists locally. No fetch.
pub async fn origin_default_branch(repo: &str) -> Option<String> {
    let origin_head = crate::process::tokio_command("git")
        .args([
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ])
        .current_dir(repo)
        .output()
        .await
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    let candidates = origin_head
        .into_iter()
        .chain(["origin/main".to_string(), "origin/master".to_string()]);
    for branch in candidates {
        let exists = crate::process::tokio_command("git")
            .args([
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("refs/remotes/{branch}^{{commit}}"),
            ])
            .current_dir(repo)
            .output()
            .await
            .is_ok_and(|o| o.status.success());
        if exists {
            return Some(branch);
        }
    }
    None
}

/// The branches a worktree of `repo` can start from, and the one to suggest:
/// the origin's default branch, else the checked-out branch.
#[derive(Debug, Serialize)]
pub struct WorktreeBases {
    pub local: Vec<String>,
    pub remote: Vec<String>,
    pub default: Option<String>,
    /// When each listed branch's last commit was made (RFC 3339, UTC), for
    /// listing them by recency; a branch git can't date is left out.
    pub committed_at: BTreeMap<String, String>,
}

pub async fn worktree_bases(repo: &str) -> Result<WorktreeBases, AppCommandError> {
    let (list, committed_at) = tokio::join!(
        folders::git_list_all_branches(repo.to_string()),
        branch_commit_times(repo)
    );
    let list = list?;
    let committed_at = committed_at
        .into_iter()
        .filter(|(name, _)| list.local.contains(name) || list.remote.contains(name))
        .collect();
    let default = match origin_default_branch(repo).await {
        Some(b) => Some(b),
        None => folders::resolve_git_head(repo)
            .await
            .ok()
            .and_then(|h| h.branch),
    };
    Ok(WorktreeBases {
        local: list.local,
        remote: list.remote,
        default,
        committed_at,
    })
}

/// Each local and remote-tracking branch's last commit time, by the short
/// name `git branch` lists it under. Empty when git can't say.
async fn branch_commit_times(repo: &str) -> BTreeMap<String, String> {
    let out = crate::process::tokio_command("git")
        .args([
            "for-each-ref",
            "--format=%(refname:short)%09%(committerdate:unix)",
            "refs/heads",
            "refs/remotes",
        ])
        .current_dir(repo)
        .output()
        .await;
    let Ok(out) = out
        .map_err(drop)
        .and_then(|o| o.status.success().then_some(o).ok_or(()))
    else {
        return BTreeMap::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let (name, secs) = line.split_once('\t')?;
            let at = chrono::DateTime::from_timestamp(secs.trim().parse().ok()?, 0)?;
            Some((
                name.to_string(),
                at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            ))
        })
        .collect()
}

/// The commit and branch a worktree from `base` starts at, and how fetching
/// it went; see [`create_worktree`]. A base that is only on the remote and
/// could not be fetched is refused with why.
async fn branch_start(
    repo: &str,
    base: Option<&str>,
) -> Result<(String, Option<String>, BaseFetch), AppCommandError> {
    let from = |base: String, fetch: BaseFetch| async move {
        match branch_commit(repo, &base).await {
            Ok(commit) => Ok((commit, Some(base), fetch)),
            Err(e) => Err(match fetch {
                BaseFetch::Failed { message, .. } => {
                    AppCommandError::invalid_input(message).with_detail(base)
                }
                _ => e,
            }),
        }
    };
    match base {
        Some(base) => {
            let fetch = refresh_remote_base(repo, base).await;
            from(base.to_string(), fetch).await
        }
        None => match origin_default_branch(repo).await {
            Some(default) => {
                let fetch = refresh_remote_base(repo, &default).await;
                from(default, fetch).await
            }
            None if has_origin(repo).await => Err(AppCommandError::invalid_input(
                "The origin remote has no default branch here; fetch origin or choose a branch to start from",
            )),
            None => Ok((
                head_commit(repo).await?,
                folders::resolve_git_head(repo)
                    .await
                    .ok()
                    .and_then(|h| h.branch),
                BaseFetch::Skipped,
            )),
        },
    }
}

/// Names [`create_worktree`] and [`continue_after_merge`] try before giving up.
const NAME_ATTEMPTS: usize = 5;

/// Create a managed git worktree from root workspace `root_workspace_id`.
///
/// The host chooses both the branch and the directory, one name for both: an
/// Indian city not yet used in the repo (`pune`, at
/// `<worktrees_dir>/<repo>/pune`; see [`names`]); the client supplies
/// neither. Branch prefix `prefix` goes in front of the branch only
/// (`ashish/pune`). The branch starts at branch `base` when given, else at the
/// origin's default branch (`origin/main` or `origin/master`, never a local
/// `master`); only a repo with no `origin` remote starts at its local HEAD. A
/// remote-tracking base is fetched first (best effort, see
/// [`refresh_remote_base`]). That commit and branch are recorded as the
/// worktree's base. The
/// checkout is made with the existing `git worktree add` and registered through
/// the existing worktree-folder path, so the new Folder row gets its own fresh
/// `workspace_id`.
pub async fn create_worktree(
    db: &AppDatabase,
    emitter: &EventEmitter,
    worktrees_dir: &Path,
    root_workspace_id: &str,
    base: Option<&str>,
    prefix: Option<&str>,
) -> Result<WorkspaceInfo, AppCommandError> {
    create_worktree_at(
        db,
        emitter,
        worktrees_dir,
        root_workspace_id,
        WorktreeStart::Branch(base),
        prefix,
    )
    .await
}

/// [`create_worktree`], also saying how fetching its base went.
pub async fn create_worktree_fetched(
    db: &AppDatabase,
    emitter: &EventEmitter,
    worktrees_dir: &Path,
    root_workspace_id: &str,
    base: Option<&str>,
    prefix: Option<&str>,
) -> Result<(WorkspaceInfo, BaseFetch), AppCommandError> {
    create_worktree_from(
        db,
        emitter,
        worktrees_dir,
        root_workspace_id,
        WorktreeStart::Branch(base),
        prefix,
    )
    .await
}

/// Where [`create_worktree_at`] starts a worktree.
pub(crate) enum WorktreeStart<'a> {
    /// Branch `base`, else the default; see [`create_worktree`].
    Branch(Option<&'a str>),
    /// The files of `checkpoint`, on a branch from the commit they were on,
    /// or `base_commit` where that is gone. No fetch. The base is the
    /// source's, so the worktree's diff keeps the source's earlier commits.
    Fork {
        checkpoint: &'a checkpoint::Checkpoint,
        base_branch: Option<&'a str>,
        base_commit: Option<&'a str>,
    },
}

/// How many files worktree `dir` holds, ignored ones too. Zwiim's own folder
/// doesn't count. `None` when git can't say.
pub(crate) async fn file_count(dir: &Path) -> Option<i64> {
    let out = crate::process::tokio_command("git")
        .args(["ls-files", "-z", "--cached", "--others", "--", ".", ":!.zwiim"])
        .current_dir(dir)
        .output()
        .await
        .ok()?;
    out.status
        .success()
        .then(|| out.stdout.iter().filter(|byte| **byte == 0).count() as i64)
}

/// A commit in `repo`, when `oid` is one.
async fn commit_in_repo(repo: &str, oid: &str) -> bool {
    crate::process::tokio_command("git")
        .args(["cat-file", "-e", &format!("{oid}^{{commit}}")])
        .current_dir(repo)
        .output()
        .await
        .is_ok_and(|out| out.status.success())
}

/// [`create_worktree`] from `start`.
pub(crate) async fn create_worktree_at(
    db: &AppDatabase,
    emitter: &EventEmitter,
    worktrees_dir: &Path,
    root_workspace_id: &str,
    start: WorktreeStart<'_>,
    prefix: Option<&str>,
) -> Result<WorkspaceInfo, AppCommandError> {
    create_worktree_from(db, emitter, worktrees_dir, root_workspace_id, start, prefix)
        .await
        .map(|(info, _)| info)
}

/// [`create_worktree_at`], also saying how fetching its base went.
async fn create_worktree_from(
    db: &AppDatabase,
    emitter: &EventEmitter,
    worktrees_dir: &Path,
    root_workspace_id: &str,
    start: WorktreeStart<'_>,
    prefix: Option<&str>,
) -> Result<(WorkspaceInfo, BaseFetch), AppCommandError> {
    let root = resolve(&db.conn, root_workspace_id).await?;
    if root.parent_id.is_some() {
        return Err(AppCommandError::invalid_input(
            "Worktrees can only be created from a root workspace",
        )
        .with_detail(root_workspace_id.to_string()));
    }
    crate::git_repo::ensure_git_repo(&root.path)?;
    let mut fetch = BaseFetch::Skipped;
    let (start_commit, base_commit, base_branch, checkpoint) = match start {
        WorktreeStart::Branch(base) => {
            let (commit, branch, fetched) = branch_start(&root.path, base).await?;
            fetch = fetched;
            (commit.clone(), commit, branch, None)
        }
        WorktreeStart::Fork {
            checkpoint,
            base_branch,
            base_commit,
        } => {
            let head = match checkpoint.head.as_deref() {
                Some(head) if commit_in_repo(&root.path, head).await => Some(head),
                _ => None,
            };
            let Some(start) = head.or(base_commit) else {
                return Err(AppCommandError::invalid_input(
                    "No commit to start the worktree from",
                ));
            };
            (
                start.to_string(),
                base_commit.unwrap_or(start).to_string(),
                base_branch.map(str::to_string),
                Some(checkpoint),
            )
        }
    };

    let repo_name = Path::new(&root.path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "workspace".to_string());
    let parent_dir = worktrees_dir.join(&repo_name);
    std::fs::create_dir_all(&parent_dir).map_err(AppCommandError::io)?;

    // Another create may take the same name meanwhile, or git refuse one for
    // a reason the names in use don't show: try another.
    let mut refused = HashSet::new();
    let (branch, worktree_path) = loop {
        let mut taken = names::taken(&db.conn, &root.path, &parent_dir, prefix).await?;
        taken.extend(refused.iter().cloned());
        let name = names::fresh(&taken);
        let branch = names::prefixed(prefix, &name);
        let worktree_path = parent_dir.join(&name).to_string_lossy().into_owned();
        match folders::git_worktree_add(
            root.path.clone(),
            branch.clone(),
            worktree_path.clone(),
            Some(start_commit.clone()),
        )
        .await
        {
            Ok(_) => break (branch, worktree_path),
            Err(e) if refused.len() + 1 >= NAME_ATTEMPTS => return Err(e),
            Err(_) => {
                refused.insert(name);
            }
        }
    };

    let patterns = crate::repository_settings::files_to_copy(&db.conn, root.id).await;
    copied_files::copy_ignored_files(Path::new(&root.path), Path::new(&worktree_path), &patterns)
        .await;
    zwiim_dir::prepare(Path::new(&worktree_path)).await;

    let registered = async {
        if let Some(cp) = checkpoint {
            checkpoint::materialize(Path::new(&worktree_path), cp)
                .await
                .map_err(|e| {
                    AppCommandError::invalid_input("Could not write the turn's files")
                        .with_detail(e.message)
                })?;
        }
        let detail = folders::open_worktree_folder_core(db, worktree_path.clone(), root.id).await?;
        let row = folder::Entity::find_by_id(detail.id)
            .one(&db.conn)
            .await
            .map_err(db_err)?
            .ok_or_else(|| AppCommandError::not_found("Workspace not found after create"))?;
        let mut active = row.into_active_model();
        active.base_branch = Set(base_branch);
        active.base_commit = Set(Some(base_commit));
        let row = active.update(&db.conn).await.map_err(db_err)?;
        Ok::<_, AppCommandError>((detail, row))
    }
    .await;
    let (detail, row) = match registered {
        Ok(registered) => registered,
        Err(e) => {
            // Don't strand an unregistered checkout: it has no commits yet.
            let _ = folders::remove_worktree_checkout(&root.path, &worktree_path, true).await;
            let _ = crate::process::tokio_command("git")
                .args(["branch", "-D", &branch])
                .current_dir(&root.path)
                .output()
                .await;
            return Err(e);
        }
    };
    folders::emit_folder_upsert(emitter, detail);
    Ok((info(&db.conn, row).await?, fetch))
}

/// Remove managed worktree workspace `workspace_id`.
///
/// Holds the workspace's gate exclusively, so no agent or terminal can start
/// there meanwhile, and refuses with `workspace_busy` while any agent is
/// running in it — `force` never overrides that. Without `force` a checkout
/// with uncommitted changes is refused with `workspace_dirty`; with it they
/// are discarded. A to-do task working there also blocks it. Terminals never
/// block: once nothing refuses, every terminal running there is killed.
/// Then the checkout is removed and the folder converges without moving its
/// sessions: they stay on the (soft-deleted) workspace, readable under the
/// same `workspace_id`, and can never resume in another checkout. Tabs close,
/// clients are told. The branch is kept, unless `delete_branch` is given and
/// no work would be lost (see [`delete_branch_if_safe`]); GitHub is asked
/// through it.
///
/// With `keep_checkout` the worktree is hidden instead: the same refusals
/// but no dirty check (`force` changes nothing), the archive script still
/// runs, and then the checkout stays on disk, locked in git, with its
/// checkpoints and its branch. A hidden worktree is deleted for good the same
/// way, without `keep_checkout` and without running the archive script again;
/// hiding it again is refused with `invalid_input`.
#[allow(clippy::too_many_arguments)]
pub async fn remove_worktree(
    db: &AppDatabase,
    emitter: &EventEmitter,
    connections: &ConnectionManager,
    terminals: &TerminalManager,
    workspace_id: &str,
    force: bool,
    delete_branch: Option<&GitHost<'_>>,
    keep_checkout: bool,
) -> Result<WorktreeRemoved, ZwiimError> {
    remove_worktree_discarding(
        db,
        emitter,
        connections,
        terminals,
        workspace_id,
        force,
        None,
        delete_branch,
        keep_checkout,
    )
    .await
}

/// [`remove_worktree`], discarding only the uncommitted files the person
/// was shown: with `force` and `discard`, any other change (one made since
/// they were listed), or a listed file no longer changed, is refused with
/// `workspace_dirty` rather than thrown away.
#[allow(clippy::too_many_arguments)]
pub async fn remove_worktree_discarding(
    db: &AppDatabase,
    emitter: &EventEmitter,
    connections: &ConnectionManager,
    terminals: &TerminalManager,
    workspace_id: &str,
    force: bool,
    discard: Option<&[String]>,
    delete_branch: Option<&GitHost<'_>>,
    keep_checkout: bool,
) -> Result<WorktreeRemoved, ZwiimError> {
    let (wt, _) = resolve_removable(&db.conn, workspace_id, keep_checkout).await?;
    if wt.parent_id.is_none() {
        return Err(ZwiimError::invalid_input(
            "Only worktree workspaces can be removed",
        ));
    }
    let _exclusive = gate(wt.id).write_owned().await;
    remove_worktree_held(
        db,
        emitter,
        connections,
        terminals,
        workspace_id,
        force,
        discard,
        delete_branch,
        keep_checkout,
    )
    .await
}

/// [`remove_worktree_discarding`], its caller holding the worktree's gate.
#[allow(clippy::too_many_arguments)]
async fn remove_worktree_held(
    db: &AppDatabase,
    emitter: &EventEmitter,
    connections: &ConnectionManager,
    terminals: &TerminalManager,
    workspace_id: &str,
    force: bool,
    discard: Option<&[String]>,
    delete_branch: Option<&GitHost<'_>>,
    keep_checkout: bool,
) -> Result<WorktreeRemoved, ZwiimError> {
    // Re-read under the gate: a concurrent removal may have finished first.
    let (wt, registered_branch) = resolve_removable(&db.conn, workspace_id, keep_checkout).await?;
    let Some(root_id) = wt.parent_id else {
        return Err(ZwiimError::invalid_input(
            "Only worktree workspaces can be removed",
        ));
    };
    let hidden = wt.deleted_at.is_some();
    // A checkout already gone has nothing to keep: it is deleted instead.
    let keep_checkout = keep_checkout && has_checkout(&wt.path);
    let root = live_root(&db.conn, root_id)
        .await?
        .ok_or_else(|| ZwiimError::not_found("Root workspace not found"))?;
    let parent_workspace_id = root
        .workspace_id
        .clone()
        .ok_or_else(|| ZwiimError::not_found("Root workspace not found"))?;

    let path = PathBuf::from(&wt.path);
    let canonical = zwiim_platform::paths::resolve(&path).unwrap_or_else(|_| path.clone());
    let spellings = [path.as_path(), canonical.as_path()];
    // Only a working agent refuses it, naming its sessions so a client can
    // offer to stop them; an idle one is stopped below, like a terminal.
    // Holding the gate, no turn can start meanwhile.
    let (busy_count, session_ids) = busy_agents(&db.conn, connections, &wt, None).await?;
    if busy_count > 0 {
        return Err(ZwiimError::workspace_busy(busy_count, 0, session_ids));
    }

    let busy =
        crate::db::service::work_task_service::tasks_blocking_worktree_removal(&db.conn, wt.id)
            .await
            .map_err(AppCommandError::from)?;
    if !busy.is_empty() {
        return Err(ZwiimError::invalid_input(
            "A to-do task is still working in this worktree — cancel or finish it first",
        ));
    }

    // Hiding loses nothing, so uncommitted changes never refuse it.
    if !keep_checkout && path.exists() && (!force || discard.is_some()) {
        let changed = folders::git_status(wt.path.clone(), None).await?;
        let refused = match discard.filter(|_| force) {
            None => !changed.is_empty(),
            Some(listed) => {
                let listed: HashSet<&str> = listed.iter().map(String::as_str).collect();
                let now: HashSet<&str> = changed.iter().map(|c| c.file.as_str()).collect();
                // Nothing changed is nothing lost.
                !now.is_empty() && listed != now
            }
        };
        if refused {
            return Err(ZwiimError::workspace_dirty(changed.len()));
        }
    }

    // Nothing refuses any more: the repository's archive script gets its last
    // look at the checkout. Whatever it leaves there goes with it, as the
    // checkout was clean, or to be discarded, before it ran (or stays, when
    // the checkout is kept).
    let archive_script = match path.exists() && !hidden {
        true => match crate::repository_settings::script(
            &db.conn,
            root.id,
            crate::repository_settings::ARCHIVE_SCRIPT,
        )
        .await
        {
            Some(script) => {
                let env = scripts::ScriptEnv::load(&db.conn, &root, &wt).await;
                let ran = scripts::run_archive(&script, &env, scripts::ARCHIVE_LIMIT).await;
                if !ran.succeeded() {
                    tracing::warn!(
                        exit_code = ?ran.exit_code,
                        timed_out = ran.timed_out,
                        "[workspace] the archive script failed; removing the worktree anyway"
                    );
                }
                Some(ran)
            }
            None => None,
        },
        false => None,
    };

    let branch = match path.exists() {
        true => current_branch(&wt.path).await,
        false => registered_branch,
    };
    terminals.kill_under_dir(&spellings);
    stop_idle_agents(connections, wt.id, &spellings).await;
    if keep_checkout {
        // Hiding must not lose anything, so an unlocked checkout still hides.
        if let Err(e) = folders::lock_worktree_checkout(&root.path, &wt.path).await {
            tracing::warn!(error = %e, "[workspace] could not lock the hidden worktree");
        }
        folders::converge_removed_worktree_folder(db, emitter, wt.id, None, &wt.path).await;
    } else {
        // Only a hidden checkout is locked; git refuses a locked one. What
        // it holds was checked above, so nothing unshown is lost.
        if hidden {
            folders::unlock_worktree_checkout(&root.path, &wt.path).await?;
        }
        let force = force || hidden || archive_script.is_some();
        folders::remove_worktree_checkout(&root.path, &wt.path, force).await?;
        folders::converge_removed_worktree_folder(db, emitter, wt.id, None, &wt.path).await;
        prune_checkpoints(db, wt.id, Path::new(&root.path)).await;
        if let Some(id) = &wt.workspace_id {
            git_harness::review::forget(Path::new(&root.path), id).await;
        }
    }
    let kept_sessions = conversation::Entity::find()
        .filter(conversation::Column::FolderId.eq(wt.id))
        .filter(conversation::Column::SessionId.is_not_null())
        .filter(conversation::Column::DeletedAt.is_null())
        .count(&db.conn)
        .await
        .map_err(db_err)? as u32;

    let (branch_deleted, branch_kept_reason) = match (delete_branch, &branch) {
        // A hidden checkout still has its branch checked out: never deleted.
        (Some(_), Some(_)) if keep_checkout => (
            false,
            Some("The branch stays with the archived worktree".to_string()),
        ),
        (Some(host), Some(branch)) => {
            let base = wt.base_branch.as_deref();
            match delete_branch_if_safe(host, &root.path, &parent_workspace_id, branch, base).await
            {
                Ok(()) => (true, None),
                Err(reason) => (false, Some(reason)),
            }
        }
        _ => (false, None),
    };

    Ok(WorktreeRemoved {
        workspace_id: workspace_id.to_string(),
        parent_workspace_id,
        kept_sessions,
        branch,
        branch_deleted,
        branch_kept_reason,
        archive_script,
        checkout_kept: keep_checkout,
    })
}

/// Restore hidden worktree `workspace_id`: the same folder and
/// `workspace_id` become a live worktree again, its sessions resumable.
///
/// Holds its repository's gate and then its own, the order removing the
/// repository takes them, and re-reads both under them. Refused with
/// `invalid_input` when the worktree isn't archived, when its repository was
/// removed, or when its checkout is gone or git no longer registers it, after
/// `git worktree repair` (which is cheap and changes nothing on a sound
/// checkout); a git failure reading the repository is its own error. A
/// detached HEAD or a vanished branch does not refuse it. Then the row is
/// revived, every client told, and the lock hiding set is lifted (a lock the
/// person set stays). Tabs and to-do task links stay gone; the setup script is
/// not run again.
pub async fn restore_worktree(
    db: &AppDatabase,
    emitter: &EventEmitter,
    workspace_id: &str,
) -> Result<WorkspaceInfo, ZwiimError> {
    let row = restorable(&db.conn, workspace_id).await?;
    let no_root = || ZwiimError::invalid_input("Add the repository again to restore its worktrees");
    let root_id = row.parent_id.ok_or_else(no_root)?;
    let _repository = gate(root_id).write_owned().await;
    let _exclusive = gate(row.id).write_owned().await;
    // Re-read under the gates: a concurrent restore, delete or repository
    // removal may have won.
    let row = restorable(&db.conn, workspace_id).await?;
    let root = live_root(&db.conn, root_id).await?.ok_or_else(no_root)?;

    let gone = || ZwiimError::invalid_input("This worktree's folder is gone; delete it instead");
    if !has_checkout(&row.path) {
        return Err(gone());
    }
    // Git may record it at another path (the repository moved and back).
    if let Err(e) = folders::repair_worktree_checkout(&root.path, &row.path).await {
        tracing::warn!(error = %e, "[workspace] git could not repair the worktree");
    }
    if registered_branch(&root.path, &row.path).await?.is_none() {
        return Err(gone());
    }

    let mut active = row.into_active_model();
    active.deleted_at = Set(None);
    active.is_open = Set(true);
    active.updated_at = Set(chrono::Utc::now());
    let row = active.update(&db.conn).await.map_err(db_err)?;
    // Only once it is live: a hidden checkout must stay locked. Left locked,
    // it still works; only git's housekeeping skips it.
    if let Err(e) = folders::unlock_archived_checkout(&root.path, &row.path).await {
        tracing::warn!(error = %e, "[workspace] could not unlock the restored worktree");
    }
    match crate::db::service::folder_service::get_folder_by_id(&db.conn, row.id).await {
        Ok(Some(detail)) => folders::emit_folder_upsert(emitter, detail),
        Ok(None) => {}
        Err(e) => tracing::warn!(error = %e, "[workspace] could not announce the restored worktree"),
    }
    Ok(info(&db.conn, row).await?)
}

/// The Folder row of archived worktree `workspace_id` to restore; another
/// live workspace is `invalid_input`, an unknown or removed repository
/// `not_found`.
async fn restorable(
    conn: &DatabaseConnection,
    workspace_id: &str,
) -> Result<folder::Model, ZwiimError> {
    match find(conn, workspace_id).await? {
        Some(row) if is_removed_worktree(&row) => Ok(row),
        Some(row) if row.deleted_at.is_none() => {
            Err(ZwiimError::invalid_input("This worktree isn't archived"))
        }
        _ => Err(not_found(workspace_id).into()),
    }
}

/// Repository row `root_id`, unless it was removed.
async fn live_root(
    conn: &DatabaseConnection,
    root_id: i32,
) -> Result<Option<folder::Model>, AppCommandError> {
    folder::Entity::find_by_id(root_id)
        .filter(folder::Column::DeletedAt.is_null())
        .one(conn)
        .await
        .map_err(db_err)
}

/// Whether git registers checkout `path` in repository `repo_path`, and the
/// branch it has there.
async fn registered_branch(
    repo_path: &str,
    path: &str,
) -> Result<Option<Option<String>>, AppCommandError> {
    let wanted = spelled_canonically(path);
    Ok(folders::list_worktrees(repo_path)
        .await?
        .into_iter()
        .find(|(listed, _)| spelled_canonically(listed) == wanted)
        .map(|(_, branch)| branch))
}

/// The Folder row of worktree `workspace_id` to remove: a live one, or a
/// hidden one to delete for good (`keep_checkout` false), its folder deleted
/// by hand too while git still registers it. Hiding a hidden one again is
/// `invalid_input`; anything else fails as [`resolve`] does. With it, the
/// branch git registers at a checkout that is gone.
async fn resolve_removable(
    conn: &DatabaseConnection,
    workspace_id: &str,
    keep_checkout: bool,
) -> Result<(folder::Model, Option<String>), ZwiimError> {
    if let Some(row) = find(conn, workspace_id).await? {
        if is_hidden_worktree(&row) {
            return match keep_checkout {
                true => Err(ZwiimError::invalid_input("This worktree is already archived")),
                false => Ok((row, None)),
            };
        }
        if !keep_checkout && is_removed_worktree(&row) {
            if let Some(branch) = registration(conn, &row).await {
                return Ok((row, branch));
            }
        }
    }
    Ok((resolve(conn, workspace_id).await?, None))
}

/// Whether git still registers worktree `row`'s checkout in its repository
/// (a hidden one stays locked after its folder is deleted by hand), and the
/// branch it has there.
async fn registration(conn: &DatabaseConnection, row: &folder::Model) -> Option<Option<String>> {
    let root = folder::Entity::find_by_id(row.parent_id?)
        .one(conn)
        .await
        .ok()??;
    registered_branch(&root.path, &row.path).await.ok()?
}

/// `path` canonical, by its parent when it is gone itself.
fn spelled_canonically(path: &str) -> PathBuf {
    let path = Path::new(path);
    if let Ok(canonical) = zwiim_platform::paths::resolve(path) {
        return canonical;
    }
    match (path.parent().map(std::fs::canonicalize), path.file_name()) {
        (Some(Ok(parent)), Some(name)) => parent.join(name),
        _ => path.to_path_buf(),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct WorkspaceRemoved {
    pub workspace_id: String,
    /// The worktrees archived along with it.
    pub archived_worktrees: Vec<String>,
    /// The hidden worktrees deleted for good along with it.
    pub deleted_worktrees: Vec<String>,
}

/// Remove root workspace `workspace_id` from the Host: archive each of its
/// live worktrees as [`remove_worktree`] does, then hide the root. Nothing in
/// the repository's own folder is touched, and adding that folder again
/// revives the same workspace with its sessions and archived worktrees.
///
/// Refuses before archiving anything: `workspace_busy` while an agent works
/// (mid-turn or waiting on the person) in the root or any of its worktrees,
/// `invalid_input` while a to-do task works in one, and, without `force`,
/// `workspace_dirty` with the worktrees' uncommitted changes added up. Holds
/// the root's gate and each worktree's throughout, so nothing starts in any of
/// them meanwhile; their terminals are killed and idle agents stopped.
///
/// With `keep_checkout` the worktrees are hidden, so their changes never
/// refuse it. Worktrees already archived are left as they are unless
/// `delete_hidden` (with `keep_checkout` false): then the hidden ones are
/// deleted for good too, after the live ones, their changes and agents
/// checked with theirs before anything changes. Never one git doesn't
/// register for the repository, nor one at its own folder or inside it.
#[allow(clippy::too_many_arguments)]
pub async fn remove(
    db: &AppDatabase,
    emitter: &EventEmitter,
    connections: &ConnectionManager,
    terminals: &TerminalManager,
    workspace_id: &str,
    force: bool,
    delete_branch: Option<&GitHost<'_>>,
    keep_checkout: bool,
    delete_hidden: bool,
) -> Result<WorkspaceRemoved, ZwiimError> {
    let root = resolve(&db.conn, workspace_id).await?;
    if root.parent_id.is_some() {
        return Err(ZwiimError::invalid_input(
            "Choose a repository, not a worktree",
        ));
    }
    let _exclusive = gate(root.id).write_owned().await;
    // Re-read under the gate: a concurrent removal may have finished first.
    let root = resolve(&db.conn, workspace_id).await?;
    let delete_hidden = delete_hidden && !keep_checkout;
    // Each worktree's gate too, in id order, so no turn starts in one after
    // the checks below; re-read under them until no worktree came or went.
    let (worktrees, hidden, _gates) = loop {
        let (worktrees, hidden) = removal_rows(&db.conn, &root, delete_hidden).await?;
        let ids = |w: &[folder::Model], h: &[folder::Model]| {
            let mut ids: Vec<i32> = w.iter().chain(h).map(|r| r.id).collect();
            ids.sort_unstable();
            ids
        };
        let wanted = ids(&worktrees, &hidden);
        let mut gates = Vec::with_capacity(wanted.len());
        for id in &wanted {
            gates.push(gate(*id).write_owned().await);
        }
        let (worktrees, hidden) = removal_rows(&db.conn, &root, delete_hidden).await?;
        if ids(&worktrees, &hidden) == wanted {
            break (worktrees, hidden, gates);
        }
    };

    // Only a working agent refuses it; idle ones are stopped as each folder
    // goes, like its terminals.
    let mut busy_count = 0;
    let mut session_ids = Vec::new();
    for row in std::iter::once(&root).chain(&worktrees).chain(&hidden) {
        let (busy, ids) = busy_agents(&db.conn, connections, row, None).await?;
        busy_count += busy;
        session_ids.extend(ids);
    }
    if busy_count > 0 {
        return Err(ZwiimError::workspace_busy(busy_count, 0, session_ids));
    }

    let mut changes = 0;
    for wt in worktrees.iter().chain(&hidden) {
        let busy =
            crate::db::service::work_task_service::tasks_blocking_worktree_removal(&db.conn, wt.id)
                .await
                .map_err(AppCommandError::from)?;
        if !busy.is_empty() {
            return Err(ZwiimError::invalid_input(
                "A to-do task is still working in a worktree — cancel or finish it first",
            ));
        }
        if !force && !keep_checkout && Path::new(&wt.path).exists() {
            changes += folders::git_status(wt.path.clone(), None).await?.len();
        }
    }
    if changes > 0 {
        return Err(ZwiimError::workspace_dirty(changes));
    }

    let mut archived_worktrees = Vec::new();
    for wt in &worktrees {
        let Some(id) = wt.workspace_id.as_deref() else { continue };
        remove_worktree_held(
            db,
            emitter,
            connections,
            terminals,
            id,
            force,
            None,
            delete_branch,
            keep_checkout,
        )
        .await?;
        archived_worktrees.push(id.to_string());
    }
    let mut deleted_worktrees = Vec::new();
    for wt in &hidden {
        let Some(id) = wt.workspace_id.as_deref() else { continue };
        remove_worktree_held(
            db,
            emitter,
            connections,
            terminals,
            id,
            force,
            None,
            delete_branch,
            false,
        )
        .await?;
        deleted_worktrees.push(id.to_string());
    }

    let path = PathBuf::from(&root.path);
    let canonical = zwiim_platform::paths::resolve(&path).unwrap_or_else(|_| path.clone());
    let spellings = [path.as_path(), canonical.as_path()];
    terminals.kill_under_dir(&spellings);
    stop_idle_agents(connections, root.id, &spellings).await;
    if let Some(id) = &root.workspace_id {
        git_harness::review::forget(Path::new(&root.path), id).await;
    }
    folders::converge_removed_worktree_folder(db, emitter, root.id, None, &root.path).await;
    if find(&db.conn, workspace_id)
        .await?
        .is_some_and(|row| row.deleted_at.is_none())
    {
        tracing::error!("[workspace] remove: the root could not be hidden");
        return Err(ZwiimError::internal());
    }

    Ok(WorkspaceRemoved {
        workspace_id: workspace_id.to_string(),
        archived_worktrees,
        deleted_worktrees,
    })
}

/// Repository `root`'s live worktrees, and its hidden ones when
/// `delete_hidden`, to remove with it.
async fn removal_rows(
    conn: &DatabaseConnection,
    root: &folder::Model,
    delete_hidden: bool,
) -> Result<(Vec<folder::Model>, Vec<folder::Model>), ZwiimError> {
    let worktrees = folder::Entity::find()
        .filter(folder::Column::ParentId.eq(root.id))
        .filter(folder::Column::Kind.eq(FolderKind::Regular))
        .filter(folder::Column::DeletedAt.is_null())
        .filter(folder::Column::WorkspaceId.is_not_null())
        .order_by_asc(folder::Column::Id)
        .all(conn)
        .await
        .map_err(db_err)?;
    let hidden = match delete_hidden {
        true => hidden_worktrees(conn, root).await?,
        false => Vec::new(),
    };
    Ok((worktrees, hidden))
}

/// Repository `root`'s hidden worktrees, to delete with it. Only those git
/// registers for it (after a repair, as restoring does), which git can then
/// remove; never one at the repository's own folder or inside it, which is
/// never deleted.
async fn hidden_worktrees(
    conn: &DatabaseConnection,
    root: &folder::Model,
) -> Result<Vec<folder::Model>, ZwiimError> {
    let rows = folder::Entity::find()
        .filter(folder::Column::ParentId.eq(root.id))
        .filter(folder::Column::Kind.eq(FolderKind::Regular))
        .filter(folder::Column::DeletedAt.is_not_null())
        .filter(folder::Column::WorkspaceId.is_not_null())
        .order_by_asc(folder::Column::Id)
        .all(conn)
        .await
        .map_err(db_err)?;
    let base = spelled_canonically(&root.path);
    let rows: Vec<folder::Model> = rows
        .into_iter()
        .filter(is_hidden_worktree)
        .filter(|row| {
            let inside = spelled_canonically(&row.path).starts_with(&base);
            if inside {
                tracing::warn!(
                    folder_id = row.id,
                    "[workspace] remove: a hidden worktree in the repository's folder is kept"
                );
            }
            !inside
        })
        .collect();
    if rows.is_empty() {
        return Ok(rows);
    }
    for row in &rows {
        // Git may record it at another path (the repository moved and back).
        if let Err(e) = folders::repair_worktree_checkout(&root.path, &row.path).await {
            tracing::warn!(error = %e, "[workspace] git could not repair a hidden worktree");
        }
    }
    let registered: HashSet<PathBuf> = folders::list_worktrees(&root.path)
        .await?
        .into_iter()
        .map(|(path, _)| spelled_canonically(&path))
        .collect();
    Ok(rows
        .into_iter()
        .filter(|row| {
            let listed = registered.contains(&spelled_canonically(&row.path));
            if !listed {
                tracing::warn!(
                    folder_id = row.id,
                    "[workspace] remove: git doesn't register a hidden worktree; its folder is kept"
                );
            }
            listed
        })
        .collect())
}

/// Delete branch `branch` of repository `repo` (root workspace
/// `root_workspace_id`), its checkout already removed, but only when no work
/// is lost: every commit on it is on a remote, or GitHub says its pull
/// request merged at exactly its tip (a squash or rebase merge leaves the
/// commits off every remote). Never the worktree's base `base` or the
/// origin's default branch. `Err` says why it was kept.
async fn delete_branch_if_safe(
    host: &GitHost<'_>,
    repo: &str,
    root_workspace_id: &str,
    branch: &str,
    base: Option<&str>,
) -> Result<(), String> {
    let default = origin_default_branch(repo).await;
    let shared = [base, default.as_deref()]
        .into_iter()
        .flatten()
        .any(|b| b.strip_prefix("origin/").unwrap_or(b) == branch);
    if shared {
        return Err(format!("{branch} is the base branch"));
    }

    let unpushed = crate::process::tokio_command("git")
        .args([
            "rev-list",
            "--count",
            &format!("refs/heads/{branch}"),
            "--not",
            "--remotes",
        ])
        .current_dir(repo)
        .output()
        .await
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .ok_or_else(|| format!("{branch} could not be checked"))?;
    if unpushed != "0" {
        let tip = branch_commit(repo, branch)
            .await
            .map_err(|_| format!("{branch} could not be checked"))?;
        let caller = GitCaller::new(Some(root_workspace_id.to_string()), None)
            .map_err(|_| format!("{branch} could not be checked"))?;
        let merged = match git_harness::pr_state(host, &caller, branch).await {
            Ok(Some(pr)) => pr.state == PrLifecycle::Merged && pr.head_sha == tip,
            Ok(None) => false,
            Err(_) => {
                return Err(format!(
                    "{branch} has commits that aren't pushed, and GitHub couldn't be asked whether they merged"
                ))
            }
        };
        if !merged {
            return Err(format!("{branch} has commits that aren't pushed"));
        }
    }

    let out = crate::process::tokio_command("git")
        .args(["branch", "-D", branch])
        .current_dir(repo)
        .output()
        .await
        .map_err(|_| format!("{branch} could not be deleted"))?;
    if !out.status.success() {
        return Err(format!("{branch} could not be deleted"));
    }
    Ok(())
}

/// Drop the turn checkpoints of the sessions of removed worktree `folder_id`.
/// They live in the shared repository at `repo`, nothing can restore into a
/// checkout that is gone, and deleting such a session later could no longer
/// find the repository to clean them up.
async fn prune_checkpoints(db: &AppDatabase, folder_id: i32, repo: &Path) {
    let sessions: Vec<Option<String>> = match conversation::Entity::find()
        .select_only()
        .column(conversation::Column::SessionId)
        .filter(conversation::Column::FolderId.eq(folder_id))
        .filter(conversation::Column::SessionId.is_not_null())
        .into_tuple()
        .all(&db.conn)
        .await
    {
        Ok(sessions) => sessions,
        Err(e) => {
            tracing::warn!(folder_id, error = %e, "[zwiim] checkpoint prune: sessions unreadable");
            return;
        }
    };
    for session_id in sessions.into_iter().flatten() {
        git_harness::checkpoint::gc_session(repo, &session_id).await;
    }
}

// ─── continue after a merged pull request ────────────────────────────────

/// Continue worktree workspace `workspace_id` after its pull request `number`
/// merged: the same checkout, `workspace_id` and sessions move to a fresh
/// branch cut from the merged pull request's base as `origin` has it now, and
/// that becomes the workspace's new base. The branch is a placeholder the
/// agent renames: the previous branch with a `-v<n>` suffix (`fix-login`
/// continues as `fix-login-v1`, `fix-login-v1` as `fix-login-v2`), under
/// branch prefix `prefix` when it isn't already (`ashish/fix-login-v1`). A
/// name that was the previous branch becomes the new one.
///
/// Holds the workspace's gate exclusively, so no agent prompt, launch or
/// terminal spawn starts there meanwhile. Refuses — changing nothing — while
/// any agent there is working (`workspace_busy`), with uncommitted or
/// untracked changes (`workspace_dirty`), unless GitHub reports the branch's
/// pull request is `number` (`pr_changed`) and merged (`pr_not_merged`), and
/// unless the checkout is exactly the head that merged (`head_not_merged`).
/// The previous branch is kept as it is: never deleted, reset or forced.
/// Every session in the workspace is told once, on its next prompt.
pub async fn continue_after_merge(
    db: &AppDatabase,
    emitter: &EventEmitter,
    connections: &ConnectionManager,
    host: &GitHost<'_>,
    workspace_id: &str,
    number: u64,
    prefix: Option<&str>,
) -> Result<WorkspaceInfo, ZwiimError> {
    let wt = resolve(&db.conn, workspace_id).await?;
    if wt.parent_id.is_none() {
        return Err(ZwiimError::invalid_input(
            "Only worktree workspaces can be continued",
        ));
    }
    let _exclusive = enter_exclusive(wt.id).await;
    // Re-read under the gate: a removal may have finished first.
    let wt = resolve(&db.conn, workspace_id).await?;

    let (busy, session_ids) = busy_agents(&db.conn, connections, &wt, None).await?;
    if busy > 0 {
        return Err(ZwiimError::workspace_busy(busy, 0, session_ids));
    }
    let changes = folders::git_status(wt.path.clone(), None).await?.len();
    if changes > 0 {
        return Err(ZwiimError::workspace_dirty(changes));
    }
    let previous = current_branch(&wt.path)
        .await
        .ok_or_else(|| ZwiimError::invalid_input("The workspace is not on a branch"))?;

    let caller = GitCaller::new(Some(workspace_id.to_string()), None)?;
    let pr = git_harness::pr_state(host, &caller, &previous)
        .await?
        .ok_or_else(|| ZwiimError::not_found("This branch has no pull request"))?;
    if pr.number != number {
        return Err(GitError::new(
            GitErrorCode::PrChanged,
            format!(
                "This branch's pull request is now #{}, not #{number}",
                pr.number
            ),
        )
        .into());
    }
    let state = match pr.state {
        PrLifecycle::Merged => None,
        PrLifecycle::Open => Some("open"),
        PrLifecycle::Draft => Some("draft"),
        PrLifecycle::Closed => Some("closed"),
    };
    if let Some(state) = state {
        return Err(ZwiimError::pr_not_merged(pr.number, state));
    }
    ensure_at_merged_head(&wt.path, &pr.head_sha).await?;

    git_harness::execute(
        host,
        &caller,
        GitOp::Fetch {
            remote: Some("origin".to_string()),
        },
    )
    .await?;
    let base_branch = format!("origin/{}", pr.base);
    let base_commit = remote_tracking_commit(&wt.path, &base_branch)
        .await
        .ok_or_else(|| {
            ZwiimError::not_found(format!("{base_branch} was not found after fetching origin"))
        })?;
    // Everything needed once the switch is made is read now, while failing
    // still leaves the workspace as it was.
    let parent_workspace_id = match wt.parent_id {
        Some(parent_id) => workspace_id_of(&db.conn, parent_id).await?,
        None => None,
    };
    let conversations = session_conversations(&db.conn, wt.id).await?;
    // Terminals and editors are not held off by the gate: check again after
    // the network round trips, just before switching.
    ensure_at_merged_head(&wt.path, &pr.head_sha).await?;

    // Git may refuse a free-looking name (a `fix-v1/x` ref, a race): try the
    // next one.
    let mut refused = HashSet::new();
    let stem = names::prefixed(prefix, &previous);
    let branch = loop {
        let mut taken = names::refs(&wt.path).await?;
        taken.extend(refused.iter().cloned());
        let branch = names::continued(&stem, &taken);
        let Err(e) = git_harness::execute(
            host,
            &caller,
            GitOp::BranchCreate {
                name: branch.clone(),
                from: Some(base_commit.clone()),
            },
        )
        .await
        else {
            break branch;
        };
        if current_branch(&wt.path).await.as_deref() == Some(branch.as_str()) {
            tracing::error!(
                workspace_id,
                code = e.code.as_str(),
                "[workspace] continue: creating the branch failed after switching"
            );
            return Err(compensate(
                db,
                emitter,
                host,
                &caller,
                &wt,
                &previous,
                &branch,
                &base_commit,
            )
            .await);
        }
        // Nothing switched: the workspace is as it was.
        if refused.len() + 1 >= NAME_ATTEMPTS {
            return Err(e.into());
        }
        refused.insert(branch.to_lowercase());
    };

    let mut active = wt.clone().into_active_model();
    active.base_branch = Set(Some(base_branch.clone()));
    active.base_commit = Set(Some(base_commit.clone()));
    // A worktree's name defaults to its branch: that name follows the
    // branch, while a name the user chose stays.
    if wt.alias.as_deref() == Some(previous.as_str()) {
        active.alias = Set(Some(branch.clone()));
    }
    let row = match active.update(&db.conn).await {
        Ok(row) => row,
        Err(e) => {
            tracing::error!(workspace_id, error = %e, "[workspace] continue: saving the new base failed");
            return Err(compensate(
                db,
                emitter,
                host,
                &caller,
                &wt,
                &previous,
                &branch,
                &base_commit,
            )
            .await);
        }
    };

    // Committed: nothing below fails.
    let notice = crate::harness::continuation_notice(
        pr.number,
        &base_branch,
        &branch,
        &previous,
        &base_commit,
    );
    for conversation_id in conversations {
        connections.queue_notice(conversation_id, notice.clone());
    }
    emit_upsert(db, emitter, wt.id).await;
    tracing::info!(workspace_id, number, %branch, %base_branch, "[workspace] continued after merge");
    let git = live_git(&row).await;
    let checkout_kept = is_hidden_worktree(&row);
    Ok(to_info(row, parent_workspace_id, git, checkout_kept))
}

/// Refuses unless checkout `path` has no uncommitted or untracked changes
/// (`workspace_dirty`) and is exactly at the merged head `pr_head`
/// (`head_not_merged`).
async fn ensure_at_merged_head(path: &str, pr_head: &str) -> Result<(), ZwiimError> {
    let changes = folders::git_status(path.to_string(), None).await?.len();
    if changes > 0 {
        return Err(ZwiimError::workspace_dirty(changes));
    }
    let head = head_commit(path).await?;
    if head != pr_head {
        return Err(ZwiimError::head_not_merged(&head, pr_head));
    }
    Ok(())
}

/// Undo a switch whose new base could not be saved. Never forces: switching
/// back refuses to overwrite changes, and the new branch is deleted only
/// while it still points at the commit it was created at.
#[allow(clippy::too_many_arguments)]
async fn compensate(
    db: &AppDatabase,
    emitter: &EventEmitter,
    host: &GitHost<'_>,
    caller: &GitCaller,
    wt: &folder::Model,
    previous: &str,
    branch: &str,
    base_commit: &str,
) -> ZwiimError {
    let back = git_harness::execute(
        host,
        caller,
        GitOp::Switch {
            branch: previous.to_string(),
        },
    )
    .await;
    if back.is_ok() {
        let deleted = crate::process::tokio_command("git")
            .args([
                "update-ref",
                "-d",
                &format!("refs/heads/{branch}"),
                base_commit,
            ])
            .current_dir(&wt.path)
            .output()
            .await;
        if !deleted.is_ok_and(|out| out.status.success()) {
            tracing::warn!(%branch, "[workspace] continue: the new branch moved; kept");
        }
    }
    emit_upsert(db, emitter, wt.id).await;
    let message = match back {
        Ok(_) => format!("Continue could not save the new base; the workspace is back on {previous}"),
        Err(_) => format!(
            "Continue could not save the new base or switch back; the workspace is on {branch} with its previous base"
        ),
    };
    ZwiimError {
        message,
        ..ZwiimError::internal()
    }
}

/// The branch checked out in `path`; `None` when detached.
pub(crate) async fn current_branch(path: &str) -> Option<String> {
    folders::resolve_git_head(path)
        .await
        .ok()
        .and_then(|head| head.branch)
}

/// The commit remote-tracking branch `name` (`origin/main`) points at.
async fn remote_tracking_commit(repo: &str, name: &str) -> Option<String> {
    let out = crate::process::tokio_command("git")
        .args([
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/remotes/{name}^{{commit}}"),
        ])
        .current_dir(repo)
        .output()
        .await
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// The conversations behind Folder row `folder_id`'s sessions.
async fn session_conversations(
    conn: &DatabaseConnection,
    folder_id: i32,
) -> Result<Vec<i32>, AppCommandError> {
    Ok(conversation::Entity::find()
        .filter(conversation::Column::FolderId.eq(folder_id))
        .filter(conversation::Column::SessionId.is_not_null())
        .filter(conversation::Column::DeletedAt.is_null())
        .all(conn)
        .await
        .map_err(db_err)?
        .into_iter()
        .map(|c| c.id)
        .collect())
}

/// Tell clients of the legacy folder surface the folder changed; best-effort.
async fn emit_upsert(db: &AppDatabase, emitter: &EventEmitter, folder_id: i32) {
    match folders::get_folder_core(db, folder_id).await {
        Ok(detail) => folders::emit_folder_upsert(emitter, detail),
        Err(e) => tracing::warn!(folder_id, error = %e, "[workspace] folder upsert not emitted"),
    }
}

#[cfg(test)]
mod continue_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_error::AppErrorCode;
    use crate::db::service::folder_service;
    use crate::db::test_helpers::{fresh_in_memory_db, seed_conversation, seed_folder};
    use crate::models::agent::AgentType;
    use crate::terminal::manager::SpawnOptions;

    #[tokio::test]
    async fn a_dir_names_its_root_workspace() {
        let db = fresh_in_memory_db().await;
        let wt = crate::db::test_helpers::seed_worktree_folder(&db, "/w/repo/pune").await;
        let root = row(&db, wt).await.parent_id.unwrap();
        let root_id = row(&db, root).await.workspace_id;
        assert!(root_id.is_some());
        assert_eq!(root_workspace_id_for_dir(&db.conn, "/w/repo/pune").await.unwrap(), root_id);
        assert_eq!(
            root_workspace_id_for_dir(&db.conn, "/w/repo/pune-root").await.unwrap(),
            root_id
        );
        assert_eq!(root_workspace_id_for_dir(&db.conn, "/w/elsewhere").await.unwrap(), None);
        folder_service::soft_delete_folder(&db.conn, wt).await.unwrap();
        assert_eq!(root_workspace_id_for_dir(&db.conn, "/w/repo/pune").await.unwrap(), None);
    }

    async fn row(db: &AppDatabase, id: i32) -> folder::Model {
        folder::Entity::find_by_id(id)
            .one(&db.conn)
            .await
            .unwrap()
            .expect("row")
    }

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_SYSTEM", "/dev/null")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// A one-commit repo registered as a root workspace, plus a managed
    /// worktrees dir. Returns `(tempdir, repo_path, root_workspace_id, worktrees_dir)`.
    async fn root_repo(db: &AppDatabase) -> (tempfile::TempDir, String, String, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "base"]);
        let repo = repo.to_string_lossy().into_owned();
        let id = seed_folder(db, &repo).await;
        let wid = row(db, id).await.workspace_id.unwrap();
        let worktrees = dir.path().join("host-data").join("worktrees");
        (dir, repo, wid, worktrees)
    }

    #[tokio::test]
    async fn workspace_id_is_unique_stable_and_survives_restart() {
        let dir = tempfile::tempdir().unwrap();
        let (a_wid, b_wid, a_id) = {
            let db = crate::db::init_database(dir.path(), "test").await.unwrap();
            let a = seed_folder(&db, "/tmp/zwiim-ws-a").await;
            let b = seed_folder(&db, "/tmp/zwiim-ws-b").await;
            (
                row(&db, a).await.workspace_id,
                row(&db, b).await.workspace_id,
                a,
            )
        };
        assert!(a_wid.is_some() && b_wid.is_some());
        assert_ne!(a_wid, b_wid);
        assert_ne!(a_wid.as_deref(), Some(a_id.to_string().as_str()));

        let db = crate::db::init_database(dir.path(), "test").await.unwrap();
        assert_eq!(row(&db, a_id).await.workspace_id, a_wid);
        assert_eq!(
            resolve(&db.conn, a_wid.as_deref().unwrap())
                .await
                .unwrap()
                .id,
            a_id
        );
    }

    #[tokio::test]
    async fn soft_delete_and_re_add_revives_the_same_workspace_id() {
        let db = fresh_in_memory_db().await;
        let id = seed_folder(&db, "/tmp/zwiim-ws-revive").await;
        let wid = row(&db, id).await.workspace_id.unwrap();

        folder_service::soft_delete_folder(&db.conn, id)
            .await
            .unwrap();
        assert!(resolve(&db.conn, &wid).await.is_err());

        let revived = seed_folder(&db, "/tmp/zwiim-ws-revive").await;
        assert_eq!(revived, id, "re-adding the path revives the same row");
        assert_eq!(
            row(&db, id).await.workspace_id.as_deref(),
            Some(wid.as_str())
        );
        assert_eq!(resolve(&db.conn, &wid).await.unwrap().id, id);
    }

    #[tokio::test]
    async fn chat_scratch_folder_has_no_workspace_identity() {
        let db = fresh_in_memory_db().await;
        seed_folder(&db, "/tmp/zwiim-ws-regular").await;
        let chat = folder_service::add_chat_folder(&db.conn, "/tmp/zwiim-ws-chat-scratch")
            .await
            .unwrap();
        assert_eq!(row(&db, chat.id).await.workspace_id, None);
        let listed = list(&db.conn).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed
            .iter()
            .all(|w| w.path != "/tmp/zwiim-ws-chat-scratch"));
    }

    #[test]
    fn display_path_is_home_relative() {
        let home = Path::new("/Users/me");
        assert_eq!(display_path("/Users/me", Some(home)).as_deref(), Some("~"));
        assert_eq!(
            display_path("/Users/me/Projects/zwiim", Some(home)).as_deref(),
            Some("~/Projects/zwiim")
        );
        assert_eq!(display_path("/Users/meow/x", Some(home)), None);
        assert_eq!(display_path("/opt/x", Some(home)), None);
        assert_eq!(display_path("/opt/x", None), None);
    }

    #[tokio::test]
    async fn workspace_info_carries_no_raw_folder_id() {
        let db = fresh_in_memory_db().await;
        seed_folder(&db, "/tmp/zwiim-ws-json").await;
        let json = serde_json::to_value(&list(&db.conn).await.unwrap()[0]).unwrap();
        let mut keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "alias",
                "base_branch",
                "base_commit",
                "branch",
                "checkout_kept",
                "display_path",
                "is_git_repo",
                "kind",
                "name",
                "parent_workspace_id",
                "removed",
                "workspace_id"
            ]
        );
        assert_eq!(json["kind"], "root");
        assert_eq!(json["removed"], false);
        assert_eq!(json["is_git_repo"], false);
    }

    #[tokio::test]
    async fn new_worktree_has_a_visible_git_excluded_zwiim_folder() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;

        let wt = create_worktree(&db, &EventEmitter::Noop, &worktrees, &root_wid, None, None)
            .await
            .expect("create");

        let wt_path = Path::new(&wt.path);
        assert!(wt_path.join(".zwiim/attachments").is_dir());
        assert!(wt_path.join(".zwiim/images").is_dir());
        // Excluded through the shared common dir, so git never sees it.
        let exclude = std::fs::read_to_string(Path::new(&repo).join(".git/info/exclude")).unwrap();
        assert!(exclude.lines().any(|l| l.trim() == "/.zwiim/"), "{exclude}");
        std::fs::write(wt_path.join(".zwiim/images/a.png"), b"x").unwrap();
        assert_eq!(
            git(wt_path, &["status", "--porcelain", "--untracked-files=all"]),
            ""
        );
        // The file tree lists it.
        let tree = folders::get_file_tree(wt.path.clone(), Some(1))
            .await
            .unwrap();
        assert!(
            tree.iter()
                .any(|n| matches!(n, folders::FileTreeNode::Dir { name, .. } if name == ".zwiim")),
            "tree lists .zwiim"
        );
    }

    /// A checkpoint of `repo` holding edited `a.txt`, then `a.txt` moved on,
    /// with HEAD at a second commit. Returns it with the first commit.
    async fn fork_checkpoint(repo: &str) -> (checkpoint::Checkpoint, String) {
        let repo = Path::new(repo);
        let first = git(repo, &["rev-parse", "HEAD"]).trim().to_string();
        std::fs::write(repo.join("a.txt"), "at the turn\n").unwrap();
        git(repo, &["add", "a.txt"]);
        git(repo, &["commit", "-q", "-m", "second"]);
        std::fs::write(repo.join("b.txt"), "uncommitted\n").unwrap();
        let key = checkpoint::CheckpointKey {
            session_id: "s-fork".into(),
            ordinal: 1,
        };
        checkpoint::save(repo, &key, checkpoint::Phase::End, None).await;
        std::fs::write(repo.join("a.txt"), "later\n").unwrap();
        std::fs::remove_file(repo.join("b.txt")).unwrap();
        let cp = checkpoint::list(repo, "s-fork").await.unwrap().remove(0);
        (cp, first)
    }

    #[tokio::test]
    async fn fork_worktree_starts_at_the_checkpoint_and_keeps_the_source_base() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let (cp, first) = fork_checkpoint(&repo).await;

        let wt = create_worktree_at(
            &db,
            &EventEmitter::Noop,
            &worktrees,
            &root_wid,
            WorktreeStart::Fork {
                checkpoint: &cp,
                base_branch: Some("main"),
                base_commit: Some(&first),
            },
            None,
        )
        .await
        .expect("create");

        let wt_path = Path::new(&wt.path);
        assert_eq!(
            std::fs::read_to_string(wt_path.join("a.txt")).unwrap(),
            "at the turn\n"
        );
        assert_eq!(
            std::fs::read_to_string(wt_path.join("b.txt")).unwrap(),
            "uncommitted\n"
        );
        assert!(wt_path.join(".zwiim/attachments").is_dir());
        assert_eq!(
            git(wt_path, &["rev-parse", "HEAD"]).trim(),
            cp.head.as_deref().unwrap()
        );
        let stored = folder::Entity::find()
            .filter(folder::Column::Path.eq(wt.path.as_str()))
            .one(&db.conn)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stored.base_commit.as_deref(), Some(first.as_str()));
        assert_eq!(stored.base_branch.as_deref(), Some("main"));
        assert_eq!(
            std::fs::read_to_string(Path::new(&repo).join("a.txt")).unwrap(),
            "later\n",
            "the source's files stay"
        );
    }

    #[tokio::test]
    async fn fork_worktree_falls_back_to_base_when_the_checkpoint_head_is_gone() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let (mut cp, first) = fork_checkpoint(&repo).await;
        cp.head = Some("1".repeat(40));

        let wt = create_worktree_at(
            &db,
            &EventEmitter::Noop,
            &worktrees,
            &root_wid,
            WorktreeStart::Fork {
                checkpoint: &cp,
                base_branch: None,
                base_commit: Some(&first),
            },
            None,
        )
        .await
        .expect("create");

        assert_eq!(
            git(Path::new(&wt.path), &["rev-parse", "HEAD"]).trim(),
            first
        );
        assert_eq!(
            std::fs::read_to_string(Path::new(&wt.path).join("a.txt")).unwrap(),
            "at the turn\n"
        );
    }

    #[tokio::test]
    async fn fork_worktree_with_no_commit_to_start_from_leaves_nothing() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let (mut cp, _) = fork_checkpoint(&repo).await;
        cp.head = None;

        let err = create_worktree_at(
            &db,
            &EventEmitter::Noop,
            &worktrees,
            &root_wid,
            WorktreeStart::Fork {
                checkpoint: &cp,
                base_branch: None,
                base_commit: None,
            },
            None,
        )
        .await
        .expect_err("refused");

        assert!(matches!(err.code, AppErrorCode::InvalidInput), "{err:?}");
        assert_eq!(
            git(Path::new(&repo), &["worktree", "list"]).lines().count(),
            1
        );
    }

    #[tokio::test]
    async fn host_creates_worktree_with_its_own_path_branch_and_id() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;

        let wt = create_worktree(&db, &EventEmitter::Noop, &worktrees, &root_wid, None, None)
            .await
            .expect("create");

        assert_eq!(wt.kind, WorkspaceKind::Worktree);
        assert_eq!(wt.parent_workspace_id.as_deref(), Some(root_wid.as_str()));
        assert_ne!(wt.workspace_id, root_wid);
        let branch = git(Path::new(&wt.path), &["rev-parse", "--abbrev-ref", "HEAD"]);
        assert!(
            names::CITIES.contains(&branch.as_str()),
            "host-chosen city branch, got {branch}"
        );
        // Grouped per project, the folder named like its branch.
        assert_eq!(Path::new(&wt.path), worktrees.join("repo").join(&branch));
        assert_eq!(wt.alias.as_deref(), Some(branch.as_str()));
        assert_eq!(wt.display_path, None, "worktrees carry no display path");
        assert_eq!(wt.branch.as_deref(), Some(branch.as_str()));
        assert!(git(Path::new(&repo), &["worktree", "list"]).contains(&branch));

        // The base is the root's local HEAD at creation, recorded and persisted.
        let root_head = git(Path::new(&repo), &["rev-parse", "HEAD"]);
        assert_eq!(wt.base_branch.as_deref(), Some("main"));
        assert_eq!(wt.base_commit.as_deref(), Some(root_head.as_str()));
        assert_eq!(git(Path::new(&wt.path), &["rev-parse", "HEAD"]), root_head);
        let listed = list(&db.conn).await.unwrap();
        let listed_wt = listed
            .iter()
            .find(|w| w.workspace_id == wt.workspace_id)
            .unwrap();
        assert_eq!(listed_wt.base_commit.as_deref(), Some(root_head.as_str()));
        assert_eq!(listed_wt.branch.as_deref(), Some(branch.as_str()));
        let listed_root = listed.iter().find(|w| w.workspace_id == root_wid).unwrap();
        assert_eq!(listed_root.branch.as_deref(), Some("main"));
        assert_eq!(listed_root.base_commit, None);

        // Moving the root afterwards does not move the recorded base.
        git(
            Path::new(&repo),
            &["commit", "-q", "--allow-empty", "-m", "later"],
        );
        let again = info(&db.conn, resolve(&db.conn, &wt.workspace_id).await.unwrap())
            .await
            .unwrap();
        assert_eq!(again.base_commit.as_deref(), Some(root_head.as_str()));

        // Only a root workspace can spawn worktrees.
        let err = create_worktree(
            &db,
            &EventEmitter::Noop,
            &worktrees,
            &wt.workspace_id,
            None,
            None,
        )
        .await
        .expect_err("worktree of a worktree");
        assert!(matches!(err.code, AppErrorCode::InvalidInput));
        let err = create_worktree(
            &db,
            &EventEmitter::Noop,
            &worktrees,
            "no-such-workspace",
            None,
            None,
        )
        .await
        .expect_err("unknown workspace");
        assert!(matches!(err.code, AppErrorCode::NotFound));
    }

    #[tokio::test]
    async fn a_new_worktree_gets_the_repository_env_file() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        std::fs::write(Path::new(&repo).join(".gitignore"), ".env\n").unwrap();
        git(Path::new(&repo), &["add", ".gitignore"]);
        git(Path::new(&repo), &["commit", "-q", "-m", "ignore"]);
        std::fs::write(Path::new(&repo).join(".env"), "A=1").unwrap();

        let wt = create_worktree(&db, &EventEmitter::Noop, &worktrees, &root_wid, None, None)
            .await
            .unwrap();

        assert_eq!(
            std::fs::read_to_string(Path::new(&wt.path).join(".env")).unwrap(),
            "A=1"
        );
    }

    #[tokio::test]
    async fn worktree_starts_from_a_chosen_branch() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let r = Path::new(&repo);
        git(r, &["branch", "feature"]);
        git(r, &["checkout", "-q", "feature"]);
        git(r, &["commit", "-q", "--allow-empty", "-m", "on feature"]);
        let feature = git(r, &["rev-parse", "HEAD"]);
        git(r, &["checkout", "-q", "main"]);
        let create = |base: &'static str| {
            create_worktree(
                &db,
                &EventEmitter::Noop,
                &worktrees,
                &root_wid,
                Some(base),
                None,
            )
        };

        // Without a remote, the suggestion is the checked-out branch.
        let bases = worktree_bases(&repo).await.unwrap();
        assert!(bases.local.contains(&"main".to_string()));
        assert!(bases.local.contains(&"feature".to_string()));
        assert_eq!(bases.default.as_deref(), Some("main"));
        // Each branch carries its last commit's time, for recency.
        for name in ["main", "feature"] {
            let at = bases.committed_at.get(name).expect(name);
            assert!(chrono::DateTime::parse_from_rfc3339(at).is_ok(), "{at}");
        }

        let wt = create("feature").await.expect("create from feature");
        assert_eq!(wt.base_branch.as_deref(), Some("feature"));
        assert_eq!(wt.base_commit.as_deref(), Some(feature.as_str()));
        assert_eq!(git(Path::new(&wt.path), &["rev-parse", "HEAD"]), feature);

        // A remote's default branch is suggested and can be the base.
        git(r, &["remote", "add", "origin", &repo]);
        git(r, &["fetch", "-q", "origin"]);
        git(r, &["remote", "set-head", "origin", "main"]);
        let bases = worktree_bases(&repo).await.unwrap();
        assert_eq!(bases.default.as_deref(), Some("origin/main"));
        assert!(bases.remote.contains(&"origin/feature".to_string()));
        let wt = create("origin/main")
            .await
            .expect("create from origin/main");
        assert_eq!(wt.base_branch.as_deref(), Some("origin/main"));

        // Only branches resolve: not revisions, options, or unknown names.
        for bad in ["nope", "HEAD~1", "--output=/tmp/x", "main^{tree}", ""] {
            let err = create(bad).await.expect_err(bad);
            assert!(matches!(err.code, AppErrorCode::InvalidInput), "{bad}");
        }
        // A remote branch Git wouldn't take as a name is never fetched.
        for bad in ["origin/a..b", "origin/x.lock", "origin/a b"] {
            let err = create_worktree_fetched(
                &db,
                &EventEmitter::Noop,
                &worktrees,
                &root_wid,
                Some(bad),
                None,
            )
            .await
            .expect_err(bad);
            assert!(matches!(err.code, AppErrorCode::InvalidInput), "{bad}");
            assert!(
                !err.message.starts_with("Couldn't fetch"),
                "{bad}: {}",
                err.message
            );
        }
    }

    #[tokio::test]
    async fn worktree_defaults_to_the_origin_default_branch_never_local_master() {
        let db = fresh_in_memory_db().await;
        let (dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let r = Path::new(&repo);
        let pushed = git(r, &["rev-parse", "HEAD"]);
        let origin = dir.path().join("origin.git");
        let origin = origin.to_str().unwrap();
        git(r, &["init", "-q", "--bare", origin]);
        git(r, &["remote", "add", "origin", origin]);
        git(r, &["push", "-q", "origin", "main"]);
        git(r, &["fetch", "-q", "origin"]);
        // Local branches move on; the origin's do not.
        git(r, &["commit", "-q", "--allow-empty", "-m", "local only"]);
        git(r, &["branch", "master"]);
        let create =
            || create_worktree(&db, &EventEmitter::Noop, &worktrees, &root_wid, None, None);

        // No origin/HEAD: origin/main.
        let wt = create().await.expect("origin/main");
        assert_eq!(wt.base_branch.as_deref(), Some("origin/main"));
        assert_eq!(wt.base_commit.as_deref(), Some(pushed.as_str()));
        assert_eq!(git(Path::new(&wt.path), &["rev-parse", "HEAD"]), pushed);

        // No origin/main: origin/master, not the local master.
        git(r, &["update-ref", "refs/remotes/origin/master", &pushed]);
        git(r, &["update-ref", "-d", "refs/remotes/origin/main"]);
        let wt = create().await.expect("origin/master");
        assert_eq!(wt.base_branch.as_deref(), Some("origin/master"));
        assert_eq!(wt.base_commit.as_deref(), Some(pushed.as_str()));

        // origin/HEAD names the default when it is set.
        git(r, &["update-ref", "refs/remotes/origin/trunk", &pushed]);
        git(
            r,
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/trunk",
            ],
        );
        let wt = create().await.expect("origin/HEAD");
        assert_eq!(wt.base_branch.as_deref(), Some("origin/trunk"));
        assert_eq!(
            worktree_bases(&repo).await.unwrap().default.as_deref(),
            Some("origin/trunk")
        );

        // An origin with no default branch is refused, not replaced by a local one.
        git(r, &["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
        git(r, &["update-ref", "-d", "refs/remotes/origin/master"]);
        git(r, &["update-ref", "-d", "refs/remotes/origin/trunk"]);
        let err = create().await.expect_err("no origin default");
        assert!(matches!(err.code, AppErrorCode::InvalidInput));
    }

    #[tokio::test]
    async fn worktree_starts_from_the_origin_latest_and_works_offline() {
        let db = fresh_in_memory_db().await;
        let (dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let r = Path::new(&repo);
        let origin = dir.path().join("origin.git");
        let origin = origin.to_str().unwrap();
        git(r, &["init", "-q", "--bare", origin]);
        git(r, &["remote", "add", "origin", origin]);
        git(r, &["push", "-q", "origin", "main"]);
        git(r, &["fetch", "-q", "origin"]);
        // Someone else pushes; this repo has not fetched since.
        let push_elsewhere = |message: &str| {
            let tip = git(r, &["--git-dir", origin, "rev-parse", "main"]);
            let commit = git(
                r,
                &["commit-tree", "HEAD^{tree}", "-p", &tip, "-m", message],
            );
            git(
                r,
                &["push", "-q", origin, &format!("{commit}:refs/heads/main")],
            );
            commit
        };
        let create = |base: Option<&'static str>| {
            create_worktree(&db, &EventEmitter::Noop, &worktrees, &root_wid, base, None)
        };

        let latest = push_elsewhere("pushed by someone else");
        let wt = create(None).await.expect("default");
        assert_eq!(wt.base_branch.as_deref(), Some("origin/main"));
        assert_eq!(wt.base_commit.as_deref(), Some(latest.as_str()));
        assert_eq!(git(Path::new(&wt.path), &["rev-parse", "HEAD"]), latest);

        // A chosen remote branch is brought up to date too.
        let newer = push_elsewhere("pushed again");
        let wt = create(Some("origin/main")).await.expect("origin/main");
        assert_eq!(wt.base_commit.as_deref(), Some(newer.as_str()));

        // The reply says what was fetched.
        let fetched = |base: Option<&'static str>| {
            create_worktree_fetched(&db, &EventEmitter::Noop, &worktrees, &root_wid, base, None)
        };
        let (_, fetch) = fetched(Some("origin/main")).await.unwrap();
        assert_eq!(
            fetch,
            BaseFetch::Fetched {
                branch: "origin/main".into()
            }
        );
        let (_, fetch) = fetched(Some("main")).await.unwrap();
        assert_eq!(fetch, BaseFetch::Skipped);

        // A branch pushed elsewhere and never fetched here (a pull
        // request's) is fetched, then started from.
        let tip = git(r, &["--git-dir", origin, "rev-parse", "main"]);
        let pr = git(r, &["commit-tree", "HEAD^{tree}", "-p", &tip, "-m", "pr"]);
        git(
            r,
            &["push", "-q", origin, &format!("{pr}:refs/heads/pr-branch")],
        );
        let (wt, fetch) = fetched(Some("origin/pr-branch")).await.unwrap();
        assert_eq!(wt.base_commit.as_deref(), Some(pr.as_str()));
        assert!(matches!(fetch, BaseFetch::Fetched { .. }));

        // Unreachable origin: the local copy is used, and the reply says so.
        git(
            r,
            &["remote", "set-url", "origin", "/nonexistent/origin.git"],
        );
        push_elsewhere("not reachable");
        let wt = create(None).await.expect("offline");
        assert_eq!(wt.base_commit.as_deref(), Some(newer.as_str()));
        let (wt, fetch) = fetched(None).await.expect("offline");
        assert_eq!(wt.base_commit.as_deref(), Some(newer.as_str()));
        match fetch {
            BaseFetch::Failed { branch, message } => {
                assert_eq!(branch, "origin/main");
                assert_eq!(message, "Couldn't fetch origin/main from origin");
                assert!(!message.contains("nonexistent"), "{message}");
            }
            other => panic!("{other:?}"),
        }

        // A branch only on the unreachable remote is refused with why, and
        // nothing is left behind.
        let before = git(r, &["worktree", "list", "--porcelain"]);
        let branches = git(r, &["branch", "--list"]);
        let err = fetched(Some("origin/never-fetched"))
            .await
            .expect_err("unfetchable");
        assert!(matches!(err.code, AppErrorCode::InvalidInput));
        assert_eq!(
            err.message,
            "Couldn't fetch origin/never-fetched from origin"
        );
        assert_eq!(git(r, &["worktree", "list", "--porcelain"]), before);
        assert_eq!(git(r, &["branch", "--list"]), branches);
    }

    #[tokio::test]
    async fn concurrent_worktrees_are_isolated() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;

        let (a, b) = tokio::join!(
            create_worktree(&db, &emitter, &worktrees, &root_wid, None, None),
            create_worktree(&db, &emitter, &worktrees, &root_wid, None, None),
        );
        let (a, b) = (a.expect("a"), b.expect("b"));
        assert_ne!(a.workspace_id, b.workspace_id);
        assert_ne!(a.path, b.path);
        let branch_a = git(Path::new(&a.path), &["rev-parse", "--abbrev-ref", "HEAD"]);
        let branch_b = git(Path::new(&b.path), &["rev-parse", "--abbrev-ref", "HEAD"]);
        assert_ne!(branch_a, branch_b);

        std::fs::write(Path::new(&a.path).join("only-in-a.txt"), "a").unwrap();
        assert!(!Path::new(&b.path).join("only-in-a.txt").exists());
        assert!(!Path::new(&repo).join("only-in-a.txt").exists());
        assert_eq!(git(Path::new(&b.path), &["status", "--porcelain"]), "");
        assert_eq!(git(Path::new(&repo), &["status", "--porcelain"]), "");
    }

    /// Make every city but `free` a branch of `repo`.
    fn take_cities(repo: &Path, free: &[&str]) {
        let head = git(repo, &["rev-parse", "HEAD"]);
        let heads = repo.join(".git").join("refs").join("heads");
        for city in names::CITIES.iter().filter(|c| !free.contains(c)) {
            std::fs::write(heads.join(city), format!("{head}\n")).unwrap();
        }
    }

    #[tokio::test]
    async fn worktree_names_skip_every_name_in_use() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let r = Path::new(&repo);
        let parent = worktrees.join("repo");
        std::fs::create_dir_all(&parent).unwrap();
        // Every city but seven is a branch; six of those are held another way.
        let held = ["agra", "kochi", "leh", "ooty", "pune", "puri"];
        take_cities(r, &[&held[..], &["surat"]].concat());
        git(r, &["tag", "agra"]);
        // A worktree whose folder was deleted by hand is still registered.
        let ghost = parent.join("kochi");
        git(
            r,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "elsewhere",
                &ghost.to_string_lossy(),
            ],
        );
        std::fs::remove_dir_all(&ghost).unwrap();
        let head = git(r, &["rev-parse", "HEAD"]);
        git(r, &["update-ref", "refs/remotes/origin/leh", &head]);
        git(r, &["branch", "ooty/feature"]);
        std::fs::create_dir(parent.join("PUNE")).unwrap();
        // A removed worktree's path would bring its row and sessions back.
        let removed = seed_folder(&db, &parent.join("puri").to_string_lossy()).await;
        folder_service::soft_delete_folder(&db.conn, removed)
            .await
            .unwrap();
        let taken = names::taken(&db.conn, &repo, &parent, None).await.unwrap();
        for name in held {
            assert!(taken.contains(name), "{name} is in use");
        }
        assert!(!taken.contains("surat"));
        let create =
            || create_worktree(&db, &EventEmitter::Noop, &worktrees, &root_wid, None, None);

        let wt = create().await.expect("the one free city");
        assert_eq!(wt.branch.as_deref(), Some("surat"));
        assert_eq!(Path::new(&wt.path), parent.join("surat"));
        assert_ne!(
            wt.workspace_id,
            row(&db, removed).await.workspace_id.unwrap()
        );

        // Every city taken: a city again, numbered.
        let wt = create().await.expect("a numbered city");
        let branch = wt.branch.unwrap();
        assert!(
            branch.ends_with("-2") && names::stem(&branch).is_some(),
            "{branch}"
        );
        assert_eq!(Path::new(&wt.path), parent.join(&branch));
    }

    #[tokio::test]
    async fn a_name_git_refuses_is_skipped() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let r = Path::new(&repo);
        take_cities(r, &["pune"]);
        // Left behind by a git that crashed: `pune` can't be created.
        std::fs::write(r.join(".git/refs/heads/pune.lock"), "").unwrap();

        let wt = create_worktree(&db, &EventEmitter::Noop, &worktrees, &root_wid, None, None)
            .await
            .expect("another name");
        let branch = wt.branch.unwrap();
        assert!(branch.ends_with("-2"), "{branch}");
    }

    #[tokio::test]
    async fn concurrent_worktrees_never_share_a_name() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        take_cities(Path::new(&repo), &["pune"]);
        let emitter = EventEmitter::Noop;

        let (a, b) = tokio::join!(
            create_worktree(&db, &emitter, &worktrees, &root_wid, None, None),
            create_worktree(&db, &emitter, &worktrees, &root_wid, None, None),
        );
        let branches = [a.expect("a").branch.unwrap(), b.expect("b").branch.unwrap()];
        let (city, numbered): (Vec<_>, Vec<_>) = branches.iter().partition(|b| *b == "pune");
        assert_eq!(city.len(), 1, "{branches:?}");
        assert!(numbered[0].ends_with("-2"), "{branches:?}");
    }

    fn spawn_terminal(terminals: &TerminalManager, id: &str, dir: &str) {
        terminals
            .spawn_with_id(
                SpawnOptions {
                    terminal_id: id.into(),
                    working_dir: dir.into(),
                    owner_window_label: "main".into(),
                    shell: None,
                    initial_command: None,
                    extra_env: None,
                    temp_files: Vec::new(),
                    title: None,
                },
                EventEmitter::Noop,
            )
            .expect("spawn terminal");
    }

    fn details(e: &ZwiimError) -> serde_json::Value {
        e.details.clone().unwrap_or_default()
    }

    /// Connection `id` mid-turn: an agent at work, which refuses archiving.
    async fn mark_working(agents: &ConnectionManager, id: &str) {
        agents.get_state(id).await.unwrap().write().await.turn_in_flight = true;
    }

    #[tokio::test]
    async fn running_agent_blocks_removal_even_with_force_terminals_are_killed() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let idle_agents = ConnectionManager::new();
        let idle_terminals = TerminalManager::new();

        // Two live agent connections working inside the worktree.
        let agents = ConnectionManager::new();
        for id in ["conn-wt-1", "conn-wt-2"] {
            agents
                .insert_test_connection(
                    id,
                    AgentType::ClaudeCode,
                    Some(PathBuf::from(&wt.path)),
                    EventEmitter::Noop,
                )
                .await;
            mark_working(&agents, id).await;
        }
        let err = remove_worktree(
            &db,
            &emitter,
            &agents,
            &idle_terminals,
            &wt.workspace_id,
            true,
            None,
            false,
        )
        .await
        .expect_err("agent guard");
        assert_eq!(err.code, "workspace_busy");
        assert_eq!(
            details(&err),
            serde_json::json!({ "live_sessions": 2, "terminals": 0, "session_ids": [] })
        );
        assert!(Path::new(&wt.path).exists());
        assert!(resolve(&db.conn, &wt.workspace_id).await.is_ok());

        // A live terminal started inside the worktree never blocks: the
        // removal kills it.
        let terminals = TerminalManager::new();
        spawn_terminal(&terminals, "term-wt", &wt.path);
        remove_worktree(
            &db,
            &emitter,
            &idle_agents,
            &terminals,
            &wt.workspace_id,
            false,
            None,
            false,
        )
        .await
        .expect("removal kills the terminal");
        assert!(!Path::new(&wt.path).exists());
        assert!(matches!(
            terminals.kill("term-wt"),
            Err(crate::terminal::error::TerminalError::NotFound(_))
        ));
    }

    #[tokio::test]
    async fn stopping_the_named_sessions_unblocks_removal() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let folder_id = resolve(&db.conn, &wt.workspace_id).await.unwrap().id;
        let agents = ConnectionManager::new();
        let terminals = TerminalManager::new();

        // Two sessions with agents running in the worktree.
        let mut sessions = Vec::new();
        for id in ["conn-a", "conn-b"] {
            let conv = seed_conversation(&db, folder_id, AgentType::ClaudeCode).await;
            agents
                .insert_test_connection(
                    id,
                    AgentType::ClaudeCode,
                    Some(PathBuf::from(&wt.path)),
                    EventEmitter::Noop,
                )
                .await;
            agents
                .get_state(id)
                .await
                .unwrap()
                .write()
                .await
                .conversation_id = Some(conv);
            mark_working(&agents, id).await;
            let row = conversation::Entity::find_by_id(conv)
                .one(&db.conn)
                .await
                .unwrap()
                .unwrap();
            sessions.push(row.session_id.unwrap());
        }
        let busy = |e: ZwiimError| {
            assert_eq!(e.code, "workspace_busy");
            let d = details(&e);
            let mut ids: Vec<String> = serde_json::from_value(d["session_ids"].clone()).unwrap();
            ids.sort();
            (
                d["live_sessions"].as_u64().unwrap(),
                d["terminals"].as_u64().unwrap(),
                ids,
            )
        };
        let remove = |force| {
            remove_worktree(
                &db,
                &emitter,
                &agents,
                &terminals,
                &wt.workspace_id,
                force,
                None,
                false,
            )
        };

        // The host names both sessions; force changes nothing.
        let mut both = sessions.clone();
        both.sort();
        assert_eq!(busy(remove(true).await.unwrap_err()), (2, 0, both));

        // Stopping one leaves the other blocking, still named.
        crate::session::stop(&db, &agents, &sessions[0])
            .await
            .unwrap();
        assert_eq!(
            busy(remove(true).await.unwrap_err()),
            (1, 0, vec![sessions[1].clone()])
        );

        // Both stopped: removal goes through, sessions kept.
        crate::session::stop(&db, &agents, &sessions[1])
            .await
            .unwrap();
        let removed = remove(false).await.expect("removal once all are stopped");
        assert_eq!(removed.kept_sessions, 2);
        assert!(!Path::new(&wt.path).exists());
    }

    #[tokio::test]
    async fn busy_agents_counts_only_working_agents() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let wt = create_worktree(&db, &EventEmitter::Noop, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let folder = resolve(&db.conn, &wt.workspace_id).await.unwrap();
        let agents = ConnectionManager::new();

        // conn-a mid-turn, conn-b idle, conn-c waiting on a permission.
        let mut sessions = Vec::new();
        for id in ["conn-a", "conn-b", "conn-c"] {
            let conv = seed_conversation(&db, folder.id, AgentType::ClaudeCode).await;
            agents
                .insert_test_connection(
                    id,
                    AgentType::ClaudeCode,
                    Some(PathBuf::from(&wt.path)),
                    EventEmitter::Noop,
                )
                .await;
            let state = agents.get_state(id).await.unwrap();
            let mut state = state.write().await;
            state.conversation_id = Some(conv);
            match id {
                "conn-a" => state.turn_in_flight = true,
                "conn-c" => {
                    state.pending_permission =
                        Some(crate::acp::session_state::PendingPermissionState {
                            request_id: "req-1".into(),
                            tool_call_id: "tc-1".into(),
                            tool_call: serde_json::json!({ "toolCallId": "tc-1" }),
                            options: vec![],
                            created_at: chrono::Utc::now(),
                            queued: 0,
                        })
                }
                _ => {}
            }
            let row = conversation::Entity::find_by_id(conv)
                .one(&db.conn)
                .await
                .unwrap()
                .unwrap();
            sessions.push(row.session_id.unwrap());
        }
        let sorted = |(n, mut ids): (usize, Vec<String>)| {
            ids.sort();
            (n, ids)
        };
        let mut a_and_c = vec![sessions[0].clone(), sessions[2].clone()];
        a_and_c.sort();

        let all = busy_agents(&db.conn, &agents, &folder, None).await.unwrap();
        assert_eq!(sorted(all), (2, a_and_c));
        let others = busy_agents(&db.conn, &agents, &folder, Some("conn-a"))
            .await
            .unwrap();
        assert_eq!(sorted(others), (1, vec![sessions[2].clone()]));
    }

    #[tokio::test]
    async fn removal_waits_for_an_in_flight_launch_and_then_sees_it() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let agents = ConnectionManager::new();
        let terminals = TerminalManager::new();

        // An agent launch is under way in the worktree.
        let (_, launching) = resolve_for_launch(&db.conn, &wt.workspace_id)
            .await
            .unwrap();
        let done = std::sync::atomic::AtomicBool::new(false);
        let removal = async {
            let r = remove_worktree(
                &db,
                &emitter,
                &agents,
                &terminals,
                &wt.workspace_id,
                true,
                None,
                false,
            )
            .await;
            done.store(true, std::sync::atomic::Ordering::SeqCst);
            r
        };
        let launcher = async {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            assert!(
                !done.load(std::sync::atomic::Ordering::SeqCst),
                "removal waits for the launch"
            );
            agents
                .insert_test_connection(
                    "conn-launched",
                    AgentType::ClaudeCode,
                    Some(PathBuf::from(&wt.path)),
                    EventEmitter::Noop,
                )
                .await;
            mark_working(&agents, "conn-launched").await;
            drop(launching);
        };
        let (removal, ()) = tokio::join!(removal, launcher);
        let err = removal.expect_err("sees the new agent");
        assert_eq!(err.code, "workspace_busy");
        assert!(Path::new(&wt.path).exists());

        // And once removal holds the gate, a launch after it finds the
        // workspace removed instead of starting anything.
        agents.disconnect("conn-launched").await.ok();
        remove_worktree(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &terminals,
            &wt.workspace_id,
            true,
            None,
            false,
        )
        .await
        .expect("remove");
        let err = resolve_for_launch(&db.conn, &wt.workspace_id)
            .await
            .expect_err("removed");
        assert!(matches!(err.code, AppErrorCode::WorkspaceRemoved));
    }

    #[tokio::test]
    async fn a_branch_prefix_names_the_branch_and_leaves_the_folder_a_city() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let parent = worktrees.join("repo");
        let taken = names::taken(&db.conn, &repo, &parent, Some("ashish"))
            .await
            .unwrap();
        let held: Vec<&str> = names::CITIES
            .iter()
            .copied()
            .filter(|c| !taken.contains(*c))
            .skip(1)
            .collect();
        let free = names::CITIES
            .iter()
            .find(|c| !held.contains(c))
            .unwrap()
            .to_string();
        // Every city but one is held by a branch under the prefix.
        for city in &held {
            git(Path::new(&repo), &["branch", &format!("ashish/{city}")]);
        }

        let wt = create_worktree(
            &db,
            &EventEmitter::Noop,
            &worktrees,
            &root_wid,
            None,
            Some("ashish"),
        )
        .await
        .expect("create");
        assert_eq!(wt.branch, Some(format!("ashish/{free}")));
        assert_eq!(Path::new(&wt.path), parent.join(&free));
    }

    #[tokio::test]
    async fn dirty_worktree_needs_force_and_keeps_its_branch() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let branch = wt.branch.clone().unwrap();
        std::fs::write(Path::new(&wt.path).join("a.txt"), "a").unwrap();
        std::fs::write(Path::new(&wt.path).join("b.txt"), "b").unwrap();

        let err = remove_worktree(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            &wt.workspace_id,
            false,
            None,
            false,
        )
        .await
        .expect_err("dirty");
        assert_eq!(err.code, "workspace_dirty");
        assert_eq!(details(&err), serde_json::json!({ "changes": 2 }));
        assert!(Path::new(&wt.path).join("a.txt").exists());

        remove_worktree(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            &wt.workspace_id,
            true,
            None,
            false,
        )
        .await
        .expect("forced");
        assert!(!Path::new(&wt.path).exists());
        git(
            Path::new(&repo),
            &["rev-parse", "--verify", &format!("refs/heads/{branch}")],
        );
    }

    #[tokio::test]
    async fn archiving_stops_an_idle_agent_but_a_refusal_leaves_it() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let agents = ConnectionManager::new();
        agents
            .insert_test_connection(
                "conn-idle",
                AgentType::ClaudeCode,
                Some(PathBuf::from(&wt.path)),
                EventEmitter::Noop,
            )
            .await;
        std::fs::write(Path::new(&wt.path).join("a.txt"), "a").unwrap();
        let terminals = TerminalManager::new();
        let remove = |force| {
            remove_worktree(
                &db,
                &emitter,
                &agents,
                &terminals,
                &wt.workspace_id,
                force,
                None,
                false,
            )
        };

        // An idle agent never refuses it; a refusal for another reason
        // stops nothing.
        let err = remove(false).await.expect_err("dirty");
        assert_eq!(err.code, "workspace_dirty");
        assert!(agents.get_state("conn-idle").await.is_some());

        remove(true).await.expect("an idle agent is stopped");
        assert!(!Path::new(&wt.path).exists());
        assert!(agents.get_state("conn-idle").await.is_none());
    }

    #[tokio::test]
    async fn removal_prunes_the_removed_worktrees_checkpoints() {
        use crate::git_harness::checkpoint::{self, CheckpointKey, Phase, Saved};
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let other = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let session_of = |wid: String| {
            let db = &db;
            async move {
                let folder = resolve(&db.conn, &wid).await.unwrap();
                let conv = seed_conversation(db, folder.id, AgentType::ClaudeCode).await;
                crate::db::entities::conversation::Entity::find_by_id(conv)
                    .one(&db.conn)
                    .await
                    .unwrap()
                    .unwrap()
                    .session_id
                    .unwrap()
            }
        };
        let removed_sid = session_of(wt.workspace_id.clone()).await;
        let kept_sid = session_of(other.workspace_id.clone()).await;
        for (path, sid) in [(&wt.path, &removed_sid), (&other.path, &kept_sid)] {
            let key = CheckpointKey {
                session_id: sid.clone(),
                ordinal: 1,
            };
            let saved = checkpoint::save(Path::new(path), &key, Phase::Start, None).await;
            assert!(matches!(saved, Saved::Ref { .. }), "{saved:?}");
        }

        remove_worktree(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            &wt.workspace_id,
            false,
            None,
            false,
        )
        .await
        .expect("remove");

        // Refs are repository-wide: the removed worktree's sessions lose
        // theirs (nothing could restore into it), the sibling's stay.
        let refs = git(
            Path::new(&repo),
            &["for-each-ref", "--format=%(refname)", "refs/zwiim/"],
        );
        assert!(!refs.contains(&removed_sid), "{refs}");
        assert!(
            refs.contains(&format!("refs/zwiim/checkpoints/{kept_sid}/1/start")),
            "{refs}"
        );
    }

    #[tokio::test]
    async fn removal_keeps_sessions_on_the_removed_workspace() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let other = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let empty = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let branch = git(Path::new(&wt.path), &["rev-parse", "--abbrev-ref", "HEAD"]);
        git(
            Path::new(&wt.path),
            &["commit", "-q", "--allow-empty", "-m", "work"],
        );

        let wt_folder = resolve(&db.conn, &wt.workspace_id).await.unwrap();
        let mut sids = Vec::new();
        for _ in 0..2 {
            let conv = seed_conversation(&db, wt_folder.id, AgentType::ClaudeCode).await;
            sids.push(
                crate::db::entities::conversation::Entity::find_by_id(conv)
                    .one(&db.conn)
                    .await
                    .unwrap()
                    .unwrap()
                    .session_id
                    .unwrap(),
            );
        }

        let removed = remove_worktree(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            &wt.workspace_id,
            false,
            None,
            false,
        )
        .await
        .expect("remove");
        assert_eq!(removed.parent_workspace_id, root_wid);
        assert_eq!(removed.kept_sessions, 2);
        remove_worktree(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            &empty.workspace_id,
            false,
            None,
            false,
        )
        .await
        .expect("remove empty");

        // The removed worktree is no longer workable…
        let err = resolve(&db.conn, &wt.workspace_id).await.unwrap_err();
        assert!(matches!(err.code, AppErrorCode::WorkspaceRemoved));
        assert_eq!(ZwiimError::from(err).code, "workspace_removed");
        // …but stays listed (it holds sessions) under the same id, marked removed.
        let listed = list(&db.conn).await.unwrap();
        let ids: Vec<_> = listed.iter().map(|w| w.workspace_id.as_str()).collect();
        assert_eq!(
            ids,
            [
                root_wid.as_str(),
                wt.workspace_id.as_str(),
                other.workspace_id.as_str()
            ]
        );
        let gone = &listed[1];
        assert!(gone.removed);
        assert_eq!(gone.kind, WorkspaceKind::Worktree);
        assert_eq!(gone.parent_workspace_id.as_deref(), Some(root_wid.as_str()));
        assert_eq!(gone.branch, None);
        assert_eq!(gone.base_commit, wt.base_commit);
        assert!(!listed[0].removed && !listed[2].removed);

        // Git: checkout gone, branch (and its commit) kept, sibling untouched.
        assert!(!Path::new(&wt.path).exists());
        let worktree_list = git(Path::new(&repo), &["worktree", "list"]);
        assert!(!worktree_list.contains(&branch));
        assert!(Path::new(&other.path).exists());
        git(
            Path::new(&repo),
            &["rev-parse", "--verify", &format!("refs/heads/{branch}")],
        );

        // Sessions: same ids, still under the removed worktree, never the root.
        let kept = crate::session::list_for_workspace(
            &db.conn,
            &ConnectionManager::new(),
            &wt.workspace_id,
        )
        .await
        .unwrap();
        let mut kept_ids: Vec<_> = kept.iter().map(|s| s.session_id.clone()).collect();
        kept_ids.sort();
        sids.sort();
        assert_eq!(kept_ids, sids);
        assert!(kept
            .iter()
            .all(|s| s.workspace_id.as_deref() == Some(wt.workspace_id.as_str())));
        let root_sessions =
            crate::session::list_for_workspace(&db.conn, &ConnectionManager::new(), &root_wid)
                .await
                .unwrap();
        assert!(root_sessions.is_empty());

        // A root workspace is not removable through this path.
        let err = remove_worktree(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            &root_wid,
            false,
            None,
            false,
        )
        .await
        .expect_err("root is not a worktree");
        assert_eq!(err.code, "invalid_input");
    }

    #[tokio::test]
    async fn session_start_runs_the_agent_in_the_chosen_worktree() {
        use crate::session::orchestration_tests::{text, FakeLauncher};

        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        assert_ne!(wt.path, repo);
        let mgr = ConnectionManager::new();
        let launcher = FakeLauncher::new(mgr.clone_ref());

        let in_worktree = crate::session::start(
            &db,
            &mgr,
            &launcher,
            &wt.workspace_id,
            AgentType::ClaudeCode,
            text("in the worktree"),
            None,
            &Default::default(),
        )
        .await
        .unwrap();
        let in_root = crate::session::start(
            &db,
            &mgr,
            &launcher,
            &root_wid,
            AgentType::ClaudeCode,
            text("in the root"),
            None,
            &Default::default(),
        )
        .await
        .unwrap_err();
        assert_eq!(in_root.code, "root_workspace");

        // Only the worktree's agent ever ran; the root is refused, never launched.
        assert_eq!(
            *launcher.working_dirs.lock().unwrap(),
            vec![wt.path.clone()]
        );
        // And the session is listed under the workspace it was started in.
        let listed = |wid: String| {
            let (db, mgr) = (&db, &mgr);
            async move {
                crate::session::list_for_workspace(&db.conn, mgr, &wid)
                    .await
                    .unwrap()
                    .into_iter()
                    .map(|s| s.session_id)
                    .collect::<Vec<_>>()
            }
        };
        assert_eq!(listed(wt.workspace_id.clone()).await, vec![in_worktree]);
    }

    #[tokio::test]
    async fn removed_worktree_session_never_resumes_anywhere() {
        use crate::session::orchestration_tests::{finish_turn, text, FakeLauncher};
        use std::sync::atomic::Ordering;

        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let mgr = ConnectionManager::new();
        let launcher = FakeLauncher::new(mgr.clone_ref());

        // Two agent sessions share one worktree.
        let a = crate::session::start(
            &db,
            &mgr,
            &launcher,
            &wt.workspace_id,
            AgentType::ClaudeCode,
            text("a"),
            None,
            &Default::default(),
        )
        .await
        .unwrap();
        let b = crate::session::start(
            &db,
            &mgr,
            &launcher,
            &wt.workspace_id,
            AgentType::Codex,
            text("b"),
            None,
            &Default::default(),
        )
        .await
        .unwrap();
        assert_ne!(a, b);
        let listed = crate::session::list_for_workspace(&db.conn, &mgr, &wt.workspace_id)
            .await
            .unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().all(|s| s.attached));

        // Busy while either agent lives.
        let err = remove_worktree(
            &db,
            &emitter,
            &mgr,
            &TerminalManager::new(),
            &wt.workspace_id,
            true,
            None,
            false,
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "workspace_busy");
        assert_eq!(details(&err)["live_sessions"], 2);

        for conn in ["fake-conn-1", "fake-conn-2"] {
            finish_turn(&mgr, conn).await;
            mgr.disconnect(conn).await.unwrap();
        }
        remove_worktree(
            &db,
            &emitter,
            &mgr,
            &TerminalManager::new(),
            &wt.workspace_id,
            false,
            None,
            false,
        )
        .await
        .expect("remove");

        // Sending would have to resume the agent: refused, nothing launched.
        let launches = launcher.launches.load(Ordering::SeqCst);
        let err = crate::session::send(&db, &mgr, &launcher, &a, text("more"), None)
            .await
            .unwrap_err();
        assert_eq!(err.code, "workspace_removed");
        assert_eq!(launcher.launches.load(Ordering::SeqCst), launches);
        // Nor can a new session or terminal start there.
        let err = crate::session::start(
            &db,
            &mgr,
            &launcher,
            &wt.workspace_id,
            AgentType::ClaudeCode,
            text("new"),
            None,
            &Default::default(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "workspace_removed");
        assert_eq!(launcher.launches.load(Ordering::SeqCst), launches);

        // The session is still the removed worktree's, never the root's.
        let row = crate::session::resolve(&db.conn, &a).await.unwrap();
        assert_eq!(
            row.folder_id,
            resolve_readable(&db.conn, &wt.workspace_id)
                .await
                .unwrap()
                .id
        );
        assert!(
            crate::session::list_for_workspace(&db.conn, &mgr, &root_wid)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn host_start_skips_a_root_removed_while_it_waited() {
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("plain");
        std::fs::create_dir(&plain).unwrap();
        let id = seed_folder(&db, plain.to_str().unwrap()).await;

        // The sweep lists the row, then waits on the lock; meanwhile the
        // root is removed.
        let held = repo_init_lock().await;
        let sweep = {
            let db = AppDatabase {
                conn: db.conn.clone(),
            };
            tokio::spawn(async move { init_plain_roots(&db, &EventEmitter::Noop).await })
        };
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        folder_service::soft_delete_folder(&db.conn, id)
            .await
            .unwrap();
        drop(held);
        sweep.await.unwrap();

        assert!(!plain.join(".git").exists());
        assert!(!plain.join(".gitignore").exists());
    }

    #[tokio::test]
    async fn host_start_redoes_an_init_the_host_stopped_in() {
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let half = dir.path().join("half");
        std::fs::create_dir(&half).unwrap();
        std::fs::write(half.join("a.txt"), "x").unwrap();
        // A Host stopped after `git init`, before the commit.
        std::fs::create_dir(half.join(".git")).unwrap();
        std::fs::write(half.join(".git/zwiim-init"), "").unwrap();
        git(&half, &["init", "-q", "-b", "main"]);
        seed_folder(&db, half.to_str().unwrap()).await;

        init_plain_roots(&db, &EventEmitter::Noop).await;

        assert_eq!(git(&half, &["log", "--format=%s"]), "Initial Commit");
        assert!(!half.join(".git/zwiim-init").exists());
    }

    #[tokio::test]
    async fn only_a_live_regular_root_workspace_is_a_plain_root_to_init() {
        let db = fresh_in_memory_db().await;
        let live = seed_folder(&db, "/tmp/zwiim-sweep-live").await;
        assert!(is_live_root(&db, live).await);

        let removed = seed_folder(&db, "/tmp/zwiim-sweep-removed").await;
        folder_service::soft_delete_folder(&db.conn, removed)
            .await
            .unwrap();
        assert!(!is_live_root(&db, removed).await);

        let child = seed_folder(&db, "/tmp/zwiim-sweep-child").await;
        let mut active = row(&db, child).await.into_active_model();
        active.parent_id = sea_orm::Set(Some(live));
        active.update(&db.conn).await.unwrap();
        assert!(!is_live_root(&db, child).await);

        let chat = folder_service::add_chat_folder(&db.conn, "/tmp/zwiim-sweep-chat")
            .await
            .unwrap()
            .id;
        assert!(!is_live_root(&db, chat).await);
        assert!(!is_live_root(&db, i32::MAX).await);
    }

    // One folder is locked with Unix permissions.
    #[cfg(unix)]
    #[tokio::test]
    async fn host_start_makes_plain_roots_repositories_and_skips_the_rest() {
        use std::os::unix::fs::PermissionsExt;
        // Root writes through 0o555, so the locked init would not fail.
        let as_root = unsafe { libc::geteuid() } == 0;
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let mk = |name: &str| {
            let p = dir.path().join(name);
            std::fs::create_dir(&p).unwrap();
            p
        };
        let plain = mk("plain");
        std::fs::write(plain.join("a.txt"), "x").unwrap();
        let locked = mk("locked");
        let big = mk("big");
        for i in 0..5_001 {
            std::fs::write(big.join(format!("f{i}")), "").unwrap();
        }
        let repo = mk("repo");
        git(&repo, &["init", "-q", "-b", "dev"]);
        for p in [&locked, &plain, &big, &repo] {
            if as_root && p == &locked {
                continue;
            }
            seed_folder(&db, p.to_str().unwrap()).await;
        }
        seed_folder(&db, dir.path().join("gone").to_str().unwrap()).await;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();

        init_plain_roots(&db, &EventEmitter::Noop).await;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();

        // The locked one failed first; the sweep went on to the others.
        assert!(plain.join(".git").is_dir());
        assert_eq!(git(&plain, &["log", "--format=%s"]), "Initial Commit");
        assert!(!locked.join(".git").exists());
        assert!(!big.join(".git").exists() && !big.join(".gitignore").exists());
        assert_eq!(git(&repo, &["branch", "--show-current"]), "dev");
        assert!(!repo.join(".gitignore").exists());
    }

    async fn set_script(db: &AppDatabase, workspace_id: &str, key: &str, script: Option<&str>) {
        let values = serde_json::Map::from_iter([(key.to_string(), script.into())]);
        crate::repository_settings::update(&db.conn, workspace_id, &values)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn forced_removal_discards_only_the_files_listed() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let agents = ConnectionManager::new();
        let terminals = TerminalManager::new();
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let path = Path::new(&wt.path);
        std::fs::write(path.join("seen"), "").unwrap();
        let remove = |discard: Vec<String>| {
            let (db, emitter, agents, terminals, id) =
                (&db, &emitter, &agents, &terminals, wt.workspace_id.clone());
            async move {
                remove_worktree_discarding(
                    db,
                    emitter,
                    agents,
                    terminals,
                    &id,
                    true,
                    Some(&discard),
                    None,
                    false,
                )
                .await
            }
        };

        // A change made after the list was read is refused, never discarded.
        std::fs::write(path.join("made-since"), "").unwrap();
        let err = remove(vec!["seen".into()]).await.unwrap_err();
        assert_eq!(err.code, "workspace_dirty");
        assert!(path.join("made-since").exists());

        // So is a listed file that is no longer the only change.
        std::fs::remove_file(path.join("made-since")).unwrap();
        let err = remove(vec!["seen".into(), "gone".into()])
            .await
            .unwrap_err();
        assert_eq!(err.code, "workspace_dirty");

        // Exactly what was shown: discarded and removed.
        remove(vec!["seen".into()]).await.expect("removed");
        assert!(!path.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn archive_script_runs_before_removal_and_never_stops_it() {
        let db = fresh_in_memory_db().await;
        let (dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let agents = ConnectionManager::new();
        let terminals = TerminalManager::new();
        let marker = dir.path().join("archived");
        // Set through a worktree: it names its repository.
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let script = format!(
            "echo \"$ZWIIM_WORKSPACE_NAME $(ls)\" > '{}'; touch left-behind; echo failing; exit 4",
            marker.display()
        );
        set_script(&db, &wt.workspace_id, crate::repository_settings::ARCHIVE_SCRIPT, Some(&script))
            .await;
        std::fs::write(Path::new(&wt.path).join("tracked-later"), "").unwrap();
        git(Path::new(&wt.path), &["add", "tracked-later"]);
        git(Path::new(&wt.path), &["commit", "-q", "-m", "x"]);

        // It failed and left a file behind; the removal went on anyway.
        let removed = remove_worktree(&db, &emitter, &agents, &terminals, &wt.workspace_id, false, None, false)
            .await
            .expect("removed");
        assert!(!Path::new(&wt.path).exists());
        let name = Path::new(&wt.path).file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(
            std::fs::read_to_string(&marker).unwrap(),
            format!("{name} tracked-later\n")
        );
        let ran = removed.archive_script.expect("ran");
        assert_eq!((ran.exit_code, ran.timed_out, ran.output.as_str()), (Some(4), false, "failing"));

        // A dirty checkout is still refused before the script runs.
        let dirty = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        std::fs::remove_file(&marker).unwrap();
        std::fs::write(Path::new(&dirty.path).join("mine"), "").unwrap();
        let err = remove_worktree(&db, &emitter, &agents, &terminals, &dirty.workspace_id, false, None, false)
            .await
            .unwrap_err();
        assert_eq!(err.code, "workspace_dirty");
        assert!(!marker.exists());

        // Without a script, nothing runs.
        set_script(&db, &root_wid, crate::repository_settings::ARCHIVE_SCRIPT, None).await;
        let removed = remove_worktree(&db, &emitter, &agents, &terminals, &dirty.workspace_id, true, None, false)
            .await
            .unwrap();
        assert!(removed.archive_script.is_none() && !marker.exists());
    }

    /// Hide worktree `workspace_id`: archive it and keep its checkout.
    async fn hide(
        db: &AppDatabase,
        agents: &ConnectionManager,
        workspace_id: &str,
    ) -> Result<WorktreeRemoved, ZwiimError> {
        remove_worktree(
            db,
            &EventEmitter::Noop,
            agents,
            &TerminalManager::new(),
            workspace_id,
            false,
            None,
            true,
        )
        .await
    }

    #[tokio::test]
    async fn hiding_a_worktree_keeps_every_file() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let path = Path::new(&wt.path);
        std::fs::write(path.join("tracked"), "one\n").unwrap();
        git(path, &["add", "tracked"]);
        git(path, &["commit", "-q", "-m", "tracked"]);
        std::fs::write(path.join("tracked"), "two\n").unwrap();
        std::fs::write(path.join("untracked"), "mine\n").unwrap();

        // Uncommitted changes never refuse a hide: nothing is lost.
        let hidden = hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");
        assert!(hidden.checkout_kept);
        assert!(!hidden.branch_deleted && hidden.branch_kept_reason.is_none());
        assert_eq!(std::fs::read_to_string(path.join("tracked")).unwrap(), "two\n");
        assert_eq!(std::fs::read_to_string(path.join("untracked")).unwrap(), "mine\n");

        // Archived like a deleted one, and git keeps it registered, locked.
        let err = resolve(&db.conn, &wt.workspace_id).await.unwrap_err();
        assert!(matches!(err.code, AppErrorCode::WorkspaceRemoved));
        let listed = git(Path::new(&repo), &["worktree", "list", "--porcelain"]);
        let entry = listed
            .split("\n\n")
            .find(|e| e.contains(path.file_name().unwrap().to_str().unwrap()))
            .expect("still registered");
        assert!(entry.contains("locked Archived in Zwiim"), "{entry}");
    }

    #[tokio::test]
    async fn hiding_still_refuses_running_work() {
        use crate::db::service::work_task_service;

        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();

        // An agent working there.
        let agents = ConnectionManager::new();
        agents
            .insert_test_connection(
                "conn-wt",
                AgentType::ClaudeCode,
                Some(PathBuf::from(&wt.path)),
                EventEmitter::Noop,
            )
            .await;
        mark_working(&agents, "conn-wt").await;
        let err = hide(&db, &agents, &wt.workspace_id).await.unwrap_err();
        assert_eq!(err.code, "workspace_busy");

        // A to-do task working there.
        let folder = resolve(&db.conn, &wt.workspace_id).await.unwrap();
        let task = work_task_service::create(
            &db.conn,
            crate::models::WorkTaskDraft {
                folder_id: folder.parent_id.unwrap(),
                title: "fix login".to_string(),
                config: serde_json::json!({
                    "display_text": "fix login",
                    "prompt_blocks": [{ "type": "text", "text": "fix login" }],
                }),
            },
        )
        .await
        .unwrap();
        work_task_service::attach_worktree(&db.conn, task.id, folder.id, "main", "abc", "wt")
            .await
            .unwrap();
        let row = crate::db::entities::work_task::Entity::find_by_id(task.id)
            .one(&db.conn)
            .await
            .unwrap()
            .unwrap();
        let mut active = row.into_active_model();
        active.status = Set(crate::db::entities::work_task::WorkTaskStatus::Running);
        active.update(&db.conn).await.unwrap();
        let err = hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .unwrap_err();
        assert_eq!(err.code, "invalid_input");
        assert!(resolve(&db.conn, &wt.workspace_id).await.is_ok());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn hiding_runs_the_archive_script() {
        let db = fresh_in_memory_db().await;
        let (dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let marker = dir.path().join("archived");
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let script = format!("touch '{}'", marker.display());
        set_script(&db, &root_wid, crate::repository_settings::ARCHIVE_SCRIPT, Some(&script)).await;

        let hidden = hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");
        assert!(marker.exists());
        assert!(hidden.archive_script.expect("ran").succeeded());
        assert!(Path::new(&wt.path).exists());
    }

    /// Delete worktree `workspace_id` and its checkout, hidden or not.
    async fn delete(
        db: &AppDatabase,
        workspace_id: &str,
        force: bool,
    ) -> Result<WorktreeRemoved, ZwiimError> {
        remove_worktree(
            db,
            &EventEmitter::Noop,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            workspace_id,
            force,
            None,
            false,
        )
        .await
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn deleting_a_hidden_worktree_frees_its_folder() {
        let db = fresh_in_memory_db().await;
        let (dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let marker = dir.path().join("archived");
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let script = format!("echo ran >> '{}'", marker.display());
        set_script(&db, &root_wid, crate::repository_settings::ARCHIVE_SCRIPT, Some(&script)).await;
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");

        // Gone from disk and from git; the archive script ran only on hiding.
        let deleted = delete(&db, &wt.workspace_id, false).await.expect("deleted");
        assert!(!deleted.checkout_kept && deleted.archive_script.is_none());
        assert!(!Path::new(&wt.path).exists());
        assert_eq!(std::fs::read_to_string(&marker).unwrap(), "ran\n");
        let listed = git(Path::new(&repo), &["worktree", "list"]);
        assert!(!listed.contains(&wt.path), "{listed}");

        // Then it is archived like any deleted worktree.
        let err = delete(&db, &wt.workspace_id, true).await.unwrap_err();
        assert_eq!(err.code, "workspace_removed");
    }

    #[tokio::test]
    async fn deleting_a_hidden_worktree_with_changes_needs_force() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        std::fs::write(Path::new(&wt.path).join("mine"), "").unwrap();
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");

        let err = delete(&db, &wt.workspace_id, false).await.unwrap_err();
        assert_eq!(err.code, "workspace_dirty");
        assert!(Path::new(&wt.path).join("mine").exists());

        // Forced, it goes despite the git lock.
        delete(&db, &wt.workspace_id, true).await.expect("deleted");
        assert!(!Path::new(&wt.path).exists());
    }

    #[tokio::test]
    async fn a_hidden_worktree_deleted_by_hand_can_still_be_deleted() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let branch = wt.branch.clone().unwrap();
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");
        // The folder goes behind Zwiim's back; git's lock keeps it registered.
        std::fs::remove_dir_all(&wt.path).unwrap();
        git(Path::new(&repo), &["worktree", "prune"]);
        assert!(git(Path::new(&repo), &["worktree", "list"]).contains(&wt.path));

        let deleted = delete(&db, &wt.workspace_id, false).await.expect("deleted");
        assert!(!deleted.checkout_kept);
        assert_eq!(deleted.branch.as_deref(), Some(branch.as_str()));
        assert!(!git(Path::new(&repo), &["worktree", "list"]).contains(&wt.path));
        // Its branch is free again.
        git(Path::new(&repo), &["switch", "-q", &branch]);
    }

    #[tokio::test]
    async fn hiding_a_worktree_whose_checkout_is_gone_deletes_it() {
        use crate::git_harness::checkpoint::{self, CheckpointKey, Phase, Saved};
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let folder = resolve(&db.conn, &wt.workspace_id).await.unwrap();
        let conv = seed_conversation(&db, folder.id, AgentType::ClaudeCode).await;
        let sid = crate::db::entities::conversation::Entity::find_by_id(conv)
            .one(&db.conn)
            .await
            .unwrap()
            .unwrap()
            .session_id
            .unwrap();
        let key = CheckpointKey {
            session_id: sid.clone(),
            ordinal: 1,
        };
        let saved = checkpoint::save(Path::new(&wt.path), &key, Phase::Start, None).await;
        assert!(matches!(saved, Saved::Ref { .. }), "{saved:?}");
        std::fs::remove_dir_all(&wt.path).unwrap();

        // Nothing to keep: removed as a delete would.
        let removed = hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("removed");
        assert!(!removed.checkout_kept);
        let refs = git(
            Path::new(&repo),
            &["for-each-ref", "--format=%(refname)", "refs/zwiim/"],
        );
        assert!(!refs.contains(&sid), "{refs}");
        assert!(!git(Path::new(&repo), &["worktree", "list"]).contains(&wt.path));
    }

    #[tokio::test]
    async fn hiding_twice_is_refused() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");

        let err = hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .unwrap_err();
        assert_eq!(err.code, "invalid_input");
        assert_eq!(err.message, "This worktree is already archived");
        assert!(Path::new(&wt.path).exists());
    }

    #[tokio::test]
    async fn a_hidden_worktree_is_listed_without_sessions() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");

        let listed = list(&db.conn).await.unwrap();
        let hidden = listed
            .iter()
            .find(|w| w.workspace_id == wt.workspace_id)
            .expect("listed");
        assert!(hidden.removed && hidden.checkout_kept);
        assert!(!hidden.is_git_repo && hidden.branch.is_none());
        assert!(!listed[0].checkout_kept);

        // Deleted for good, with no sessions, it leaves the list.
        delete(&db, &wt.workspace_id, false).await.expect("deleted");
        let listed = list(&db.conn).await.unwrap();
        assert!(listed.iter().all(|w| w.workspace_id != wt.workspace_id));
    }

    #[tokio::test]
    async fn a_deleted_worktree_without_sessions_is_not_listed() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        delete(&db, &wt.workspace_id, false).await.expect("deleted");

        let listed = list(&db.conn).await.unwrap();
        assert!(listed.iter().all(|w| w.workspace_id != wt.workspace_id));
    }

    /// Restore worktree `workspace_id`.
    async fn restore(db: &AppDatabase, workspace_id: &str) -> Result<WorkspaceInfo, ZwiimError> {
        restore_worktree(db, &EventEmitter::Noop, workspace_id).await
    }

    #[tokio::test]
    async fn restoring_a_hidden_worktree_brings_it_back() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let folder = resolve(&db.conn, &wt.workspace_id).await.unwrap();
        seed_conversation(&db, folder.id, AgentType::ClaudeCode).await;
        let path = Path::new(&wt.path);
        std::fs::write(path.join("untracked"), "mine\n").unwrap();
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");

        let restored = restore(&db, &wt.workspace_id).await.expect("restored");
        assert_eq!(restored.workspace_id, wt.workspace_id);
        assert!(!restored.removed && !restored.checkout_kept);
        assert!(restored.is_git_repo);
        assert_eq!(restored.branch, wt.branch);
        assert_eq!(std::fs::read_to_string(path.join("untracked")).unwrap(), "mine\n");

        // Live again: open, work may start there, its sessions resume there.
        let row = resolve(&db.conn, &wt.workspace_id).await.expect("live");
        assert!(row.is_open);
        let (row, _guard) = resolve_for_launch(&db.conn, &wt.workspace_id)
            .await
            .expect("launchable");
        assert!(ensure_not_removed(&row).is_ok());
        let listed = list(&db.conn).await.unwrap();
        let entry = listed
            .iter()
            .find(|w| w.workspace_id == wt.workspace_id)
            .expect("listed");
        assert!(!entry.removed && !entry.checkout_kept);

        // Git no longer holds it locked.
        let listed = git(Path::new(&repo), &["worktree", "list", "--porcelain"]);
        let entry = listed
            .split("\n\n")
            .find(|e| e.contains(path.file_name().unwrap().to_str().unwrap()))
            .expect("registered");
        assert!(!entry.contains("locked"), "{entry}");
    }

    #[tokio::test]
    async fn restore_refuses_a_live_or_deleted_worktree() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();

        // Live: nothing to restore, and the repository is no worktree.
        for id in [&wt.workspace_id, &root_wid] {
            let err = restore(&db, id).await.unwrap_err();
            assert_eq!(err.code, "invalid_input");
            assert_eq!(err.message, "This worktree isn't archived");
        }

        // Restored once, it is live again.
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");
        restore(&db, &wt.workspace_id).await.expect("restored");
        let err = restore(&db, &wt.workspace_id).await.unwrap_err();
        assert_eq!(err.message, "This worktree isn't archived");

        // Deleted: its folder is gone.
        delete(&db, &wt.workspace_id, false).await.expect("deleted");
        let err = restore(&db, &wt.workspace_id).await.unwrap_err();
        assert_eq!(err.code, "invalid_input");
        assert_eq!(err.message, "This worktree's folder is gone; delete it instead");
        assert!(resolve(&db.conn, &wt.workspace_id).await.is_err());

        let err = restore(&db, "no-such-workspace").await.unwrap_err();
        assert_eq!(err.code, "not_found");
    }

    #[tokio::test]
    async fn restore_keeps_a_lock_the_person_set() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        git(Path::new(&repo), &["worktree", "lock", "--reason", "on a drive", &wt.path]);
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");
        restore(&db, &wt.workspace_id).await.expect("restored");

        let listed = git(Path::new(&repo), &["worktree", "list", "--porcelain"]);
        let entry = listed
            .split("\n\n")
            .find(|e| e.contains(Path::new(&wt.path).file_name().unwrap().to_str().unwrap()))
            .expect("registered");
        assert!(entry.contains("locked on a drive"), "{entry}");
    }

    #[tokio::test]
    async fn restore_of_a_removed_repository_is_not_found() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, _worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        remove(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            &root_wid,
            false,
            None,
            false,
            false,
        )
        .await
        .expect("repository removed");
        let err = restore(&db, &root_wid).await.unwrap_err();
        assert_eq!(err.code, "not_found");
    }

    #[tokio::test]
    async fn restore_says_when_git_cannot_read_the_repository() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");
        let dot_git = Path::new(&repo).join(".git");
        let aside = Path::new(&repo).join(".git-aside");
        std::fs::rename(&dot_git, &aside).unwrap();
        let err = restore(&db, &wt.workspace_id).await.unwrap_err();
        std::fs::rename(&aside, &dot_git).unwrap();

        // Not "delete it instead": the checkout may be fine.
        assert_ne!(err.message, "This worktree's folder is gone; delete it instead");
        assert!(resolve(&db.conn, &wt.workspace_id).await.is_err(), "still archived");
        restore(&db, &wt.workspace_id).await.expect("restored once git reads it");
    }

    #[tokio::test]
    async fn restore_refuses_when_the_repository_is_gone() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        hide(&db, &ConnectionManager::new(), &wt.workspace_id)
            .await
            .expect("hidden");
        let removed_repo = remove(
            &db,
            &emitter,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            &root_wid,
            false,
            None,
            true,
            false,
        )
        .await
        .expect("repository removed");
        // Hiding the worktrees leaves the hidden one as it is.
        assert!(removed_repo.deleted_worktrees.is_empty());

        let err = restore(&db, &wt.workspace_id).await.unwrap_err();
        assert_eq!(err.code, "invalid_input");
        assert_eq!(err.message, "Add the repository again to restore its worktrees");
        let err = resolve(&db.conn, &wt.workspace_id).await.unwrap_err();
        assert!(matches!(err.code, AppErrorCode::WorkspaceRemoved));
        assert!(Path::new(&wt.path).exists());
    }

    /// Remove repository `workspace_id`, deleting its worktrees' folders.
    async fn remove_deleting(
        db: &AppDatabase,
        workspace_id: &str,
        force: bool,
    ) -> Result<WorkspaceRemoved, ZwiimError> {
        remove(
            db,
            &EventEmitter::Noop,
            &ConnectionManager::new(),
            &TerminalManager::new(),
            workspace_id,
            force,
            None,
            false,
            true,
        )
        .await
    }

    #[tokio::test]
    async fn deleting_a_repositorys_folders_deletes_hidden_worktrees_too() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        std::fs::write(Path::new(&repo).join("mine.txt"), "mine\n").unwrap();
        let live = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let hidden = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        for wt in [&live, &hidden] {
            let folder = resolve(&db.conn, &wt.workspace_id).await.unwrap();
            seed_conversation(&db, folder.id, AgentType::ClaudeCode).await;
        }
        hide(&db, &ConnectionManager::new(), &hidden.workspace_id)
            .await
            .expect("hidden");

        let removed = remove_deleting(&db, &root_wid, false).await.expect("removed");
        assert_eq!(removed.archived_worktrees, [live.workspace_id.as_str()]);
        assert_eq!(removed.deleted_worktrees, [hidden.workspace_id.as_str()]);
        assert!(!Path::new(&live.path).exists());
        assert!(!Path::new(&hidden.path).exists());

        // The repository's own folder is untouched.
        assert_eq!(
            std::fs::read_to_string(Path::new(&repo).join("mine.txt")).unwrap(),
            "mine\n"
        );
        assert!(Path::new(&repo).join(".git").exists());

        // Both worktrees' sessions stay as history on their rows, for adding
        // the repository again to bring back.
        for wt in [&live, &hidden] {
            let row = find(&db.conn, &wt.workspace_id).await.unwrap().expect("row");
            assert!(is_removed_worktree(&row) && !has_checkout(&row.path));
            let kept = conversation::Entity::find()
                .filter(conversation::Column::FolderId.eq(row.id))
                .filter(conversation::Column::DeletedAt.is_null())
                .count(&db.conn)
                .await
                .unwrap();
            assert_eq!(kept, 1);
        }
    }

    #[tokio::test]
    async fn a_hidden_worktrees_changes_refuse_deleting_the_repository() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let live = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let hidden = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        std::fs::write(Path::new(&hidden.path).join("draft"), "x").unwrap();
        std::fs::write(Path::new(&hidden.path).join("notes"), "y").unwrap();
        hide(&db, &ConnectionManager::new(), &hidden.workspace_id)
            .await
            .expect("hidden");

        // Counted like a live one's, before anything changes.
        let err = remove_deleting(&db, &root_wid, false).await.unwrap_err();
        assert_eq!(err.code, "workspace_dirty");
        assert_eq!(err.details.as_ref().unwrap()["changes"], 2);
        assert!(resolve(&db.conn, &root_wid).await.is_ok());
        assert!(resolve(&db.conn, &live.workspace_id).await.is_ok());
        assert!(Path::new(&hidden.path).join("draft").exists());

        let removed = remove_deleting(&db, &root_wid, true).await.expect("forced");
        assert_eq!(removed.deleted_worktrees, [hidden.workspace_id.as_str()]);
        assert!(!Path::new(&hidden.path).exists());
    }

    #[tokio::test]
    async fn deleting_a_repositorys_folders_keeps_one_git_does_not_register() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let live = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let stray = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        hide(&db, &ConnectionManager::new(), &stray.workspace_id)
            .await
            .expect("hidden");
        // Git forgets it: git could not remove it, so it is left alone.
        let name = Path::new(&stray.path).file_name().unwrap();
        std::fs::remove_dir_all(Path::new(&repo).join(".git").join("worktrees").join(name))
            .unwrap();

        let removed = remove_deleting(&db, &root_wid, true).await.expect("removed");
        assert_eq!(removed.archived_worktrees, [live.workspace_id.as_str()]);
        assert!(removed.deleted_worktrees.is_empty());
        assert!(!Path::new(&live.path).exists());
        assert!(Path::new(&stray.path).join(".git").exists());
    }

    #[tokio::test]
    async fn removing_a_repository_waits_for_a_launch_before_changing_anything() {
        let db = fresh_in_memory_db().await;
        let (_dir, _repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let first = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        let agents = ConnectionManager::new();
        let terminals = TerminalManager::new();

        // An agent launch is under way in the second worktree.
        let (_, launching) = resolve_for_launch(&db.conn, &wt.workspace_id)
            .await
            .unwrap();
        let removal = remove(&db, &emitter, &agents, &terminals, &root_wid, true, None, false, true);
        let launcher = async {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            agents
                .insert_test_connection(
                    "conn-launched",
                    AgentType::ClaudeCode,
                    Some(PathBuf::from(&wt.path)),
                    EventEmitter::Noop,
                )
                .await;
            mark_working(&agents, "conn-launched").await;
            drop(launching);
        };
        let (removal, ()) = tokio::join!(removal, launcher);
        let err = removal.expect_err("sees the new agent");
        assert_eq!(err.code, "workspace_busy");
        // Refused before anything changed: the first worktree is still there.
        assert!(resolve(&db.conn, &first.workspace_id).await.is_ok());
        assert!(Path::new(&first.path).exists());
        assert!(resolve(&db.conn, &root_wid).await.is_ok());
    }

    #[tokio::test]
    async fn deleting_a_repositorys_folders_never_deletes_its_own() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let inner = Path::new(&repo).join("inner");
        std::fs::create_dir_all(inner.join(".git")).unwrap();
        // Hidden worktree rows that point at the repository's folder, and at
        // a folder inside it.
        // (`/.` spells the repository's folder differently: one row a path.)
        for path in [format!("{repo}/."), inner.to_string_lossy().into_owned()] {
            let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
                .await
                .unwrap();
            hide(&db, &ConnectionManager::new(), &wt.workspace_id)
                .await
                .expect("hidden");
            let row = find(&db.conn, &wt.workspace_id).await.unwrap().unwrap();
            let mut active = row.into_active_model();
            active.path = Set(path);
            active.update(&db.conn).await.unwrap();
        }

        let removed = remove_deleting(&db, &root_wid, true).await.expect("removed");
        assert!(removed.deleted_worktrees.is_empty());
        assert!(Path::new(&repo).join(".git").exists());
        assert!(inner.join(".git").exists());
    }

    #[tokio::test]
    async fn restore_repairs_a_missing_registration() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let admin = |path: &str| {
            let name = Path::new(path).file_name().unwrap().to_owned();
            Path::new(&repo).join(".git").join("worktrees").join(name)
        };

        // Git records it somewhere else: repaired, then restored.
        let stale = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        hide(&db, &ConnectionManager::new(), &stale.workspace_id)
            .await
            .expect("hidden");
        std::fs::write(admin(&stale.path).join("gitdir"), "/nowhere/else/.git\n").unwrap();
        assert!(!git(Path::new(&repo), &["worktree", "list"]).contains(&stale.path));
        let restored = restore(&db, &stale.workspace_id).await.expect("repaired");
        assert!(!restored.removed);
        assert!(git(Path::new(&repo), &["worktree", "list"]).contains(&stale.path));

        // Git lost it altogether: repair can't bring it back, so it is refused.
        let lost = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        hide(&db, &ConnectionManager::new(), &lost.workspace_id)
            .await
            .expect("hidden");
        std::fs::remove_dir_all(admin(&lost.path)).unwrap();
        let err = restore(&db, &lost.workspace_id).await.unwrap_err();
        assert_eq!(err.code, "invalid_input");
        assert_eq!(err.message, "This worktree's folder is gone; delete it instead");
        let err = resolve(&db.conn, &lost.workspace_id).await.unwrap_err();
        assert!(matches!(err.code, AppErrorCode::WorkspaceRemoved));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn setup_script_starts_in_its_own_terminal_and_leaves_a_shell() {
        let db = fresh_in_memory_db().await;
        let (_dir, repo, root_wid, worktrees) = root_repo(&db).await;
        let emitter = EventEmitter::Noop;
        let terminals = TerminalManager::new();
        let wt = create_worktree(&db, &emitter, &worktrees, &root_wid, None, None)
            .await
            .unwrap();
        // No script: no terminal.
        assert!(scripts::setup_new_worktree(&db.conn, &terminals, &emitter, &wt.workspace_id, None)
            .await
            .is_none());

        set_script(
            &db,
            &root_wid,
            crate::repository_settings::SETUP_SCRIPT,
            Some("echo \"$ZWIIM_ROOT_PATH\" > setup-ran"),
        )
        .await;
        // Only a worktree runs it, not its repository.
        assert!(scripts::setup_new_worktree(&db.conn, &terminals, &emitter, &root_wid, None)
            .await
            .is_none());
        let id = scripts::setup_new_worktree(&db.conn, &terminals, &emitter, &wt.workspace_id, None)
            .await
            .expect("started");
        let listed = terminals.list_with_exit_check(None);
        let setup = listed.iter().find(|t| t.id == id).expect("listed");
        assert_eq!(setup.title, "Setup");

        let ran = Path::new(&wt.path).join("setup-ran");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !(ran.exists() && terminals.output_since(&id, 0).is_some_and(|o| o.contains("Setup finished."))) {
            assert!(std::time::Instant::now() < deadline, "setup never finished");
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), format!("{repo}\n"));
        // The user's shell stays on after it.
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(terminals.list_with_exit_check(None).iter().any(|t| t.id == id));
        terminals.kill_all();
    }
}
