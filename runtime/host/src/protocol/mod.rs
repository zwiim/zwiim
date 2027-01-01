//! Zwiim Protocol V1 — the client-facing boundary at `/zwiim/v1`.
//!
//! Operations are `POST /zwiim/v1/<op>` with a JSON body; session and
//! terminal events stream over `GET /zwiim/v1/ws`. The protocol is a thin
//! translation over the host runtime: clients address everything by
//! `workspace_id` / `session_id` / `terminal_id`, and internal row ids,
//! agent connection ids, ACP session ids and host paths never cross it.
//! Authentication is the host's bearer check (`web::auth::require_token`).
//! Device management and `host.claim` additionally require local host
//! authority (`web::auth::require_local_authority`); `device.pair` is the one
//! unauthenticated operation, authorized by its one-time pairing code.

pub mod agents;
pub mod browser;
pub mod compat;
pub mod agent_ui;
pub mod connector;
pub mod error;
pub mod events;
pub mod http;
pub mod instructions;
pub mod playbook;
mod extensions;
mod review;
pub mod ws;

#[cfg(test)]
pub(crate) mod tests;

use axum::{
    extract::DefaultBodyLimit,
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Router,
};
use sea_orm::DatabaseConnection;

use crate::web::auth;
use error::ZwiimError;

/// Replace the plain-text bodies axum and the shared auth middleware produce
/// for rejected requests with the Zwiim error shape.
async fn normalize_rejections(req: axum::extract::Request, next: Next) -> Response {
    let res = next.run(req).await;
    let is_json = res
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("application/json"));
    if is_json {
        return res;
    }
    match res.status() {
        StatusCode::UNAUTHORIZED => ZwiimError::unauthenticated().into_response(),
        StatusCode::FORBIDDEN => {
            ZwiimError::permission_denied("This operation requires local host authority")
                .into_response()
        }
        StatusCode::METHOD_NOT_ALLOWED => ZwiimError::method_not_allowed().into_response(),
        StatusCode::PAYLOAD_TOO_LARGE => {
            ZwiimError::invalid_request("Request body is too large").into_response()
        }
        _ => res,
    }
}

/// Operations a draining Host still answers: the handshake, so a client can
/// tell the Host is there, and the restart request itself (a drain waits for
/// admitted operations, and must not wait for the one that started it).
const ANSWERED_WHILE_DRAINING: [&str; 4] = [
    "host.hello",
    "host.restart",
    "host.update.apply",
    "host.update.status",
];

/// Refuse new operations once the Host drains, and count the admitted ones
/// so the drain can wait for them.
async fn drain_gate(req: axum::extract::Request, next: Next) -> Response {
    let Some(state) = req
        .extensions()
        .get::<std::sync::Arc<crate::app_state::AppState>>()
        .cloned()
    else {
        return next.run(req).await;
    };
    let op = req.uri().path().rsplit('/').next().unwrap_or_default();
    if ANSWERED_WHILE_DRAINING.contains(&op) {
        return next.run(req).await;
    }
    match state.lifecycle.begin_request() {
        Some(_admitted) => next.run(req).await,
        None => ZwiimError::host_restarting().into_response(),
    }
}

/// `attachments.upload` body limit: a 10 MiB file as base64 plus JSON, under
/// the tunnel's 16 MiB message cap.
const UPLOAD_BODY_LIMIT: usize = 14 * 1024 * 1024;

async fn unknown_operation() -> ZwiimError {
    ZwiimError::unknown_operation()
}

/// The `/zwiim/v1` router. Nested by `web::router::build_router`, which
/// supplies the `AppState` and `ShutdownSignal` extensions.
pub fn router(token: String, db: DatabaseConnection) -> Router {
    // Operations only the host's operator may perform, never a paired device.
    let local_authority = Router::new()
        .route("/host.claim", post(http::host_claim))
        .route("/device.pair_invite", post(http::device_pair_invite))
        .route("/device.list", post(http::device_list))
        .route("/device.revoke", post(http::device_revoke))
        .route("/device.pair_requests", post(http::device_pair_requests))
        .route("/device.pair_answer", post(http::device_pair_answer))
        .route("/device.update", post(http::device_update))
        .route("/cloud.enroll", post(http::cloud_enroll))
        .route("/cloud.status", post(http::cloud_status))
        .route("/lan.status", post(http::lan_status))
        .route("/lan.set", post(http::lan_set))
        .route("/host.restart", post(http::host_restart))
        .route(
            "/host.keep_awake.status",
            post(http::host_keep_awake_status),
        )
        .route("/host.keep_awake.set", post(http::host_keep_awake_set))
        .route(
            "/host.update.set_channel",
            post(http::host_update_set_channel),
        )
        .route("/agent.setup", post(http::agent_setup))
        .route("/agent.cancel_setup", post(http::agent_cancel_setup))
        .route("/agent.remove_download", post(http::agent_remove_download))
        .route("/agent.sign_in", post(http::agent_sign_in))
        .route("/agent.save_key", post(http::agent_save_key))
        .route("/agent.remove_key", post(http::agent_remove_key))
        .route("/agent.sign_out", post(http::agent_sign_out))
        // Adding or changing an agent decides what program the Host runs.
        .route("/agent.registry", post(agents::agent_registry))
        .route(
            "/agent.add_from_registry",
            post(agents::agent_add_from_registry),
        )
        .route("/agent.save_custom", post(agents::agent_save_custom))
        .route("/agent.remove_custom", post(agents::agent_remove_custom))
        // Paths from this Mac's agent history never leave it.
        .route("/host.recent_projects", post(http::host_recent_projects))
        // The browser's engine, site lists, downloads and local stream stay
        // with the Mac; devices reach their sessions' tabs by their browser
        // access (below).
        .route("/browser.engine.reset", post(browser::engine_reset))
        .route("/browser.view.open", post(browser::view_open))
        .route("/browser.view.close", post(browser::view_close))
        .route("/browser.sites.get", post(browser::sites_get))
        .route("/browser.sites.set", post(browser::sites_set))
        .route("/browser.login.get", post(browser::login_get))
        .route("/browser.login.save", post(browser::login_save))
        .route("/browser.login.forget", post(browser::login_forget))
        .route("/browser.timeline.list", post(browser::timeline_list))
        .route("/browser.timeline.image", post(browser::timeline_image))
        .route("/browser.downloads.location", post(browser::downloads_location))
        .route(
            "/browser.downloads.set_location",
            post(browser::downloads_set_location),
        )
        .route("/browser/stream/{stream_id}", get(browser::stream_socket))
        .route_layer(middleware::from_fn(auth::require_local_authority));

    let authenticated = Router::new()
        .route("/host.hello", post(http::host_hello))
        // Each checks the device's browser access itself.
        .route("/browser.tabs.list", post(browser::tabs_list))
        .route("/browser.tab.open", post(browser::tab_open))
        .route("/browser.tab.close", post(browser::tab_close))
        .route("/browser.tab.navigate", post(browser::tab_navigate))
        .route("/browser.tab.find", post(browser::tab_find))
        .route("/browser.tab.print", post(browser::tab_print))
        .route("/browser.downloads.list", post(browser::downloads_list))
        .route("/browser.profile.clear", post(browser::profile_clear))
        .route("/browser.signin.open", post(browser::signin_open))
        .route("/browser.signin.done", post(browser::signin_done))
        .route("/browser.signin.cancel", post(browser::signin_cancel))
        .route("/browser.tab.drop", post(browser::tab_drop))
        .route("/browser.tab.pick", post(browser::tab_pick))
        .route(
            "/browser.tab.reload_on_save",
            post(browser::tab_reload_on_save),
        )
        .route("/browser.tab.preview", post(browser::tab_preview))
        .route("/browser.tab.pick_cancel", post(browser::tab_pick_cancel))
        .route("/browser.record.start", post(browser::record_start))
        .route("/browser.record.stop", post(browser::record_stop))
        .route("/browser.ui.answer", post(browser::ui_answer))
        .route("/host.lan_endpoint", post(http::host_lan_endpoint))
        .route("/host.update.status", post(http::host_update_status))
        .route("/host.diagnostics", post(http::host_diagnostics))
        .route("/host.instructions", post(http::host_instructions))
        .route("/host.instructions.set", post(http::host_instructions_set))
        .route("/host.folders", post(http::host_folders))
        .route("/host.update.check", post(http::host_update_check))
        .route("/host.update.apply", post(http::host_update_apply))
        .route("/agent.list", post(http::agent_list))
        .route("/agent.auth_status", post(http::agent_auth_status))
        .route("/workspace.list", post(http::workspace_list))
        .route("/workspace.add", post(http::workspace_add))
        .route("/workspace.inspect", post(http::workspace_inspect))
        .route("/workspace.browse", post(http::workspace_browse))
        .route(
            "/workspace.create_folder",
            post(http::workspace_create_folder),
        )
        .route("/workspace.open", post(http::workspace_open))
        .route("/workspace.tree", post(http::workspace_tree))
        .route(
            "/workspace.create_worktree",
            post(http::workspace_create_worktree),
        )
        .route(
            "/workspace.remove_worktree",
            post(http::workspace_remove_worktree),
        )
        .route(
            "/workspace.restore_worktree",
            post(http::workspace_restore_worktree),
        )
        .route("/workspace.remove", post(http::workspace_remove))
        .route("/workspace.group_create", post(http::workspace_group_create))
        .route("/workspace.group_rename", post(http::workspace_group_rename))
        .route("/workspace.group_delete", post(http::workspace_group_delete))
        .route("/workspace.layout_set", post(http::workspace_layout_set))
        .route("/workspace.continue", post(http::workspace_continue))
        .route(
            "/workspace.resolve_conflicts",
            post(http::workspace_resolve_conflicts),
        )
        .route("/files.read", post(http::files_read))
        .route("/files.write", post(http::files_write))
        .route("/files.create", post(http::files_create))
        .route("/files.rename", post(http::files_rename))
        .route("/files.delete", post(http::files_delete))
        .route("/files.find", post(http::files_find))
        .route("/files.search", post(http::files_search))
        .route("/files.download", post(http::files_download))
        .route(
            "/attachments.upload",
            post(http::attachments_upload).layer(DefaultBodyLimit::max(UPLOAD_BODY_LIMIT)),
        )
        .route("/git.status", post(http::git_status))
        .route("/git.log", post(http::git_log))
        .route("/git.branches", post(http::git_branches))
        .route("/git.prs", post(http::git_prs))
        .route("/git.push", post(http::git_push))
        .route("/git.commit", post(http::git_commit))
        .route("/git.diff", post(http::git_diff))
        .route("/git.discard", post(http::git_discard))
        .route("/review.list", post(review::review_list))
        .route("/review.file", post(review::review_file))
        .route("/review.keep", post(review::review_keep))
        .route("/review.undo", post(review::review_undo))
        .route("/review.put_back", post(review::review_put_back))
        .route("/git.pr", post(http::git_pr))
        .route("/git.pr_merge", post(http::git_pr_merge))
        .route("/git.pr_auto_merge", post(http::git_pr_auto_merge))
        .route("/github.repo_available", post(http::github_repo_available))
        .route("/github.repos", post(http::github_repos))
        .route("/github.auth_status", post(http::github_auth_status))
        .route("/github.sign_in", post(http::github_sign_in))
        .route("/github.cancel_sign_in", post(http::github_cancel_sign_in))
        .route("/workspace.clone", post(http::workspace_clone))
        .route(
            "/workspace.clone_cancel",
            post(http::workspace_clone_cancel),
        )
        .route("/workspace.run_script", post(http::workspace_run_script))
        .route("/workspace.previews", post(http::workspace_previews))
        .route("/terminal.spawn", post(http::terminal_spawn))
        .route("/terminal.write", post(http::terminal_write))
        .route("/terminal.resize", post(http::terminal_resize))
        .route("/terminal.kill", post(http::terminal_kill))
        .route("/terminal.rename", post(http::terminal_rename))
        .route("/terminal.list", post(http::terminal_list))
        .route("/terminal.snapshot", post(http::terminal_snapshot))
        .route("/session.start", post(http::session_start))
        .route("/session.send", post(http::session_send))
        .route("/session.cancel", post(http::session_cancel))
        .route("/session.stop", post(http::session_stop))
        .route("/session.delete", post(http::session_delete))
        .route("/session.options", post(http::session_options))
        .route("/session.set_options", post(http::session_set_options))
        .route("/session.respond", post(http::session_respond))
        .route("/session.list", post(http::session_list))
        .route("/session.history", post(http::session_history))
        .route("/session.revert", post(http::session_revert))
        .route("/session.retry", post(http::session_retry))
        .route("/session.follow_up", post(http::session_follow_up))
        .route("/session.follow_up_edit", post(http::session_follow_up_edit))
        .route("/session.follow_up_remove", post(http::session_follow_up_remove))
        .route("/session.follow_up_send", post(http::session_follow_up_send))
        .route("/session.retry_in_new_chat", post(http::session_retry_in_new_chat))
        .route("/session.continue_plan", post(http::session_continue_plan))
        .route("/session.fork", post(http::session_fork))
        .route("/session.transcript_remove", post(http::session_transcript_remove))
        .route("/session.set_agent", post(http::session_set_agent))
        .route("/playbook.list", post(playbook::playbook_list))
        .route("/playbook.get", post(playbook::playbook_get))
        .route("/playbook.create", post(playbook::playbook_create))
        .route("/playbook.save", post(playbook::playbook_save))
        .route("/playbook.inputs", post(playbook::playbook_inputs))
        .route(
            "/playbook.input.set_fact",
            post(playbook::playbook_input_set_fact),
        )
        .route("/playbook.check.set", post(playbook::playbook_check_set))
        .route("/playbook.file.set", post(playbook::playbook_file_set))
        .route("/playbook.file.remove", post(playbook::playbook_file_remove))
        .route(
            "/playbook.create_from_draft",
            post(playbook::playbook_create_from_draft),
        )
        .route("/run.start", post(playbook::run_start))
        .route("/run.try", post(playbook::run_try))
        .route("/run.get", post(playbook::run_get))
        .route("/run.items", post(playbook::run_items))
        .route("/run.list", post(playbook::run_list))
        .route("/run.pause", post(playbook::run_pause))
        .route("/run.resume", post(playbook::run_resume))
        .route("/run.stop", post(playbook::run_stop))
        .route("/run.approve", post(playbook::run_approve))
        .route("/run.reject", post(playbook::run_reject))
        .route("/run.answer", post(playbook::run_answer))
        .route("/run.resolve", post(playbook::run_resolve))
        .route("/site.list", post(playbook::site_list))
        .route("/site.pause", post(playbook::site_pause))
        .route("/site.resume", post(playbook::site_resume))
        .route("/site.risk_accept", post(playbook::site_risk_accept))
        .route("/site.usage", post(playbook::site_usage))
        .route("/connector.list", post(connector::connector_list))
        .route("/connector.ui.open", post(connector::connector_ui_open))
        .route("/connector.ui.call", post(connector::connector_ui_call))
        .route("/agent_ui.open", post(agent_ui::agent_ui_open))
        .route("/agent_ui.action", post(agent_ui::agent_ui_action))
        .route("/connector.create", post(connector::connector_create))
        .route("/connector.validate", post(connector::connector_validate))
        .route(
            "/connector.set_secret",
            post(connector::connector_set_secret),
        )
        .route("/connector.revoke", post(connector::connector_revoke))
        .route("/connector.tools", post(connector::connector_tools))
        .route(
            "/connector.grant.list",
            post(connector::connector_grant_list),
        )
        .route("/connector.grant.set", post(connector::connector_grant_set))
        .route(
            "/connector.grant.remove",
            post(connector::connector_grant_remove),
        )
        .route(
            "/connector.tool_policy.set",
            post(connector::connector_tool_policy_set),
        )
        .route(
            "/connector.grant.allow_all",
            post(connector::connector_grant_allow_all),
        )
        .route(
            "/connector.executions",
            post(connector::connector_executions),
        )
        .route(
            "/connector.tool.set_enabled",
            post(connector::connector_tool_set_enabled),
        )
        .route(
            "/connector.tool_budget.set",
            post(connector::connector_tool_budget_set),
        )
        .route(
            "/connector.set_enabled",
            post(connector::connector_set_enabled),
        )
        .route(
            "/connector.sign_in.start",
            post(connector::connector_sign_in_start),
        )
        .route(
            "/connector.sign_in.cancel",
            post(connector::connector_sign_in_cancel),
        )
        .route(
            "/connector.catalog.list",
            post(connector::connector_catalog_list),
        )
        .route(
            "/connector.registry.search",
            post(connector::connector_registry_search),
        )
        .route(
            "/connector.import.scan",
            post(connector::connector_import_scan),
        )
        .route(
            "/connector.import.apply",
            post(connector::connector_import_apply),
        )
        .route(
            "/connector.package.resolve",
            post(connector::connector_package_resolve),
        )
        .route(
            "/connector.folders.set",
            post(connector::connector_folders_set),
        )
        .route(
            "/connector.endpoint.allow",
            post(connector::connector_endpoint_allow),
        )
        .route(
            "/connector.endpoint.remove",
            post(connector::connector_endpoint_remove),
        )
        .route(
            "/connector.runtime.status",
            post(connector::connector_runtime_status),
        )
        .route(
            "/connector.runtime.install",
            post(connector::connector_runtime_install),
        )
        .route("/extensions.list", post(extensions::extensions_list))
        .route("/extensions.add", post(extensions::extensions_add))
        .route("/extensions.remove", post(extensions::extensions_remove))
        .route("/extensions.set", post(extensions::extensions_set))
        .route("/extensions.snippets", post(extensions::extensions_snippets))
        .route("/extensions.format", post(extensions::extensions_format))
        .route("/settings.get", post(http::settings_get))
        .route("/settings.update", post(http::settings_update))
        .route(
            "/repository.settings.get",
            post(http::repository_settings_get),
        )
        .route(
            "/repository.settings.update",
            post(http::repository_settings_update),
        )
        .route(
            "/repository.settings.import",
            post(http::repository_settings_import),
        )
        .route("/ws", get(ws::ws_handler))
        .merge(local_authority)
        .fallback(unknown_operation)
        .layer(middleware::from_fn(move |req, next| {
            auth::require_token(req, next, token.clone(), db.clone())
        }));

    // An unpaired device has no credential; the one-time code in the body is
    // what authorizes pairing.
    Router::new()
        .route("/device.pair", post(http::device_pair))
        .merge(authenticated)
        .layer(middleware::from_fn(drain_gate))
        .layer(middleware::from_fn(normalize_rejections))
}
