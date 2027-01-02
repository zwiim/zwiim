//! Zwiim-owned: forking a session from one of its turns.
//!
//! `session.fork` starts a new session from a finished exchange of an existing
//! one, in the same worktree or in a new one holding the files as they were at
//! that turn. A free session (one with no workspace) is moved instead: its last
//! exchange forks into an existing worktree. The original session is left as it was and keeps running. Every
//! fork goes the same way, whatever the agent: the new session opens idle with
//! a transcript of the chat up to that turn, which its first message carries.
//! No agent starts until that message.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, DatabaseConnection, EntityTrait, FromQueryResult, JoinType,
    QueryFilter, QueryOrder, QuerySelect, RelationTrait, Set,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::acp::manager::ConnectionManager;
use crate::acp::types::PromptInputBlock;
use crate::app_state::AppState;
use crate::db::entities::conversation::ConversationStatus;
use crate::db::entities::{conversation, folder, session_fork};
use crate::db::error::DbError;
use crate::db::service::conversation_service;
use crate::db::AppDatabase;
use crate::git_harness::checkpoint::{self, Checkpoint, CheckpointKey, Phase, Saved};
use crate::harness::{takes_notices, FORK_NOTICE};
use crate::models::agent::AgentType;
use crate::models::message::{MessageTurn, TurnRole};
use crate::protocol::error::ZwiimError;
use crate::session::{history, resolve, row_busy, session_lock, StartingGuard};
use crate::session_checkpoints::match_turns;
use crate::session_continue::{remove_attachments, store};
use crate::session_options::{apply_on_start, preferred_for_start, remember_start, restart_with, OptionsRequest};
use crate::session_retry::carried_options;
use crate::session_summary::{self, SummaryKind};
use crate::terminal::manager::TerminalManager;
use crate::web::event_bridge::EventEmitter;
use crate::workspace::{self, WorktreeStart};

/// Where a fork's new session runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ForkTarget {
    /// The source session's own worktree, with its files as they are now.
    Current,
    /// A new worktree holding the files as they were at the forked turn.
    NewWorktree,
    /// An existing worktree, with its files as they are there. Only the last
    /// exchange of a free session goes there: it moves the chat into a
    /// workspace.
    Worktree,
}

/// Where free session `session_id` was moved to: the newest session forked
/// from it that runs in a workspace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MovedTo {
    pub session_id: String,
    pub workspace_id: String,
    pub title: Option<String>,
}

/// The new session and the workspace it runs in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Forked {
    pub session_id: String,
    pub workspace_id: String,
}

/// What a fork needs from the running Host.
struct ForkHost<'a> {
    db: &'a AppDatabase,
    connections: &'a ConnectionManager,
    emitter: &'a EventEmitter,
    terminals: &'a TerminalManager,
    worktrees_dir: &'a Path,
    prefix: Option<&'a str>,
}

/// A prompt and what answered it: the indexes of the user turn and of the last
/// assistant turn before the next prompt. That last turn is the one forked.
struct Exchange {
    user: usize,
    last: usize,
}

/// A session's exchanges in order. A prompt nothing answered has none.
fn exchanges(turns: &[MessageTurn]) -> Vec<Exchange> {
    let users: Vec<usize> = (0..turns.len())
        .filter(|&i| matches!(turns[i].role, TurnRole::User))
        .collect();
    users
        .iter()
        .enumerate()
        .filter_map(|(n, &user)| {
            let next = users.get(n + 1).copied().unwrap_or(turns.len());
            let last = (user + 1..next)
                .rev()
                .find(|&i| matches!(turns[i].role, TurnRole::Assistant))?;
            Some(Exchange { user, last })
        })
        .collect()
}

/// The prompt after `exchange`, if there is one. An exchange without one is
/// the whole chat, so forking it needs no point in the agent's history.
fn next_prompt<'a>(turns: &'a [MessageTurn], exchange: &Exchange) -> Option<&'a MessageTurn> {
    turns[exchange.last..]
        .iter()
        .find(|t| matches!(t.role, TurnRole::User))
}

/// The checkpoint holding the files as `exchange` left them: the end of its
/// turn, or failing that the start of the next one.
fn file_state(
    turns: &[MessageTurn],
    checkpoints: &[Checkpoint],
    exchange: &Exchange,
) -> Option<Checkpoint> {
    let starts: Vec<Checkpoint> = checkpoints
        .iter()
        .filter(|c| c.phase == Phase::Start)
        .cloned()
        .collect();
    let matched = match_turns(turns, &starts);
    let start_of = |turn: &MessageTurn| matched.get(&turn.id).map(|&i| &starts[i]);
    let end = start_of(&turns[exchange.user]).and_then(|start| {
        checkpoints
            .iter()
            .find(|c| c.phase == Phase::End && c.key == start.key)
    });
    end.or_else(|| next_prompt(turns, exchange).and_then(start_of))
        .cloned()
}

/// The turns of session `row` that can be forked, each with the targets it can
/// fork to. Reads only: a latest turn with no checkpoint of its files yet still
/// offers a new worktree, since a fork saves one.
pub(crate) async fn fork_targets(
    db: &AppDatabase,
    row: &conversation::Model,
    turns: &[MessageTurn],
) -> HashMap<String, Vec<ForkTarget>> {
    let mut targets = HashMap::new();
    let Ok(Some(folder)) = folder::Entity::find_by_id(row.folder_id).one(&db.conn).await else {
        return targets;
    };
    let Some(session_id) = row.session_id.as_deref() else {
        return targets;
    };
    if crate::session::is_free(&folder) {
        // A free session moves into a worktree from its last exchange, and
        // goes nowhere else.
        // Once, not again: a chat that has moved stays where it went.
        let tail = exchanges(turns)
            .pop()
            .filter(|e| next_prompt(turns, e).is_none());
        if let (Some(last), None) = (tail, moved_to(&db.conn, session_id).await) {
            targets.insert(turns[last.last].id.clone(), vec![ForkTarget::Worktree]);
        }
        return targets;
    }
    let root = workspace::root_workspace_id_for_dir(&db.conn, &folder.path).await;
    let checkpoints = match root {
        Ok(Some(_)) => checkpoint::list(Path::new(&folder.path), session_id).await.ok(),
        _ => None,
    };
    for exchange in exchanges(turns) {
        let mut allowed = Vec::new();
        if folder.parent_id.is_some() {
            allowed.push(ForkTarget::Current);
        }
        if let Some(checkpoints) = &checkpoints {
            if next_prompt(turns, &exchange).is_none()
                || file_state(turns, checkpoints, &exchange).is_some()
            {
                allowed.push(ForkTarget::NewWorktree);
            }
        }
        if !allowed.is_empty() {
            targets.insert(turns[exchange.last].id.clone(), allowed);
        }
    }
    targets
}

/// The session `session_id` was forked from, `None` when it is no fork. A
/// source that is gone keeps its id and loses its title. A fork to a new
/// worktree also says what was created.
pub(crate) async fn forked_from(conn: &DatabaseConnection, session_id: &str) -> Option<Value> {
    let link = session_fork::Entity::find_by_id(session_id).one(conn).await.ok()??;
    let title = resolve(conn, &link.source_session_id).await.ok().and_then(|row| row.title);
    let mut from = json!({ "session_id": link.source_session_id, "title": title });
    if let Some(files) = link.worktree_files {
        if let Some(worktree) = new_worktree(conn, session_id, files).await {
            from["worktree"] = worktree;
        }
    }
    Some(from)
}

/// Where free session `session_id` went, `None` while it stays free.
pub(crate) async fn moved_to(conn: &DatabaseConnection, session_id: &str) -> Option<MovedTo> {
    moved_to_all(conn, &[session_id.to_string()])
        .await
        .remove(session_id)
}

/// Where each of the free sessions `ids` went, by session id. One query: the
/// newest session forked from each that is still live and runs in a live
/// workspace. A destination that is gone is passed over for an older one.
pub(crate) async fn moved_to_all(
    conn: &DatabaseConnection,
    ids: &[String],
) -> HashMap<String, MovedTo> {
    if ids.is_empty() {
        return HashMap::new();
    }
    let into_conversation = session_fork::Entity::belongs_to(conversation::Entity)
        .from(session_fork::Column::SessionId)
        .to(conversation::Column::SessionId);
    let destinations = session_fork::Entity::find()
        .select_only()
        .column(session_fork::Column::SourceSessionId)
        .column(session_fork::Column::SessionId)
        .column_as(conversation::Column::Title, "title")
        .column_as(folder::Column::WorkspaceId, "workspace_id")
        .join(JoinType::InnerJoin, into_conversation.into())
        .join(JoinType::InnerJoin, conversation::Relation::Folder.def())
        .filter(session_fork::Column::SourceSessionId.is_in(ids.iter().cloned()))
        .filter(conversation::Column::DeletedAt.is_null())
        .filter(folder::Column::DeletedAt.is_null())
        .filter(folder::Column::WorkspaceId.is_not_null())
        .order_by_desc(session_fork::Column::CreatedAt)
        .into_model::<Destination>()
        .all(conn)
        .await;
    let mut moved = HashMap::new();
    for found in destinations.unwrap_or_default() {
        moved.entry(found.source_session_id).or_insert(MovedTo {
            session_id: found.session_id,
            workspace_id: found.workspace_id,
            title: found.title,
        });
    }
    moved
}

/// A session forked from a free one, with where it runs.
#[derive(FromQueryResult)]
struct Destination {
    source_session_id: String,
    session_id: String,
    title: Option<String>,
    workspace_id: String,
}

/// The worktree session `session_id` was forked into, holding `files` files.
async fn new_worktree(conn: &DatabaseConnection, session_id: &str, files: i64) -> Option<Value> {
    let row = resolve(conn, session_id).await.ok()?;
    let worktree = folder::Entity::find_by_id(row.folder_id).one(conn).await.ok()??;
    let repository = folder::Entity::find_by_id(worktree.parent_id?).one(conn).await.ok()??;
    Some(json!({
        "repository": repository.name,
        "branch": workspace::current_branch(&worktree.path).await,
        "name": worktree.alias.unwrap_or(worktree.name),
        "files": files,
    }))
}

/// The transcript the next message of forked session `row` will carry, as an
/// `attachment` block. None while the turn carrying it runs, nor once its file
/// is gone.
pub(crate) async fn pending_transcript(
    conn: &DatabaseConnection,
    connections: &ConnectionManager,
    row: &conversation::Model,
    root: Option<&str>,
) -> Option<Value> {
    let session_id = row.session_id.as_deref()?;
    let link = session_fork::Entity::find_by_id(session_id).one(conn).await.ok()??;
    let path = link.pending_transcript?;
    if link.transcript_sent && row_busy(connections, row).await {
        return None;
    }
    crate::attachments::block_of_path(&path, root).filter(|block| block.get("size").is_some())
}

/// Whether forked session `row` holds a transcript, which makes a message on
/// its own: a send with nothing typed.
pub(crate) async fn holds_transcript(conn: &DatabaseConnection, row: &conversation::Model) -> bool {
    let Some(session_id) = row.session_id.as_deref() else {
        return false;
    };
    let link = session_fork::Entity::find_by_id(session_id).one(conn).await;
    matches!(link, Ok(Some(link)) if link.pending_transcript.is_some())
}

/// Take the transcript back out of forked session `session_id`: its next
/// message starts the agent with no history, so the warning about the files
/// goes too. Refused with `turn_in_progress` while a turn runs, which may be
/// carrying it. A session holding none stays as it is.
pub async fn remove_transcript(
    db: &AppDatabase,
    connections: &ConnectionManager,
    session_id: &str,
) -> Result<(), ZwiimError> {
    let row = resolve(&db.conn, session_id).await?;
    let lock = session_lock(session_id);
    let _guard = lock.lock().await;
    let link = session_fork::Entity::find_by_id(session_id)
        .one(&db.conn)
        .await
        .map_err(|_| ZwiimError::internal())?;
    let Some(link) = link else {
        return Ok(());
    };
    let Some(path) = link.pending_transcript.as_deref().map(PathBuf::from) else {
        return Ok(());
    };
    if row_busy(connections, &row).await {
        return Err(ZwiimError::turn_in_progress());
    }
    let mut removed = link_of(&link);
    removed.pending_transcript = Set(None);
    removed.transcript_sent = Set(false);
    removed.notice_owed = Set(false);
    removed.update(&db.conn).await.map_err(|_| ZwiimError::internal())?;
    remove_attachments(&[path]).await;
    // The summary holds no transcript, and devices only reread the history
    // when the summary differs.
    conversation_service::touch(&db.conn, row.id)
        .await
        .map_err(|_| ZwiimError::internal())?;
    Ok(())
}

/// Move forked session `session_id` to `agent` before its first message, with
/// `options` as a new session of that agent starts with. The chat goes on in
/// the transcript the session holds. Refused with `agent_fixed` for a session
/// that is not a fork or whose agent has started.
pub async fn set_agent(
    db: &AppDatabase,
    connections: &ConnectionManager,
    session_id: &str,
    agent: AgentType,
    options: &OptionsRequest,
) -> Result<(), ZwiimError> {
    let row = resolve(&db.conn, session_id).await?;
    let lock = session_lock(session_id);
    let _guard = lock.lock().await;
    let link = session_fork::Entity::find_by_id(session_id)
        .one(&db.conn)
        .await
        .map_err(|_| ZwiimError::internal())?
        .ok_or_else(ZwiimError::agent_fixed)?;
    if row.external_id.is_some() || crate::session::connection_for(connections, &row).await.is_some() {
        return Err(ZwiimError::agent_fixed());
    }
    let preferred = preferred_for_start(&db.conn, agent, options).await?;
    let held = match preferred {
        Some(_) => None,
        None => Some(serde_json::to_string(options).map_err(|_| ZwiimError::internal())?),
    };
    let wire = serde_json::to_value(agent)
        .ok()
        .and_then(|v| v.as_str().map(String::from))
        .ok_or_else(ZwiimError::internal)?;
    conversation::Entity::update_many()
        .col_expr(conversation::Column::AgentType, Expr::value(wire))
        .col_expr(conversation::Column::Model, Expr::value(options.model.clone()))
        .filter(conversation::Column::Id.eq(row.id))
        .exec(&db.conn)
        .await
        .map_err(|_| ZwiimError::internal())?;
    let mut moved = link_of(&link);
    moved.pending_options = Set(held);
    moved.update(&db.conn).await.map_err(|_| ZwiimError::internal())?;
    restart_with(&db.conn, session_id, preferred.unwrap_or_default()).await;
    Ok(())
}

/// What a fork carries over, and where to.
struct Transfer<'a> {
    row: &'a conversation::Model,
    turns: &'a [MessageTurn],
    turn_id: &'a str,
    /// Whether the forked turn ends the chat.
    tail: bool,
    /// The workspace the new session runs in.
    workspace_id: &'a str,
    folder: &'a folder::Model,
    /// Whether the new session shares the source's worktree, so its files are
    /// the latest ones and not the forked turn's.
    in_place: bool,
    /// How many files a new worktree started with.
    worktree_files: Option<i64>,
    /// Whether the new session carries on the source's chat in its place (a
    /// free session moved into a worktree), so it keeps the source's title.
    moved: bool,
}

/// Fork session `row` at `turn_id` into `target`. On success the new session
/// is idle. `into` names the worktree of a `Worktree` target, and no other.
///
/// Refused with `turn_in_progress` while the source works, `invalid_input`
/// for `into` missing from a `Worktree` target or given to another,
/// `fork_unavailable` when `turn_id` doesn't end an exchange (or a `Worktree`
/// target is not the last exchange of a free session), `root_workspace` for
/// `Current` and `Worktree` where no session can start, `free_session` for
/// the other targets of a free session and `checkpoint_unavailable` when the
/// files at the turn are gone. A failed fork to a new worktree takes the
/// worktree back out.
///
/// The caller holds session `row`'s lock.
async fn fork_locked(
    host: &ForkHost<'_>,
    row: &conversation::Model,
    turns: &[MessageTurn],
    turn_id: &str,
    target: ForkTarget,
    into: Option<&str>,
) -> Result<Forked, ZwiimError> {
    if row_busy(host.connections, row).await {
        return Err(ZwiimError::turn_in_progress());
    }
    match (target, into) {
        (ForkTarget::Worktree, Some(into)) => {
            return move_to_worktree(host, row, turns, turn_id, into).await;
        }
        (ForkTarget::Worktree, None) => {
            return Err(ZwiimError::invalid_input("A worktree fork needs a workspace_id"));
        }
        (_, Some(_)) => {
            return Err(ZwiimError::invalid_input(
                "Only a worktree fork takes a workspace_id",
            ));
        }
        (_, None) => {}
    }
    let workspace_id = crate::session::workspace_id_of_session(&host.db.conn, row).await?;
    let folder = workspace::resolve(&host.db.conn, &workspace_id).await?;
    let exchanges = exchanges(turns);
    let exchange = exchanges
        .iter()
        .find(|e| turns[e.last].id == turn_id)
        .ok_or_else(ZwiimError::fork_unavailable)?;
    let tail = next_prompt(turns, exchange).is_none();

    let forked = match target {
        ForkTarget::Worktree => unreachable!("handled above"),
        ForkTarget::Current => {
            if folder.parent_id.is_none() {
                return Err(ZwiimError::root_workspace());
            }
            let transfer = Transfer {
                row,
                turns,
                turn_id,
                tail,
                workspace_id: &workspace_id,
                folder: &folder,
                in_place: true,
                worktree_files: None,
                moved: false,
            };
            let session_id = carry_over(host, &transfer).await?;
            Forked {
                session_id,
                workspace_id,
            }
        }
        ForkTarget::NewWorktree => {
            let state = checkpoint_at(host, row, &folder, turns, exchange, tail).await?;
            let root_id = workspace::root_workspace_id_for_dir(&host.db.conn, &folder.path)
                .await?
                .ok_or_else(ZwiimError::fork_unavailable)?;
            let info = workspace::create_worktree_at(
                host.db,
                host.emitter,
                host.worktrees_dir,
                &root_id,
                WorktreeStart::Fork {
                    checkpoint: &state,
                    base_branch: folder.base_branch.as_deref(),
                    base_commit: folder.base_commit.as_deref(),
                },
                host.prefix,
            )
            .await?;
            let new_folder = workspace::resolve(&host.db.conn, &info.workspace_id).await?;
            let worktree_files = workspace::file_count(Path::new(&new_folder.path)).await;
            let transfer = Transfer {
                row,
                turns,
                turn_id,
                tail,
                workspace_id: &info.workspace_id,
                folder: &new_folder,
                in_place: false,
                worktree_files,
                moved: false,
            };
            match carry_over(host, &transfer).await {
                Ok(session_id) => Forked {
                    session_id,
                    workspace_id: info.workspace_id,
                },
                Err(e) => {
                    take_back(host, &info.workspace_id, info.branch.as_deref(), &root_id).await;
                    return Err(e);
                }
            }
        }
    };

    Ok(forked)
}

/// Move free session `row` into existing worktree `into`: its last exchange
/// forks there, with the worktree's files as they are. The source stays as it
/// was, its idle agent released.
async fn move_to_worktree(
    host: &ForkHost<'_>,
    row: &conversation::Model,
    turns: &[MessageTurn],
    turn_id: &str,
    into: &str,
) -> Result<Forked, ZwiimError> {
    let source = folder::Entity::find_by_id(row.folder_id)
        .one(&host.db.conn)
        .await
        .map_err(|_| ZwiimError::internal())?;
    if !source.as_ref().is_some_and(crate::session::is_free) {
        return Err(ZwiimError::fork_unavailable());
    }
    let exchanges = exchanges(turns);
    let tail_turn = exchanges
        .last()
        .filter(|e| next_prompt(turns, e).is_none())
        .map(|e| turns[e.last].id.as_str());
    if tail_turn != Some(turn_id) {
        return Err(ZwiimError::fork_unavailable());
    }
    let session_id = row.session_id.as_deref().ok_or_else(ZwiimError::internal)?;
    if moved_to(&host.db.conn, session_id).await.is_some() {
        return Err(ZwiimError::fork_unavailable());
    }
    let target = workspace::resolve(&host.db.conn, into).await?;
    if target.parent_id.is_none() {
        return Err(ZwiimError::root_workspace());
    }
    let transfer = Transfer {
        row,
        turns,
        turn_id,
        tail: true,
        workspace_id: into,
        folder: &target,
        in_place: false,
        worktree_files: None,
        moved: true,
    };
    let session_id = carry_over(host, &transfer).await?;
    if let Some(connection_id) = crate::session::connection_for(host.connections, row).await {
        if let Err(e) = host.connections.disconnect(&connection_id).await {
            tracing::warn!(error = %e, "could not release a moved session's agent");
        }
    }
    Ok(Forked {
        session_id,
        workspace_id: into.to_string(),
    })
}

/// The checkpoint a new worktree starts from. The latest turn may have none
/// yet (an end never saved), and then its files are still there to save.
async fn checkpoint_at(
    host: &ForkHost<'_>,
    row: &conversation::Model,
    folder: &folder::Model,
    turns: &[MessageTurn],
    exchange: &Exchange,
    tail: bool,
) -> Result<Checkpoint, ZwiimError> {
    let session_id = row.session_id.as_deref().ok_or_else(ZwiimError::internal)?;
    let root = Path::new(&folder.path);
    host.connections
        .turn_checkpoints
        .close_conversation(row.id, "fork")
        .await;
    let checkpoints = checkpoint::list(root, session_id).await.unwrap_or_default();
    if let Some(state) = file_state(turns, &checkpoints, exchange) {
        return Ok(state);
    }
    if !tail {
        return Err(ZwiimError::checkpoint_unavailable());
    }
    let ordinal = checkpoint::next_ordinal(root, session_id)
        .await
        .map_err(|_| ZwiimError::checkpoint_unavailable())?;
    let key = CheckpointKey {
        session_id: session_id.to_string(),
        ordinal,
    };
    let Saved::Ref { .. } = checkpoint::save(root, &key, Phase::End, None).await else {
        return Err(ZwiimError::checkpoint_unavailable());
    };
    checkpoint::list(root, session_id)
        .await
        .unwrap_or_default()
        .into_iter()
        .find(|c| c.phase == Phase::End && c.key == key)
        .ok_or_else(ZwiimError::checkpoint_unavailable)
}

/// Take a worktree made for a fork that failed back out, with its fresh branch
/// (best effort). A session already running there keeps it.
async fn take_back(host: &ForkHost<'_>, workspace_id: &str, branch: Option<&str>, root_id: &str) {
    let removed = workspace::remove_worktree(
        host.db,
        host.emitter,
        host.connections,
        host.terminals,
        workspace_id,
        true,
        None,
        false,
    )
    .await;
    if let Err(e) = removed {
        tracing::warn!(code = e.code, "could not remove a failed fork's worktree");
        return;
    }
    let (Some(branch), Ok(root)) = (branch, workspace::resolve(&host.db.conn, root_id).await)
    else {
        return;
    };
    let deleted = crate::commands::folders::git_delete_branch(root.path, branch.to_string(), true);
    if let Err(e) = deleted.await {
        tracing::warn!(error = %e, "could not delete a failed fork's branch");
    }
}

/// Record where forked session `session_id` came from and what its first
/// messages owe its agent: the `transcript`, the JSON `options` no launch has
/// applied yet, and, for an older turn whose worktree kept the later files, the
/// warning about them.
async fn record_link(
    db: &AppDatabase,
    transfer: &Transfer<'_>,
    session_id: &str,
    transcript: String,
    options: Option<String>,
) -> Result<(), DbError> {
    let source_session_id = transfer
        .row
        .session_id
        .clone()
        .ok_or_else(|| DbError::NotFound("a forked session's source id".into()))?;
    let link = session_fork::ActiveModel {
        session_id: Set(session_id.to_string()),
        source_session_id: Set(source_session_id),
        source_turn_id: Set(transfer.turn_id.to_string()),
        created_at: Set(chrono::Utc::now()),
        pending_transcript: Set(Some(transcript)),
        transcript_sent: Set(false),
        notice_owed: Set(transfer.in_place && !transfer.tail),
        pending_options: Set(options),
        worktree_files: Set(transfer.worktree_files),
    };
    link.insert(&db.conn).await?;
    Ok(())
}

/// Open the new idle session, holding a transcript of the chat up to the forked
/// turn for its first message to carry. Returns its `session_id`.
async fn carry_over(host: &ForkHost<'_>, transfer: &Transfer<'_>) -> Result<String, ZwiimError> {
    let row = transfer.row;
    let agent: AgentType = serde_json::from_value(serde_json::Value::String(row.agent_type.clone()))
        .map_err(|_| ZwiimError::internal())?;
    let source_session_id = row.session_id.as_deref().ok_or_else(ZwiimError::internal)?;
    let options = carried_options(host.db, host.connections, row, source_session_id).await;
    // A moved chat keeps its title, and with none it stays open to the
    // automatic one.
    let title = match (&row.title, transfer.moved) {
        (Some(title), true) => Some(title.clone()),
        (Some(title), false) => Some(format!("Fork of {title}")),
        (None, true) => None,
        (None, false) => Some("Forked session".to_string()),
    };
    let chat = session_summary::through_turn(transfer.turns, transfer.turn_id)
        .ok_or_else(ZwiimError::fork_unavailable)?;
    let preferred = preferred_for_start(&host.db.conn, agent, &options).await?;
    // The agent has never said what it takes here, so its first launch applies them.
    let held_options = if preferred.is_none() {
        Some(serde_json::to_string(&options).map_err(|_| ZwiimError::internal())?)
    } else {
        None
    };
    let transcript = session_summary::build(
        &session_summary::turns_from_history(chat),
        &agent.to_string(),
        &[],
        SummaryKind::Forked,
    );
    let file_name = match &transfer.row.title {
        Some(title) => format!("Transcript of {title}.md"),
        None => "Transcript of session.md".to_string(),
    };
    // Counted as starting, and the worktree stays put, until the row is linked.
    let _starting = StartingGuard::new(transfer.workspace_id);
    let (_, _launching) = workspace::begin_launch(&host.db.conn, transfer.folder.id).await?;
    let root = Path::new(&transfer.folder.path);
    let path = store(root, &file_name, transcript.as_bytes()).await?;
    let opened = open_idle(host, transfer, agent, &options, title.as_deref(), &path, held_options).await;
    let (conversation_id, session_id) = match opened {
        Ok(opened) => opened,
        Err(e) => {
            remove_attachments(&[path]).await;
            return Err(e);
        }
    };
    if let Some(values) = preferred.filter(|values| !values.is_empty()) {
        remember_start(&host.db.conn, &session_id, values).await;
    }
    crate::commands::conversations::emit_conversation_upsert(
        host.emitter,
        &host.db.conn,
        conversation_id,
    )
    .await;
    Ok(session_id)
}

/// The row of an idle forked session, with `transcript` and `held_options`
/// waiting for its first message. Leaves no row behind on failure.
async fn open_idle(
    host: &ForkHost<'_>,
    transfer: &Transfer<'_>,
    agent: AgentType,
    options: &OptionsRequest,
    title: Option<&str>,
    transcript: &Path,
    held_options: Option<String>,
) -> Result<(i32, String), ZwiimError> {
    let conn = &host.db.conn;
    let folder_id = transfer.folder.id;
    let row = conversation_service::create(conn, folder_id, agent, title.map(str::to_string), None)
        .await
        .map_err(|_| ZwiimError::internal())?;
    let filled = async {
        conversation_service::update_status(conn, row.id, ConversationStatus::PendingReview).await?;
        if title.is_some() {
            conversation_service::lock_title(conn, row.id).await?;
        }
        if let Some(model) = &options.model {
            conversation_service::seed_model_if_empty(conn, row.id, model).await?;
        }
        let session_id = row
            .session_id
            .clone()
            .ok_or_else(|| DbError::NotFound("a forked session's id".into()))?;
        let held = transcript.to_string_lossy().into_owned();
        record_link(host.db, transfer, &session_id, held, held_options).await?;
        Ok::<_, DbError>(session_id)
    }
    .await;
    match filled {
        Ok(session_id) => Ok((row.id, session_id)),
        Err(e) => {
            tracing::warn!(error = %e, "could not open a forked session");
            if let Err(e) = conversation_service::soft_delete(conn, row.id).await {
                tracing::warn!(error = %e, "could not drop a failed fork's row");
            }
            Err(ZwiimError::internal())
        }
    }
}

/// What a forked session's message took on, for [`message_sent`] to settle.
#[derive(Default)]
pub(crate) struct Owed {
    notice: bool,
    options: Option<OptionsRequest>,
}

/// Give the message `blocks` of session `row` what the session still owes its
/// agent. A slash command takes none of it: it is for the agent's own command
/// parser, and the next message has it instead.
///
/// `transcript_sent` is written before the send, so a turn too quick to wait
/// for still finds it. A refused send leaves it set, which is harmless: nothing
/// ended, and the next message writes it again.
pub(crate) async fn prepare_message(
    db: &AppDatabase,
    connections: &ConnectionManager,
    row: &conversation::Model,
    blocks: &mut Vec<PromptInputBlock>,
) -> Result<Owed, ZwiimError> {
    let Some(session_id) = row.session_id.clone() else {
        return Ok(Owed::default());
    };
    let link = session_fork::Entity::find_by_id(session_id)
        .one(&db.conn)
        .await
        .map_err(|_| ZwiimError::internal())?;
    let Some(link) = link else {
        return Ok(Owed::default());
    };
    let takes = takes_notices(blocks);
    if let Some(path) = link.pending_transcript.as_deref().map(PathBuf::from) {
        if takes && tokio::fs::metadata(&path).await.is_err() {
            let mut gone = link_of(&link);
            gone.pending_transcript = Set(None);
            gone.transcript_sent = Set(false);
            gone.update(&db.conn).await.map_err(|_| ZwiimError::internal())?;
            return Err(ZwiimError::transcript_missing());
        }
        if takes {
            blocks.push(PromptInputBlock::Text {
                text: crate::attachments::note(std::slice::from_ref(&path)),
            });
        }
        if link.transcript_sent != takes {
            let mut sent = link_of(&link);
            sent.transcript_sent = Set(takes);
            sent.update(&db.conn).await.map_err(|_| ZwiimError::internal())?;
        }
    }
    let notice = takes && link.notice_owed;
    if notice {
        connections.queue_notice(row.id, FORK_NOTICE.to_string());
    }
    let options = link.pending_options.as_deref().and_then(held_options);
    Ok(Owed { notice, options })
}

/// A fork's held options. A fork made before revision 71 held the generic
/// `mode` (`{"mode": "plan"}`), which is dropped: the agent starts in its own
/// mode.
fn held_options(raw: &str) -> Option<OptionsRequest> {
    let mut value: serde_json::Value = serde_json::from_str(raw)
        .inspect_err(|e| tracing::warn!(error = %e, "could not read a fork's held options"))
        .ok()?;
    if let Some(fields) = value.as_object_mut() {
        fields.remove("mode");
    }
    serde_json::from_value(value)
        .inspect_err(|e| tracing::warn!(error = %e, "could not read a fork's held options"))
        .ok()
}

/// The link's row, for an update of only what the caller sets.
fn link_of(link: &session_fork::Model) -> session_fork::ActiveModel {
    session_fork::ActiveModel {
        session_id: sea_orm::Unchanged(link.session_id.clone()),
        ..Default::default()
    }
}

/// Apply the options held for the agent just spawned on `connection_id`. A
/// failure is logged: a stale option must not hold up the message.
pub(crate) async fn apply_held_options(connections: &ConnectionManager, connection_id: &str, owed: &Owed) {
    let Some(options) = &owed.options else {
        return;
    };
    if let Err(e) = apply_on_start(connections, connection_id, options).await {
        tracing::warn!(code = e.code, "could not apply a fork's options");
    }
}

/// The message `prepare_message` readied is on its way, on an agent this send
/// `spawned` or not. A failure is logged: the worst left is a second copy.
pub(crate) async fn message_sent(db: &AppDatabase, row: &conversation::Model, owed: &Owed, spawned: bool) {
    let settled = spawned && owed.options.is_some();
    let Some(session_id) = row.session_id.clone().filter(|_| owed.notice || settled) else {
        return;
    };
    let mut link = session_fork::ActiveModel {
        session_id: sea_orm::Unchanged(session_id),
        ..Default::default()
    };
    if owed.notice {
        link.notice_owed = Set(false);
    }
    if settled {
        link.pending_options = Set(None);
    }
    if let Err(e) = link.update(&db.conn).await {
        tracing::warn!(error = %e, "could not settle what a forked session owed");
    }
}

/// A turn of conversation `conversation_id` ended well, so the transcript it
/// carried reached the agent for good. A failed turn leaves the transcript for
/// the next message. A failure is logged: the worst left is a second copy.
pub(crate) async fn turn_ended_well(conn: &DatabaseConnection, conversation_id: i32) {
    let row = conversation::Entity::find_by_id(conversation_id).one(conn).await;
    let session_id = match row {
        Ok(row) => row.and_then(|row| row.session_id),
        Err(e) => {
            tracing::warn!(error = %e, "could not read a finished turn's session");
            return;
        }
    };
    let Some(session_id) = session_id else {
        return;
    };
    let cleared = session_fork::Entity::update_many()
        .col_expr(session_fork::Column::PendingTranscript, Expr::value(None::<String>))
        .col_expr(session_fork::Column::TranscriptSent, Expr::value(false))
        .filter(session_fork::Column::SessionId.eq(session_id))
        .filter(session_fork::Column::TranscriptSent.eq(true))
        .exec(conn)
        .await;
    if let Err(e) = cleared {
        tracing::warn!(error = %e, "could not clear a delivered transcript");
    }
}

/// Fork session `session_id` at `turn_id` (into worktree `into`, for the
/// `Worktree` target), on its own task: a fork may make a
/// worktree, so a client that goes away mustn't stop it halfway.
pub async fn fork(
    state: Arc<AppState>,
    session_id: String,
    turn_id: String,
    target: ForkTarget,
    into: Option<String>,
) -> Result<Forked, ZwiimError> {
    tokio::spawn(run(state, session_id, turn_id, target, into))
        .await
        .map_err(|_| ZwiimError::internal())?
}

async fn run(
    state: Arc<AppState>,
    session_id: String,
    turn_id: String,
    target: ForkTarget,
    into: Option<String>,
) -> Result<Forked, ZwiimError> {
    let row = resolve(&state.db.conn, &session_id).await?;
    let prefix = match target {
        ForkTarget::NewWorktree => {
            let cwd = crate::protocol::http::gh_cwd();
            crate::settings::branch_prefix(&state.db.conn, state.gh.as_deref(), &cwd).await
        }
        ForkTarget::Current | ForkTarget::Worktree => None,
    };
    let lock = session_lock(&session_id);
    let guard = lock.lock().await;
    let turns = history(&state, &session_id).await?;
    let host = ForkHost {
        db: &state.db,
        connections: &state.connection_manager,
        emitter: &state.emitter,
        terminals: &state.terminal_manager,
        worktrees_dir: &state.worktrees_dir,
        prefix: prefix.as_deref(),
    };
    let forked = fork_locked(&host, &row, &turns, &turn_id, target, into.as_deref()).await?;
    drop(guard);
    if target == ForkTarget::NewWorktree {
        // The repository's setup script starts in its own terminal; neither
        // the reply nor the new session waits for it.
        workspace::scripts::setup_new_worktree(
            &state.db.conn,
            &state.terminal_manager,
            &state.emitter,
            &forked.workspace_id,
            crate::commands::terminal::prepare_credential_env(&state.data_dir),
        )
        .await;
    }
    crate::protocol::http::announce_sessions_changed(&state, &[&forked.session_id]).await;
    Ok(forked)
}

#[cfg(test)]
mod tests {
    #[test]
    fn held_options_drop_the_old_mode_field() {
        let held = super::held_options(r#"{"model":"haiku","mode":"plan"}"#).unwrap();
        assert_eq!(held.model.as_deref(), Some("haiku"));
        assert_eq!(held.mode_id, None);
        assert_eq!(super::held_options(r#"{"mode_id":"plan"}"#).unwrap().mode_id.as_deref(), Some("plan"));
    }

    use std::path::PathBuf;
    use std::sync::atomic::Ordering;

    use super::*;
    use sea_orm::ConnectionTrait;

    use crate::acp::lifecycle::handle_event;
    use crate::acp::types::{AcpEvent, EventEnvelope};
    use crate::db::service::folder_service;
    use crate::db::test_helpers::{fresh_in_memory_db, seed_folder};
    use crate::models::agent::AgentType;
    use crate::session::orchestration_tests::{
        checkpoint_ref, end_turn_observed, fixture_git, ran, ran_as, settle, text, transcript, FakeLauncher,
    };
    use crate::session::send;
    use crate::session_options::tests::claude;
    use crate::web::event_bridge::emit_with_state;

    struct Fixture {
        db: AppDatabase,
        mgr: ConnectionManager,
        launcher: FakeLauncher,
        terminals: TerminalManager,
        root: PathBuf,
        wt: PathBuf,
        wid: String,
        root_wid: String,
        worktrees: PathBuf,
        _dir: tempfile::TempDir,
    }

    /// A real repository with one worktree, as `create_worktree` makes them.
    async fn forkable() -> Fixture {
        let db = fresh_in_memory_db().await;
        let dir = tempfile::tempdir().unwrap();
        let base = zwiim_platform::paths::resolve(dir.path()).unwrap();
        let root = base.join("repo");
        let wt = base.join("wt");
        let worktrees = base.join("worktrees");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&worktrees).unwrap();
        fixture_git(&root, &["init", "-q", "-b", "main"]);
        fixture_git(&root, &["config", "user.email", "t@example.com"]);
        fixture_git(&root, &["config", "user.name", "T"]);
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        fixture_git(&root, &["add", "a.txt"]);
        fixture_git(&root, &["commit", "-q", "-m", "first"]);
        fixture_git(
            &root,
            &["worktree", "add", "-q", "-b", "wt-1", wt.to_str().unwrap()],
        );
        let root_folder = seed_folder(&db, root.to_str().unwrap()).await;
        let wt_folder =
            folder_service::add_folder_with_parent(&db.conn, wt.to_str().unwrap(), Some(root_folder))
                .await
                .unwrap()
                .id;
        let wid = workspace::workspace_id_of(&db.conn, wt_folder)
            .await
            .unwrap()
            .unwrap();
        let root_wid = workspace::workspace_id_of(&db.conn, root_folder)
            .await
            .unwrap()
            .unwrap();
        let mgr = ConnectionManager::new();
        let launcher = FakeLauncher::new(mgr.clone_ref());
        Fixture {
            db,
            mgr,
            launcher,
            terminals: TerminalManager::new(),
            root,
            wt,
            wid,
            root_wid,
            worktrees,
            _dir: dir,
        }
    }

    async fn ran_two(f: &Fixture) -> (String, Vec<MessageTurn>) {
        let prompts = ["one", "two"];
        let sid = ran(&f.db, &f.mgr, &f.launcher, &f.wid, &f.wt, &prompts).await;
        (sid, transcript(&prompts))
    }

    async fn fork_it(
        f: &Fixture,
        sid: &str,
        turns: &[MessageTurn],
        turn_id: &str,
        target: ForkTarget,
    ) -> Result<Forked, ZwiimError> {
        let row = resolve(&f.db.conn, sid).await.unwrap();
        let host = ForkHost {
            db: &f.db,
            connections: &f.mgr,
            emitter: &EventEmitter::Noop,
            terminals: &f.terminals,
            worktrees_dir: &f.worktrees,
            prefix: None,
        };
        fork_locked(&host, &row, turns, turn_id, target, None).await
    }

    /// Move free session `sid` into worktree `into` from `turn_id`.
    async fn move_it(
        f: &Fixture,
        sid: &str,
        turns: &[MessageTurn],
        turn_id: &str,
        into: Option<&str>,
        target: ForkTarget,
    ) -> Result<Forked, ZwiimError> {
        let row = resolve(&f.db.conn, sid).await.unwrap();
        let host = ForkHost {
            db: &f.db,
            connections: &f.mgr,
            emitter: &EventEmitter::Noop,
            terminals: &f.terminals,
            worktrees_dir: &f.worktrees,
            prefix: None,
        };
        fork_locked(&host, &row, turns, turn_id, target, into).await
    }

    /// A free session whose turns for `prompts` all ended, its agent idle.
    async fn ran_free(f: &Fixture, prompts: &[&str]) -> (String, Vec<MessageTurn>) {
        let data = f._dir.path().join("data");
        let sid = crate::session::start_free(
            &f.db,
            &f.mgr,
            &f.launcher,
            &data,
            None,
            AgentType::Codex,
            text(prompts[0]),
            None,
            &Default::default(),
        )
        .await
        .unwrap();
        for (k, prompt) in prompts.iter().enumerate() {
            if k > 0 {
                say(f, &sid, prompt).await.unwrap();
            }
            finish_turn(f, "fake-conn-1", "end_turn").await;
        }
        (sid, transcript(prompts))
    }


    /// The transcript session `session_id` is still to hand its agent.
    async fn pending(f: &Fixture, session_id: &str) -> Option<String> {
        session_fork::Entity::find_by_id(session_id.to_string())
            .one(&f.db.conn)
            .await
            .unwrap()
            .expect("recorded")
            .pending_transcript
    }

    /// What session `session_id` still owes its agent.
    async fn link(f: &Fixture, session_id: &str) -> session_fork::Model {
        session_fork::Entity::find_by_id(session_id.to_string())
            .one(&f.db.conn)
            .await
            .unwrap()
            .expect("recorded")
    }

    async fn say(f: &Fixture, session_id: &str, what: &str) -> Result<(), ZwiimError> {
        send(&f.db, &f.mgr, &f.launcher, session_id, text(what), None).await
    }

    /// The turn on `conn` ends with `reason`, as far as the Host sees it.
    async fn finish_turn(f: &Fixture, conn: &str, reason: &str) {
        settle().await;
        end_turn_observed(&f.mgr, conn, reason).await;
        let envelope = EventEnvelope {
            seq: 0,
            connection_id: conn.to_string(),
            payload: AcpEvent::TurnComplete {
                session_id: "native".into(),
                stop_reason: reason.into(),
                agent_type: "codex".into(),
            },
        };
        handle_event(&f.db.conn, &f.mgr, &envelope, None).await.unwrap();
    }

    /// A fork of `turn_id` in the same worktree.
    async fn idle_fork(f: &Fixture, turn_id: &str) -> Forked {
        let (sid, turns) = ran_two(f).await;
        fork_it(f, &sid, &turns, turn_id, ForkTarget::Current)
            .await
            .unwrap()
    }

    fn drop_ref(dir: &Path, name: &str) {
        fixture_git(dir, &["update-ref", "-d", name]);
    }

    fn file_at(workspace: &folder::Model) -> String {
        std::fs::read_to_string(Path::new(&workspace.path).join("a.txt")).unwrap()
    }

    fn worktree_count(f: &Fixture) -> usize {
        fixture_git(&f.root, &["worktree", "list"]).lines().count()
    }

    fn branches(f: &Fixture) -> Vec<String> {
        fixture_git(&f.root, &["branch", "--format=%(refname:short)"])
            .lines()
            .map(str::to_string)
            .collect()
    }

    #[tokio::test]
    async fn a_fork_changes_agent_until_its_first_message() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-3").await;
        let model = OptionsRequest {
            model: Some("opus".into()),
            ..Default::default()
        };

        set_agent(&f.db, &f.mgr, &forked.session_id, AgentType::ClaudeCode, &model)
            .await
            .unwrap();
        let row = resolve(&f.db.conn, &forked.session_id).await.unwrap();
        assert_eq!(row.agent_type, "claude_code");
        assert_eq!(row.model.as_deref(), Some("opus"));
        // Claude has never said what it takes here, so its first launch applies them.
        let held = link(&f, &forked.session_id).await.pending_options.expect("held");
        assert!(held.contains("opus"), "{held}");
        assert!(pending(&f, &forked.session_id).await.is_some());

        say(&f, &forked.session_id, "go on").await.unwrap();
        assert_eq!(
            set_agent(&f.db, &f.mgr, &forked.session_id, AgentType::Codex, &OptionsRequest::default())
                .await
                .unwrap_err()
                .code,
            "agent_fixed"
        );
    }

    #[tokio::test]
    async fn latest_turn_opens_idle_in_the_same_worktree() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let source = resolve(&f.db.conn, &sid).await.unwrap();

        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap();

        assert_eq!(forked.workspace_id, f.wid);
        assert_ne!(forked.session_id, sid);
        assert!(f.mgr.get_state("fake-conn-2").await.is_none(), "no agent yet");

        let new_row = resolve(&f.db.conn, &forked.session_id).await.unwrap();
        assert_eq!(new_row.folder_id, source.folder_id);
        assert_eq!(new_row.external_id, None);
        assert_eq!(
            new_row.title,
            source.title.as_ref().map(|title| format!("Fork of {title}"))
        );
        let path = pending(&f, &forked.session_id).await.unwrap();
        assert!(path.starts_with(f.wt.to_str().unwrap()), "{path}");

        let after = resolve(&f.db.conn, &sid).await.unwrap();
        assert_eq!(after.title, source.title);
        assert_eq!(after.external_id, source.external_id);
        assert_eq!(f.launcher.prompts_for("fake-conn-1").len(), 2);

        let link = session_fork::Entity::find_by_id(forked.session_id.clone())
            .one(&f.db.conn)
            .await
            .unwrap()
            .expect("recorded");
        assert_eq!(link.source_session_id, sid);
        assert_eq!(link.source_turn_id, "turn-3");
    }

    #[tokio::test]
    async fn latest_turn_gets_no_files_warning() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;

        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap();

        send(
            &f.db,
            &f.mgr,
            &f.launcher,
            &forked.session_id,
            text("go on"),
            None,
        )
        .await
        .unwrap();
        let prompts = f.launcher.prompts_for("fake-conn-2");
        assert!(!prompts.join("\n").contains("forked from an earlier turn"));
    }

    #[tokio::test]
    async fn transcript_holds_the_chat_up_to_the_turn() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let source = resolve(&f.db.conn, &sid).await.unwrap();
        let source_title = source.title.clone().unwrap();

        let forked = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::Current)
            .await
            .unwrap();

        let new_row = resolve(&f.db.conn, &forked.session_id).await.unwrap();
        assert_eq!(new_row.external_id, None);
        assert_eq!(new_row.title, Some(format!("Fork of {source_title}")));
        let path = pending(&f, &forked.session_id).await.unwrap();
        assert_eq!(
            Path::new(&path).file_name().unwrap().to_str().unwrap(),
            format!("Transcript of {source_title}.md")
        );
        let transcript = std::fs::read_to_string(&path).unwrap();
        assert!(transcript.contains("one"));
        assert!(!transcript.contains("two"), "stops at the forked turn");
    }

    #[tokio::test]
    async fn first_message_carries_the_transcript_once() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap();
        let path = pending(&f, &forked.session_id).await.unwrap();

        say(&f, &forked.session_id, "go on").await.unwrap();
        assert_eq!(pending(&f, &forked.session_id).await, Some(path.clone()));
        finish_turn(&f, "fake-conn-2", "end_turn").await;
        say(&f, &forked.session_id, "and on").await.unwrap();

        let prompts = f.launcher.prompts_for("fake-conn-2");
        assert_eq!(prompts.len(), 2);
        assert!(prompts[0].contains("go on") && prompts[0].contains(&path));
        assert!(!prompts[1].contains(&path));
        assert_eq!(pending(&f, &forked.session_id).await, None);
        let new_row = resolve(&f.db.conn, &forked.session_id).await.unwrap();
        assert!(new_row.external_id.is_some(), "the idle row is adopted");
    }

    #[tokio::test]
    async fn failed_first_message_keeps_the_transcript() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap();
        let path = pending(&f, &forked.session_id).await.unwrap();

        f.launcher.launch_fails.store(true, Ordering::SeqCst);
        say(&f, &forked.session_id, "go on").await.unwrap_err();
        assert_eq!(pending(&f, &forked.session_id).await, Some(path.clone()));

        f.launcher.launch_fails.store(false, Ordering::SeqCst);
        say(&f, &forked.session_id, "go on").await.unwrap();
        let prompts = f.launcher.prompts_for("fake-conn-2");
        assert!(prompts[0].contains(&path));
    }

    #[tokio::test]
    async fn turn_that_fails_leaves_the_transcript_for_the_next_message() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-3").await;
        let path = pending(&f, &forked.session_id).await.unwrap();

        say(&f, &forked.session_id, "go on").await.unwrap();
        finish_turn(&f, "fake-conn-2", "refusal").await;
        assert_eq!(pending(&f, &forked.session_id).await, Some(path.clone()));
        say(&f, &forked.session_id, "again").await.unwrap();
        finish_turn(&f, "fake-conn-2", "end_turn").await;
        assert_eq!(pending(&f, &forked.session_id).await, None);

        let prompts = f.launcher.prompts_for("fake-conn-2");
        assert!(prompts[1].contains(&path));
    }

    /// What clients are told session `session_id`'s next message will carry.
    async fn waiting(f: &Fixture, session_id: &str, workspace: &str) -> Option<Value> {
        let row = resolve(&f.db.conn, session_id).await.unwrap();
        let target = workspace::resolve(&f.db.conn, workspace).await.unwrap();
        pending_transcript(&f.db.conn, &f.mgr, &row, Some(&target.path)).await
    }

    #[tokio::test]
    async fn transcript_shows_as_an_attachment_until_a_turn_delivers_it() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-3").await;
        let block = waiting(&f, &forked.session_id, &forked.workspace_id).await.unwrap();
        assert_eq!(block["type"], "attachment");
        assert_eq!(block["mime_type"], "text/markdown");
        assert!(block["name"].as_str().unwrap().starts_with("Transcript of "), "{block}");
        assert!(block["path"].as_str().unwrap().starts_with(".zwiim/attachments/"), "{block}");
        assert!(block["size"].as_u64().unwrap() > 0, "{block}");

        say(&f, &forked.session_id, "go on").await.unwrap();
        assert_eq!(waiting(&f, &forked.session_id, &forked.workspace_id).await, None, "on its way");
        finish_turn(&f, "fake-conn-2", "refusal").await;
        assert_eq!(
            waiting(&f, &forked.session_id, &forked.workspace_id).await,
            Some(block),
            "back for the next message"
        );

        say(&f, &forked.session_id, "again").await.unwrap();
        finish_turn(&f, "fake-conn-2", "end_turn").await;
        assert_eq!(waiting(&f, &forked.session_id, &forked.workspace_id).await, None);
    }

    #[tokio::test]
    async fn removed_transcript_is_gone_for_good() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let forked = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::Current)
            .await
            .unwrap();
        let path = pending(&f, &forked.session_id).await.unwrap();

        remove_transcript(&f.db, &f.mgr, &forked.session_id).await.unwrap();
        remove_transcript(&f.db, &f.mgr, &forked.session_id).await.unwrap();

        assert_eq!(pending(&f, &forked.session_id).await, None);
        assert!(!Path::new(&path).exists(), "the file goes with it");
        let nothing = send(&f.db, &f.mgr, &f.launcher, &forked.session_id, Vec::new(), None).await;
        assert_eq!(nothing.unwrap_err().code, "invalid_input");

        say(&f, &forked.session_id, "start over").await.unwrap();
        let prompt = f.launcher.prompts_for("fake-conn-2").join("\n");
        assert!(!prompt.contains(&path), "{prompt}");
        assert!(!prompt.contains("forked from an earlier turn"), "{prompt}");
    }

    #[tokio::test]
    async fn turn_under_way_keeps_its_transcript() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-3").await;
        say(&f, &forked.session_id, "go on").await.unwrap();

        let refused = remove_transcript(&f.db, &f.mgr, &forked.session_id).await;

        assert_eq!(refused.unwrap_err().code, "turn_in_progress");
        assert!(pending(&f, &forked.session_id).await.is_some());
    }

    #[tokio::test]
    async fn slash_command_leaves_transcript_and_notice_for_the_next_message() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-1").await;
        let path = pending(&f, &forked.session_id).await.unwrap();

        say(&f, &forked.session_id, "/compact").await.unwrap();
        finish_turn(&f, "fake-conn-2", "end_turn").await;
        assert_eq!(pending(&f, &forked.session_id).await, Some(path.clone()));
        assert!(link(&f, &forked.session_id).await.notice_owed);
        say(&f, &forked.session_id, "go on").await.unwrap();

        let prompts = f.launcher.prompts_for("fake-conn-2");
        assert!(!prompts[0].contains(&path));
        assert!(!prompts[0].contains("forked from an earlier turn"));
        assert!(prompts[1].contains(&path));
        assert!(prompts[1].contains("forked from an earlier turn"));
    }

    #[tokio::test]
    async fn notice_is_owed_on_the_link_until_a_message_takes_it() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-1").await;
        let new_row = resolve(&f.db.conn, &forked.session_id).await.unwrap();

        assert!(link(&f, &forked.session_id).await.notice_owed);
        assert!(f.mgr.pending_notices(new_row.id).is_empty(), "a restart keeps it");

        say(&f, &forked.session_id, "go on").await.unwrap();
        assert!(!link(&f, &forked.session_id).await.notice_owed);
    }

    #[tokio::test]
    async fn refused_message_leaves_one_notice_for_the_next() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-1").await;

        f.launcher.launch_fails.store(true, Ordering::SeqCst);
        say(&f, &forked.session_id, "go on").await.unwrap_err();
        assert!(link(&f, &forked.session_id).await.notice_owed);
        f.launcher.launch_fails.store(false, Ordering::SeqCst);
        say(&f, &forked.session_id, "go on").await.unwrap();

        let prompts = f.launcher.prompts_for("fake-conn-2");
        assert_eq!(prompts[0].matches("forked from an earlier turn").count(), 1);
    }

    #[tokio::test]
    async fn transcript_gone_refuses_once_then_goes_on_without_it() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-3").await;
        let path = pending(&f, &forked.session_id).await.unwrap();
        std::fs::remove_file(&path).unwrap();

        let err = say(&f, &forked.session_id, "go on").await.unwrap_err();
        assert_eq!(err.code, "transcript_missing");
        assert_eq!(pending(&f, &forked.session_id).await, None);
        assert!(f.launcher.prompts_for("fake-conn-2").is_empty());

        say(&f, &forked.session_id, "go on").await.unwrap();
        assert!(!f.launcher.prompts_for("fake-conn-2")[0].contains(&path));
    }

    /// Run `claude` on mode `plan` with no agent report on this Host, so a
    /// fork can't work out its native values yet.
    async fn on_plan_mode(f: &Fixture) -> (String, Vec<MessageTurn>) {
        let prompts = ["one", "two"];
        let sid = ran_as(&f.db, &f.mgr, &f.launcher, &f.wid, &f.wt, AgentType::ClaudeCode, &prompts).await;
        let state = f.mgr.get_state("fake-conn-1").await.unwrap();
        state.write().await.config_options = Some(claude("plan"));
        (sid, transcript(&prompts))
    }

    #[tokio::test]
    async fn options_of_an_unknown_agent_wait_for_the_first_launch() {
        let f = forkable().await;
        let (sid, turns) = on_plan_mode(&f).await;
        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::NewWorktree)
            .await
            .unwrap();
        assert!(link(&f, &forked.session_id).await.pending_options.is_some());

        *f.launcher.advertises.lock().unwrap() = Some(claude("default"));
        say(&f, &forked.session_id, "go on").await.unwrap();

        let sets = f.launcher.config_sets.lock().unwrap().clone();
        assert_eq!(sets, vec![("fake-conn-2".into(), "mode".into(), "plan".into())]);
        assert_eq!(link(&f, &forked.session_id).await.pending_options, None);
    }

    #[tokio::test]
    async fn options_the_agent_lost_never_hold_up_the_first_message() {
        let f = forkable().await;
        let (sid, turns) = on_plan_mode(&f).await;
        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::NewWorktree)
            .await
            .unwrap();

        *f.launcher.advertises.lock().unwrap() = Some(vec![]);
        say(&f, &forked.session_id, "go on").await.unwrap();

        assert_eq!(f.launcher.prompts_for("fake-conn-2").len(), 1);
        assert_eq!(link(&f, &forked.session_id).await.pending_options, None);
    }

    #[tokio::test]
    async fn options_of_a_known_agent_are_remembered_for_the_launch() {
        let f = forkable().await;
        let (sid, turns) = on_plan_mode(&f).await;
        crate::session_options::remember_agent_report(&f.db.conn, "claude_code", &claude("default")).await;

        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::NewWorktree)
            .await
            .unwrap();

        assert_eq!(link(&f, &forked.session_id).await.pending_options, None);
        let values = crate::session_options::preferred_values(&f.db.conn, &forked.session_id).await;
        assert_eq!(values.get("mode").map(String::as_str), Some("plan"));
    }

    #[tokio::test]
    async fn older_turn_warns_about_the_files_on_the_first_message() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let forked = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::Current)
            .await
            .unwrap();

        say(&f, &forked.session_id, "go on").await.unwrap();

        let prompts = f.launcher.prompts_for("fake-conn-2");
        assert!(prompts.join("\n").contains("forked from an earlier turn"));
    }

    #[tokio::test]
    async fn transcript_name_survives_any_title() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let id = resolve(&f.db.conn, &sid).await.unwrap().id;
        conversation_service::update_title(&f.db.conn, id, "fix/auth".into())
            .await
            .unwrap();

        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap();

        let path = pending(&f, &forked.session_id).await.unwrap();
        assert!(path.ends_with("/Transcript of fixauth.md"), "{path}");
    }

    #[tokio::test]
    async fn new_worktree_holds_the_files_at_an_older_turn() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let head = fixture_git(&f.wt, &["rev-parse", "HEAD"]);

        let forked = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::NewWorktree)
            .await
            .unwrap();

        assert_ne!(forked.workspace_id, f.wid);
        let target = workspace::resolve(&f.db.conn, &forked.workspace_id)
            .await
            .unwrap();
        assert_eq!(file_at(&target), "after one 0\n");
        assert_eq!(
            std::fs::read_to_string(f.wt.join("a.txt")).unwrap(),
            "after two 1\n",
            "the source keeps its files"
        );
        assert_eq!(fixture_git(&f.wt, &["rev-parse", "HEAD"]), head);
    }

    #[tokio::test]
    async fn new_worktree_holds_its_own_transcript() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;

        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::NewWorktree)
            .await
            .unwrap();

        assert!(f.mgr.get_state("fake-conn-2").await.is_none());
        let target = workspace::resolve(&f.db.conn, &forked.workspace_id)
            .await
            .unwrap();
        let path = pending(&f, &forked.session_id).await.unwrap();
        assert!(path.starts_with(&target.path), "{path}");

        say(&f, &forked.session_id, "go on").await.unwrap();

        assert!(f.launcher.prompts_for("fake-conn-2")[0].contains(&path));
    }

    #[tokio::test]
    async fn new_worktree_says_what_was_created() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;

        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::NewWorktree)
            .await
            .unwrap();

        let target = workspace::resolve(&f.db.conn, &forked.workspace_id)
            .await
            .unwrap();
        let from = forked_from(&f.db.conn, &forked.session_id).await.unwrap();
        let worktree = &from["worktree"];
        assert_eq!(worktree["repository"], "repo", "{from}");
        assert_eq!(worktree["name"], target.alias.unwrap_or(target.name), "{from}");
        assert!(worktree["branch"].is_string(), "{from}");
        assert_eq!(worktree["files"], 1, "only a.txt, and not Zwiim's own folder: {from}");
    }

    #[tokio::test]
    async fn fork_in_place_creates_nothing_to_report() {
        let f = forkable().await;
        let forked = idle_fork(&f, "turn-3").await;

        let from = forked_from(&f.db.conn, &forked.session_id).await.unwrap();

        assert!(from.get("worktree").is_none(), "{from}");
    }

    #[tokio::test]
    async fn latest_turn_with_no_end_checkpoint_saves_the_files_now() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        drop_ref(&f.wt, &checkpoint_ref(&sid, 2, "end"));
        std::fs::write(f.wt.join("a.txt"), "edited\n").unwrap();

        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::NewWorktree)
            .await
            .unwrap();

        let target = workspace::resolve(&f.db.conn, &forked.workspace_id)
            .await
            .unwrap();
        assert_eq!(file_at(&target), "edited\n");
    }

    #[tokio::test]
    async fn older_turn_with_no_end_checkpoint_uses_the_next_start() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        drop_ref(&f.wt, &checkpoint_ref(&sid, 1, "end"));

        let forked = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::NewWorktree)
            .await
            .unwrap();

        let target = workspace::resolve(&f.db.conn, &forked.workspace_id)
            .await
            .unwrap();
        assert_eq!(file_at(&target), "after one 0\n");
    }

    #[tokio::test]
    async fn older_turn_without_checkpoints_creates_nothing() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        drop_ref(&f.wt, &checkpoint_ref(&sid, 1, "end"));
        drop_ref(&f.wt, &checkpoint_ref(&sid, 2, "start"));

        let err = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::NewWorktree)
            .await
            .unwrap_err();

        assert_eq!(err.code, "checkpoint_unavailable");
        assert_eq!(worktree_count(&f), 2);
    }

    #[tokio::test]
    async fn running_turn_refuses_the_fork() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        send(&f.db, &f.mgr, &f.launcher, &sid, text("three"), None)
            .await
            .unwrap();
        settle().await;

        let err = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap_err();

        assert_eq!(err.code, "turn_in_progress");
    }

    #[tokio::test]
    async fn waiting_permission_refuses_the_fork() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let (state, emitter) = f.mgr.get_state_and_emitter("fake-conn-1").await.unwrap();
        emit_with_state(
            &state,
            &emitter,
            AcpEvent::PermissionRequest {
                request_id: "perm-1".into(),
                tool_call: serde_json::json!({"toolCallId": "tc-1", "title": "Run ls"}),
                options: vec![],
                queued: 0,
            },
        )
        .await;

        let err = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap_err();

        assert_eq!(err.code, "turn_in_progress");
    }

    #[tokio::test]
    async fn only_the_end_of_an_exchange_forks() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;

        for turn_id in ["turn-0", "turn-2", "stale"] {
            let err = fork_it(&f, &sid, &turns, turn_id, ForkTarget::Current)
                .await
                .unwrap_err();
            assert_eq!(err.code, "fork_unavailable", "{turn_id}");
        }
    }

    #[tokio::test]
    async fn root_workspace_takes_no_session_of_its_own() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let source = resolve(&f.db.conn, &sid).await.unwrap();
        let root_folder = workspace::resolve(&f.db.conn, &f.root_wid).await.unwrap();
        let row = conversation::Model {
            folder_id: root_folder.id,
            ..source
        };
        let host = ForkHost {
            db: &f.db,
            connections: &f.mgr,
            emitter: &EventEmitter::Noop,
            terminals: &f.terminals,
            worktrees_dir: &f.worktrees,
            prefix: None,
        };

        let err = fork_locked(&host, &row, &turns, "turn-3", ForkTarget::Current, None)
            .await
            .unwrap_err();

        assert_eq!(err.code, "root_workspace");
    }

    #[tokio::test]
    async fn failed_new_worktree_fork_leaves_nothing_behind() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let conversations = conversation::Entity::find().all(&f.db.conn);
        let before = conversations.await.unwrap().len();
        f.db.conn
            .execute_unprepared("DROP TABLE session_forks")
            .await
            .unwrap();

        let err = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::NewWorktree)
            .await
            .unwrap_err();

        assert_eq!(err.code, "internal");
        let rows = conversation::Entity::find().all(&f.db.conn).await.unwrap();
        let live = rows.iter().filter(|row| row.deleted_at.is_none()).count();
        assert_eq!(live, before);
        assert_eq!(worktree_count(&f), 2);
        assert_eq!(branches(&f), ["main", "wt-1"]);
        let made = std::fs::read_dir(f.worktrees.join("repo")).unwrap();
        assert_eq!(made.count(), 0);
    }

    #[tokio::test]
    async fn transcript_that_cannot_be_held_for_later_is_not_left_behind() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        f.db.conn
            .execute_unprepared("DROP TABLE session_forks")
            .await
            .unwrap();

        fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap_err();

        let stored = f.wt.join(crate::workspace::zwiim_dir::ATTACHMENTS);
        assert_eq!(std::fs::read_dir(stored).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn source_with_no_live_agent_still_forks() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        f.mgr.disconnect("fake-conn-1").await.unwrap();

        let forked = fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap();

        assert!(pending(&f, &forked.session_id).await.is_some());
    }

    #[tokio::test]
    async fn source_keeps_running_after_a_fork() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;

        fork_it(&f, &sid, &turns, "turn-3", ForkTarget::Current)
            .await
            .unwrap();
        send(&f.db, &f.mgr, &f.launcher, &sid, text("three"), None)
            .await
            .unwrap();

        assert_eq!(f.launcher.prompts_for("fake-conn-1").len(), 3);
    }

    #[tokio::test]
    async fn targets_follow_what_each_turn_can_do() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let row = resolve(&f.db.conn, &sid).await.unwrap();

        let targets = fork_targets(&f.db, &row, &turns).await;
        let both = vec![ForkTarget::Current, ForkTarget::NewWorktree];
        assert_eq!(targets.get("turn-1"), Some(&both));
        assert_eq!(targets.get("turn-3"), Some(&both));
        assert_eq!(targets.get("turn-0"), None);

        drop_ref(&f.wt, &checkpoint_ref(&sid, 1, "end"));
        drop_ref(&f.wt, &checkpoint_ref(&sid, 2, "start"));
        let targets = fork_targets(&f.db, &row, &turns).await;
        assert_eq!(targets.get("turn-1"), Some(&vec![ForkTarget::Current]));
        assert_eq!(targets.get("turn-3"), Some(&both));
    }

    #[tokio::test]
    async fn root_workspace_turns_only_fork_to_a_new_worktree() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;
        let source = resolve(&f.db.conn, &sid).await.unwrap();
        let root_folder = workspace::resolve(&f.db.conn, &f.root_wid).await.unwrap();
        let row = conversation::Model {
            folder_id: root_folder.id,
            ..source
        };

        let targets = fork_targets(&f.db, &row, &turns).await;

        assert_eq!(targets.get("turn-3"), Some(&vec![ForkTarget::NewWorktree]));
    }

    #[tokio::test]
    async fn folder_outside_git_only_forks_in_place() {
        let db = fresh_in_memory_db().await;
        let wid = crate::session::orchestration_tests::workspace(&db).await;
        let mgr = ConnectionManager::new();
        let launcher = FakeLauncher::new(mgr.clone_ref());
        let sid = crate::session::start(
            &db,
            &mgr,
            &launcher,
            &wid,
            AgentType::Codex,
            text("one"),
            None,
            &Default::default(),
        )
        .await
        .unwrap();
        let row = resolve(&db.conn, &sid).await.unwrap();

        let targets = fork_targets(&db, &row, &transcript(&["one"])).await;

        assert_eq!(targets.get("turn-1"), Some(&vec![ForkTarget::Current]));
    }

    #[tokio::test]
    async fn a_free_session_moves_into_a_worktree() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one"]).await;
        let row = resolve(&f.db.conn, &sid).await.unwrap();
        conversation::Entity::update_many()
            .col_expr(conversation::Column::Title, Expr::value("Plan the move"))
            .filter(conversation::Column::Id.eq(row.id))
            .exec(&f.db.conn)
            .await
            .unwrap();
        assert!(moved_to(&f.db.conn, &sid).await.is_none());

        let forked = move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap();

        assert_eq!(forked.workspace_id, f.wid);
        let new_row = resolve(&f.db.conn, &forked.session_id).await.unwrap();
        let target = workspace::resolve(&f.db.conn, &f.wid).await.unwrap();
        assert_eq!(new_row.folder_id, target.id);
        assert_eq!(new_row.title.as_deref(), Some("Plan the move"));
        assert_eq!(link(&f, &forked.session_id).await.source_session_id, sid);
        let path = pending(&f, &forked.session_id).await.expect("a transcript is held");
        assert!(std::fs::read_to_string(&path).unwrap().contains("one"));
        // The worktree keeps its files, and no worktree is made.
        assert_eq!(worktree_count(&f), 2);
        // The free session stays, with its agent released, and says where it went.
        assert!(resolve(&f.db.conn, &sid).await.is_ok());
        assert!(crate::session::connection_for(&f.mgr, &row).await.is_none());
        let moved = moved_to(&f.db.conn, &sid).await.expect("moved");
        assert_eq!(moved.session_id, forked.session_id);
        assert_eq!(moved.workspace_id, f.wid);
        assert_eq!(moved.title.as_deref(), Some("Plan the move"));
        let listed = crate::session::list_free(&f.db.conn, &f.mgr).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].moved_to.as_ref(), Some(&moved));

        // Its first message starts an agent in the worktree, carrying the chat.
        say(&f, &forked.session_id, "go on").await.unwrap();
        let prompts = f.launcher.prompts_for("fake-conn-2");
        assert!(prompts[0].contains("go on") && prompts[0].contains(&path));
        assert_eq!(f.launcher.working_dirs.lock().unwrap()[1], target.path);
    }

    #[tokio::test]
    async fn a_moved_session_may_change_agent_before_its_first_message() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one"]).await;
        let forked = move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap();

        set_agent(
            &f.db,
            &f.mgr,
            &forked.session_id,
            AgentType::ClaudeCode,
            &OptionsRequest::default(),
        )
        .await
        .unwrap();

        let row = resolve(&f.db.conn, &forked.session_id).await.unwrap();
        assert_eq!(row.agent_type, "claude_code");
    }

    #[tokio::test]
    async fn a_free_session_with_a_running_turn_is_not_moved() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one"]).await;
        say(&f, &sid, "two").await.unwrap();
        settle().await;

        let err = move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap_err();

        assert_eq!(err.code, "turn_in_progress");
        assert!(moved_to(&f.db.conn, &sid).await.is_none());
    }

    #[tokio::test]
    async fn a_free_session_is_not_moved_to_a_root_or_missing_workspace() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one"]).await;

        let root = move_it(&f, &sid, &turns, "turn-1", Some(&f.root_wid), ForkTarget::Worktree)
            .await
            .unwrap_err();
        let missing = move_it(&f, &sid, &turns, "turn-1", Some("nowhere"), ForkTarget::Worktree)
            .await
            .unwrap_err();

        assert_eq!(root.code, "root_workspace");
        assert_eq!(missing.code, "not_found");
        assert!(moved_to(&f.db.conn, &sid).await.is_none());
    }

    #[tokio::test]
    async fn only_the_last_exchange_of_a_free_session_moves() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one", "two"]).await;

        let early = move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap_err();
        let not_an_end = move_it(&f, &sid, &turns, "turn-2", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap_err();

        assert_eq!(early.code, "fork_unavailable");
        assert_eq!(not_an_end.code, "fork_unavailable");
        move_it(&f, &sid, &turns, "turn-3", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_session_in_a_workspace_is_not_moved_into_a_worktree() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;

        let err = move_it(&f, &sid, &turns, "turn-3", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap_err();

        assert_eq!(err.code, "fork_unavailable");
    }

    #[tokio::test]
    async fn a_worktree_fork_needs_its_worktree_and_no_other_fork_takes_one() {
        let f = forkable().await;
        let (sid, turns) = ran_two(&f).await;

        let extra = move_it(&f, &sid, &turns, "turn-3", Some(&f.wid), ForkTarget::Current)
            .await
            .unwrap_err();

        assert_eq!(extra.code, "invalid_input");
    }

    #[tokio::test]
    async fn a_free_session_forks_nowhere_but_into_a_given_worktree() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one"]).await;

        let missing = move_it(&f, &sid, &turns, "turn-1", None, ForkTarget::Worktree)
            .await
            .unwrap_err();
        // The other targets of a free session still have no workspace to fork in.
        let current = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::Current)
            .await
            .unwrap_err();
        let new_worktree = fork_it(&f, &sid, &turns, "turn-1", ForkTarget::NewWorktree)
            .await
            .unwrap_err();

        assert_eq!(missing.code, "invalid_input");
        assert_eq!(current.code, "free_session");
        assert_eq!(new_worktree.code, "free_session");
    }

    #[tokio::test]
    async fn a_free_session_offers_only_a_worktree_at_its_last_exchange() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one", "two"]).await;
        let row = resolve(&f.db.conn, &sid).await.unwrap();

        let targets = fork_targets(&f.db, &row, &turns).await;

        assert_eq!(targets.len(), 1);
        assert_eq!(targets.get("turn-3"), Some(&vec![ForkTarget::Worktree]));
    }

    #[tokio::test]
    async fn a_chat_that_moved_does_not_move_again() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one"]).await;
        let row = resolve(&f.db.conn, &sid).await.unwrap();
        assert_eq!(
            fork_targets(&f.db, &row, &turns).await.get("turn-1"),
            Some(&vec![ForkTarget::Worktree])
        );
        let first = move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap();

        assert!(fork_targets(&f.db, &row, &turns).await.is_empty());
        let err = move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap_err();
        assert_eq!(err.code, "fork_unavailable");

        // Once the session it went to is gone, the chat is free to move.
        let moved = resolve(&f.db.conn, &first.session_id).await.unwrap();
        conversation_service::soft_delete(&f.db.conn, moved.id).await.unwrap();
        assert!(fork_targets(&f.db, &row, &turns).await.contains_key("turn-1"));
        move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap();
    }

    /// A session in `folder_id` forked from `source`, newer than any link so far.
    async fn forked_into(f: &Fixture, source: &str, folder_id: i32) -> conversation::Model {
        let row = conversation_service::create(&f.db.conn, folder_id, AgentType::Codex, None, None)
            .await
            .unwrap();
        session_fork::ActiveModel {
            session_id: Set(row.session_id.clone().unwrap()),
            source_session_id: Set(source.to_string()),
            source_turn_id: Set("turn-1".into()),
            created_at: Set(chrono::Utc::now() + chrono::Duration::seconds(60)),
            pending_transcript: Set(None),
            transcript_sent: Set(false),
            notice_owed: Set(false),
            pending_options: Set(None),
            worktree_files: Set(None),
        }
        .insert(&f.db.conn)
        .await
        .unwrap();
        row
    }

    #[tokio::test]
    async fn moved_to_passes_over_a_destination_that_is_gone() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one"]).await;
        let first = move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap();
        let wt = workspace::resolve(&f.db.conn, &f.wid).await.unwrap();

        // A newer destination that was deleted does not count.
        let deleted = forked_into(&f, &sid, wt.id).await;
        conversation_service::soft_delete(&f.db.conn, deleted.id).await.unwrap();
        let moved = moved_to(&f.db.conn, &sid).await.expect("moved");
        assert_eq!(moved.session_id, first.session_id);

        // Nor does a newer one whose worktree was removed.
        let second_path = f._dir.path().join("wt2");
        std::fs::create_dir_all(&second_path).unwrap();
        let root = workspace::resolve(&f.db.conn, &f.root_wid).await.unwrap();
        let second = folder_service::add_folder_with_parent(
            &f.db.conn,
            second_path.to_str().unwrap(),
            Some(root.id),
        )
        .await
        .unwrap();
        let removed = forked_into(&f, &sid, second.id).await;
        assert_eq!(
            moved_to(&f.db.conn, &sid).await.unwrap().session_id,
            removed.session_id.clone().unwrap()
        );
        folder_service::soft_delete_folder(&f.db.conn, second.id).await.unwrap();
        let moved = moved_to(&f.db.conn, &sid).await.expect("moved");
        assert_eq!(moved.session_id, first.session_id);

        // With the last good one gone too, the chat has not moved.
        conversation_service::soft_delete(
            &f.db.conn,
            resolve(&f.db.conn, &first.session_id).await.unwrap().id,
        )
        .await
        .unwrap();
        assert!(moved_to(&f.db.conn, &sid).await.is_none());
    }

    #[tokio::test]
    async fn a_moved_chat_with_no_title_leaves_the_new_one_open_to_a_title() {
        let f = forkable().await;
        let (sid, turns) = ran_free(&f, &["one"]).await;
        // The first message titled the chat on its own; take that back.
        conversation::Entity::update_many()
            .col_expr(conversation::Column::Title, Expr::value(None::<String>))
            .filter(conversation::Column::SessionId.eq(sid.clone()))
            .exec(&f.db.conn)
            .await
            .unwrap();

        let forked = move_it(&f, &sid, &turns, "turn-1", Some(&f.wid), ForkTarget::Worktree)
            .await
            .unwrap();

        let row = resolve(&f.db.conn, &forked.session_id).await.unwrap();
        assert_eq!(row.title, None);
        assert!(!row.title_locked);
    }
}
