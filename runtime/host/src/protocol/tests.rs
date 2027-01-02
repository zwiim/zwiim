//! End-to-end tests of the `/zwiim/v1` boundary through the real router.

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use axum_test::{TestServer, TestWebSocket};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde_json::{json, Value};

use super::error::ZwiimError;
use super::events::tests::assert_no_internal_keys;
use crate::acp::connection::ConnectionCommand;
use crate::acp::types::{AcpEvent, PermissionOptionInfo, PromptInputBlock};
use crate::app_state::AppState;
use crate::db::service::folder_service;
use crate::db::test_helpers::{seed_conversation, seed_folder};
use crate::models::agent::AgentType;
use crate::web::event_bridge::emit_with_state;
use crate::web::router::build_router;
use crate::web::shutdown::ShutdownSignal;

mod agents;
mod connector;
mod agent_ui;
mod connector_ui;
mod extensions;
mod local;

pub(crate) const HOST_TOKEN: &str = "host-token";
pub(crate) const CONN: &str = "conn-secret-7f3a";

const OPS: &[&str] = &[
    "host.hello",
    "host.lan_endpoint",
    "host.claim",
    "host.restart",
    "host.update.status",
    "host.update.check",
    "host.update.apply",
    "host.update.set_channel",
    "host.diagnostics",
    "host.instructions",
    "host.instructions.set",
    "host.folders",
    "agent.list",
    "agent.setup",
    "agent.cancel_setup",
    "agent.remove_download",
    "agent.auth_status",
    "agent.sign_in",
    "agent.save_key",
    "agent.remove_key",
    "agent.sign_out",
    "agent.registry",
    "agent.add_from_registry",
    "agent.save_custom",
    "agent.remove_custom",
    "host.recent_projects",
    "workspace.list",
    "workspace.add",
    "workspace.inspect",
    "workspace.browse",
    "workspace.create_folder",
    "workspace.open",
    "workspace.tree",
    "workspace.create_worktree",
    "workspace.remove_worktree",
    "workspace.restore_worktree",
    "workspace.remove",
    "workspace.group_create",
    "workspace.group_rename",
    "workspace.group_delete",
    "workspace.layout_set",
    "workspace.continue",
    "workspace.resolve_conflicts",
    "files.read",
    "files.write",
    "files.create",
    "files.rename",
    "files.delete",
    "files.find",
    "files.search",
    "files.download",
    "attachments.upload",
    "git.status",
    "git.log",
    "git.branches",
    "git.prs",
    "git.push",
    "git.commit",
    "git.diff",
    "git.discard",
    "review.list",
    "review.file",
    "review.keep",
    "review.undo",
    "review.put_back",
    "git.pr",
    "git.pr_merge",
    "git.pr_auto_merge",
    "github.repo_available",
    "github.repos",
    "github.auth_status",
    "github.sign_in",
    "github.cancel_sign_in",
    "workspace.clone",
    "workspace.clone_cancel",
    "terminal.spawn",
    "terminal.write",
    "terminal.resize",
    "terminal.kill",
    "terminal.rename",
    "terminal.list",
    "terminal.snapshot",
    "session.start",
    "session.send",
    "session.cancel",
    "session.stop",
    "session.delete",
    "session.respond",
    "session.options",
    "session.set_options",
    "session.list",
    "session.history",
    "session.revert",
    "session.retry",
    "session.retry_in_new_chat",
    "session.continue_plan",
    "session.fork",
    "session.transcript_remove",
    "session.set_agent",
    "session.follow_up",
    "session.follow_up_edit",
    "session.follow_up_remove",
    "session.follow_up_send",
    "extensions.list",
    "extensions.add",
    "extensions.remove",
    "extensions.set",
    "extensions.snippets",
    "extensions.format",
    "settings.get",
    "settings.update",
    "repository.settings.get",
    "repository.settings.update",
    "repository.settings.import",
    "workspace.run_script",
    "workspace.previews",
    "device.pair_invite",
    "device.list",
    "device.revoke",
    "device.update",
    "cloud.enroll",
    "cloud.status",
    "lan.status",
    "lan.set",
    "host.keep_awake.status",
    "host.keep_awake.set",
    "browser.tabs.list",
    "browser.tab.open",
    "browser.tab.close",
    "browser.tab.navigate",
    "browser.tab.find",
    "browser.tab.print",
    "browser.downloads.list",
    "browser.profile.clear",
    "browser.signin.open",
    "browser.signin.done",
    "browser.signin.cancel",
    "browser.tab.drop",
    "browser.tab.pick",
    "browser.record.start",
    "browser.record.stop",
    "browser.tab.pick_cancel",
    "browser.tab.reload_on_save",
    "browser.tab.preview",
    "browser.engine.reset",
    "browser.view.open",
    "browser.view.close",
    "browser.ui.answer",
    "browser.sites.get",
    "browser.sites.set",
    "browser.login.get",
    "browser.login.save",
    "browser.login.forget",
    "browser.timeline.list",
    "browser.timeline.image",
    "browser.downloads.location",
    "browser.downloads.set_location",
    "playbook.list",
    "playbook.get",
    "playbook.create",
    "playbook.save",
    "playbook.inputs",
    "playbook.input.set_fact",
    "playbook.check.set",
    "playbook.file.set",
    "playbook.file.remove",
    "playbook.create_from_draft",
    "run.start",
    "run.try",
    "run.get",
    "run.items",
    "run.list",
    "run.pause",
    "run.resume",
    "run.stop",
    "run.approve",
    "run.reject",
    "run.answer",
    "run.resolve",
    "site.list",
    "site.pause",
    "site.resume",
    "site.risk_accept",
    "site.usage",
    "connector.list",
    "connector.create",
    "connector.validate",
    "connector.set_secret",
    "connector.revoke",
    "connector.tools",
    "connector.grant.list",
    "connector.grant.set",
    "connector.grant.remove",
    "connector.tool_policy.set",
    "connector.grant.allow_all",
    "connector.executions",
    "connector.tool.set_enabled",
    "connector.tool_budget.set",
    "connector.set_enabled",
    "connector.sign_in.start",
    "connector.sign_in.cancel",
    "connector.catalog.list",
    "connector.registry.search",
    "connector.import.scan",
    "connector.import.apply",
    "connector.package.resolve",
    "connector.folders.set",
    "connector.endpoint.allow",
    "connector.endpoint.remove",
    "connector.runtime.status",
    "connector.runtime.install",
    "connector.ui.open",
    "connector.ui.call",
    "agent_ui.open",
    "agent_ui.action",
];

pub(crate) fn git(dir: &std::path::Path, args: &[&str]) {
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
    assert!(out.status.success(), "git {args:?}");
}

pub(crate) struct Host {
    pub(crate) _dir: tempfile::TempDir,
    pub(crate) root: String,
    pub(crate) workspace_id: String,
    pub(crate) folder_id: i32,
    /// A worktree of `repo`; sessions and terminals run here, never in `root`.
    pub(crate) wt: String,
    pub(crate) wt_workspace_id: String,
    pub(crate) wt_folder_id: i32,
    pub(crate) state: Arc<AppState>,
    pub(crate) server: TestServer,
    /// A `git init --bare` remote the fake `gh`'s `repo create` pushes to.
    pub(crate) bare: std::path::PathBuf,
}

pub(crate) async fn host(http_transport: bool) -> Host {
    host_with_gh(http_transport, None).await
}

/// A signed-in `gh` (`octo`, orgs `acme` and `labs`) whose `repo create`
/// pushes to the fixture's bare remote. `octo/taken` exists.
pub(crate) const SIGNED_IN_GH: &str = r#"
"api user") echo '{"login":"octo","id":42,"name":"Octo Cat"}';;
"api user/orgs"*) printf 'acme\nlabs\n';;
"api repos/octo/taken"*) echo 1;;
"api repos/"*) echo 'gh: Not Found (HTTP 404)' >&2; exit 1;;
"repo create"*) while [ $# -gt 0 ]; do [ "$1" = --source ] && src=$2; shift; done; git -C "$src" remote add origin '{bare}' && git -C "$src" push -q -u origin HEAD;;
"#;

/// Like [`host`], but with `AppState.gh` set from `body` (a `fake_gh` script
/// body; `None` points at a missing `gh`, so `gh_unavailable`).
pub(crate) async fn host_with_gh(http_transport: bool, body: Option<&str>) -> Host {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    // The Host commits as the user; Git on Linux has no default for who that is.
    git(&repo, &["config", "user.name", "t"]);
    git(&repo, &["config", "user.email", "t@example.com"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "base"]);
    let data_dir = dir.path().join("data");
    std::fs::create_dir(&data_dir).unwrap();
    let db = crate::db::init_database(&data_dir, "test").await.unwrap();
    let root = zwiim_platform::paths::resolve(&repo).unwrap().to_string_lossy().into_owned();
    let folder_id = seed_folder(&db, &root).await;
    let wt_dir = dir.path().join("wt");
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "wt",
            wt_dir.to_str().unwrap(),
        ],
    );
    let wt = wt_dir
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let wt_folder_id = folder_service::add_folder_with_parent(&db.conn, &wt, Some(folder_id))
        .await
        .unwrap()
        .id;
    let bare = dir.path().join("remote.git");
    git(
        dir.path(),
        &["init", "-q", "--bare", bare.to_str().unwrap()],
    );
    let mut app_state = AppState::new_for_test(db, data_dir.clone());
    app_state.gh = Some(match body {
        Some(body) => {
            let body = body.replace("{bare}", bare.to_str().unwrap());
            crate::git_harness::fake_gh(dir.path(), &body).0
        }
        // Never the developer's own gh: missing, so `gh_unavailable`.
        None => dir.path().join("no-gh"),
    });
    let state = Arc::new(app_state);
    let workspace_id = crate::workspace::workspace_id_of(&state.db.conn, folder_id)
        .await
        .unwrap()
        .unwrap();
    let wt_workspace_id = crate::workspace::workspace_id_of(&state.db.conn, wt_folder_id)
        .await
        .unwrap()
        .unwrap();
    let app = build_router(
        state.clone(),
        HOST_TOKEN.to_string(),
        data_dir,
        Arc::new(ShutdownSignal::new()),
    );
    let server = if http_transport {
        TestServer::builder().http_transport().build(app).unwrap()
    } else {
        TestServer::new(app).unwrap()
    };
    Host {
        _dir: dir,
        root,
        workspace_id,
        folder_id,
        wt,
        wt_workspace_id,
        wt_folder_id,
        state,
        server,
        bare,
    }
}

impl Host {
    async fn call(&self, op: &str, body: Value) -> (StatusCode, Value) {
        let res = self
            .server
            .post(&format!("/zwiim/v1/{op}"))
            .authorization_bearer(HOST_TOKEN)
            .json(&body)
            .await;
        let status = res.status_code();
        let text = res.text();
        let tmp = self._dir.path();
        assert!(
            !text.contains(&self.root)
                && !text.contains(tmp.to_str().unwrap())
                && !text.contains(zwiim_platform::paths::resolve(&tmp).unwrap().to_str().unwrap())
                && !text.contains(CONN),
            "{op} leaked a host path or connection id: {text}"
        );
        let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        // A surface's components are A2UI's own, as the agent wrote them:
        // A2UI names each component's `id`.
        let mut checked = value.clone();
        if op == "agent_ui.open" {
            if let Some(obj) = checked.as_object_mut() {
                obj.remove("components");
                obj.remove("data_model");
            }
        }
        assert_no_internal_keys(&checked);
        (status, value)
    }

    pub(crate) async fn ok(&self, op: &str, body: Value) -> Value {
        let (status, value) = self.call(op, body).await;
        assert_eq!(status, StatusCode::OK, "{op}: {value}");
        value
    }

    async fn err(&self, op: &str, body: Value) -> (StatusCode, String) {
        let (status, code, details) = self.err_details(op, body).await;
        // A field the Host does not know is always named (R9.1).
        let named_field = details
            .as_ref()
            .is_some_and(|d| d["reason"] == "unknown_field" && d["field"].is_string());
        assert!(
            details.is_none() || named_field,
            "{op}: unexpected details {details:?}"
        );
        (status, code)
    }

    /// Like [`Host::err`] for the codes that document a `details` object.
    async fn err_details(&self, op: &str, body: Value) -> (StatusCode, String, Option<Value>) {
        let (status, value) = self.call(op, body).await;
        assert!(!status.is_success(), "{op} unexpectedly succeeded: {value}");
        let e = value["error"].as_object().expect("zwiim error shape");
        assert!(
            e.keys()
                .all(|k| ["code", "message", "details"].contains(&k.as_str())),
            "error carries only code + message (+ details): {value}"
        );
        assert!(e["message"].is_string());
        (
            status,
            e["code"].as_str().unwrap().to_string(),
            e.get("details").cloned(),
        )
    }

    /// A seeded session bound to an in-process live agent connection.
    pub(crate) async fn live_session(
        &self,
    ) -> (String, tokio::sync::mpsc::Receiver<ConnectionCommand>) {
        let conv =
            seed_conversation(&self.state.db, self.wt_folder_id, AgentType::ClaudeCode).await;
        let rx = self
            .state
            .connection_manager
            .insert_test_connection_live(
                CONN,
                AgentType::ClaudeCode,
                Some(self.wt.clone().into()),
                self.state.emitter.clone(),
            )
            .await;
        let st = self.state.connection_manager.get_state(CONN).await.unwrap();
        st.write().await.conversation_id = Some(conv);
        let sid = session_id_of(&self.state, conv).await;
        (sid, rx)
    }

    pub(crate) async fn emit(&self, event: AcpEvent) {
        let (state, emitter) = self
            .state
            .connection_manager
            .get_state_and_emitter(CONN)
            .await
            .unwrap();
        emit_with_state(&state, &emitter, event).await;
    }

    async fn ws(&self) -> TestWebSocket {
        self.ws_as("/zwiim/v1/ws", HOST_TOKEN).await
    }

    async fn ws_as(&self, path: &str, token: &str) -> TestWebSocket {
        let proto = format!(
            "zwiim-events, zwiim-token.{}",
            URL_SAFE_NO_PAD.encode(token)
        );
        self.server
            .get_websocket(path)
            .add_header("sec-websocket-protocol", proto)
            .await
            .into_websocket()
            .await
    }

    /// `op` called with `bearer` instead of the host token.
    async fn call_as(&self, bearer: &str, op: &str, body: Value) -> (StatusCode, Value) {
        let res = self
            .server
            .post(&format!("/zwiim/v1/{op}"))
            .authorization_bearer(bearer)
            .json(&body)
            .await;
        (res.status_code(), res.json::<Value>())
    }
}

pub(crate) fn delta(text: &str) -> AcpEvent {
    AcpEvent::ContentDelta {
        text: text.into(),
        parent_tool_use_id: None,
    }
}

pub(crate) async fn session_id_of(state: &AppState, conversation_id: i32) -> String {
    use sea_orm::EntityTrait;
    crate::db::entities::conversation::Entity::find_by_id(conversation_id)
        .one(&state.db.conn)
        .await
        .unwrap()
        .unwrap()
        .session_id
        .unwrap()
}

async fn recv(ws: &mut TestWebSocket) -> Value {
    let text = tokio::time::timeout(Duration::from_secs(5), ws.receive_text())
        .await
        .expect("frame within 5s");
    assert!(!text.contains(CONN), "frame leaked connection id: {text}");
    let v: Value = serde_json::from_str(&text).unwrap();
    assert_no_internal_keys(&v);
    v
}

async fn assert_silent(ws: &mut TestWebSocket) {
    assert!(
        tokio::time::timeout(Duration::from_millis(200), ws.receive_text())
            .await
            .is_err(),
        "expected no frame"
    );
}

// ─── HTTP ────────────────────────────────────────────────────────────────

#[tokio::test]
async fn every_operation_requires_auth_and_rejects_in_zwiim_shape() {
    let h = host(false).await;
    for op in OPS {
        for req in [
            h.server.post(&format!("/zwiim/v1/{op}")).json(&json!({})),
            h.server
                .post(&format!("/zwiim/v1/{op}"))
                .authorization_bearer("wrong")
                .json(&json!({})),
        ] {
            let res = req.await;
            assert_eq!(res.status_code(), StatusCode::UNAUTHORIZED, "{op}");
            assert_eq!(
                res.json::<Value>(),
                json!({"error": {"code": "unauthenticated", "message": "Missing or invalid credentials"}}),
                "{op}"
            );
        }
    }
    let ws = h.server.get("/zwiim/v1/ws").await;
    assert_eq!(ws.status_code(), StatusCode::UNAUTHORIZED);
    assert_eq!(ws.json::<Value>()["error"]["code"], "unauthenticated");

    // Authenticated: a GET is not an operation, unknown ops are named as such.
    let (status, code) = {
        let res = h
            .server
            .get("/zwiim/v1/host.hello")
            .authorization_bearer(HOST_TOKEN)
            .await;
        (
            res.status_code(),
            res.json::<Value>()["error"]["code"].clone(),
        )
    };
    assert_eq!(
        (status, code),
        (StatusCode::METHOD_NOT_ALLOWED, json!("method_not_allowed"))
    );
    assert_eq!(
        h.err("session.teleport", json!({})).await,
        (StatusCode::NOT_FOUND, "unknown_operation".into())
    );
    // Legacy `/api` keeps its own shape.
    let legacy = h.server.post("/api/workspace_list").await;
    assert_eq!(legacy.status_code(), StatusCode::UNAUTHORIZED);
    assert!(serde_json::from_str::<Value>(&legacy.text()).is_err());
}

#[tokio::test]
async fn malformed_requests_are_normalized() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();

    let res = h
        .server
        .post("/zwiim/v1/workspace.open")
        .authorization_bearer(HOST_TOKEN)
        .content_type("application/json")
        .bytes("{not json".into())
        .await;
    assert_eq!(res.status_code(), StatusCode::BAD_REQUEST);
    assert_eq!(res.json::<Value>()["error"]["code"], "invalid_request");

    let res = h
        .server
        .post("/zwiim/v1/workspace.open")
        .authorization_bearer(HOST_TOKEN)
        .text(format!("{{\"workspace_id\":\"{wid}\"}}"))
        .await;
    assert_eq!(res.json::<Value>()["error"]["code"], "invalid_request");

    for (op, body) in [
        ("workspace.open", json!({})),
        (
            "workspace.open",
            json!({"workspace_id": wid, "folder_id": 1}),
        ),
        ("files.read", json!({"workspace_id": wid, "path": 3})),
        (
            "terminal.resize",
            json!({"terminal_id": "t", "cols": -1, "rows": 2}),
        ),
        (
            "session.start",
            json!({"workspace_id": wid, "agent": "nope", "blocks": []}),
        ),
        (
            "session.send",
            json!({"session_id": "s", "blocks": [{"type": "resource", "uri": "file:///etc/passwd"}]}),
        ),
        (
            "session.respond",
            json!({"session_id": "s", "request_id": "r", "kind": "telepathy"}),
        ),
    ] {
        assert_eq!(
            h.err(op, body.clone()).await,
            (StatusCode::BAD_REQUEST, "invalid_request".into()),
            "{op} {body}"
        );
    }

    assert_eq!(
        h.err(
            "session.start",
            json!({"workspace_id": wid, "agent": "claude_code", "blocks": []})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    // A traversal is refused without echoing the host path.
    assert_eq!(
        h.err(
            "files.read",
            json!({"workspace_id": wid, "path": "../../etc/passwd"})
        )
        .await
        .1,
        "invalid_input"
    );
    assert_eq!(
        h.err(
            "files.read",
            json!({"workspace_id": wid, "path": h.root.clone() + "/x"})
        )
        .await
        .1,
        "invalid_input"
    );
}

#[tokio::test]
async fn workspace_groups_organize_without_leaking_rows() {
    let h = host(false).await;
    let root = h.ok("workspace.add", json!({"path": h.root.clone()})).await;
    let workspace_id = root["workspace_id"].as_str().unwrap();

    let group = h
        .ok("workspace.group_create", json!({"name": " backend "}))
        .await;
    assert_eq!(group["name"], "backend");
    let group_id = group["group_id"].as_str().unwrap();
    assert_eq!(group.as_object().unwrap().len(), 2, "{group}");

    let renamed = h
        .ok(
            "workspace.group_rename",
            json!({"group_id": group_id, "name": "services"}),
        )
        .await;
    assert_eq!(renamed["group_id"], group_id);
    assert_eq!(renamed["name"], "services");

    let saved = h
        .ok(
            "workspace.layout_set",
            json!({"entries": [{"kind": "group", "group_id": group_id, "workspaces": [
                {"workspace_id": workspace_id, "worktrees": []},
            ]}]}),
        )
        .await;
    assert_eq!(saved, json!({}), "the feed alone carries layout");

    let deleted = h
        .ok("workspace.group_delete", json!({"group_id": group_id}))
        .await;
    assert_eq!(deleted, json!({}));
    let (status, _) = h
        .err("workspace.group_delete", json!({"group_id": group_id}))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn workspace_layout_refuses_mistakes_by_name() {
    let h = host(false).await;
    let root = h.ok("workspace.add", json!({"path": h.root.clone()})).await;
    let workspace_id = root["workspace_id"].as_str().unwrap();

    let (status, code) = h.err("workspace.group_create", json!({"name": " "})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(code, "invalid_input");

    let (status, code) = h
        .err(
            "workspace.layout_set",
            json!({"entries": [
                {"kind": "workspace", "workspace_id": workspace_id, "worktrees": []},
                {"kind": "workspace", "workspace_id": workspace_id, "worktrees": []},
            ]}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(code, "invalid_input");

    // `name` is the read shape. A nested stray field is named too.
    for entries in [
        json!([{"kind": "group", "group_id": "g", "name": "n", "workspaces": []}]),
        json!([{"kind": "group", "group_id": "g", "workspaces": [
            {"workspace_id": workspace_id, "worktrees": [], "extra": 1},
        ]}]),
    ] {
        let (status, _) = h
            .err("workspace.layout_set", json!({"entries": entries}))
            .await;
        assert!(status.is_client_error(), "{status}");
    }
}

#[tokio::test]
async fn workspace_add_registers_and_revives_by_path() {
    let h = host(false).await;
    let other = h._dir.path().join("other");
    std::fs::create_dir(&other).unwrap();
    std::fs::write(other.join("f.txt"), "x").unwrap();
    let other = zwiim_platform::paths::resolve(&other).unwrap();
    let other_str = other.to_string_lossy().into_owned();

    let added = h.ok("workspace.add", json!({"path": other_str})).await;
    let wid = added["workspace_id"].as_str().unwrap().to_string();
    assert_ne!(wid, h.workspace_id);
    assert_eq!(added["name"], "other");
    assert_eq!(added["kind"], "root");
    assert!(added.get("path").is_none());
    assert!(
        !added.to_string().contains(&other_str),
        "path echoed: {added}"
    );
    let list = h.ok("workspace.list", json!({})).await;
    assert!(list
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["workspace_id"] == wid.as_str()));

    // Same directory, spelled differently: same workspace.
    let again = h
        .ok(
            "workspace.add",
            json!({"path": format!("{other_str}/../other/")}),
        )
        .await;
    assert_eq!(again["workspace_id"], wid.as_str());
    // An already-known workspace keeps its identity.
    let root = h.ok("workspace.add", json!({"path": h.root.clone()})).await;
    assert_eq!(root["workspace_id"], h.workspace_id.as_str());

    assert_eq!(
        h.err("workspace.add", json!({"path": "relative/dir"}))
            .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "workspace.add",
            json!({"path": format!("{other_str}/missing")})
        )
        .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    assert_eq!(
        h.err(
            "workspace.add",
            json!({"path": format!("{other_str}/f.txt")})
        )
        .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
}

#[tokio::test]
async fn workspace_add_takes_one_form_and_host_paths_only_from_the_host() {
    let h = host(false).await;
    let other = h._dir.path().join("other").to_string_lossy().into_owned();
    std::fs::create_dir(&other).unwrap();
    for body in [
        json!({}),
        json!({"path": other.clone(), "home_path": ["Projects"]}),
        json!({"home_path": []}),
        json!({"home_path": [".."]}),
        json!({"home_path": ["a/b"]}),
    ] {
        assert_eq!(
            h.err("workspace.add", body.clone()).await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{body}"
        );
    }

    // A paired device never sends a host path.
    let credential = bearer_device(&h, "dev-1").await;
    let res = h
        .server
        .post("/zwiim/v1/workspace.add")
        .authorization_bearer(&credential)
        .json(&json!({ "path": other }))
        .await;
    assert_eq!(res.status_code(), StatusCode::FORBIDDEN);
    let body: Value = res.json();
    assert_eq!(body["error"]["code"], "permission_denied");
    let listed = h.ok("workspace.list", json!({})).await;
    assert_eq!(listed.as_array().unwrap().len(), 2, "nothing added");
}

#[tokio::test]
async fn inspect_reports_a_plain_folder_and_the_github_owners() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let folder = h._dir.path().join("My App");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("a.txt"), "a").unwrap();
    let v = h.ok("workspace.inspect", json!({ "path": folder })).await;
    assert_eq!(v["git"], "none");
    assert_eq!(v["branch"], "main");
    assert_eq!(v["suggested_name"], "My-App");
    assert_eq!(v["first_commit"]["files"], 1);
    assert_eq!(v["first_commit"]["large"], false);
    assert_eq!(v["github"]["available"], true);
    assert_eq!(v["github"]["login"], "octo");
    assert_eq!(
        v["github"]["owners"],
        json!([{"login":"octo","kind":"user"},{"login":"acme","kind":"org"},{"login":"labs","kind":"org"}])
    );
    assert!(!folder.join(".git").exists(), "inspect touches nothing");
}

#[tokio::test]
async fn inspect_reports_a_repository_without_origin_and_its_branch() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let folder = h._dir.path().join("lib");
    std::fs::create_dir(&folder).unwrap();
    git(&folder, &["init", "-q", "-b", "trunk"]);
    git(&folder, &["commit", "-q", "--allow-empty", "-m", "c"]);
    let v = h.ok("workspace.inspect", json!({ "path": folder })).await;
    assert_eq!(v["git"], "no_origin");
    assert_eq!(v["branch"], "trunk");
    assert_eq!(v["first_commit"], Value::Null);
    assert_eq!(v["github"]["available"], true);
}

#[tokio::test]
async fn inspect_skips_github_for_a_repository_with_origin() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    git(
        std::path::Path::new(&h.root),
        &["remote", "add", "origin", h.bare.to_str().unwrap()],
    );
    let v = h.ok("workspace.inspect", json!({ "path": h.root })).await;
    assert_eq!(v["git"], "origin");
    assert_eq!(v["branch"], Value::Null);
    assert_eq!(v["github"], Value::Null);
}

#[tokio::test]
async fn inspect_says_why_github_is_unavailable() {
    for (body, reason) in [
        (None, "gh_unavailable"),
        (
            Some(
                "\"api user\") echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4;;",
            ),
            "gh_unauthenticated",
        ),
        (
            Some("\"api user\") echo 'error connecting to api.github.com' >&2; exit 1;;"),
            "github_unreachable",
        ),
    ] {
        let h = host_with_gh(false, body).await;
        let v = h.ok("workspace.inspect", json!({ "path": h.root })).await;
        assert_eq!(
            v["github"],
            json!({ "available": false, "reason": reason }),
            "{body:?}"
        );
    }
}

#[tokio::test]
async fn inspect_validates_like_add() {
    let h = host(false).await;
    assert_eq!(
        h.err("workspace.inspect", json!({ "path": "relative" }))
            .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err("workspace.inspect", json!({})).await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err("workspace.inspect", json!({ "home_path": [] })).await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
}

/// A plain folder (no `.git`) already registered as a root workspace, as if
/// a previous `workspace.list` had already listed it.
async fn listed_plain_root(h: &Host, name: &str) -> String {
    let folder = h._dir.path().join(name);
    std::fs::create_dir(&folder).unwrap();
    let canonical = folder
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let folder_id = seed_folder(&h.state.db, &canonical).await;
    crate::workspace::workspace_id_of(&h.state.db.conn, folder_id)
        .await
        .unwrap()
        .unwrap()
}

/// A repository with no commit yet, already registered as a root workspace.
async fn listed_unborn_root(h: &Host, name: &str) -> String {
    let folder = unborn_repository(h, name);
    let folder_id = seed_folder(&h.state.db, &folder.to_string_lossy()).await;
    crate::workspace::workspace_id_of(&h.state.db.conn, folder_id)
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn inspect_and_add_by_workspace_id_for_a_listed_plain_root() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let workspace_id = listed_plain_root(&h, "plain").await;

    let v = h
        .ok("workspace.inspect", json!({ "workspace_id": workspace_id }))
        .await;
    assert_eq!(v["git"], "none");

    let added = h
        .ok(
            "workspace.add",
            json!({ "workspace_id": workspace_id, "publish": { "owner": "octo", "name": "plain" } }),
        )
        .await;
    assert_eq!(added["is_git_repo"], true);
    assert_eq!(added["workspace_id"], workspace_id);
}

#[tokio::test]
async fn inspect_and_add_by_workspace_id_for_a_listed_unborn_root() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let workspace_id = listed_unborn_root(&h, "fresh2").await;

    let v = h
        .ok("workspace.inspect", json!({ "workspace_id": workspace_id }))
        .await;
    assert_eq!(v["git"], "no_origin");
    assert_eq!(v["first_commit"]["files"], 1);

    let added = h
        .ok("workspace.add", json!({ "workspace_id": workspace_id }))
        .await;
    assert_eq!(added["is_git_repo"], true);
    assert_eq!(added["workspace_id"], workspace_id);
}

#[tokio::test]
async fn inspect_and_add_by_workspace_id_refuse_a_worktree() {
    let h = host(false).await;
    for op in ["workspace.inspect", "workspace.add"] {
        assert_eq!(
            h.err(op, json!({ "workspace_id": h.wt_workspace_id }))
                .await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{op}"
        );
    }
}

#[tokio::test]
async fn inspect_and_add_by_workspace_id_rejects_an_unknown_id() {
    let h = host(false).await;
    for op in ["workspace.inspect", "workspace.add"] {
        assert_eq!(
            h.err(op, json!({ "workspace_id": "nope" })).await,
            (StatusCode::NOT_FOUND, "not_found".into()),
            "{op}"
        );
    }
}

#[tokio::test]
async fn inspect_and_add_refuse_path_with_workspace_id() {
    let h = host(false).await;
    for op in ["workspace.inspect", "workspace.add"] {
        assert_eq!(
            h.err(
                op,
                json!({ "path": h.root, "workspace_id": h.workspace_id }),
            )
            .await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{op}"
        );
    }
}

#[tokio::test]
async fn inspect_and_add_by_workspace_id_allowed_for_a_paired_device() {
    let h = host(false).await;
    let workspace_id = listed_plain_root(&h, "plain-device").await;
    let credential = bearer_device(&h, "dev-1").await;

    let res = h
        .server
        .post("/zwiim/v1/workspace.inspect")
        .authorization_bearer(&credential)
        .json(&json!({ "workspace_id": workspace_id }))
        .await;
    assert_eq!(res.status_code(), StatusCode::OK);
    let body: Value = res.json();
    assert_eq!(body["git"], "none");
}

#[tokio::test]
async fn repo_available_checks_the_name_on_github() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let v = h
        .ok(
            "github.repo_available",
            json!({ "owner": "octo", "name": "free" }),
        )
        .await;
    assert_eq!(v, json!({ "available": true }));
    let v = h
        .ok(
            "github.repo_available",
            json!({ "owner": "octo", "name": "taken" }),
        )
        .await;
    assert_eq!(v, json!({ "available": false }));
    assert_eq!(
        h.err(
            "github.repo_available",
            json!({ "owner": "octo", "name": "a b" })
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "github.repo_available",
            json!({ "owner": "--x", "name": "a" })
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
}

#[tokio::test]
async fn repo_available_without_gh_is_gh_unavailable() {
    let h = host(false).await;
    assert_eq!(
        h.err(
            "github.repo_available",
            json!({ "owner": "octo", "name": "a" })
        )
        .await,
        (StatusCode::UNPROCESSABLE_ENTITY, "gh_unavailable".into())
    );
}

/// `SIGNED_IN_GH` plus listing and cloning: `octo/app` clones the fixture's
/// bare remote and points `origin` at GitHub.
const CLONING_GH: &str = r#"
"api user") echo '{"login":"octo","id":42,"name":"Octo Cat"}';;
"api user/repos"*) echo '[{"full_name":"octo/app","private":true,"size":5,"default_branch":"main"},{"full_name":"octo/mine","private":false,"size":1}]';;
"repo clone octo/app"*) git clone -q 'file://{bare}' "$4" && git -C "$4" remote set-url origin https://github.com/octo/app.git && git -C "$4" config 'url.file://{bare}.insteadOf' https://github.com/octo/app.git;;
"#;

/// Give the fixture's bare remote a `main` to clone.
fn seed_bare(h: &Host) {
    git(
        std::path::Path::new(&h.root),
        &[
            "push",
            "-q",
            h.bare.to_str().unwrap(),
            "HEAD:refs/heads/main",
        ],
    );
    git(&h.bare, &["symbolic-ref", "HEAD", "refs/heads/main"]);
}

#[tokio::test]
async fn github_repos_lists_a_page_with_opened_roots() {
    let h = host_with_gh(false, Some(CLONING_GH)).await;
    git(
        std::path::Path::new(&h.root),
        &["remote", "add", "origin", "git@github.com:Octo/Mine.git"],
    );
    let v = h.ok("github.repos", json!({})).await;
    assert_eq!(v["next_page"], Value::Null);
    assert_eq!(v["repos"][0]["owner"], "octo");
    assert_eq!(v["repos"][0]["name"], "app");
    assert_eq!(v["repos"][0]["private"], true);
    assert_eq!(v["repos"][0]["size_kb"], 5);
    assert_eq!(v["repos"][0]["workspace_id"], Value::Null);
    assert_eq!(v["repos"][1]["workspace_id"], h.workspace_id.as_str());
    assert_eq!(
        h.err("github.repos", json!({ "page": 0 })).await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    // An unknown field (e.g. a host path a client must never send) is a
    // `deny_unknown_fields` rejection, same as every other op.
    assert_eq!(
        h.err("github.repos", json!({ "path": "/" })).await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
}

#[tokio::test]
async fn github_repos_without_gh_is_gh_unavailable() {
    let h = host(false).await;
    assert_eq!(
        h.err("github.repos", json!({})).await,
        (StatusCode::UNPROCESSABLE_ENTITY, "gh_unavailable".into())
    );
}

#[tokio::test]
async fn workspace_clone_opens_the_repository_then_finds_it_again() {
    let h = host_with_gh(false, Some(CLONING_GH)).await;
    seed_bare(&h);
    let v = h
        .ok("workspace.clone", json!({ "owner": "octo", "name": "app" }))
        .await;
    let clone_id = v["clone_id"].as_str().expect("a clone job").to_string();
    assert_eq!(v.as_object().unwrap().len(), 1, "{v}");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    let job = loop {
        let job = h
            .state
            .clones
            .list()
            .into_iter()
            .find(|j| j.clone_id == clone_id)
            .unwrap();
        if job.state.finished() {
            break job;
        }
        assert!(std::time::Instant::now() < deadline, "clone never finished");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    };
    assert_eq!(
        job.state,
        crate::workspace::clone::CloneState::Done,
        "{job:?}"
    );
    let list = h.ok("workspace.list", json!({})).await;
    let ids: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["workspace_id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&job.workspace_id.as_deref().unwrap()));
    assert!(ids.contains(&job.worktree_id.as_deref().unwrap()));
    let again = h
        .ok("workspace.clone", json!({ "owner": "octo", "name": "app" }))
        .await;
    assert_eq!(again, json!({ "workspace_id": job.workspace_id.unwrap() }));
}

#[tokio::test]
async fn workspace_clone_refuses_hostile_targets_and_unknown_fields() {
    let h = host_with_gh(false, Some(CLONING_GH)).await;
    for (owner, name) in [
        ("-o", "app"),
        ("octo", "ext::x"),
        ("octo", "a b"),
        ("https://github.com/o/n", "x"),
    ] {
        assert_eq!(
            h.err("workspace.clone", json!({ "owner": owner, "name": name }))
                .await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{owner}/{name}"
        );
    }
    // An unknown field (e.g. a host path a client must never send) is a
    // `deny_unknown_fields` rejection, same as every other op.
    assert_eq!(
        h.err(
            "workspace.clone",
            json!({ "owner": "octo", "name": "app", "path": "/tmp/x" })
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
}

#[tokio::test]
async fn clone_cancel_of_an_unknown_clone_is_not_found() {
    let h = host(false).await;
    assert_eq!(
        h.err("workspace.clone_cancel", json!({ "clone_id": "c_nope" }))
            .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
}

#[tokio::test]
async fn paired_devices_can_list_and_clone() {
    let h = host_with_gh(false, Some(CLONING_GH)).await;
    let device = bearer_device(&h, "dev-1").await;
    let (status, v) = h.call_as(&device, "github.repos", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    let (status, v) = h
        .call_as(
            &device,
            "workspace.clone_cancel",
            json!({ "clone_id": "c_nope" }),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{v}");
}

/// A `gh` signed out whose login shows gh's code and address, then waits.
const SIGNING_IN_GH: &str = r#""auth status --json hosts") echo '{"hosts":{}}';;
"auth login --web --hostname github.com --git-protocol https") echo '! First copy your one-time code: 36BE-F43F' >&2; echo 'Open this URL to continue in your web browser: https://github.com/login/device' >&2; exec sleep 30;;
"#;

#[tokio::test]
async fn paired_devices_sign_the_host_gh_in_to_github() {
    let h = host_with_gh(false, Some(SIGNING_IN_GH)).await;
    assert_eq!(
        h.ok("github.auth_status", json!({})).await,
        json!({ "state": "signed_out" })
    );
    let device = bearer_device(&h, "dev-1").await;
    let signing_in = json!({
        "state": "signing_in",
        "code": "36BE-F43F",
        "url": "https://github.com/login/device",
    });
    let (status, v) = h.call_as(&device, "github.sign_in", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v, signing_in);
    assert_eq!(h.ok("github.auth_status", json!({})).await, signing_in);
    // A second sign-in is the same one.
    assert_eq!(h.ok("github.sign_in", json!({})).await, signing_in);
    let (status, v) = h.call_as(&device, "github.cancel_sign_in", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v, json!({ "state": "signed_out" }));
}

#[tokio::test]
async fn github_sign_in_reads_signed_in_and_unavailable() {
    let h = host_with_gh(
        false,
        Some(
            r#""auth status --json hosts") echo '{"hosts":{"github.com":[{"state":"success","active":true,"host":"github.com","login":"octo"}]}}';;"#,
        ),
    )
    .await;
    let signed_in = json!({ "state": "signed_in", "login": "octo" });
    assert_eq!(h.ok("github.auth_status", json!({})).await, signed_in);
    assert_eq!(h.ok("github.sign_in", json!({})).await, signed_in);

    let h = host_with_gh(false, None).await;
    for op in [
        "github.auth_status",
        "github.sign_in",
        "github.cancel_sign_in",
    ] {
        assert_eq!(
            h.ok(op, json!({})).await,
            json!({ "state": "unavailable" }),
            "{op}"
        );
    }
}

#[test]
fn clone_is_a_capability() {
    assert!(crate::protocol::compat::CAPABILITIES.contains(&"workspace.clone"));
}

/// A plain folder with something to commit and a secret publishing must
/// never push.
fn plain_folder(h: &Host, name: &str) -> std::path::PathBuf {
    let folder = h._dir.path().join(name);
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("a.txt"), "a").unwrap();
    std::fs::write(folder.join(".gitignore"), "target\n").unwrap();
    std::fs::write(folder.join(".env"), "SECRET=1").unwrap();
    zwiim_platform::paths::resolve(&folder).unwrap()
}

/// Git output, without asserting success: some checks (a `user.*` config
/// nothing set) exit non-zero on no match.
fn out(dir: &std::path::Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("spawn git");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

#[tokio::test]
async fn add_publishes_a_plain_folder_to_a_private_repo() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let folder = plain_folder(&h, "app");
    let v = h
        .ok(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "app" } }),
        )
        .await;
    assert_eq!(v["kind"], "root");
    assert_eq!(
        out(&folder, &["config", "--local", "user.email"]),
        "42+octo@users.noreply.github.com"
    );
    assert_eq!(
        out(
            &folder,
            &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]
        ),
        "origin/main"
    );
    let pushed = out(&h.bare, &["ls-tree", "-r", "--name-only", "main"]);
    assert_eq!(pushed.lines().collect::<Vec<_>>(), [".gitignore", "a.txt"]);
    let calls = std::fs::read_to_string(h._dir.path().join("gh-calls")).unwrap();
    assert!(
        calls.contains("repo create octo/app --private --source"),
        "{calls}"
    );
    // Raise PR's precondition: the first worktree branches from origin.
    let wid = v["workspace_id"].as_str().unwrap();
    h.ok("workspace.create_worktree", json!({ "workspace_id": wid }))
        .await;
}

#[tokio::test]
async fn add_publishes_a_repository_on_another_branch() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let folder = h._dir.path().join("lib");
    std::fs::create_dir(&folder).unwrap();
    git(&folder, &["init", "-q", "-b", "trunk"]);
    git(&folder, &["commit", "-q", "--allow-empty", "-m", "mine"]);
    let v = h
        .ok(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "acme", "name": "lib" } }),
        )
        .await;
    assert_eq!(
        out(
            &folder,
            &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]
        ),
        "origin/trunk"
    );
    assert_eq!(out(&h.bare, &["log", "--format=%s", "trunk"]), "mine");
    // The fixture's git sets an author by env, not config: the repository
    // had no local identity, so publishing set the account's.
    assert_eq!(
        out(&folder, &["config", "--local", "user.name"]),
        "Octo Cat"
    );
    let wid = v["workspace_id"].as_str().unwrap();
    h.ok("workspace.create_worktree", json!({ "workspace_id": wid }))
        .await;
}

#[tokio::test]
async fn workspace_add_publish_sets_origin_head_without_a_tracking_ref() {
    // The push lands (so `gh` sees success) but by URL, not through the
    // `origin` remote with `-u`: no `refs/remotes/origin/main` for `git
    // remote set-head` to read, so it fails and the fallback must record
    // the branch itself.
    let gh = SIGNED_IN_GH.replace(
        "git -C \"$src\" push -q -u origin HEAD",
        "git -C \"$src\" push -q '{bare}' HEAD",
    );
    let h = host_with_gh(false, Some(&gh)).await;
    let folder = plain_folder(&h, "app");
    let v = h
        .ok(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "app" } }),
        )
        .await;
    assert_eq!(
        out(&folder, &["symbolic-ref", "refs/remotes/origin/HEAD"]),
        "refs/remotes/origin/main"
    );
    assert_eq!(
        out(&folder, &["rev-parse", "refs/remotes/origin/main"]),
        out(&folder, &["rev-parse", "HEAD"])
    );
    // Raise PR's precondition still holds: the first worktree branches from
    // origin.
    let wid = v["workspace_id"].as_str().unwrap();
    h.ok("workspace.create_worktree", json!({ "workspace_id": wid }))
        .await;
}

#[tokio::test]
async fn a_failed_publish_leaves_a_plain_folder_as_it_was() {
    let gh = SIGNED_IN_GH.replace(
        "\"repo create\"*)",
        "\"repo create\"*) echo 'GraphQL: Something went wrong' >&2; exit 1;;\n\"never\")",
    );
    let h = host_with_gh(false, Some(&gh)).await;
    let folder = plain_folder(&h, "app");
    let (_status, code, details) = h
        .err_details(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "app" } }),
        )
        .await;
    assert_eq!(code, "publish_failed");
    assert_eq!(details, Some(json!({ "created_on_github": false })));
    assert!(!folder.join(".git").exists());
    assert_eq!(
        std::fs::read_to_string(folder.join(".gitignore")).unwrap(),
        "target\n"
    );
    let list = h.ok("workspace.list", json!({})).await;
    assert!(!list.to_string().contains("\"app\""), "{list}");
}

#[tokio::test]
async fn a_failed_publish_keeps_a_repositorys_history() {
    let gh = SIGNED_IN_GH.replace(
        "\"repo create\"*)",
        "\"repo create\"*) git remote add origin https://example.invalid/x.git; echo 'Name already exists on this account' >&2; exit 1;;\n\"never\")",
    );
    let h = host_with_gh(false, Some(&gh)).await;
    let folder = h._dir.path().join("lib");
    std::fs::create_dir(&folder).unwrap();
    git(&folder, &["init", "-q", "-b", "main"]);
    git(&folder, &["commit", "-q", "--allow-empty", "-m", "mine"]);
    let (_status, code) = h
        .err(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "lib" } }),
        )
        .await;
    assert_eq!(code, "already_exists");
    assert_eq!(out(&folder, &["log", "--format=%s"]), "mine");
    assert_eq!(out(&folder, &["remote"]), "");
    assert_eq!(
        out(&folder, &["config", "--local", "--get-regexp", "^user\\."]),
        ""
    );
}

#[tokio::test]
async fn a_network_error_on_create_still_checks_whether_it_landed() {
    // `repo create` dies of a network error after GitHub actually made the
    // repository (a dropped response, say); `octo/taken` is the fixture's
    // stand-in for "exists".
    let gh = SIGNED_IN_GH.replace(
        "\"repo create\"*)",
        "\"repo create\"*) echo 'error connecting to api.github.com' >&2; exit 1;;\n\"never\")",
    );
    let h = host_with_gh(false, Some(&gh)).await;
    let folder = plain_folder(&h, "app");
    let (_status, code, details) = h
        .err_details(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "taken" } }),
        )
        .await;
    assert_eq!(code, "publish_failed");
    assert_eq!(details, Some(json!({ "created_on_github": true })));
}

#[tokio::test]
async fn a_network_error_on_create_with_no_repository_is_unreachable() {
    // Offline: no new name fixes this, so it is not `publish_failed`.
    let gh = SIGNED_IN_GH.replace(
        "\"repo create\"*)",
        "\"repo create\"*) echo 'error connecting to api.github.com' >&2; exit 1;;\n\"never\")",
    );
    let h = host_with_gh(false, Some(&gh)).await;
    let folder = plain_folder(&h, "app");
    let (_status, code) = h
        .err(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "app" } }),
        )
        .await;
    assert_eq!(code, "github_unreachable");
    assert!(!folder.join(".git").exists());
}

#[tokio::test]
async fn a_failed_publish_keeps_a_local_user_name() {
    let gh = SIGNED_IN_GH.replace(
        "\"repo create\"*)",
        "\"repo create\"*) echo 'GraphQL: Something went wrong' >&2; exit 1;;\n\"never\")",
    );
    let h = host_with_gh(false, Some(&gh)).await;
    let folder = h._dir.path().join("lib");
    std::fs::create_dir(&folder).unwrap();
    git(&folder, &["init", "-q", "-b", "main"]);
    git(&folder, &["commit", "-q", "--allow-empty", "-m", "mine"]);
    git(&folder, &["config", "--local", "user.name", "Mine"]);
    let (_status, code, _details) = h
        .err_details(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "lib" } }),
        )
        .await;
    assert_eq!(code, "publish_failed");
    assert_eq!(
        out(&folder, &["config", "--local", "--get-regexp", "^user\\."]),
        "user.name Mine"
    );
}

#[tokio::test]
async fn add_with_publish_refuses_a_folder_with_origin() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    git(
        std::path::Path::new(&h.root),
        &["remote", "add", "origin", h.bare.to_str().unwrap()],
    );
    let (_status, code) = h
        .err(
            "workspace.add",
            json!({ "path": h.root, "publish": { "owner": "octo", "name": "x" } }),
        )
        .await;
    assert_eq!(code, "invalid_input");
}

#[tokio::test]
async fn add_with_publish_and_no_gh_touches_nothing() {
    let h = host(false).await;
    let folder = plain_folder(&h, "app");
    let (_status, code) = h
        .err(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "app" } }),
        )
        .await;
    assert_eq!(code, "gh_unavailable");
    assert!(!folder.join(".git").exists());
}

fn git_out(dir: &std::path::Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("spawn git");
    assert!(out.status.success(), "git {args:?}");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

#[tokio::test]
async fn workspace_add_makes_a_plain_folder_a_repository() {
    let h = host(false).await;
    let dir = h._dir.path().join("app");
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("src/a.rs"), "fn main() {}\n").unwrap();
    std::fs::write(dir.join(".env"), "KEY=secret\n").unwrap();
    let path = zwiim_platform::paths::resolve(&dir).unwrap().to_string_lossy().into_owned();

    let added = h.ok("workspace.add", json!({"path": path})).await;
    assert_eq!(
        (added["is_git_repo"].clone(), added["branch"].clone()),
        (json!(true), json!("main"))
    );
    assert_eq!(git_out(&dir, &["log", "--format=%s"]), "Initial Commit");
    assert_eq!(
        git_out(&dir, &["ls-tree", "-r", "--name-only", "HEAD"]),
        ".gitignore\nsrc/a.rs"
    );
    assert!(dir.join(".env").exists());

    // A worktree of it holds the committed files.
    let wt = h
        .ok(
            "workspace.create_worktree",
            json!({"workspace_id": added["workspace_id"]}),
        )
        .await;
    let tree = h
        .ok(
            "workspace.tree",
            json!({"workspace_id": wt["workspace_id"]}),
        )
        .await;
    assert!(tree.to_string().contains("\"a.rs\""), "{tree}");
}

#[tokio::test]
async fn workspace_add_leaves_out_a_nested_repository_without_a_commit() {
    let h = host(false).await;
    let dir = h._dir.path().join("with-crate");
    std::fs::create_dir_all(dir.join("crate")).unwrap();
    std::fs::write(dir.join("a.txt"), "a").unwrap();
    git_out(&dir.join("crate"), &["init", "-q"]);
    let path = zwiim_platform::paths::resolve(&dir).unwrap().to_string_lossy().into_owned();

    let added = h.ok("workspace.add", json!({"path": path})).await;
    assert_eq!(added["is_git_repo"], json!(true));
    assert_eq!(
        git_out(&dir, &["ls-tree", "-r", "--name-only", "HEAD"]),
        ".gitignore\na.txt"
    );
}

#[tokio::test]
async fn concurrent_adds_of_a_plain_folder_make_one_repository() {
    let h = host(false).await;
    let dir = h._dir.path().join("twice");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("a.txt"), "a").unwrap();
    let path = zwiim_platform::paths::resolve(&dir).unwrap().to_string_lossy().into_owned();

    let body = json!({"path": path});
    let (a, b, c) = tokio::join!(
        h.ok("workspace.add", body.clone()),
        h.ok("workspace.add", body.clone()),
        h.ok("workspace.add", body.clone()),
    );
    assert_eq!(a["workspace_id"], b["workspace_id"]);
    assert_eq!(a["workspace_id"], c["workspace_id"]);
    assert!([&a, &b, &c].iter().all(|w| w["is_git_repo"] == true));
    assert!(dir.join(".git").is_dir(), "the repository survived");
    assert_eq!(git_out(&dir, &["log", "--format=%s"]), "Initial Commit");
    assert_eq!(
        git_out(&dir, &["ls-tree", "-r", "--name-only", "HEAD"]),
        ".gitignore\na.txt"
    );
    let list = h.ok("workspace.list", json!({})).await;
    assert_eq!(list.as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn a_dropped_add_still_finishes_the_repository() {
    let h = host(false).await;
    let dir = h._dir.path().join("dropped");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("a.txt"), "a").unwrap();
    let path = zwiim_platform::paths::resolve(&dir).unwrap().to_string_lossy().into_owned();

    // The add waits on the lock; its request is dropped meanwhile.
    let held = crate::workspace::repo_init_lock().await;
    let dropped = tokio::time::timeout(
        Duration::from_millis(500),
        crate::workspace::add(&h.state.db, &h.state.emitter, &path, false, None),
    )
    .await;
    assert!(dropped.is_err(), "the add was still waiting");
    drop(held);

    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let list = h.ok("workspace.list", json!({})).await;
        if list.as_array().unwrap().len() == 3 {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "never registered");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(git_out(&dir, &["log", "--format=%s"]), "Initial Commit");
}

#[tokio::test]
async fn workspace_add_leaves_an_existing_repository_alone() {
    let h = host(false).await;
    let root = std::path::Path::new(&h.root);
    std::fs::write(root.join("wip.txt"), "x").unwrap();
    let before = (
        git_out(root, &["rev-parse", "HEAD"]),
        git_out(root, &["status", "--porcelain"]),
    );
    h.ok("workspace.add", json!({"path": h.root.clone()})).await;
    let after = (
        git_out(root, &["rev-parse", "HEAD"]),
        git_out(root, &["status", "--porcelain"]),
    );
    assert_eq!(before, after);
    assert!(!root.join(".gitignore").exists());
}

#[tokio::test]
async fn workspace_add_asks_before_a_large_first_commit() {
    let h = host(false).await;
    let dir = h._dir.path().join("big");
    std::fs::create_dir(&dir).unwrap();
    for i in 0..5_001 {
        std::fs::write(dir.join(format!("f{i}")), "").unwrap();
    }
    let path = zwiim_platform::paths::resolve(&dir).unwrap().to_string_lossy().into_owned();

    let (status, code, details) = h.err_details("workspace.add", json!({"path": path})).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "large_folder")
    );
    let details = details.expect("details");
    assert!(details["files"].as_u64().unwrap() > 5_000, "{details}");
    assert_eq!(details["at_least"], true);
    assert!(details["bytes"].is_u64());
    assert!(!dir.join(".git").exists() && !dir.join(".gitignore").exists());
    let list = h.ok("workspace.list", json!({})).await;
    assert_eq!(list.as_array().unwrap().len(), 2, "nothing registered");

    let added = h
        .ok("workspace.add", json!({"path": path, "allow_large": true}))
        .await;
    assert_eq!(added["is_git_repo"], true);
    assert_eq!(git_out(&dir, &["log", "--format=%s"]), "Initial Commit");
}

#[tokio::test]
async fn workspace_add_never_asks_for_a_folder_that_has_git() {
    let h = host(false).await;
    let dir = h._dir.path().join("bigrepo");
    std::fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    // With a commit: an unborn repository is measured (D12).
    git(&dir, &["commit", "-q", "--allow-empty", "-m", "mine"]);
    for i in 0..5_001 {
        std::fs::write(dir.join(format!("f{i}")), "").unwrap();
    }
    let path = zwiim_platform::paths::resolve(&dir).unwrap().to_string_lossy().into_owned();
    let added = h.ok("workspace.add", json!({"path": path})).await;
    assert_eq!(added["is_git_repo"], true);
    assert!(!dir.join(".gitignore").exists());
}

/// A repository on `trunk` with no commit yet and one file in it.
fn unborn_repository(h: &Host, name: &str) -> std::path::PathBuf {
    let folder = h._dir.path().join(name);
    std::fs::create_dir(&folder).unwrap();
    git(&folder, &["init", "-q", "-b", "trunk"]);
    std::fs::write(folder.join("a.txt"), "a").unwrap();
    zwiim_platform::paths::resolve(&folder).unwrap()
}

#[tokio::test]
async fn workspace_inspect_reads_an_unborn_repository() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let folder = unborn_repository(&h, "fresh");
    let v = h.ok("workspace.inspect", json!({ "path": folder })).await;
    assert_eq!(v["git"], "no_origin");
    assert_eq!(v["branch"], "trunk");
    assert_eq!(v["first_commit"]["files"], 1);
    assert_eq!(v["first_commit"]["large"], false);
    assert_eq!(v["github"]["available"], true);
    assert!(
        !folder.join(".gitignore").exists(),
        "inspect touches nothing"
    );
}

#[tokio::test]
async fn workspace_add_measures_an_unborn_repository() {
    let h = host(false).await;
    let folder = unborn_repository(&h, "bigfresh");
    for i in 0..5_001 {
        std::fs::write(folder.join(format!("f{i}")), "").unwrap();
    }
    let (status, code, details) = h
        .err_details("workspace.add", json!({ "path": folder }))
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "large_folder")
    );
    assert_eq!(details.expect("details")["at_least"], true);
    assert!(!folder.join(".gitignore").exists());
    assert_eq!(out(&folder, &["rev-parse", "-q", "--verify", "HEAD"]), "");
    let list = h.ok("workspace.list", json!({})).await;
    assert_eq!(list.as_array().unwrap().len(), 2, "nothing registered");
}

#[tokio::test]
async fn workspace_add_commits_an_unborn_repository() {
    let h = host(false).await;
    let folder = unborn_repository(&h, "fresh");
    let added = h.ok("workspace.add", json!({ "path": folder })).await;
    assert_eq!(added["is_git_repo"], true);
    assert_eq!(
        git_out(&folder, &["log", "--format=%s", "trunk"]),
        "Initial Commit"
    );
    assert_eq!(git_out(&folder, &["branch", "--show-current"]), "trunk");
    assert_eq!(
        git_out(&folder, &["ls-tree", "-r", "--name-only", "HEAD"]),
        ".gitignore\na.txt"
    );
    assert_eq!(out(&folder, &["remote"]), "");
    // A worktree can be made from it now.
    h.ok(
        "workspace.create_worktree",
        json!({ "workspace_id": added["workspace_id"] }),
    )
    .await;
}

#[tokio::test]
async fn workspace_add_commits_and_publishes_an_unborn_repository() {
    let h = host_with_gh(false, Some(SIGNED_IN_GH)).await;
    let folder = unborn_repository(&h, "fresh");
    std::fs::write(folder.join(".env"), "SECRET=1").unwrap();
    h.ok(
        "workspace.add",
        json!({ "path": folder, "publish": { "owner": "octo", "name": "fresh" } }),
    )
    .await;
    assert_eq!(
        git_out(&folder, &["log", "--format=%s", "trunk"]),
        "Initial Commit"
    );
    assert_eq!(out(&folder, &["remote"]), "origin");
    assert_eq!(
        out(&folder, &["log", "-1", "--format=%ae"]),
        "42+octo@users.noreply.github.com"
    );
    assert_eq!(
        out(&h.bare, &["log", "--format=%s", "trunk"]),
        "Initial Commit"
    );
    let pushed = out(&h.bare, &["ls-tree", "-r", "--name-only", "trunk"]);
    assert_eq!(pushed.lines().collect::<Vec<_>>(), [".gitignore", "a.txt"]);
}

#[tokio::test]
async fn workspace_add_failed_publish_restores_an_unborn_repository() {
    // gh adds `origin` and pushes with `-u` before it fails.
    let gh = SIGNED_IN_GH.replace(
        "push -q -u origin HEAD;;",
        "push -q -u origin HEAD; echo 'GraphQL: Something went wrong' >&2; exit 1;;",
    );
    let h = host_with_gh(false, Some(&gh)).await;
    let folder = unborn_repository(&h, "fresh");
    git(&folder, &["add", "a.txt"]);
    std::fs::write(folder.join(".git/zwiim-sentinel"), "mine").unwrap();
    let exclude = std::fs::read(folder.join(".git/info/exclude")).ok();
    let (_status, code, _details) = h
        .err_details(
            "workspace.add",
            json!({ "path": folder, "publish": { "owner": "octo", "name": "fresh" } }),
        )
        .await;
    assert_eq!(code, "publish_failed");
    assert_eq!(out(&folder, &["rev-parse", "-q", "--verify", "HEAD"]), "");
    assert_eq!(out(&folder, &["symbolic-ref", "HEAD"]), "refs/heads/trunk");
    assert_eq!(out(&folder, &["diff", "--cached", "--name-only"]), "a.txt");
    assert_eq!(
        std::fs::read_to_string(folder.join(".git/zwiim-sentinel")).unwrap(),
        "mine"
    );
    assert!(!folder.join(".gitignore").exists());
    assert_eq!(out(&folder, &["remote"]), "");
    assert_eq!(
        out(
            &folder,
            &["config", "--local", "--get-regexp", "^branch\\."]
        ),
        ""
    );
    assert_eq!(
        std::fs::read(folder.join(".git/info/exclude")).ok(),
        exclude
    );
    assert_eq!(out(&folder, &["config", "--local", "user.email"]), "");
    let list = h.ok("workspace.list", json!({})).await;
    assert!(!list.to_string().contains("\"fresh\""), "{list}");
}

#[tokio::test]
async fn workspace_add_registers_an_orphan_branch_without_a_commit() {
    let h = host(false).await;
    let folder = h._dir.path().join("pages");
    std::fs::create_dir(&folder).unwrap();
    git(&folder, &["init", "-q", "-b", "main"]);
    git(&folder, &["commit", "-q", "--allow-empty", "-m", "base"]);
    git(&folder, &["checkout", "-q", "--orphan", "gh-pages"]);
    std::fs::write(folder.join("a.txt"), "a").unwrap();
    let added = h.ok("workspace.add", json!({ "path": folder })).await;
    assert_eq!(added["is_git_repo"], true);
    assert_eq!(git_out(&folder, &["log", "--all", "--format=%s"]), "base");
    assert_eq!(out(&folder, &["rev-parse", "-q", "--verify", "HEAD"]), "");
    assert!(!folder.join(".gitignore").exists());
}

#[tokio::test]
async fn workspace_add_redoes_an_init_the_host_stopped_in() {
    let h = host(false).await;
    let dir = h._dir.path().join("half");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("a.txt"), "mine").unwrap();
    // A Host stopped after `git init` and the basic `.gitignore`.
    std::fs::create_dir(dir.join(".git")).unwrap();
    std::fs::write(dir.join(".git/zwiim-init"), "gitignore\n").unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    std::fs::write(dir.join(".gitignore"), ".env\n").unwrap();
    let path = zwiim_platform::paths::resolve(&dir).unwrap().to_string_lossy().into_owned();

    let added = h.ok("workspace.add", json!({"path": path})).await;
    assert_eq!(added["is_git_repo"], true);
    assert_eq!(git_out(&dir, &["log", "--format=%s"]), "Initial Commit");
    assert_eq!(
        git_out(&dir, &["ls-tree", "-r", "--name-only", "HEAD"]),
        ".gitignore\na.txt"
    );
    assert!(!dir.join(".git/zwiim-init").exists());
}

// The folder is locked with Unix permissions.
#[cfg(unix)]
#[tokio::test]
async fn workspace_add_that_cannot_init_registers_nothing() {
    use std::os::unix::fs::PermissionsExt;
    // Root writes through 0o555, so the init would not fail.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let h = host(false).await;
    let dir = h._dir.path().join("locked");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("keep.txt"), "mine").unwrap();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    let path = zwiim_platform::paths::resolve(&dir).unwrap().to_string_lossy().into_owned();

    let got = h.err("workspace.add", json!({"path": path})).await;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        got,
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            "repository_init_failed".into()
        )
    );
    assert!(!dir.join(".git").exists());
    assert_eq!(
        std::fs::read_to_string(dir.join("keep.txt")).unwrap(),
        "mine"
    );
    let list = h.ok("workspace.list", json!({})).await;
    assert_eq!(list.as_array().unwrap().len(), 2, "nothing registered");
}

#[tokio::test]
async fn workspace_browse_refuses_bad_segments() {
    let h = host(false).await;
    for path in [
        json!([".."]),
        json!(["."]),
        json!([""]),
        json!(["/etc"]),
        json!([".ssh"]),
    ] {
        assert_eq!(
            h.err("workspace.browse", json!({ "path": path })).await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{path}"
        );
    }
    assert_eq!(
        h.err("workspace.browse", json!({})).await.1,
        "invalid_request"
    );
}

#[tokio::test]
async fn workspace_create_folder_refuses_bad_names_and_parents() {
    // Only refusals here: a good request writes in the real home folder.
    // `workspace_browse` tests the create itself against a temp home.
    let h = host(false).await;
    for body in [
        json!({"path": [], "name": ".."}),
        json!({"path": [], "name": ".hidden"}),
        json!({"path": [], "name": "a/b"}),
        json!({"path": [], "name": "/Users/x"}),
        json!({"path": [], "name": ""}),
        json!({"path": [".."], "name": "new"}),
        json!({"path": ["/etc"], "name": "new"}),
        json!({"path": [".ssh"], "name": "new"}),
    ] {
        assert_eq!(
            h.err("workspace.create_folder", body.clone()).await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{body}"
        );
    }
    for body in [
        json!({"path": []}),
        json!({"name": "new"}),
        json!({"path": "/Users/x", "name": "new"}),
        json!({"path": [], "name": "new", "absolute": "/tmp"}),
    ] {
        assert_eq!(
            h.err("workspace.create_folder", body.clone()).await.1,
            "invalid_request",
            "{body}"
        );
    }
}

#[tokio::test]
async fn a_plain_folder_is_a_full_workspace_without_git() {
    let h = host(false).await;
    let plain = h._dir.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    let plain = zwiim_platform::paths::resolve(&plain).unwrap().to_string_lossy().into_owned();

    // Registered before repositories were made on add (or skipped as large).
    let id = crate::db::test_helpers::seed_folder(&h.state.db, &plain).await;
    let wid = crate::workspace::workspace_id_of(&h.state.db.conn, id)
        .await
        .unwrap()
        .unwrap();
    let list = h.ok("workspace.list", json!({})).await;
    let listed = |id: &str| {
        list.as_array()
            .unwrap()
            .iter()
            .find(|w| w["workspace_id"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!(listed(&wid)["is_git_repo"], false);
    assert_eq!(listed(&h.workspace_id)["is_git_repo"], true);
    assert_eq!(listed(&h.workspace_id)["branch"], "main");

    // Files: create, read, write, list.
    h.ok(
        "files.create",
        json!({"workspace_id": wid, "path": "", "name": "notes.md", "kind": "file"}),
    )
    .await;
    let read = h
        .ok(
            "files.read",
            json!({"workspace_id": wid, "path": "notes.md"}),
        )
        .await;
    h.ok(
        "files.write",
        json!({"workspace_id": wid, "path": "notes.md", "content": "hi\n", "etag": read["etag"]}),
    )
    .await;
    assert_eq!(
        h.ok(
            "files.read",
            json!({"workspace_id": wid, "path": "notes.md"})
        )
        .await["content"],
        "hi\n"
    );
    let tree = h.ok("workspace.tree", json!({"workspace_id": wid})).await;
    assert!(tree.to_string().contains("\"notes.md\""), "{tree}");

    // A terminal never starts in a root workspace, plain or git.
    assert_eq!(
        h.err(
            "terminal.spawn",
            json!({"workspace_id": wid, "shell": "/bin/sh"})
        )
        .await,
        (StatusCode::CONFLICT, "root_workspace".into())
    );

    // Git features say so, in Zwiim's shape.
    for (op, body) in [
        ("workspace.create_worktree", json!({"workspace_id": wid})),
        ("git.branches", json!({"workspace_id": wid})),
        ("git.status", json!({"workspace_id": wid})),
        ("git.diff", json!({"workspace_id": wid})),
        ("git.log", json!({"workspace_id": wid, "limit": 5})),
        (
            "git.pr_merge",
            json!({"workspace_id": wid, "number": 1, "head_sha": "abc"}),
        ),
        (
            "git.pr_auto_merge",
            json!({"workspace_id": wid, "number": 1, "enabled": false}),
        ),
    ] {
        assert_eq!(
            h.err(op, body).await,
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                "not_a_git_repository".into()
            ),
            "{op}"
        );
    }
    assert_eq!(
        h.ok("workspace.list", json!({}))
            .await
            .as_array()
            .unwrap()
            .len(),
        3,
        "no worktree made"
    );
}

#[tokio::test]
async fn a_terminal_starts_in_the_worktree_never_the_root() {
    let h = host(false).await;

    let tid = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": h.wt_workspace_id, "shell": "/bin/sh"}),
        )
        .await["terminal_id"]
        .as_str()
        .unwrap()
        .to_string();
    // The worktree's folder name only: responses never carry a host path.
    h.ok(
        "terminal.write",
        json!({"terminal_id": tid, "data": "echo \"zw:$(basename \"$PWD\")\"\n"}),
    )
    .await;
    let wt_name = std::path::Path::new(&h.wt)
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let mut seen = false;
    for _ in 0..50 {
        let snap = h.ok("terminal.snapshot", json!({"terminal_id": tid})).await;
        if snap["data"]
            .as_str()
            .unwrap_or_default()
            .contains(&format!("zw:{wt_name}"))
        {
            seen = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    h.ok("terminal.kill", json!({"terminal_id": tid})).await;
    assert!(seen, "pwd never printed the worktree's folder");
}

#[tokio::test]
async fn session_list_and_history_use_public_ids_only() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();

    assert_eq!(
        h.ok("session.list", json!({"workspace_id": wid})).await,
        json!([])
    );
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let list = h.ok("session.list", json!({"workspace_id": wid})).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["session_id"], sid.as_str());
    assert_eq!(list[0]["workspace_id"], wid.as_str());
    assert_eq!(list[0]["agent"], "claude_code");
    assert_eq!(list[0]["live"], false);

    // Attaching an agent flips `live`; the session keeps its id.
    let (live_sid, _rx) = h.live_session().await;
    let list = h
        .ok(
            "session.list",
            json!({"workspace_id": h.wt_workspace_id.clone()}),
        )
        .await;
    let live = list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["session_id"] == live_sid.as_str())
        .unwrap();
    assert_eq!(live["live"], true);

    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(history["session_id"], sid.as_str());
    assert!(history["turns"].is_array());

    assert_eq!(
        h.err("session.list", json!({"workspace_id": "nope"})).await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    assert_eq!(
        h.err("session.history", json!({"session_id": "nope"}))
            .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    assert_eq!(
        h.err(
            "session.history",
            json!({"session_id": sid, "conversation_id": conv})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
}

#[tokio::test]
async fn session_history_carries_the_history_generation() {
    let h = host(false).await;
    // No agent attached: there is no live generation to report.
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let idle = session_id_of(&h.state, conv).await;
    let history = h.ok("session.history", json!({"session_id": idle})).await;
    assert!(history["history_generation"].is_null(), "{history}");

    // Live: the same generation the session's snapshot carries, and a new
    // one once a turn completes.
    let (sid, _rx) = h.live_session().await;
    let live = h.state.connection_manager.get_state(CONN).await.unwrap();
    let snap_gen = live.read().await.to_snapshot().history_generation;
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(history["history_generation"].as_u64(), Some(snap_gen));

    h.emit(AcpEvent::TurnComplete {
        session_id: "agent-native".into(),
        stop_reason: "end_turn".into(),
        agent_type: "claude_code".into(),
    })
    .await;
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert!(history["history_generation"].as_u64().unwrap() > snap_gen);
}

/// Save a can't-reach turn of `blocks` on session `sid`.
async fn save_unreachable_turn(h: &Host, sid: &str, blocks: Vec<PromptInputBlock>) {
    let row = crate::session::resolve(&h.state.db.conn, sid)
        .await
        .unwrap();
    crate::db::service::conversation_service::set_unreachable_turn(
        &h.state.db.conn,
        row.id,
        Some(&crate::session_retry::UnreachableTurn {
            message: "Can't reach the agent's server.".into(),
            blocks,
        }),
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn session_retry_over_http() {
    let h = host(false).await;
    assert_eq!(
        h.err("session.retry", json!({"session_id": "nope"}))
            .await
            .1,
        "not_found"
    );

    let (sid, mut rx) = h.live_session().await;
    assert_eq!(
        h.err("session.retry", json!({"session_id": sid})).await,
        (StatusCode::CONFLICT, "nothing_to_retry".into())
    );

    let blocks = vec![PromptInputBlock::Text { text: "hi".into() }];
    save_unreachable_turn(&h, &sid, blocks.clone()).await;
    let retried = h.ok("session.retry", json!({"session_id": sid})).await;
    assert_eq!(retried, json!({"session_id": sid}));
    match rx.recv().await {
        Some(ConnectionCommand::Prompt { blocks: sent, .. }) => assert_eq!(sent, blocks),
        _ => panic!("the saved turn reaches the agent"),
    }
    // Sent, so the record is gone.
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert!(history["last_error"].is_null(), "{history}");
}

/// The op's refusals over HTTP. Its success path starts an agent, which only
/// the orchestration tests can fake (`session_retry::tests`).
#[tokio::test]
async fn session_retry_in_new_chat_over_http() {
    let h = host(false).await;
    assert_eq!(
        h.err("session.retry_in_new_chat", json!({"session_id": "nope"}))
            .await
            .1,
        "not_found"
    );

    let (sid, _rx) = h.live_session().await;
    assert_eq!(
        h.err("session.retry_in_new_chat", json!({"session_id": sid}))
            .await,
        (StatusCode::CONFLICT, "nothing_to_retry".into())
    );

    save_unreachable_turn(&h, &sid, vec![PromptInputBlock::Text { text: "hi".into() }]).await;
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    st.write().await.turn_in_flight = true;
    assert_eq!(
        h.err("session.retry_in_new_chat", json!({"session_id": sid}))
            .await
            .1,
        "turn_in_progress"
    );

    // A session in a repository's root workspace has no worktree to start in.
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let root_sid = session_id_of(&h.state, conv).await;
    save_unreachable_turn(
        &h,
        &root_sid,
        vec![PromptInputBlock::Text { text: "hi".into() }],
    )
    .await;
    assert_eq!(
        h.err("session.retry_in_new_chat", json!({"session_id": root_sid}))
            .await
            .1,
        "root_workspace"
    );
}

#[tokio::test]
async fn history_carries_saved_last_error() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert!(
        history.get("last_error").is_some_and(Value::is_null),
        "no record reads as null: {history}"
    );

    save_unreachable_turn(&h, &sid, vec![PromptInputBlock::Text { text: "hi".into() }]).await;
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(
        history["last_error"],
        json!({"message": "Can't reach the agent's server.", "code": "agent_unreachable"})
    );
    assert_no_internal_keys(&history);
}

/// The newest saved plan comes back in history, titles relativized like the
/// live `agent.progress`. A plan saved as running with no turn running was
/// cut short by a Host that stopped, so it reads as interrupted.
#[tokio::test]
async fn history_carries_saved_plan() {
    use crate::acp::progress::{ProgressStep, StepStatus};
    use crate::session_plans::{PlanRecord, PlanState};

    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert!(
        history.get("progress").is_some_and(Value::is_null),
        "no plan reads as null: {history}"
    );

    let root = crate::session::workspace_dir(&h.state.db.conn, &sid)
        .await
        .expect("workspace dir");
    let record = PlanRecord {
        v: 1,
        plan_id: "7d0f9a3c-0000-4000-8000-000000000001".into(),
        session_id: sid.clone(),
        agent: AgentType::Codex,
        revision: 3,
        state: PlanState::Running,
        steps: vec![
            ProgressStep {
                title: format!("Edit {root}/src/main.rs"),
                status: StepStatus::Completed,
            },
            ProgressStep {
                title: "Run tests".into(),
                status: StepStatus::InProgress,
            },
        ],
        created_at_ms: 1,
        updated_at_ms: 2,
    };
    crate::session_plans::save(std::path::Path::new(&root), &record)
        .await
        .unwrap();

    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(
        history["progress"],
        json!({
            "plan_id": record.plan_id,
            "state": "interrupted",
            "agent": "codex",
            "steps": [
                {"title": "Edit src/main.rs", "status": "completed"},
                {"title": "Run tests", "status": "in_progress"},
            ],
            "total": 2,
            "completed": 1,
            "resumable": true,
        })
    );
    assert_no_internal_keys(&history);
}

/// A stopped plan with steps left reads as resumable; once a new session
/// takes it over, history says which one and the plan is no longer offered.
#[tokio::test]
async fn history_reports_resumable_and_continued_in() {
    use crate::acp::progress::{ProgressStep, StepStatus};
    use crate::session_plans::{ContinuedIn, PlanRecord, PlanState};

    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let next = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let next_sid = session_id_of(&h.state, next).await;
    let root = crate::session::workspace_dir(&h.state.db.conn, &sid)
        .await
        .expect("workspace dir");
    let root = std::path::Path::new(&root);
    let record = PlanRecord {
        v: 1,
        plan_id: "7d0f9a3c-0000-4000-8000-000000000003".into(),
        session_id: sid.clone(),
        agent: AgentType::Codex,
        revision: 3,
        state: PlanState::Interrupted,
        steps: vec![
            ProgressStep {
                title: "Edit".into(),
                status: StepStatus::Completed,
            },
            ProgressStep {
                title: "Run tests".into(),
                status: StepStatus::Pending,
            },
        ],
        created_at_ms: 1,
        updated_at_ms: 2,
    };
    crate::session_plans::save(root, &record).await.unwrap();

    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(history["progress"]["resumable"], json!(true));
    assert!(history["continued_in"].is_null());

    crate::session_plans::save_continued_in(
        root,
        &sid,
        &ContinuedIn {
            session_id: next_sid.clone(),
            plan_id: record.plan_id.clone(),
        },
    )
    .await
    .unwrap();
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(history["progress"]["resumable"], json!(false));
    assert_eq!(history["continued_in"], json!({"session_id": next_sid}));
    assert_no_internal_keys(&history);
}

/// The op's refusals over HTTP, and the link history reports. Its success
/// path starts an agent, which only the orchestration tests can fake
/// (`session_continue::tests`).
#[tokio::test]
async fn session_continue_plan_over_http() {
    use crate::acp::progress::{ProgressStep, StepStatus};
    use crate::session_plans::{PlanLink, PlanRecord, PlanState};

    let unfinished = |sid: &str| PlanRecord {
        v: 1,
        plan_id: "7d0f9a3c-0000-4000-8000-000000000002".into(),
        session_id: sid.to_string(),
        agent: AgentType::ClaudeCode,
        revision: 2,
        state: PlanState::Interrupted,
        steps: vec![ProgressStep {
            title: "Run tests".into(),
            status: StepStatus::Pending,
        }],
        created_at_ms: 1,
        updated_at_ms: 2,
    };
    let h = host(false).await;
    assert_eq!(
        h.err("session.continue_plan", json!({"session_id": "nope"}))
            .await
            .1,
        "not_found"
    );

    let (sid, _rx) = h.live_session().await;
    assert_eq!(
        h.err("session.continue_plan", json!({"session_id": sid}))
            .await,
        (StatusCode::CONFLICT, "nothing_to_continue".into())
    );
    assert_eq!(
        h.err(
            "session.continue_plan",
            json!({"session_id": sid, "agent": "nope"})
        )
        .await
        .1,
        "invalid_request"
    );

    let root = crate::session::workspace_dir(&h.state.db.conn, &sid)
        .await
        .expect("workspace dir");
    let root = std::path::Path::new(&root);
    crate::session_plans::save(root, &unfinished(&sid))
        .await
        .unwrap();
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    st.write().await.turn_in_flight = true;
    assert_eq!(
        h.err("session.continue_plan", json!({"session_id": sid}))
            .await
            .1,
        "turn_in_progress"
    );

    // A session in a repository's root workspace has no worktree to start in.
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let root_sid = session_id_of(&h.state, conv).await;
    let root_dir = crate::session::workspace_dir(&h.state.db.conn, &root_sid)
        .await
        .expect("workspace dir");
    crate::session_plans::save(std::path::Path::new(&root_dir), &unfinished(&root_sid))
        .await
        .unwrap();
    assert_eq!(
        h.err("session.continue_plan", json!({"session_id": root_sid}))
            .await
            .1,
        "root_workspace"
    );

    // History names the plan a session continues.
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert!(history.get("continues").is_some_and(Value::is_null));
    let link = PlanLink {
        session_id: root_sid.clone(),
        plan_id: "7d0f9a3c-0000-4000-8000-000000000002".into(),
        agent: Some(AgentType::Codex),
        completed: 1,
        total: 3,
        title: Some("Fix the leak".into()),
    };
    crate::session_plans::save_link(root, &sid, &link)
        .await
        .unwrap();
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(
        history["continues"],
        json!({
            "session_id": root_sid,
            "plan_id": link.plan_id,
            "agent": "codex",
            "completed": 1,
            "total": 3,
            "title": "Fix the leak",
        })
    );
    assert_no_internal_keys(&history);
}

/// Taking a plan over changes the old session (its panel stops offering
/// Continue), so every device is told. The success path starts an agent,
/// which this harness cannot fake, so this drives the two steps the handler
/// takes after the new session exists: the old session's bump and the
/// announcement.
#[tokio::test]
async fn continue_emits_session_changed_for_old_session() {
    let h = host(true).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let (mut ws, _) = h.feed().await;

    crate::db::service::conversation_service::touch(&h.state.db.conn, conv)
        .await
        .unwrap();
    crate::protocol::http::announce_session_changed(&h.state, conv).await;
    let changed = event_is("session.changed", |p| {
        p["session"]["session_id"] == sid.as_str()
    });
    h.host_event(&mut ws, "old session changed", &changed).await;
}

/// The new session is titled after it exists, so the handler announces it
/// again: the announcement reads the row when it is sent and carries the
/// "(continued)" title, not the one the session started with.
#[tokio::test]
async fn continue_announces_the_new_sessions_title() {
    let h = host(true).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let (mut ws, _) = h.feed().await;

    crate::db::service::conversation_service::update_title(
        &h.state.db.conn,
        conv,
        "Fix the leak (continued)".into(),
    )
    .await
    .unwrap();
    crate::protocol::http::announce_session_changed(&h.state, conv).await;
    let titled = event_is("session.changed", |p| {
        p["session"]["session_id"] == sid.as_str()
            && p["session"]["title"] == "Fix the leak (continued)"
    });
    h.host_event(&mut ws, "new session titled", &titled).await;
}

/// `session.retry_in_new_chat` and `session.continue_plan` announce the old
/// and the new session together, so every device's list shows the new title
/// and where the old chat's plan went. The success path starts an agent,
/// which this harness cannot fake, so this drives the announcement the
/// handlers make once the new session exists.
#[tokio::test]
async fn announcing_two_sessions_tells_every_device_about_both() {
    let h = host(true).await;
    let old = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let old_sid = session_id_of(&h.state, old).await;
    let new = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let new_sid = session_id_of(&h.state, new).await;
    let (mut ws, _) = h.feed().await;

    // The feed only tells devices about a session whose listing changed.
    crate::db::service::conversation_service::touch(&h.state.db.conn, old)
        .await
        .unwrap();
    crate::db::service::conversation_service::update_title(
        &h.state.db.conn,
        new,
        "Fix the leak (continued)".into(),
    )
    .await
    .unwrap();
    crate::protocol::http::announce_sessions_changed(
        &h.state,
        &[old_sid.as_str(), new_sid.as_str()],
    )
    .await;

    // Both arrive, in whichever order the list is sorted.
    let seen = std::cell::RefCell::new(std::collections::HashSet::new());
    let both = event_is("session.changed", |p| {
        let id = p["session"]["session_id"].as_str().unwrap().to_string();
        seen.borrow_mut().insert(id);
        seen.borrow().contains(&old_sid) && seen.borrow().contains(&new_sid)
    });
    h.host_event(&mut ws, "both sessions changed", &both).await;
}

/// The saved message is the agent's own text, kept raw; history scrubs it
/// like the live `agent.error` does, so a host path or a refused key never
/// reaches a client.
#[tokio::test]
async fn history_scrubs_saved_last_error() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let sid = session_id_of(&h.state, conv).await;
    let raw = "Key sk-proj-abcdefgh1234 refused, see /Users/alice/.codex/config.toml";
    crate::db::service::conversation_service::set_unreachable_turn(
        &h.state.db.conn,
        conv,
        Some(&crate::session_retry::UnreachableTurn {
            message: raw.into(),
            blocks: vec![PromptInputBlock::Text { text: "hi".into() }],
        }),
    )
    .await
    .unwrap();

    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(
        history["last_error"]["message"],
        "Key <redacted> refused, see <path>"
    );
    let stored = crate::db::service::conversation_service::unreachable_turn(&h.state.db.conn, conv)
        .await
        .unwrap()
        .expect("record");
    assert_eq!(stored.message, raw, "the stored text stays raw");
}

#[tokio::test]
async fn session_revert_speaks_zwiim_only() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;

    // Every user turn says whether it can be reverted; none here can.
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    for turn in history["turns"].as_array().unwrap() {
        if turn["role"] == "user" {
            assert_eq!(turn["revertible"], false, "{turn}");
        }
    }

    let revert = |turn_id: &str, files: bool, chat: bool| json!({"session_id": sid, "turn_id": turn_id, "files": files, "chat": chat});
    assert_eq!(
        h.err("session.revert", revert("turn-404", true, true))
            .await,
        (StatusCode::CONFLICT, "checkpoint_unavailable".into())
    );
    assert_eq!(
        h.err("session.revert", revert("turn-404", false, false))
            .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "session.revert",
            json!({"session_id": "nope", "turn_id": "t", "files": true, "chat": false})
        )
        .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    assert_eq!(
        h.err(
            "session.revert",
            json!({"session_id": sid, "turn_id": "t", "files": true, "chat": false, "ordinal": 1})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
    assert_eq!(
        h.err("session.revert", json!({"session_id": sid, "turn_id": "t"}))
            .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
}

/// The op's refusals over HTTP. Its success path starts an agent, which only
/// the orchestration tests can fake (`session_fork::tests`).
#[tokio::test]
async fn session_fork_speaks_zwiim_only() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let fork = |session_id: &str, target: &str| json!({"session_id": session_id, "turn_id": "turn-404", "target": target});
    assert_eq!(
        h.err("session.fork", fork(&sid, "current")).await,
        (StatusCode::CONFLICT, "fork_unavailable".into())
    );
    assert_eq!(
        h.err("session.fork", fork(&sid, "new_worktree")).await,
        (StatusCode::CONFLICT, "fork_unavailable".into())
    );
    // A `worktree` fork names its worktree, and only a free session takes one.
    assert_eq!(
        h.err("session.fork", fork(&sid, "worktree")).await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "session.fork",
            json!({"session_id": sid, "turn_id": "turn-404", "target": "current", "workspace_id": "w"})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "session.fork",
            json!({"session_id": sid, "turn_id": "turn-404", "target": "worktree", "workspace_id": "w"})
        )
        .await,
        (StatusCode::CONFLICT, "fork_unavailable".into())
    );
    assert_eq!(
        h.err("session.fork", fork("nope", "current")).await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    assert_eq!(
        h.err("session.fork", fork(&sid, "elsewhere")).await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
    assert_eq!(
        h.err(
            "session.fork",
            json!({"session_id": sid, "turn_id": "t", "target": "current", "ordinal": 1})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
}

#[tokio::test]
async fn transcript_remove_speaks_zwiim_only() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;

    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert!(history["pending_transcript"].is_null(), "{history}");
    h.ok("session.transcript_remove", json!({"session_id": sid}))
        .await;
    assert_eq!(
        h.err("session.transcript_remove", json!({"session_id": "nope"}))
            .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
}

/// The chip lives in `session.history`, which devices reread on `session.changed`,
/// and the feed only sends that for a summary that differs.
#[tokio::test]
async fn transcript_remove_tells_every_device() {
    use sea_orm::{ActiveModelTrait, Set};

    let h = host(true).await;
    let source = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let source = session_id_of(&h.state, source).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    crate::db::entities::session_fork::ActiveModel {
        session_id: Set(sid.clone()),
        source_session_id: Set(source),
        source_turn_id: Set("turn-1".into()),
        created_at: Set(chrono::Utc::now()),
        pending_transcript: Set(Some("/nowhere/Transcript of Old work.md".into())),
        transcript_sent: Set(false),
        notice_owed: Set(false),
        pending_options: Set(None),
        worktree_files: Set(None),
    }
    .insert(&h.state.db.conn)
    .await
    .unwrap();
    let (mut ws, _) = h.feed().await;

    h.ok("session.transcript_remove", json!({"session_id": sid}))
        .await;
    let changed = event_is("session.changed", |p| {
        p["session"]["session_id"] == sid.as_str()
    });
    h.host_event(&mut ws, "transcript taken back", &changed)
        .await;
}

/// A fork waiting for its first message moves to another agent, for every
/// device; any other session keeps its own.
#[tokio::test]
async fn set_agent_moves_only_an_unsent_fork() {
    use sea_orm::{ActiveModelTrait, Set};

    let h = host(true).await;
    let source = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let source = session_id_of(&h.state, source).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    assert_eq!(
        h.err(
            "session.set_agent",
            json!({"session_id": source, "agent": "codex"})
        )
        .await,
        (StatusCode::CONFLICT, "agent_fixed".into())
    );
    crate::db::entities::session_fork::ActiveModel {
        session_id: Set(sid.clone()),
        source_session_id: Set(source),
        source_turn_id: Set("turn-1".into()),
        created_at: Set(chrono::Utc::now()),
        pending_transcript: Set(Some("/nowhere/Transcript of Old work.md".into())),
        transcript_sent: Set(false),
        notice_owed: Set(false),
        pending_options: Set(None),
        worktree_files: Set(None),
    }
    .insert(&h.state.db.conn)
    .await
    .unwrap();
    let (mut ws, _) = h.feed().await;

    let moved = h
        .ok(
            "session.set_agent",
            json!({"session_id": sid, "agent": "codex"}),
        )
        .await;
    assert_eq!(moved["session_id"], sid.as_str());
    let changed = event_is("session.changed", |p| {
        p["session"]["session_id"] == sid.as_str() && p["session"]["agent"] == "codex"
    });
    h.host_event(&mut ws, "fork moved to codex", &changed).await;
}

#[tokio::test]
async fn history_names_the_session_a_fork_came_from() {
    use sea_orm::{ActiveModelTrait, Set};

    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let source = session_id_of(&h.state, conv).await;
    crate::db::service::conversation_service::update_title(
        &h.state.db.conn,
        conv,
        "Fix the leak".into(),
    )
    .await
    .unwrap();
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;

    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert!(history["forked_from"].is_null(), "{history}");

    crate::db::entities::session_fork::ActiveModel {
        session_id: Set(sid.clone()),
        source_session_id: Set(source.clone()),
        source_turn_id: Set("turn-1".into()),
        created_at: Set(chrono::Utc::now()),
        pending_transcript: Set(None),
        transcript_sent: Set(false),
        notice_owed: Set(false),
        pending_options: Set(None),
        worktree_files: Set(None),
    }
    .insert(&h.state.db.conn)
    .await
    .unwrap();
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(
        history["forked_from"],
        json!({"session_id": source, "title": "Fix the leak"})
    );

    // A source that is gone keeps its id, for a client to say so, and no title.
    h.ok("session.delete", json!({"session_id": source})).await;
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert_eq!(
        history["forked_from"],
        json!({"session_id": source, "title": null})
    );
}

#[tokio::test]
async fn sessions_and_terminals_never_start_in_a_root() {
    let h = host(false).await;
    assert_eq!(
        h.err(
            "session.start",
            json!({"workspace_id": h.workspace_id, "agent": "claude_code", "blocks": [{"type": "text", "text": "hi"}]})
        )
        .await,
        (StatusCode::CONFLICT, "root_workspace".into())
    );
    assert_eq!(
        h.err("terminal.spawn", json!({"workspace_id": h.workspace_id}))
            .await,
        (StatusCode::CONFLICT, "root_workspace".into())
    );
    assert!(h
        .ok("terminal.list", json!({}))
        .await
        .as_array()
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_session_that_ran_in_a_root_cannot_continue_there() {
    let h = host(false).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    assert_eq!(
        h.err(
            "session.send",
            json!({"session_id": sid, "blocks": [{"type": "text", "text": "hi"}]})
        )
        .await,
        (StatusCode::CONFLICT, "root_workspace".into())
    );
}

#[tokio::test]
async fn workspace_files_git_resolve_workspace_id_only() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();

    let hello = h.ok("host.hello", json!({})).await;
    assert_eq!(hello["protocol"], "zwiim/1");
    assert!(hello["host_id"].as_str().is_some_and(|s| !s.is_empty()));

    let list = h.ok("workspace.list", json!({})).await;
    assert_eq!(list[0]["workspace_id"], wid.as_str());

    let open = h.ok("workspace.open", json!({"workspace_id": wid})).await;
    assert_eq!(open["workspace_id"], wid.as_str());
    assert_eq!(open["kind"], "root");
    assert!(open.get("path").is_none());

    let created = h
        .ok(
            "files.create",
            json!({"workspace_id": wid, "path": "", "name": "src", "kind": "dir"}),
        )
        .await;
    assert_eq!(created["path"], "src");
    h.ok(
        "files.create",
        json!({"workspace_id": wid, "path": "src", "name": "a.txt", "kind": "file"}),
    )
    .await;
    let read = h
        .ok(
            "files.read",
            json!({"workspace_id": wid, "path": "src/a.txt"}),
        )
        .await;
    assert_eq!(read["path"], "src/a.txt");
    let saved = h
        .ok(
            "files.write",
            json!({"workspace_id": wid, "path": "src/a.txt", "content": "hello\n", "etag": read["etag"]}),
        )
        .await;
    assert_ne!(saved["etag"], read["etag"]);
    let stale = h
        .call(
            "files.write",
            json!({"workspace_id": wid, "path": "src/a.txt", "content": "x", "etag": read["etag"]}),
        )
        .await;
    assert!(!stale.0.is_success(), "stale etag must be refused");
    assert_eq!(stale.0, StatusCode::CONFLICT, "{}", stale.1);
    assert_eq!(stale.1["error"]["code"], "file_changed", "{}", stale.1);
    assert_eq!(
        h.ok(
            "files.read",
            json!({"workspace_id": wid, "path": "src/a.txt"})
        )
        .await["content"],
        "hello\n"
    );

    let tree = h.ok("workspace.tree", json!({"workspace_id": wid})).await;
    assert!(tree.to_string().contains("\"src/a.txt\""), "{tree}");
    let sub = h
        .ok(
            "workspace.tree",
            json!({"workspace_id": wid, "path": "src"}),
        )
        .await;
    assert_eq!(sub[0]["path"], "src/a.txt");
    assert_eq!(
        h.err(
            "workspace.tree",
            json!({"workspace_id": wid, "path": "../"})
        )
        .await
        .1,
        "invalid_input"
    );

    let status = h
        .ok(
            "git.status",
            json!({"workspace_id": wid, "show_all_untracked": true}),
        )
        .await;
    assert!(status.to_string().contains("src/a.txt"), "{status}");
    let commit = h
        .ok(
            "git.commit",
            json!({"workspace_id": wid, "message": "add a", "files": ["src/a.txt"]}),
        )
        .await;
    assert_eq!(commit["committed_files"], 1);
    let log = h
        .ok("git.log", json!({"workspace_id": wid, "limit": 5}))
        .await;
    assert_eq!(log["entries"][0]["message"], "add a");

    // Every workspace op resolves `workspace_id`, never a raw folder id.
    for op in [
        "workspace.open",
        "workspace.tree",
        "git.status",
        "git.log",
        "terminal.spawn",
    ] {
        assert_eq!(
            h.err(op, json!({"workspace_id": h.folder_id.to_string()}))
                .await
                .1,
            "not_found",
            "{op}"
        );
    }
    assert_eq!(
        h.err("files.read", json!({"workspace_id": "nope", "path": "a"}))
            .await
            .1,
        "not_found"
    );
    assert_eq!(
        h.err(
            "git.commit",
            json!({"workspace_id": "nope", "message": "m", "files": []})
        )
        .await
        .1,
        "not_found"
    );
}

#[tokio::test]
async fn git_discard_removes_a_staged_file_before_the_first_commit() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let root = std::path::Path::new(&h.root);
    // No commit yet: HEAD names a branch that does not exist.
    git(root, &["update-ref", "-d", "refs/heads/main"]);
    std::fs::write(root.join("added.txt"), "new\n").unwrap();
    git(root, &["add", "added.txt"]);
    std::fs::write(root.join("edited.txt"), "staged\n").unwrap();
    git(root, &["add", "edited.txt"]);
    std::fs::write(root.join("edited.txt"), "unstaged\n").unwrap();

    for file in ["added.txt", "edited.txt"] {
        assert_eq!(
            h.ok("git.discard", json!({"workspace_id": wid, "file": file}))
                .await,
            json!({"discarded": true}),
            "{file}"
        );
        assert!(!root.join(file).exists(), "{file}");
    }
    let status = std::process::Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(root)
        .output()
        .unwrap();
    assert_eq!(String::from_utf8_lossy(&status.stdout), "");
}

#[tokio::test]
async fn git_discard_drops_one_files_uncommitted_changes() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let root = std::path::Path::new(&h.root);
    let read = |f: &str| std::fs::read_to_string(root.join(f)).ok();
    std::fs::write(root.join("kept.txt"), "base\n").unwrap();
    std::fs::write(root.join("gone.txt"), "base\n").unwrap();
    std::fs::create_dir(root.join("dir")).unwrap();
    std::fs::write(root.join("dir/in.txt"), "base\n").unwrap();
    git(root, &["add", "."]);
    git(root, &["commit", "-q", "-m", "files"]);

    // Staged and unstaged edits, a deletion, an untracked and a staged new file.
    std::fs::write(root.join("kept.txt"), "staged\n").unwrap();
    git(root, &["add", "kept.txt"]);
    std::fs::write(root.join("kept.txt"), "unstaged\n").unwrap();
    std::fs::remove_file(root.join("gone.txt")).unwrap();
    std::fs::write(root.join("new.txt"), "new\n").unwrap();
    std::fs::write(root.join("staged.txt"), "new\n").unwrap();
    git(root, &["add", "staged.txt"]);
    std::fs::write(root.join("dir/in.txt"), "edited\n").unwrap();

    for file in ["kept.txt", "gone.txt", "new.txt", "staged.txt"] {
        assert_eq!(
            h.ok("git.discard", json!({"workspace_id": wid, "file": file}))
                .await,
            json!({"discarded": true}),
            "{file}"
        );
    }
    assert_eq!(read("kept.txt").as_deref(), Some("base\n"));
    assert_eq!(read("gone.txt").as_deref(), Some("base\n"));
    assert_eq!(read("new.txt"), None);
    assert_eq!(read("staged.txt"), None);

    // Nothing uncommitted is left to discard.
    assert_eq!(
        h.ok("git.discard", json!({"workspace_id": wid, "file": "kept.txt"}))
            .await,
        json!({"discarded": false})
    );
    // A folder, or a path out of the workspace, is refused and changes nothing.
    for file in ["dir", "../x", ""] {
        assert_eq!(
            h.err("git.discard", json!({"workspace_id": wid, "file": file}))
                .await
                .1,
            "invalid_input",
            "{file:?}"
        );
    }
    assert_eq!(read("dir/in.txt").as_deref(), Some("edited\n"));
    assert_eq!(
        h.ok(
            "git.status",
            json!({"workspace_id": wid, "show_all_untracked": true})
        )
        .await,
        json!([{"status": "M", "file": "dir/in.txt"}])
    );
}

#[tokio::test]
async fn pull_request_ops_answer_in_zwiim_shape() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    // The default branch has no pull request to follow.
    assert_eq!(
        h.ok("git.pr", json!({"workspace_id": wid})).await,
        json!({"pr": null, "error": null})
    );
    assert_eq!(
        h.ok("git.pr", json!({"workspace_id": wid, "refresh": true}))
            .await,
        json!({"pr": null, "error": null})
    );
    assert_eq!(
        h.err("git.pr", json!({"workspace_id": "nope"})).await.1,
        "not_found"
    );
    // A merge names the head it was reviewed at.
    assert_eq!(
        h.err("git.pr_merge", json!({"workspace_id": wid, "number": 1}))
            .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
    assert_eq!(
        h.err(
            "git.pr_merge",
            json!({"workspace_id": wid, "number": 1, "head_sha": " "})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "git.pr_merge",
            json!({"workspace_id": wid, "number": 1, "head_sha": "a", "method": "fast_forward"})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
    // `admin` is a yes or no, nothing else.
    assert_eq!(
        h.err(
            "git.pr_merge",
            json!({"workspace_id": wid, "number": 1, "head_sha": "a", "admin": "yes"})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
    // Auto-merge says on or off, and turning it on names the head.
    assert_eq!(
        h.err(
            "git.pr_auto_merge",
            json!({"workspace_id": wid, "number": 1})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
    assert_eq!(
        h.err(
            "git.pr_auto_merge",
            json!({"workspace_id": wid, "number": 1, "enabled": true})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "git.pr_auto_merge",
            json!({"workspace_id": "nope", "number": 1, "enabled": false})
        )
        .await
        .1,
        "not_found"
    );
}

#[test]
fn git_errors_keep_their_codes_and_never_gh_s_words() {
    use crate::git_harness::{GitError, GitErrorCode::*};
    let cases = [
        (NotMergeable, StatusCode::CONFLICT, "not_mergeable"),
        (PrChanged, StatusCode::CONFLICT, "pr_changed"),
        (
            AutoMergeDisabled,
            StatusCode::CONFLICT,
            "auto_merge_disabled",
        ),
        (
            GhUnavailable,
            StatusCode::UNPROCESSABLE_ENTITY,
            "gh_unavailable",
        ),
        (
            GhUnauthenticated,
            StatusCode::UNPROCESSABLE_ENTITY,
            "gh_unauthenticated",
        ),
        (Network, StatusCode::BAD_GATEWAY, "github_unreachable"),
        (Timeout, StatusCode::BAD_GATEWAY, "github_unreachable"),
        (NotFound, StatusCode::NOT_FOUND, "not_found"),
        (NoWorkspace, StatusCode::NOT_FOUND, "not_found"),
        (WorkspaceRemoved, StatusCode::GONE, "workspace_removed"),
        (Failed, StatusCode::INTERNAL_SERVER_ERROR, "internal"),
    ];
    for (code, status, wire) in cases {
        let err = ZwiimError::from(
            GitError::new(code, "Pull request #3 cannot be merged: Merge conflicts")
                .with_detail("gh: secret ghp_abc123 at /Users/me/repo"),
        );
        assert_eq!((err.status, err.code), (status, wire), "{code:?}");
        assert!(!err.message.contains("ghp_") && !err.message.contains("/Users"));
    }
    let err = ZwiimError::from(GitError::new(
        NotMergeable,
        "Pull request #3 cannot be merged: Merge conflicts",
    ));
    assert_eq!(
        err.details,
        Some(json!({"reason": "Pull request #3 cannot be merged: Merge conflicts"}))
    );
}

#[tokio::test]
async fn terminal_operations_are_addressed_by_terminal_id() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let spawned = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": wid, "shell": "/bin/sh"}),
        )
        .await;
    let tid = spawned["terminal_id"].as_str().unwrap().to_string();
    assert_eq!(spawned.as_object().unwrap().len(), 1);

    let list = h.ok("terminal.list", json!({})).await;
    assert!(list
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["terminal_id"] == tid.as_str() && t["workspace_id"] == wid.as_str()));

    h.ok(
        "terminal.resize",
        json!({"terminal_id": tid, "cols": 100, "rows": 30}),
    )
    .await;
    h.ok(
        "terminal.write",
        json!({"terminal_id": tid, "data": "echo zw-$((40+2))\n"}),
    )
    .await;
    let mut seen = false;
    for _ in 0..50 {
        let snap = h.ok("terminal.snapshot", json!({"terminal_id": tid})).await;
        if snap["data"].as_str().unwrap_or_default().contains("zw-42") {
            assert_eq!(snap["alive"], true);
            seen = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(seen, "terminal output never appeared");

    h.ok("terminal.kill", json!({"terminal_id": tid})).await;
    for op in ["terminal.kill", "terminal.write"] {
        let body = json!({"terminal_id": tid, "data": "x"});
        let body = if op == "terminal.kill" {
            json!({"terminal_id": tid})
        } else {
            body
        };
        assert_eq!(h.err(op, body).await.1, "not_found", "{op}");
    }
}

#[tokio::test]
async fn session_operations_over_http() {
    let h = host(false).await;

    assert_eq!(
        h.err("session.start", json!({"workspace_id": "nope", "agent": "claude_code", "blocks": [{"type": "text", "text": "hi"}]})).await.1,
        "not_found"
    );
    assert_eq!(
        h.err(
            "session.send",
            json!({"session_id": "nope", "blocks": [{"type": "text", "text": "hi"}]})
        )
        .await
        .1,
        "not_found"
    );

    // An idle session: cancel is a no-op, nothing is pending to answer.
    let idle_conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let idle = session_id_of(&h.state, idle_conv).await;
    h.ok("session.cancel", json!({"session_id": idle})).await;
    assert_eq!(
        h.err("session.respond", json!({"session_id": idle, "request_id": "r", "kind": "permission", "answer": {"option_id": "a"}})).await,
        (StatusCode::CONFLICT, "session_not_live".into())
    );

    // A live session: send, respond, cancel reach its agent.
    let (sid, mut rx) = h.live_session().await;
    let sent = h
        .ok("session.send", json!({"session_id": sid, "blocks": [{"type": "text", "text": "hi"}], "client_message_id": "m1"}))
        .await;
    assert_eq!(sent, json!({"session_id": sid}));
    assert!(matches!(
        rx.recv().await,
        Some(ConnectionCommand::Prompt { .. })
    ));
    assert_eq!(
        h.err(
            "session.send",
            json!({"session_id": sid, "blocks": [{"type": "text", "text": "again"}]})
        )
        .await,
        (StatusCode::CONFLICT, "turn_in_progress".into())
    );

    h.emit(AcpEvent::PermissionRequest {
        request_id: "perm-1".into(),
        tool_call: json!({"toolCallId": "tc-1", "title": "Run ls"}),
        options: vec![PermissionOptionInfo {
            option_id: "allow".into(),
            name: "Allow".into(),
            kind: "allow_once".into(),
            meta: None,
        }],
        queued: 0,
    })
    .await;
    assert_eq!(
        h.err("session.respond", json!({"session_id": sid, "request_id": "perm-2", "kind": "permission", "answer": {"option_id": "allow"}})).await.1,
        "not_found"
    );
    h.ok("session.respond", json!({"session_id": sid, "request_id": "perm-1", "kind": "permission", "answer": {"option_id": "allow"}}))
        .await;
    match rx.recv().await {
        Some(ConnectionCommand::RespondPermission {
            request_id,
            option_id,
        }) => {
            assert_eq!(
                (request_id.as_str(), option_id.as_str()),
                ("perm-1", "allow")
            );
        }
        _ => panic!("expected RespondPermission"),
    }

    h.ok("session.cancel", json!({"session_id": sid})).await;
    assert!(matches!(rx.recv().await, Some(ConnectionCommand::Cancel)));

    // Delete: refused mid-turn; an idle session goes, and stays gone.
    assert_eq!(
        h.err("session.delete", json!({"session_id": sid})).await,
        (StatusCode::CONFLICT, "turn_in_progress".into())
    );
    let tab = |id: &str, session_id: &str| crate::browser::store::TabRecord {
        id: id.into(),
        owner: crate::browser::store::TabOwner::Session {
            session_id: session_id.into(),
        },
        url: "http://localhost:5173/".into(),
        title: String::new(),
        position: 0,
        discarded: true,
    };
    crate::browser::store::insert(&h.state.db.conn, &tab("t-idle", &idle))
        .await
        .unwrap();
    crate::browser::store::insert(&h.state.db.conn, &tab("t-other", &sid))
        .await
        .unwrap();
    h.ok("session.delete", json!({"session_id": idle})).await;
    // Its browser tabs go with it; other sessions' stay.
    let tabs = crate::browser::store::load(&h.state.db.conn).await.unwrap();
    assert_eq!(
        tabs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
        vec!["t-other"]
    );
    let listed = h
        .ok(
            "session.list",
            json!({"workspace_id": h.wt_workspace_id.clone()}),
        )
        .await;
    assert!(listed
        .as_array()
        .unwrap()
        .iter()
        .all(|s| s["session_id"] != idle.as_str()));
    assert!(listed
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["session_id"] == sid.as_str()));
    assert_eq!(
        h.err("session.delete", json!({"session_id": idle})).await.1,
        "not_found"
    );
    assert_eq!(
        h.err("session.history", json!({"session_id": idle}))
            .await
            .1,
        "not_found"
    );
}

#[tokio::test]
async fn session_stop_over_http() {
    let h = host(false).await;

    // A session with no agent is already stopped.
    let idle_conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let idle = session_id_of(&h.state, idle_conv).await;
    assert_eq!(
        h.ok("session.stop", json!({"session_id": idle})).await,
        json!({})
    );
    assert_eq!(
        h.err("session.stop", json!({"session_id": "nope"})).await.1,
        "not_found"
    );

    // Mid-turn, a permission waiting: the agent is told to cancel, ends its
    // turn, and is then disconnected.
    let (sid, mut rx) = h.live_session().await;
    h.ok(
        "session.send",
        json!({"session_id": sid, "blocks": [{"type": "text", "text": "hi"}]}),
    )
    .await;
    assert!(matches!(
        rx.recv().await,
        Some(ConnectionCommand::Prompt { .. })
    ));
    h.emit(AcpEvent::PermissionRequest {
        request_id: "perm-1".into(),
        tool_call: json!({"toolCallId": "tc-1", "title": "Run ls"}),
        options: vec![],
        queued: 0,
    })
    .await;
    let (state, emitter) = h
        .state
        .connection_manager
        .get_state_and_emitter(CONN)
        .await
        .unwrap();
    let agent = tokio::spawn(async move {
        let mut seen = Vec::new();
        while let Some(cmd) = rx.recv().await {
            match cmd {
                ConnectionCommand::Cancel => {
                    seen.push("cancel");
                    emit_with_state(
                        &state,
                        &emitter,
                        AcpEvent::TurnComplete {
                            session_id: "native".into(),
                            stop_reason: "cancelled".into(),
                            agent_type: "claude_code".into(),
                        },
                    )
                    .await;
                }
                ConnectionCommand::Disconnect => {
                    seen.push("disconnect");
                    return seen;
                }
                _ => seen.push("other"),
            }
        }
        seen
    });
    h.ok("session.stop", json!({"session_id": sid})).await;
    assert_eq!(agent.await.unwrap(), ["cancel", "disconnect"]);

    // The session and its transcript stay; it is no longer live.
    let list = h
        .ok(
            "session.list",
            json!({"workspace_id": h.wt_workspace_id.clone()}),
        )
        .await;
    let row = list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["session_id"] == sid.as_str())
        .expect("kept");
    assert_eq!(row["live"], false);
    let history = h.ok("session.history", json!({"session_id": sid})).await;
    assert!(history["turns"].is_array());
    assert_eq!(
        h.err("session.respond", json!({"session_id": sid, "request_id": "perm-1", "kind": "permission", "answer": {"option_id": "allow"}})).await.1,
        "session_not_live"
    );
}

fn keys(v: &Value) -> Vec<String> {
    let mut k: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
    k.sort();
    k
}

#[tokio::test]
async fn worktree_create_diff_and_guarded_removal() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let text = |s: &str| json!([{"type": "text", "text": s}]);

    // Create: the host picks branch and path; only public fields come back,
    // and how fetching the base went (nothing to fetch: no remote).
    let mut wt = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    assert_eq!(
        keys(&wt),
        [
            "alias",
            "base_branch",
            "base_commit",
            "branch",
            "checkout_kept",
            "display_path",
            "fetch",
            "is_git_repo",
            "kind",
            "name",
            "parent_workspace_id",
            "removed",
            "workspace_id"
        ]
    );
    assert_eq!(wt["fetch"], json!({"status": "skipped"}));
    wt.as_object_mut().unwrap().remove("fetch");
    assert_eq!(wt["display_path"], Value::Null);
    assert_eq!(wt["is_git_repo"], true);
    let wt_id = wt["workspace_id"].as_str().unwrap().to_string();
    let branch = wt["branch"].as_str().unwrap().to_string();
    assert_eq!(
        (wt["kind"].clone(), wt["removed"].clone()),
        (json!("worktree"), json!(false))
    );
    assert_eq!(wt["parent_workspace_id"], wid.as_str());
    // A city the host chose: one plain word, nothing for clients to parse.
    assert!(
        !branch.is_empty() && branch.bytes().all(|b| b.is_ascii_lowercase()),
        "{branch}"
    );
    assert_eq!(wt["base_branch"], "main");
    assert_eq!(wt["base_commit"].as_str().unwrap().len(), 40);
    let listed = h.ok("workspace.list", json!({})).await;
    assert!(listed.as_array().unwrap().iter().any(|w| w == &wt));

    // The base is a branch the host lists; anything else is refused.
    let bases = h.ok("git.branches", json!({"workspace_id": wid})).await;
    assert_eq!(keys(&bases), ["committed_at", "default", "local", "remote"]);
    assert_eq!(bases["default"], "main");
    assert!(bases["committed_at"]["main"].is_string());
    assert!(bases["local"].as_array().unwrap().contains(&json!("main")));
    let from_main = h
        .ok(
            "workspace.create_worktree",
            json!({"workspace_id": wid, "base": "main"}),
        )
        .await;
    assert_eq!(from_main["base_branch"], "main");
    assert_eq!(from_main["base_commit"], wt["base_commit"]);
    assert_eq!(
        h.err(
            "workspace.create_worktree",
            json!({"workspace_id": wid, "base": "HEAD~1"})
        )
        .await
        .1,
        "invalid_input"
    );

    // Setup can be skipped; a branch and a pull request don't mix.
    h.ok(
        "workspace.create_worktree",
        json!({"workspace_id": wid, "run_setup": false}),
    )
    .await;
    assert_eq!(
        h.err(
            "workspace.create_worktree",
            json!({"workspace_id": wid, "base": "main", "from_pr": 7})
        )
        .await
        .1,
        "invalid_input"
    );
    // Only a worktree's branch is pushed, never the repository folder's.
    assert_eq!(
        h.err("git.push", json!({"workspace_id": wid})).await.1,
        "invalid_input"
    );
    // The number is a number, never a string a flag could hide in.
    assert_eq!(
        h.err(
            "workspace.create_worktree",
            json!({"workspace_id": wid, "from_pr": "--repo=evil/x"})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );

    // The client never names a path or branch, and only roots have worktrees.
    for (op, body) in [
        (
            "workspace.create_worktree",
            json!({"workspace_id": wid, "path": "/tmp/x"}),
        ),
        (
            "workspace.create_worktree",
            json!({"workspace_id": wid, "branch": "main"}),
        ),
        (
            "workspace.remove_worktree",
            json!({"workspace_id": wt_id, "path": "/tmp/x"}),
        ),
        ("git.diff", json!({"workspace_id": wt_id, "base": "HEAD~1"})),
    ] {
        assert_eq!(
            h.err(op, body).await,
            (StatusCode::BAD_REQUEST, "invalid_request".into()),
            "{op}"
        );
    }
    assert_eq!(
        h.err("workspace.create_worktree", json!({"workspace_id": wt_id}))
            .await
            .1,
        "invalid_input"
    );
    assert_eq!(
        h.err(
            "workspace.create_worktree",
            json!({"workspace_id": h.folder_id.to_string()})
        )
        .await
        .1,
        "not_found"
    );
    assert_eq!(
        h.err("workspace.remove_worktree", json!({"workspace_id": wid}))
            .await
            .1,
        "invalid_input"
    );

    // Diff: an untracked file in the worktree is an added file; the root is untouched.
    let empty = h.ok("git.diff", json!({"workspace_id": wt_id})).await;
    assert_eq!(
        empty,
        json!({"base_commit": wt["base_commit"], "files": [], "truncated": false})
    );
    h.ok(
        "files.create",
        json!({"workspace_id": wt_id, "path": "", "name": "new.txt", "kind": "file"}),
    )
    .await;
    let read = h
        .ok(
            "files.read",
            json!({"workspace_id": wt_id, "path": "new.txt"}),
        )
        .await;
    h.ok(
        "files.write",
        json!({"workspace_id": wt_id, "path": "new.txt", "content": "one\ntwo\n", "etag": read["etag"]}),
    )
    .await;
    let d = h.ok("git.diff", json!({"workspace_id": wt_id})).await;
    assert_eq!(
        d["files"],
        json!([{"path": "new.txt", "change": "added", "additions": 2, "deletions": 0,
                "binary": false, "too_large": false, "untracked": true}])
    );
    let one = h
        .ok(
            "git.diff",
            json!({"workspace_id": wt_id, "file": "new.txt"}),
        )
        .await;
    assert!(one["patch"].as_str().unwrap().contains("+two"), "{one}");
    assert_eq!(
        h.err(
            "git.diff",
            json!({"workspace_id": wt_id, "file": "missing.txt"})
        )
        .await
        .1,
        "not_found"
    );
    assert_eq!(
        h.ok("git.diff", json!({"workspace_id": wid})).await["files"],
        json!([])
    );
    assert!(!std::path::Path::new(&h.root).join("new.txt").exists());

    // Busy: an agent at work blocks removal, even forced; an open terminal never does.
    let row = crate::workspace::resolve(&h.state.db.conn, &wt_id)
        .await
        .unwrap();
    let conv = seed_conversation(&h.state.db, row.id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let _rx = h
        .state
        .connection_manager
        .insert_test_connection_live(
            CONN,
            AgentType::ClaudeCode,
            Some(row.path.clone().into()),
            h.state.emitter.clone(),
        )
        .await;
    h.state
        .connection_manager
        .get_state(CONN)
        .await
        .unwrap()
        .write()
        .await
        .conversation_id = Some(conv);
    h.state
        .connection_manager
        .get_state(CONN)
        .await
        .unwrap()
        .write()
        .await
        .turn_in_flight = true;
    let tid = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": wt_id, "shell": "/bin/sh"}),
        )
        .await["terminal_id"]
        .clone();
    for force in [false, true] {
        assert_eq!(
            h.err_details(
                "workspace.remove_worktree",
                json!({"workspace_id": wt_id, "force": force})
            )
            .await,
            (
                StatusCode::CONFLICT,
                "workspace_busy".into(),
                Some(json!({"live_sessions": 1, "terminals": 0, "session_ids": [sid]}))
            ),
            "force={force}"
        );
    }
    h.ok("session.stop", json!({"session_id": sid})).await;
    let terminal_ids = |list: Value| -> Vec<Value> {
        list.as_array()
            .unwrap()
            .iter()
            .map(|t| t["terminal_id"].clone())
            .collect()
    };

    // Dirty: refused without force, discarded with it; the branch stays.
    // A refused removal leaves the terminal running; a removal kills it.
    assert_eq!(
        h.err_details("workspace.remove_worktree", json!({"workspace_id": wt_id}))
            .await,
        (
            StatusCode::CONFLICT,
            "workspace_dirty".into(),
            Some(json!({"changes": 1}))
        )
    );
    assert!(terminal_ids(h.ok("terminal.list", json!({})).await).contains(&tid));
    // Forced, it discards only what the person was shown.
    assert_eq!(
        h.err_details(
            "workspace.remove_worktree",
            json!({"workspace_id": wt_id, "force": true, "discard": ["not-this.txt"]})
        )
        .await,
        (
            StatusCode::CONFLICT,
            "workspace_dirty".into(),
            Some(json!({"changes": 1}))
        )
    );
    let removed = h
        .ok(
            "workspace.remove_worktree",
            json!({"workspace_id": wt_id, "force": true}),
        )
        .await;
    assert_eq!(
        removed,
        json!({
            "workspace_id": wt_id,
            "parent_workspace_id": wid,
            "kept_sessions": 1,
            "branch": branch,
            "branch_deleted": false,
            "branch_kept_reason": null,
            "checkout_kept": false,
        })
    );
    assert!(!terminal_ids(h.ok("terminal.list", json!({})).await).contains(&tid));
    assert!(!std::path::Path::new(&row.path).exists());
    let branches = std::process::Command::new("git")
        .args(["branch", "--list", &branch])
        .current_dir(&h.root)
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&branches.stdout).contains(&branch));

    // Removed: still listed and readable, never runnable, never moved to the root.
    let listed = h.ok("workspace.list", json!({})).await;
    let gone = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["workspace_id"] == wt_id.as_str())
        .expect("removed worktree with sessions stays listed");
    assert_eq!(
        (gone["removed"].clone(), gone["branch"].clone()),
        (json!(true), Value::Null)
    );
    let sessions = h.ok("session.list", json!({"workspace_id": wt_id})).await;
    assert_eq!(sessions[0]["session_id"], sid.as_str());
    assert_eq!(sessions[0]["workspace_id"], wt_id.as_str());
    assert_eq!(
        h.ok("session.list", json!({"workspace_id": wid})).await,
        json!([])
    );
    h.ok("session.history", json!({"session_id": sid})).await;
    for (op, body) in [
        (
            "session.send",
            json!({"session_id": sid, "blocks": text("hi")}),
        ),
        (
            "session.start",
            json!({"workspace_id": wt_id, "agent": "claude_code", "blocks": text("hi")}),
        ),
        ("terminal.spawn", json!({"workspace_id": wt_id})),
        ("workspace.open", json!({"workspace_id": wt_id})),
        (
            "files.read",
            json!({"workspace_id": wt_id, "path": "new.txt"}),
        ),
        ("git.diff", json!({"workspace_id": wt_id})),
        ("workspace.remove_worktree", json!({"workspace_id": wt_id})),
    ] {
        assert_eq!(
            h.err(op, body).await,
            (StatusCode::GONE, "workspace_removed".into()),
            "{op}"
        );
    }
    assert!(h.state.connection_manager.get_state(CONN).await.is_none());
}

/// `workspace.list`'s entry for `workspace_id`, if listed.
async fn listed(h: &Host, workspace_id: &str) -> Option<Value> {
    h.ok("workspace.list", json!({}))
        .await
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["workspace_id"] == workspace_id)
        .cloned()
}

#[tokio::test]
async fn remove_worktree_follows_the_archive_setting() {
    let h = host(false).await;
    let wt_id = h.wt_workspace_id.clone();
    h.ok(
        "settings.update",
        json!({"values": {"git.archive_deletes_checkout": false}}),
    )
    .await;
    let draft = std::path::Path::new(&h.wt).join("draft.txt");
    std::fs::write(&draft, "x").unwrap();

    // Hidden: no dirty refusal, every file kept, still listed.
    let removed = h
        .ok("workspace.remove_worktree", json!({"workspace_id": wt_id}))
        .await;
    assert_eq!(removed["checkout_kept"], true);
    assert_eq!(std::fs::read_to_string(&draft).unwrap(), "x");
    let hidden = listed(&h, &wt_id).await.expect("listed");
    assert_eq!((&hidden["removed"], &hidden["checkout_kept"]), (&json!(true), &json!(true)));

    // Hiding it again is refused; deleting it is asked for.
    assert_eq!(
        h.err("workspace.remove_worktree", json!({"workspace_id": wt_id}))
            .await
            .1,
        "invalid_input"
    );
    let deleted = h
        .ok(
            "workspace.remove_worktree",
            json!({"workspace_id": wt_id, "keep_checkout": false, "force": true}),
        )
        .await;
    assert_eq!(deleted["checkout_kept"], false);
    assert!(!std::path::Path::new(&h.wt).exists());
    assert!(listed(&h, &wt_id).await.is_none());
}

#[tokio::test]
async fn keep_checkout_overrides_the_setting() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();

    // The setting unset deletes; `keep_checkout` hides.
    let removed = h
        .ok(
            "workspace.remove_worktree",
            json!({"workspace_id": h.wt_workspace_id, "keep_checkout": true}),
        )
        .await;
    assert_eq!(removed["checkout_kept"], true);
    assert!(std::path::Path::new(&h.wt).exists());

    // The setting off hides; `keep_checkout: false` deletes.
    h.ok(
        "settings.update",
        json!({"values": {"git.archive_deletes_checkout": false}}),
    )
    .await;
    let made = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let removed = h
        .ok(
            "workspace.remove_worktree",
            json!({"workspace_id": made["workspace_id"], "keep_checkout": false}),
        )
        .await;
    assert_eq!(removed["checkout_kept"], false);
    assert!(listed(&h, made["workspace_id"].as_str().unwrap()).await.is_none());
}

#[tokio::test]
async fn restore_worktree_brings_a_hidden_one_back() {
    let h = host(false).await;
    let wt_id = h.wt_workspace_id.clone();
    h.ok(
        "workspace.remove_worktree",
        json!({"workspace_id": wt_id, "keep_checkout": true}),
    )
    .await;

    // Same id, live again, listed as such.
    let restored = h
        .ok("workspace.restore_worktree", json!({"workspace_id": wt_id}))
        .await;
    assert_eq!(restored["workspace_id"], json!(wt_id));
    assert_eq!((&restored["removed"], &restored["checkout_kept"]), (&json!(false), &json!(false)));
    let live = listed(&h, &wt_id).await.expect("listed");
    assert_eq!((&live["removed"], &live["checkout_kept"]), (&json!(false), &json!(false)));

    // Restoring a live one is refused; so is a field the op doesn't take.
    assert_eq!(
        h.err("workspace.restore_worktree", json!({"workspace_id": wt_id}))
            .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "workspace.restore_worktree",
            json!({"workspace_id": wt_id, "force": true})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
}

#[tokio::test]
async fn removing_a_repository_hides_its_worktrees_when_set() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let made = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let made_id = made["workspace_id"].as_str().unwrap().to_string();
    h.ok(
        "settings.update",
        json!({"values": {"git.archive_deletes_checkout": false}}),
    )
    .await;
    // One already hidden stays as it is.
    h.ok("workspace.remove_worktree", json!({"workspace_id": made_id}))
        .await;
    let draft = std::path::Path::new(&h.wt).join("draft.txt");
    std::fs::write(&draft, "x").unwrap();

    // Uncommitted changes don't refuse it: nothing is lost.
    let removed = h
        .ok("workspace.remove", json!({"workspace_id": wid}))
        .await;
    assert_eq!(
        removed,
        json!({"workspace_id": wid, "archived_worktrees": [h.wt_workspace_id], "deleted_worktrees": []})
    );
    assert_eq!(std::fs::read_to_string(&draft).unwrap(), "x");
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    let made_path = crate::db::entities::folder::Entity::find()
        .filter(crate::db::entities::folder::Column::WorkspaceId.eq(made_id.as_str()))
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap()
        .path;
    assert!(std::path::Path::new(&made_path).join(".git").exists());
}

#[tokio::test]
async fn removing_a_repository_deletes_hidden_worktrees_only_when_asked() {
    // An older client sends no `keep_checkout`: the setting (unset deletes)
    // decides for the live worktrees, and a hidden one stays as it is.
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let made = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let made_id = made["workspace_id"].as_str().unwrap().to_string();
    h.ok(
        "workspace.remove_worktree",
        json!({"workspace_id": made_id, "keep_checkout": true}),
    )
    .await;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    let made_path = crate::db::entities::folder::Entity::find()
        .filter(crate::db::entities::folder::Column::WorkspaceId.eq(made_id.as_str()))
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap()
        .path;
    let removed = h
        .ok("workspace.remove", json!({"workspace_id": wid, "force": true}))
        .await;
    assert_eq!(removed["deleted_worktrees"], json!([]));
    assert!(!std::path::Path::new(&h.wt).exists());
    assert!(std::path::Path::new(&made_path).join(".git").exists());
}

#[tokio::test]
async fn removing_a_repository_keep_checkout_overrides_the_setting() {
    async fn path_of(h: &Host, id: &str) -> String {
        use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
        crate::db::entities::folder::Entity::find()
            .filter(crate::db::entities::folder::Column::WorkspaceId.eq(id))
            .one(&h.state.db.conn)
            .await
            .unwrap()
            .unwrap()
            .path
    }

    // The setting unset deletes; `keep_checkout: true` hides, leaving a
    // hidden one as it is.
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let made = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let made_id = made["workspace_id"].as_str().unwrap().to_string();
    h.ok(
        "workspace.remove_worktree",
        json!({"workspace_id": made_id, "keep_checkout": true}),
    )
    .await;
    let removed = h
        .ok(
            "workspace.remove",
            json!({"workspace_id": wid, "keep_checkout": true}),
        )
        .await;
    assert_eq!(removed["deleted_worktrees"], json!([]));
    assert!(std::path::Path::new(&h.wt).join(".git").exists());
    assert!(std::path::Path::new(&path_of(&h, &made_id).await).join(".git").exists());

    // The setting off hides; `keep_checkout: false` deletes, the hidden ones
    // too.
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    h.ok(
        "settings.update",
        json!({"values": {"git.archive_deletes_checkout": false}}),
    )
    .await;
    let made = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let made_id = made["workspace_id"].as_str().unwrap().to_string();
    h.ok("workspace.remove_worktree", json!({"workspace_id": made_id}))
        .await;
    let made_path = path_of(&h, &made_id).await;
    let removed = h
        .ok(
            "workspace.remove",
            json!({"workspace_id": wid, "keep_checkout": false}),
        )
        .await;
    assert_eq!(
        removed,
        json!({
            "workspace_id": wid,
            "archived_worktrees": [h.wt_workspace_id],
            "deleted_worktrees": [made_id],
        })
    );
    assert!(!std::path::Path::new(&h.wt).exists());
    assert!(!std::path::Path::new(&made_path).exists());
    assert!(std::path::Path::new(&h.root).join(".git").exists());
}

#[tokio::test]
async fn workspace_remove_archives_its_worktrees_and_re_add_revives_it() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let made = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let made_id = made["workspace_id"].as_str().unwrap().to_string();
    let listed_ids = |list: Value| -> Vec<String> {
        list.as_array()
            .unwrap()
            .iter()
            .map(|w| w["workspace_id"].as_str().unwrap().to_string())
            .collect()
    };

    // Only a repository is removed this way; a worktree is archived.
    assert_eq!(
        h.err("workspace.remove", json!({"workspace_id": made_id}))
            .await
            .1,
        "invalid_input"
    );
    assert_eq!(
        h.err(
            "workspace.remove",
            json!({"workspace_id": wid, "path": "/tmp/x"})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );

    // Busy: an agent at work in the root refuses it, even forced.
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let _rx = h
        .state
        .connection_manager
        .insert_test_connection_live(
            CONN,
            AgentType::ClaudeCode,
            Some(h.root.clone().into()),
            h.state.emitter.clone(),
        )
        .await;
    h.state
        .connection_manager
        .get_state(CONN)
        .await
        .unwrap()
        .write()
        .await
        .conversation_id = Some(conv);
    h.state
        .connection_manager
        .get_state(CONN)
        .await
        .unwrap()
        .write()
        .await
        .turn_in_flight = true;
    for force in [false, true] {
        assert_eq!(
            h.err_details(
                "workspace.remove",
                json!({"workspace_id": wid, "force": force})
            )
            .await,
            (
                StatusCode::CONFLICT,
                "workspace_busy".into(),
                Some(json!({"live_sessions": 1, "terminals": 0, "session_ids": [sid]}))
            ),
            "force={force}"
        );
    }
    h.ok("session.stop", json!({"session_id": sid})).await;

    // Dirty: a change in any worktree refuses it before anything is archived.
    std::fs::write(std::path::Path::new(&h.wt).join("draft.txt"), "x").unwrap();
    assert_eq!(
        h.err_details("workspace.remove", json!({"workspace_id": wid}))
            .await,
        (
            StatusCode::CONFLICT,
            "workspace_dirty".into(),
            Some(json!({"changes": 1}))
        )
    );
    let live = listed_ids(h.ok("workspace.list", json!({})).await);
    for id in [&wid, &h.wt_workspace_id, &made_id] {
        assert!(live.contains(id), "{id} still live");
    }

    // Forced: every worktree archived, the root gone, its files untouched;
    // idle agents in the root and a worktree are stopped, a terminal killed.
    let mut _idle = Vec::new();
    for (id, dir) in [("conn-idle-root", &h.root), ("conn-idle-wt", &h.wt)] {
        let rx = h
            .state
            .connection_manager
            .insert_test_connection_live(
                id,
                AgentType::ClaudeCode,
                Some(dir.clone().into()),
                h.state.emitter.clone(),
            )
            .await;
        _idle.push(rx);
    }
    let tid = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": made_id, "shell": "/bin/sh"}),
        )
        .await["terminal_id"]
        .clone();
    let removed = h
        .ok(
            "workspace.remove",
            json!({"workspace_id": wid, "force": true}),
        )
        .await;
    assert_eq!(
        removed,
        json!({"workspace_id": wid, "archived_worktrees": [h.wt_workspace_id, made_id], "deleted_worktrees": []})
    );
    assert!(!h
        .ok("terminal.list", json!({}))
        .await
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["terminal_id"] == tid));
    for id in ["conn-idle-root", "conn-idle-wt"] {
        assert!(h.state.connection_manager.get_state(id).await.is_none(), "{id} stopped");
    }
    assert!(!std::path::Path::new(&h.wt).exists());
    assert!(std::path::Path::new(&h.root).join(".git").exists());
    let after = listed_ids(h.ok("workspace.list", json!({})).await);
    for id in [&wid, &h.wt_workspace_id, &made_id] {
        assert!(!after.contains(id), "{id} still listed");
    }
    assert_eq!(
        h.err("workspace.open", json!({"workspace_id": wid}))
            .await
            .1,
        "not_found"
    );

    // Added again: the same workspace, its sessions back with it.
    let again = h.ok("workspace.add", json!({"path": h.root.clone()})).await;
    assert_eq!(again["workspace_id"], wid.as_str());
    assert_eq!(again["kind"], "root");
    assert!(listed_ids(h.ok("workspace.list", json!({})).await).contains(&wid));
    let sessions = h.ok("session.list", json!({"workspace_id": wid})).await;
    assert_eq!(sessions[0]["session_id"], sid.as_str());
}

#[tokio::test]
async fn workspace_resolve_conflicts_refuses_before_sending() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let wt = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let wt_id = wt["workspace_id"].as_str().unwrap().to_string();

    let hello = h.ok("host.hello", json!({})).await;
    assert!(hello["capabilities"]
        .as_array()
        .is_some_and(|c| c.iter().any(|v| v == "workspace.resolve_conflicts")));

    // Only a worktree has a base to resolve against.
    assert_eq!(
        h.err(
            "workspace.resolve_conflicts",
            json!({"workspace_id": wid, "session_id": "nope"})
        )
        .await,
        (StatusCode::CONFLICT, "root_workspace".into())
    );
    assert_eq!(
        h.err(
            "workspace.resolve_conflicts",
            json!({"workspace_id": wt_id, "session_id": "nope"})
        )
        .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    for body in [
        json!({"workspace_id": wt_id}),
        json!({"workspace_id": wt_id, "session_id": "nope", "strategy": "squash"}),
        json!({"workspace_id": wt_id, "session_id": "nope", "text": "hi"}),
    ] {
        assert_eq!(
            h.err("workspace.resolve_conflicts", body).await,
            (StatusCode::BAD_REQUEST, "invalid_request".into())
        );
    }
}

#[tokio::test]
async fn workspace_continue_refuses_before_asking_github() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let mut wt = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    // Listed, a worktree is itself: the reply's `fetch` is about its making.
    wt.as_object_mut().unwrap().remove("fetch");
    let wt_id = wt["workspace_id"].as_str().unwrap().to_string();

    // Clients offer Continue only to a Host that serves it.
    let hello = h.ok("host.hello", json!({})).await;
    assert!(hello["capabilities"]
        .as_array()
        .is_some_and(|c| c.iter().any(|v| v == "workspace.continue")));

    // Only a worktree continues; the client names the pull request and
    // nothing else.
    assert_eq!(
        h.err(
            "workspace.continue",
            json!({"workspace_id": wid, "number": 1})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
    assert_eq!(
        h.err(
            "workspace.continue",
            json!({"workspace_id": h.folder_id.to_string(), "number": 1})
        )
        .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    for body in [
        json!({"workspace_id": wt_id}),
        json!({"workspace_id": wt_id, "number": 1, "branch": "main"}),
    ] {
        assert_eq!(
            h.err("workspace.continue", body).await,
            (StatusCode::BAD_REQUEST, "invalid_request".into())
        );
    }

    // Uncommitted work stays where it is.
    h.ok(
        "files.create",
        json!({"workspace_id": wt_id, "path": "", "name": "new.txt", "kind": "file"}),
    )
    .await;
    let (status, code, _) = h
        .err_details(
            "workspace.continue",
            json!({"workspace_id": wt_id, "number": 1}),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "workspace_dirty")
    );
    let after = h.ok("workspace.list", json!({})).await;
    assert!(after.as_array().unwrap().iter().any(|w| w == &wt));
}

// ─── WebSocket ───────────────────────────────────────────────────────────

#[tokio::test]
async fn ws_subscribe_snapshot_live_replay_and_epoch() {
    let h = host(true).await;
    let (sid, _rx) = h.live_session().await;
    h.emit(delta("before ")).await;

    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "a", "session_id": sid}))
        .await;
    let snap = recv(&mut ws).await;
    assert_eq!(snap["type"], "snapshot");
    assert_eq!(snap["session_id"], sid.as_str());
    let epoch = snap["epoch"].as_str().unwrap().to_string();
    let mut keys: Vec<_> = snap["snapshot"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    keys.sort();
    assert_eq!(
        keys,
        [
            "background",
            "commands",
            "delegation",
            "history_generation",
            "last_error",
            "live_message",
            "options",
            "pending_request",
            "pending_user_message",
            "progress",
            "reconnecting",
            "status",
            "tool_calls",
            "turn_usage",
            "usage"
        ]
    );
    let base = snap["event_seq"].as_u64().unwrap();

    // Live projection; internal-only events are not forwarded.
    h.emit(AcpEvent::SessionStarted {
        session_id: "agent-native".into(),
    })
    .await;
    h.emit(delta("hello")).await;
    let ev = recv(&mut ws).await;
    assert_eq!(ev["type"], "event");
    assert_eq!(ev["event"]["type"], "agent.message_delta");
    assert_eq!(ev["event"]["payload"], json!({"text": "hello"}));
    assert_eq!(ev["event"]["session_id"], sid.as_str());
    assert!(ev["event"]["seq"].as_u64().unwrap() > base);
    // The agent's context report streams live, as reported.
    h.emit(AcpEvent::UsageUpdate {
        used: Some(1_500),
        size: Some(200_000),
    })
    .await;
    let ev = recv(&mut ws).await;
    assert_eq!(ev["event"]["type"], "session.usage");
    assert_eq!(
        ev["event"]["payload"],
        json!({"used": 1_500, "size": 200_000})
    );
    ws.close().await;

    // Reconnect with a cursor on the same epoch → replay of the gap.
    h.emit(delta(" world")).await;
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "b", "session_id": sid, "since_seq": base, "epoch": epoch}))
        .await;
    let replay = recv(&mut ws).await;
    assert_eq!(replay["type"], "replay", "{replay}");
    assert_eq!(replay["epoch"], epoch.as_str());
    let texts: Vec<_> = replay["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["type"] == "agent.message_delta")
        .map(|e| e["payload"]["text"].clone())
        .collect();
    assert_eq!(texts, [json!("hello"), json!(" world")]);

    // Same cursor, wrong or missing epoch → snapshot.
    for extra in [json!({"epoch": "0000000000000000"}), json!({})] {
        let mut msg = json!({"op": "session.subscribe", "subscription_id": "c", "session_id": sid, "since_seq": base});
        msg.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        ws.send_json(&msg).await;
        let f = recv(&mut ws).await;
        assert_eq!(f["type"], "snapshot", "{f}");
    }
}

#[tokio::test]
async fn ws_history_rewind_sends_subscribers_a_fresh_snapshot() {
    let h = host(true).await;
    let (sid, _rx) = h.live_session().await;
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "a", "session_id": sid}))
        .await;
    let snap = recv(&mut ws).await;
    assert_eq!(snap["type"], "snapshot");
    let epoch = snap["epoch"].as_str().unwrap().to_string();
    let base = snap["event_seq"].as_u64().unwrap();
    h.emit(delta("old")).await;
    assert_eq!(recv(&mut ws).await["event"]["type"], "agent.message_delta");

    // The chat was rewound: the subscriber gets the session afresh, which is
    // what makes it reload the transcript, and no event of its own.
    h.emit(AcpEvent::HistoryRewound).await;
    let fresh = recv(&mut ws).await;
    assert_eq!(fresh["type"], "snapshot", "{fresh}");
    assert_eq!(fresh["subscription_id"], "a");
    assert_eq!(fresh["session_id"], sid.as_str());
    assert_eq!(fresh["epoch"], epoch.as_str());
    let rewound = fresh["event_seq"].as_u64().unwrap();
    assert!(rewound > base + 1, "covers the rewind itself");
    h.emit(delta("new")).await;
    let ev = recv(&mut ws).await;
    assert_eq!(ev["event"]["payload"], json!({"text": "new"}));
    assert!(ev["event"]["seq"].as_u64().unwrap() > rewound);
    ws.close().await;

    // A client that was away across the rewind is not replayed the gap: its
    // transcript is no longer the session's.
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "b", "session_id": sid, "since_seq": base, "epoch": epoch}))
        .await;
    let f = recv(&mut ws).await;
    assert_eq!(f["type"], "snapshot", "{f}");
    // After the rewind, a gap is replayed as before.
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "c", "session_id": sid, "since_seq": rewound, "epoch": epoch}))
        .await;
    let f = recv(&mut ws).await;
    assert_eq!(f["type"], "replay", "{f}");
}

#[tokio::test]
async fn ws_detach_session_not_live_and_errors() {
    let h = host(true).await;
    let (sid, _rx) = h.live_session().await;
    let mut ws = h.ws().await;

    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "a", "session_id": sid}))
        .await;
    assert_eq!(recv(&mut ws).await["type"], "snapshot");
    ws.send_json(&json!({"op": "session.detach", "subscription_id": "a"}))
        .await;
    ws.send_json(&json!({"op": "ping"})).await;
    assert_eq!(recv(&mut ws).await, json!({"type": "pong"}));
    h.emit(delta("unseen")).await;
    assert_silent(&mut ws).await;

    // The agent goes away under a live subscription.
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "b", "session_id": sid}))
        .await;
    assert_eq!(recv(&mut ws).await["type"], "snapshot");
    h.state.connection_manager.disconnect(CONN).await.unwrap();
    // The forwarder's broadcast closes once the connection's state drops.
    let st = h.state.connection_manager.get_state(CONN).await;
    assert!(st.is_none());
    let f = recv(&mut ws).await;
    assert_eq!(
        f,
        json!({"type": "detached", "subscription_id": "b", "reason": "session_not_live"})
    );

    // Subscribing to a session with no live agent.
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "c", "session_id": sid}))
        .await;
    assert_eq!(
        recv(&mut ws).await,
        json!({"type": "detached", "subscription_id": "c", "reason": "session_not_live"})
    );
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "d", "session_id": "nope"}))
        .await;
    let f = recv(&mut ws).await;
    assert_eq!(f["type"], "error");
    assert_eq!(f["error"]["code"], "not_found");
    ws.send_json(&json!({"op": "attach", "connection_id": CONN}))
        .await;
    let f = recv(&mut ws).await;
    assert_eq!(f["error"]["code"], "invalid_request");
}

#[tokio::test]
async fn ws_subscription_keeps_session_alive() {
    let h = host(true).await;
    let (sid, _rx) = h.live_session().await;
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    let stale = chrono::Utc::now() - chrono::Duration::hours(1);
    st.write().await.last_activity_at = stale;

    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "a", "session_id": sid}))
        .await;
    recv(&mut ws).await;
    assert!(
        st.read().await.last_activity_at > stale,
        "subscribe touches"
    );

    st.write().await.last_activity_at = stale;
    ws.send_json(&json!({"op": "ping"})).await;
    recv(&mut ws).await;
    assert!(st.read().await.last_activity_at > stale, "ping touches");

    // The idle sweep spares the watched session.
    h.state
        .connection_manager
        .sweep_idle(Duration::from_secs(60))
        .await;
    assert!(h.state.connection_manager.get_state(CONN).await.is_some());
}

#[tokio::test]
async fn ws_terminal_output_and_exit() {
    let h = host(true).await;
    let spawned = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": h.wt_workspace_id, "shell": "/bin/sh"}),
        )
        .await;
    let tid = spawned["terminal_id"].as_str().unwrap().to_string();

    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "terminal.subscribe", "terminal_id": tid}))
        .await;
    ws.send_json(&json!({"op": "ping"})).await;
    // Output emitted before the ping reply may or may not arrive first.
    h.ok(
        "terminal.write",
        json!({"terminal_id": tid, "data": "echo zw-$((40+2)); exit\n"}),
    )
    .await;

    let mut output = String::new();
    let mut exited = false;
    for _ in 0..200 {
        let f = recv(&mut ws).await;
        if f["type"] == "pong" {
            continue;
        }
        assert_eq!(f["type"], "terminal");
        let ev = &f["event"];
        assert_eq!(ev["terminal_id"], tid.as_str());
        match ev["type"].as_str().unwrap() {
            "terminal.output" => {
                assert!(ev["seq"].is_u64());
                output.push_str(ev["payload"]["data"].as_str().unwrap());
            }
            "terminal.exit" => {
                exited = true;
                break;
            }
            other => panic!("unexpected {other}"),
        }
    }
    assert!(output.contains("zw-42"), "{output}");
    assert!(exited, "terminal.exit not delivered");
}

/// The `terminal.exit` payload of a `/bin/sh` terminal, after `input` (or a
/// kill when `None`).
async fn terminal_exit_payload(input: Option<&str>) -> Value {
    let h = host(true).await;
    let spawned = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": h.wt_workspace_id, "shell": "/bin/sh"}),
        )
        .await;
    let tid = spawned["terminal_id"].as_str().unwrap().to_string();
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "terminal.subscribe", "terminal_id": tid}))
        .await;
    ws.send_json(&json!({"op": "ping"})).await;
    // Subscribed once the ping is answered.
    loop {
        if recv(&mut ws).await["type"] == "pong" {
            break;
        }
    }
    match input {
        Some(data) => {
            h.ok("terminal.write", json!({"terminal_id": tid, "data": data}))
                .await;
        }
        None => {
            h.ok("terminal.kill", json!({"terminal_id": tid})).await;
        }
    }
    for _ in 0..400 {
        let f = recv(&mut ws).await;
        if f["type"] == "terminal" && f["event"]["type"] == "terminal.exit" {
            return f["event"]["payload"].clone();
        }
    }
    panic!("terminal.exit not delivered");
}

#[tokio::test]
async fn terminal_exit_carries_the_exit_code() {
    assert_eq!(
        terminal_exit_payload(Some("exit 0\n")).await,
        json!({"exit_code": 0})
    );
    assert_eq!(
        terminal_exit_payload(Some("exit 3\n")).await,
        json!({"exit_code": 3})
    );
    // Killed: a signal ended it, so there is no code.
    assert_eq!(
        terminal_exit_payload(None).await,
        json!({"exit_code": null})
    );
}

#[tokio::test]
async fn terminals_can_be_renamed() {
    let h = host(false).await;
    let spawned = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": h.wt_workspace_id, "shell": "/bin/sh"}),
        )
        .await;
    let tid = spawned["terminal_id"].as_str().unwrap().to_string();

    let renamed = h
        .ok(
            "terminal.rename",
            json!({"terminal_id": tid, "title": "  dev server  "}),
        )
        .await;
    assert_eq!(renamed, json!({"title": "dev server"}));
    let list = h.ok("terminal.list", json!({})).await;
    assert!(list
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["terminal_id"] == tid.as_str() && t["title"] == "dev server"));

    for title in ["", "   ", "two\nlines", &"x".repeat(65), "Run", "Setup"] {
        assert_eq!(
            h.err(
                "terminal.rename",
                json!({"terminal_id": tid, "title": title})
            )
            .await
            .1,
            "invalid_input",
            "{title:?}"
        );
    }
    assert_eq!(
        h.err(
            "terminal.rename",
            json!({"terminal_id": "nope", "title": "x"})
        )
        .await
        .1,
        "not_found"
    );
    h.ok("terminal.kill", json!({"terminal_id": tid})).await;
}

#[tokio::test]
async fn terminal_spawn_agent_params_are_checked() {
    let h = host(true).await;
    let w = h.workspace_id.clone();
    for (body, code) in [
        (
            json!({"workspace_id": w, "agent": "codex", "shell": "/bin/sh"}),
            "invalid_request",
        ),
        (
            json!({"workspace_id": w, "agent": "codex", "initial_command": "ls"}),
            "invalid_request",
        ),
        (
            json!({"workspace_id": w, "command": "/mcp"}),
            "invalid_request",
        ),
        (
            json!({"workspace_id": w, "agent": "gemini", "command": "/mcp"}),
            "invalid_request",
        ),
        (
            json!({"workspace_id": w, "agent": "codex", "command": "mcp"}),
            "invalid_input",
        ),
        (
            json!({"workspace_id": w, "agent": "codex", "command": "/"}),
            "invalid_input",
        ),
        (
            json!({"workspace_id": w, "agent": "codex", "command": "/mcp\r"}),
            "invalid_input",
        ),
        (
            json!({"workspace_id": w, "agent": "codex", "command": "/x\u{1b}[A"}),
            "invalid_input",
        ),
        (
            json!({"workspace_id": w, "agent": "codex", "command": format!("/{}", "a".repeat(200))}),
            "invalid_input",
        ),
    ] {
        assert_eq!(
            h.err("terminal.spawn", body.clone()).await,
            (StatusCode::BAD_REQUEST, code.to_string()),
            "{body}"
        );
    }
}

/// A terminal running `script` under `/bin/sh`, and the Host's manager.
async fn sh_terminal(
    h: &Host,
    script: &str,
) -> (crate::terminal::manager::TerminalManager, String) {
    let tid = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": h.wt_workspace_id, "shell": "/bin/sh", "initial_command": script}),
        )
        .await["terminal_id"]
        .as_str()
        .unwrap()
        .to_string();
    (h.state.terminal_manager.clone_ref(), tid)
}

#[tokio::test]
async fn agent_command_is_pasted_once_output_settles_then_entered_when_shown() {
    let h = host(true).await;
    // The terminal echoes what it is given; `cat` repeats a line once entered.
    let (terminals, tid) = sh_terminal(&h, r"printf '\033[?2004hready'; cat").await;
    super::http::run_when_settled(terminals.clone_ref(), tid.clone(), "/zw-run".into());
    let mut seen = String::new();
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        seen = terminals.snapshot(&tid).data;
        if seen.matches("/zw-run").count() >= 2 {
            break;
        }
    }
    let at = seen
        .find("/zw-run")
        .unwrap_or_else(|| panic!("not pasted: {seen:?}"));
    assert!(seen.find("ready").is_some_and(|r| r < at), "{seen:?}");
    assert!(
        seen.contains("\x1b[200~/zw-run\x1b[201~"),
        "pasted, bracketed: {seen:?}"
    );
    assert_eq!(seen.matches("/zw-run").count(), 2, "entered once: {seen:?}");
    h.ok("terminal.kill", json!({"terminal_id": tid})).await;
}

#[tokio::test]
async fn agent_command_gets_no_enter_when_the_program_does_not_show_it() {
    let h = host(true).await;
    // Like a CLI asking a question of its own: input is taken, nothing shown.
    let (terminals, tid) = sh_terminal(&h, r"stty -echo; printf '\033[?2004hready'; cat").await;
    super::http::run_when_settled(terminals.clone_ref(), tid.clone(), "/zw-run".into());
    tokio::time::sleep(Duration::from_secs(5)).await;
    let seen = terminals.snapshot(&tid).data;
    assert!(seen.contains("ready"), "{seen:?}");
    // Entered, `cat` would have printed the line.
    assert!(!seen.contains("/zw-run"), "{seen:?}");
    h.ok("terminal.kill", json!({"terminal_id": tid})).await;
}

#[tokio::test]
async fn agent_command_is_not_pasted_until_the_program_takes_pastes() {
    let h = host(true).await;
    // Output went quiet, but no CLI is reading yet: the tty would echo it.
    let (terminals, tid) = sh_terminal(&h, "printf ready; cat").await;
    super::http::run_when_settled(terminals.clone_ref(), tid.clone(), "/zw-run".into());
    tokio::time::sleep(Duration::from_secs(2)).await;
    let seen = terminals.snapshot(&tid).data;
    assert!(seen.contains("ready"), "{seen:?}");
    assert!(!seen.contains("/zw-run"), "{seen:?}");
    h.ok("terminal.kill", json!({"terminal_id": tid})).await;
}

// ─── host state feed ─────────────────────────────────────────────────────

impl Host {
    /// A socket subscribed to the host feed, and its snapshot frame.
    async fn feed(&self) -> (TestWebSocket, Value) {
        let mut ws = self.ws().await;
        ws.send_json(&json!({"op": "host.subscribe"})).await;
        let snapshot = self.recv_clean(&mut ws).await;
        assert_eq!(snapshot["type"], "host.snapshot", "{snapshot}");
        (ws, snapshot)
    }

    /// Next frame; also asserts no host path crosses the socket.
    async fn recv_clean(&self, ws: &mut TestWebSocket) -> Value {
        let frame = recv(ws).await;
        let text = frame.to_string();
        let tmp = self._dir.path();
        assert!(
            !text.contains(tmp.to_str().unwrap())
                && !text.contains(zwiim_platform::paths::resolve(&tmp).unwrap().to_str().unwrap()),
            "frame leaked a host path: {text}"
        );
        frame
    }

    /// Skip `host.event` frames until one matches; returns it.
    async fn host_event(
        &self,
        ws: &mut TestWebSocket,
        what: &str,
        pred: impl Fn(&Value) -> bool,
    ) -> Value {
        for _ in 0..200 {
            let frame = self.recv_clean(ws).await;
            assert_eq!(frame["type"], "host.event", "{frame}");
            let event = &frame["event"];
            assert!(
                event["seq"].is_u64() && event["type"].is_string() && event["payload"].is_object()
            );
            if pred(event) {
                return frame;
            }
        }
        panic!("no {what}");
    }
}

fn event_is<'a>(
    kind: &'a str,
    check: impl Fn(&Value) -> bool + 'a,
) -> impl Fn(&Value) -> bool + 'a {
    move |e| e["type"] == kind && check(&e["payload"])
}

#[tokio::test]
async fn host_feed_snapshot_equals_the_list_operations() {
    let h = host(true).await;
    let wt = h
        .ok(
            "workspace.create_worktree",
            json!({"workspace_id": h.workspace_id}),
        )
        .await;
    seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let tid = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": wt["workspace_id"], "shell": "/bin/sh"}),
        )
        .await["terminal_id"]
        .clone();

    let (_ws, snapshot) = h.feed().await;
    let workspaces = h.ok("workspace.list", json!({})).await;
    assert_eq!(snapshot["workspaces"], workspaces);
    let mut sessions = Vec::new();
    for w in workspaces.as_array().unwrap() {
        let list = h
            .ok("session.list", json!({"workspace_id": w["workspace_id"]}))
            .await;
        sessions.extend(list.as_array().unwrap().iter().cloned());
    }
    assert_eq!(snapshot["sessions"], Value::Array(sessions));
    assert_eq!(snapshot["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(
        snapshot["terminals"],
        h.ok("terminal.list", json!({})).await
    );
    assert_eq!(snapshot["terminals"][0]["terminal_id"], tid);
    // No remote, so no pull requests; the map is still there for a late joiner.
    assert_eq!(snapshot["prs"], json!({}));
    assert!(snapshot["workspaces"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["workspace_id"] == wt["workspace_id"]));
    assert!(snapshot["epoch"].is_string());
    assert!(snapshot["seq"].is_u64());
    h.ok("terminal.kill", json!({"terminal_id": tid})).await;
}

#[tokio::test]
async fn host_feed_reaches_every_subscribed_socket_only() {
    let h = host(true).await;
    let (mut a, snap_a) = h.feed().await;
    let (mut b, snap_b) = h.feed().await;
    let mut idle = h.ws().await;
    assert_eq!(snap_a, snap_b);

    // An HTTP mutation.
    let wt = h
        .ok(
            "workspace.create_worktree",
            json!({"workspace_id": h.workspace_id}),
        )
        .await;
    let mut wt = wt;
    wt.as_object_mut().unwrap().remove("fetch");
    let wid = wt["workspace_id"].clone();
    let created = event_is("workspace.changed", |p| {
        p["workspace"]["workspace_id"] == wid
    });
    let fa = h.host_event(&mut a, "worktree on A", &created).await;
    let fb = h.host_event(&mut b, "worktree on B", &created).await;
    assert_eq!(fa, fb, "both sockets receive the same event");
    assert_eq!(fa["epoch"], snap_a["epoch"]);
    assert_eq!(fa["event"]["payload"]["workspace"], wt);

    // A terminal, spawned and killed.
    let tid = h
        .ok(
            "terminal.spawn",
            json!({"workspace_id": wid, "shell": "/bin/sh"}),
        )
        .await["terminal_id"]
        .clone();
    let spawned = event_is("terminal.changed", |p| p["terminal"]["terminal_id"] == tid);
    h.host_event(&mut a, "terminal on A", &spawned).await;
    h.host_event(&mut b, "terminal on B", &spawned).await;
    h.ok("terminal.kill", json!({"terminal_id": tid})).await;
    let removed = event_is("terminal.removed", |p| p["terminal_id"] == tid);
    h.host_event(&mut a, "terminal removal on A", &removed)
        .await;
    h.host_event(&mut b, "terminal removal on B", &removed)
        .await;

    // A socket that never subscribed hears none of it.
    assert_silent(&mut idle).await;
}

#[tokio::test]
async fn host_feed_branch_and_diff_changes_reach_both_sockets() {
    let h = host(true).await;
    let (mut a, _) = h.feed().await;
    let (mut b, _) = h.feed().await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let wid = h.workspace_id.clone();

    std::fs::write(std::path::Path::new(&h.root).join("new.txt"), "x").unwrap();
    let diff = event_is("workspace.diff_changed", |p| {
        p["workspace_id"] == wid.as_str()
    });
    let fa = h.host_event(&mut a, "diff on A", &diff).await;
    assert_eq!(fa["event"]["payload"], json!({"workspace_id": wid}));
    h.host_event(&mut b, "diff on B", &diff).await;

    git(
        std::path::Path::new(&h.root),
        &["checkout", "-q", "-b", "feature"],
    );
    let branch = event_is("workspace.changed", |p| {
        p["workspace"]["workspace_id"] == wid.as_str() && p["workspace"]["branch"] == "feature"
    });
    h.host_event(&mut a, "branch on A", &branch).await;
    h.host_event(&mut b, "branch on B", &branch).await;
}

#[tokio::test]
async fn host_feed_carries_legacy_mutations() {
    let h = host(true).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let (mut a, _) = h.feed().await;
    let (mut b, _) = h.feed().await;

    let res = h
        .server
        .post("/api/update_conversation_title")
        .authorization_bearer(HOST_TOKEN)
        .json(&json!({"conversationId": conv, "title": "From legacy"}))
        .await;
    assert_eq!(res.status_code(), StatusCode::OK, "{}", res.text());
    let renamed = event_is("session.changed", |p| {
        p["session"]["session_id"] == sid.as_str() && p["session"]["title"] == "From legacy"
    });
    let fa = h.host_event(&mut a, "rename on A", &renamed).await;
    h.host_event(&mut b, "rename on B", &renamed).await;
    assert_eq!(
        fa["event"]["payload"]["session"]["workspace_id"],
        h.workspace_id.as_str()
    );
}

#[tokio::test]
async fn host_feed_snapshot_carries_the_layout() {
    let h = host(true).await;
    let group = h
        .ok("workspace.group_create", json!({"name": "backend"}))
        .await;

    let (_ws, snapshot) = h.feed().await;

    let entries = snapshot["layout"]["entries"].as_array().unwrap();
    assert!(
        entries
            .iter()
            .any(|e| e["group_id"] == group["group_id"] && e["name"] == "backend"),
        "{snapshot}"
    );
    assert!(
        entries
            .iter()
            .any(|e| e["workspace_id"] == json!(h.workspace_id)),
        "{snapshot}"
    );
}

#[tokio::test]
async fn host_feed_snapshot_carries_keep_awake() {
    let h = host(true).await;
    let (mut ws, snapshot) = h.feed().await;
    assert_eq!(snapshot.get("keep_awake"), Some(&Value::Null), "{snapshot}");

    let status = crate::power::status(&h.state).await.unwrap();
    h.state.keep_awake.send_replace(Some(status));
    let changed = event_is("host.keep_awake_changed", |p| p["mode"] == "always");
    h.host_event(&mut ws, "keep-awake change", &changed).await;
}

#[tokio::test]
async fn host_feed_snapshot_frame_carries_the_whole_snapshot() {
    // A field the snapshot has but the socket frame drops never reaches a
    // client: a run active before the client connected must be in it.
    let h = host(true).await;
    let conn = h.state.db.conn.clone();
    let pb = crate::automation::PlaybookStore::new(conn.clone())
        .create("Apply", "goal")
        .await
        .unwrap();
    crate::automation::AutomationEngine::new(conn)
        .start_run(pb.id, pb.version, crate::automation::RunTrigger::Mac, None)
        .await
        .unwrap();
    let (_ws, snapshot) = h.feed().await;
    for key in [
        "conflicts",
        "clones",
        "resolving",
        "downloads",
        "approvals",
        "runs",
    ] {
        assert!(snapshot.get(key).is_some(), "{key} missing: {snapshot}");
    }
    assert_eq!(snapshot["runs"].as_array().map(Vec::len), Some(1), "{snapshot}");
}

#[tokio::test]
async fn host_feed_invalid_subscribe_and_resubscribe() {
    let h = host(true).await;
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "host.subscribe", "since_seq": 3}))
        .await;
    let err = recv(&mut ws).await;
    assert_eq!(err["type"], "error");
    assert_eq!(err["error"]["code"], "invalid_request");
    assert_silent(&mut ws).await;

    // The socket still works; subscribing again restarts from a snapshot.
    ws.send_json(&json!({"op": "host.subscribe"})).await;
    let first = recv(&mut ws).await;
    assert_eq!(first["type"], "host.snapshot");
    ws.send_json(&json!({"op": "host.subscribe"})).await;
    let second = recv(&mut ws).await;
    assert_eq!(second["type"], "host.snapshot");
    assert_eq!(first, second);
}

/// Claude's native options as `claude-agent-acp` 0.79 advertises them.
fn claude_options(mode: &str, model: &str) -> Vec<crate::acp::types::SessionConfigOptionInfo> {
    let value = |v: &str, n: &str, k: Option<&str>| json!({"value": v, "name": n, "description": null, "kind": k});
    serde_json::from_value(json!([
        {"id": "mode", "name": "Mode", "description": null, "category": "mode", "kind": {"type": "select", "current_value": mode, "groups": [], "options": [
            value("default", "Manual", Some("standard")),
            value("acceptEdits", "Accept edits", Some("standard")),
            value("plan", "Plan", Some("plan")),
            value("bypassPermissions", "Bypass permissions", Some("full_access")),
        ]}},
        {"id": "model", "name": "Model", "description": null, "category": "model", "kind": {"type": "select", "current_value": model, "groups": [], "options": [
            value("opus[1m]", "Opus 5", None),
            value("haiku", "Haiku 4.5", None),
        ]}},
        {"id": "effort", "name": "Effort", "description": null, "category": "thought_level", "kind": {"type": "select", "current_value": "high", "groups": [], "options": [
            value("low", "Low", None),
            value("high", "High", None),
        ]}},
    ]))
    .unwrap()
}

#[tokio::test]
async fn settings_round_trip_and_refuse_what_they_do_not_know() {
    let h = host(false).await;
    let empty = h.ok("settings.get", json!({})).await;
    assert_eq!(empty["values"]["defaults.agent"], Value::Null);
    assert_eq!(empty["values"]["defaults.claude_code.mode"], Value::Null);
    assert!(empty["values"].get("defaults.mode").is_none());
    let set = h
        .ok(
            "settings.update",
            json!({"values": {"defaults.agent": "codex", "defaults.claude_code.model": "haiku"}}),
        )
        .await;
    assert_eq!(set["values"]["defaults.agent"], "codex");
    assert_eq!(set["values"]["defaults.claude_code.model"], "haiku");
    let cleared = h
        .ok(
            "settings.update",
            json!({"values": {"defaults.agent": null}}),
        )
        .await;
    assert_eq!(cleared["values"]["defaults.agent"], Value::Null);
    assert_eq!(cleared["values"]["defaults.claude_code.model"], "haiku");
    for bad in [
        json!({"values": {"defaults.nope": "x"}}),
        json!({"values": {"defaults.agent": "nobody"}}),
        json!({"values": {"defaults.mode": "plan"}}),
        json!({"values": {"defaults.gemini.mode": "yolo"}}),
        json!({"values": {"defaults.codex.mode": " "}}),
        json!({"values": {"defaults.codex.effort": 3}}),
    ] {
        assert_eq!(
            h.err("settings.update", bad.clone()).await.1,
            "invalid_input",
            "{bad}"
        );
    }
    // Nothing is written when one value is refused.
    h.err(
        "settings.update",
        json!({"values": {"defaults.claude_code.mode": "plan", "defaults.nope": "x"}}),
    )
    .await;
    assert_eq!(
        h.ok("settings.get", json!({})).await["values"]["defaults.claude_code.mode"],
        Value::Null
    );
    assert_eq!(
        h.err("settings.update", json!({"values": {}, "x": 1}))
            .await
            .1,
        "invalid_request"
    );
}

#[tokio::test]
async fn settings_turn_delegation_on_and_off() {
    use crate::db::service::app_metadata_service;
    let h = host(false).await;
    let enabled = || async { h.state.delegation_broker.config_snapshot().await.enabled };
    let empty = h.ok("settings.get", json!({})).await;
    assert_eq!(empty["values"]["delegation.enabled"], false);
    assert!(!enabled().await);

    let on = h
        .ok(
            "settings.update",
            json!({"values": {"delegation.enabled": true}}),
        )
        .await;
    assert_eq!(on["values"]["delegation.enabled"], true);
    assert!(enabled().await);
    // One stored copy, the key the broker reloads at startup.
    let raw = app_metadata_service::get_value(&h.state.db.conn, "delegation.enabled")
        .await
        .unwrap();
    assert_eq!(raw.as_deref(), Some("true"));
    let shadow =
        app_metadata_service::get_value(&h.state.db.conn, "zwiim.setting:delegation.enabled")
            .await
            .unwrap();
    assert_eq!(shadow, None);

    // A refused batch changes nothing.
    h.err(
        "settings.update",
        json!({"values": {"delegation.enabled": false, "defaults.nope": "x"}}),
    )
    .await;
    assert!(enabled().await);
    assert_eq!(
        h.err(
            "settings.update",
            json!({"values": {"delegation.enabled": "yes"}})
        )
        .await
        .1,
        "invalid_input"
    );

    let off = h
        .ok(
            "settings.update",
            json!({"values": {"delegation.enabled": null}}),
        )
        .await;
    assert_eq!(off["values"]["delegation.enabled"], false);
    assert!(!enabled().await);
}

#[tokio::test]
async fn advanced_settings_take_effect_on_the_host() {
    let h = host(false).await;
    let empty = h.ok("settings.get", json!({})).await;
    assert_eq!(empty["values"]["terminal.scrollback"], Value::Null);
    assert_eq!(empty["values"]["git.push_sets_upstream"], Value::Null);
    assert!(
        crate::settings::push_sets_upstream(&h.state.db.conn).await,
        "on until turned off"
    );
    let set = h
        .ok(
            "settings.update",
            json!({"values": {"terminal.scrollback": 4 * 1024 * 1024, "git.push_sets_upstream": false}}),
        )
        .await;
    assert_eq!(set["values"]["terminal.scrollback"], 4 * 1024 * 1024);
    assert!(!crate::settings::push_sets_upstream(&h.state.db.conn).await);
    for bad in [
        json!({"values": {"terminal.scrollback": 0}}),
        json!({"values": {"terminal.scrollback": "4MB"}}),
        json!({"values": {"git.push_sets_upstream": "no"}}),
    ] {
        assert_eq!(h.err("settings.update", bad).await.1, "invalid_input");
    }
    h.ok(
        "settings.update",
        json!({"values": {"terminal.scrollback": null}}),
    )
    .await;
}

#[tokio::test]
async fn folders_are_where_the_host_keeps_things() {
    let h = host(false).await;
    // The one op whose answer is host paths, so it skips `call`'s leak check.
    let res = h
        .server
        .post("/zwiim/v1/host.folders")
        .authorization_bearer(HOST_TOKEN)
        .json(&json!({}))
        .await;
    assert_eq!(res.status_code(), StatusCode::OK, "{}", res.text());
    let f: Value = res.json();
    assert_eq!(f["data"], h.state.data_dir.to_string_lossy().as_ref());
    assert_eq!(
        f["worktrees"],
        h.state.worktrees_dir.to_string_lossy().as_ref()
    );
    assert_eq!(
        f["repositories"],
        h.state.repos_dir.to_string_lossy().as_ref()
    );
}

#[tokio::test]
async fn prompt_settings_keep_the_users_words() {
    let h = host(false).await;
    let pull_request = "Draft PRs only.\n\n1. Title them `area: change`.";
    let set = h
        .ok(
            "settings.update",
            json!({"values": {
                "prompts.pull_request": pull_request,
                "prompts.branch_name": "Start with the ticket number.",
            }}),
        )
        .await;
    assert_eq!(set["values"]["prompts.pull_request"], pull_request);
    assert!(set["values"].get("prompts.general").is_none());
    let prefs = crate::settings::user_preferences(&h.state.db.conn).await;
    assert_eq!(prefs.pull_request.as_deref(), Some(pull_request));
    for bad in [
        json!({"values": {"prompts.pull_request": "  "}}),
        json!({"values": {"prompts.general": "x"}}),
        json!({"values": {"prompts.resolve_conflicts": "x"}}),
        json!({"values": {"prompts.branch_name": "x".repeat(crate::settings::MAX_PROMPT + 1)}}),
        json!({"values": {"prompts.code_review": "x"}}),
    ] {
        assert_eq!(h.err("settings.update", bad).await.1, "invalid_input");
    }
    let cleared = h
        .ok(
            "settings.update",
            json!({"values": {"prompts.pull_request": null}}),
        )
        .await;
    assert_eq!(cleared["values"]["prompts.pull_request"], Value::Null);
    assert_eq!(
        cleared["values"]["prompts.branch_name"],
        "Start with the ticket number."
    );
}

#[tokio::test]
async fn git_settings_name_new_branches_and_delete_them_on_remove() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    for bad in [
        json!({"values": {"git.branch_prefix": "none"}}),
        json!({"values": {"git.branch_prefix_custom": "a b"}}),
        json!({"values": {"git.delete_branch_on_remove": "yes"}}),
    ] {
        assert_eq!(
            h.err("settings.update", bad.clone()).await.1,
            "invalid_input",
            "{bad}"
        );
    }
    let set = h
        .ok(
            "settings.update",
            json!({"values": {
                "git.branch_prefix": "custom",
                "git.branch_prefix_custom": "team/ashish/",
                "git.delete_branch_on_remove": true,
            }}),
        )
        .await;
    assert_eq!(set["values"]["git.branch_prefix"], "custom");
    assert_eq!(set["values"]["git.delete_branch_on_remove"], true);

    let root = std::path::Path::new(&h.root);
    let origin = root.parent().unwrap().join("origin.git");
    git(root, &["init", "-q", "--bare", origin.to_str().unwrap()]);
    git(root, &["remote", "add", "origin", origin.to_str().unwrap()]);
    git(root, &["push", "-q", "origin", "main"]);
    git(root, &["remote", "set-head", "origin", "main"]);

    let wt = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let branch = wt["branch"].as_str().unwrap().to_string();
    let city = branch.strip_prefix("team/ashish/").expect(&branch);
    let row = crate::workspace::resolve(&h.state.db.conn, wt["workspace_id"].as_str().unwrap())
        .await
        .unwrap();
    assert!(row.path.ends_with(&format!("/{city}")), "{}", row.path);
    git(
        std::path::Path::new(&row.path),
        &["push", "-q", "origin", &branch],
    );

    let removed = h
        .ok(
            "workspace.remove_worktree",
            json!({"workspace_id": wt["workspace_id"]}),
        )
        .await;
    assert_eq!(removed["branch"], branch.as_str());
    assert_eq!(removed["branch_deleted"], true);
    assert_eq!(removed["branch_kept_reason"], Value::Null);
    assert_eq!(git_out(root, &["branch", "--list", &branch]), "");
}

#[cfg(unix)]
#[tokio::test]
async fn repository_scripts_run_around_a_worktrees_life() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let none = h
        .ok("repository.settings.get", json!({"workspace_id": wid}))
        .await;
    assert_eq!(
        none,
        json!({"values": {"scripts.setup": null, "scripts.run": null, "scripts.archive": null, "files.copy": null, "env": null, "preview.urls": null, "browser.profile": null}})
    );
    for bad in [
        json!({"workspace_id": wid, "values": {"scripts.deploy": "x"}}),
        json!({"workspace_id": wid, "values": {"scripts.setup": "  "}}),
        json!({"workspace_id": wid, "values": {"files.copy": ["#x"]}}),
        json!({"workspace_id": wid, "values": {"env": {"ZWIIM_ROOT_PATH": "x"}}}),
        json!({"workspace_id": wid, "values": {"env": {"A": 1}}}),
        json!({"workspace_id": wid, "values": {"scripts.setup": "x".repeat(crate::repository_settings::MAX_SCRIPT + 1)}}),
    ] {
        assert_eq!(
            h.err("repository.settings.update", bad).await.1,
            "invalid_input"
        );
    }
    assert_eq!(
        h.err(
            "repository.settings.update",
            json!({"workspace_id": wid, "values": {}, "x": 1})
        )
        .await
        .1,
        "invalid_request"
    );
    assert_eq!(
        h.err("repository.settings.get", json!({"workspace_id": "nope"}))
            .await
            .1,
        "not_found"
    );

    // Only the files the patterns pick are copied into a new worktree.
    let root = std::path::Path::new(&h.root);
    std::fs::write(root.join(".git/info/exclude"), "*.local\n.env\n").unwrap();
    std::fs::write(root.join("keys.local"), "k").unwrap();
    std::fs::write(root.join(".env"), "e").unwrap();
    let set = h
        .ok(
            "repository.settings.update",
            json!({"workspace_id": wid, "values": {
                "scripts.setup": "echo \"$API_URL\" > setup-ran",
                "scripts.archive": "echo archiving",
                "files.copy": ["*.local"],
                "env": {"API_URL": "http://localhost:4000"},
            }}),
        )
        .await;
    assert_eq!(
        set["values"]["scripts.setup"],
        "echo \"$API_URL\" > setup-ran"
    );
    assert_eq!(
        set["values"]["env"],
        json!({"API_URL": "http://localhost:4000"})
    );

    // Asked not to, a new worktree skips the setup script.
    let skipped = h
        .ok(
            "workspace.create_worktree",
            json!({"workspace_id": wid, "run_setup": false}),
        )
        .await;
    let list = h.ok("terminal.list", json!({})).await;
    assert!(
        !list
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["workspace_id"] == skipped["workspace_id"]),
        "{list}"
    );

    // The setup script starts in a terminal of the new worktree, without
    // holding up the reply.
    let wt = h
        .ok("workspace.create_worktree", json!({"workspace_id": wid}))
        .await;
    let wt_id = wt["workspace_id"].as_str().unwrap().to_string();
    let wt_path = crate::workspace::resolve(&h.state.db.conn, &wt_id)
        .await
        .unwrap()
        .path;
    let wt_path = std::path::Path::new(&wt_path);
    assert!(wt_path.join("keys.local").exists() && !wt_path.join(".env").exists());
    // The setup script sees the repository's variables.
    let mut ran = String::new();
    for _ in 0..100 {
        ran = std::fs::read_to_string(wt_path.join("setup-ran")).unwrap_or_default();
        if !ran.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(ran, "http://localhost:4000\n");
    let list = h.ok("terminal.list", json!({})).await;
    assert!(
        list.as_array()
            .unwrap()
            .iter()
            .any(|t| t["title"] == "Setup" && t["workspace_id"] == wt_id.as_str()),
        "{list}"
    );
    // A worktree reads and changes its repository's.
    let through_worktree = h
        .ok("repository.settings.get", json!({"workspace_id": wt_id}))
        .await;
    assert_eq!(through_worktree, set);

    // The run script runs on asking, in the worktree's one `Run` terminal,
    // with the worktree's own port; its terminals have it too.
    let wait_for = |name: &'static str| async move {
        for _ in 0..100 {
            let read = std::fs::read_to_string(wt_path.join(name)).unwrap_or_default();
            if !read.is_empty() {
                return read;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        String::new()
    };
    let run = |script: &str| json!({"workspace_id": wt_id, "script": script});
    let (_, code, details) = h.err_details("workspace.run_script", run("run")).await;
    assert_eq!(
        (code.as_str(), details),
        ("script_not_set", Some(json!({"script": "run"})))
    );
    assert_eq!(
        h.err(
            "workspace.run_script",
            json!({"workspace_id": wid, "script": "setup"})
        )
        .await
        .1,
        "root_workspace"
    );
    assert_eq!(
        h.err("workspace.run_script", run("deploy")).await.1,
        "invalid_request"
    );
    h.ok(
        "repository.settings.update",
        json!({"workspace_id": wid, "values": {"scripts.run": "echo \"$ZWIIM_PORT\" > run-port; sleep 30"}}),
    )
    .await;
    let first = h.ok("workspace.run_script", run("run")).await;
    let port = wait_for("run-port").await;
    assert!(port.trim().parse::<u16>().unwrap() >= 40_000, "{port}");
    let again = h.ok("workspace.run_script", run("run")).await;
    assert_ne!(first["terminal_id"], again["terminal_id"]);
    h.ok(
        "terminal.spawn",
        json!({"workspace_id": wt_id, "initial_command": "echo \"$ZWIIM_PORT\" > term-port"}),
    )
    .await;
    assert_eq!(wait_for("term-port").await, port);
    // Setup again replaces the first `Setup` terminal too.
    std::fs::remove_file(wt_path.join("setup-ran")).unwrap();
    let setup = h.ok("workspace.run_script", run("setup")).await;
    assert_eq!(wait_for("setup-ran").await, "http://localhost:4000\n");
    let list = h.ok("terminal.list", json!({})).await;
    let titled = |title: &str| {
        list.as_array()
            .unwrap()
            .iter()
            .filter(|t| t["title"] == title && t["workspace_id"] == wt_id.as_str())
            .map(|t| t["terminal_id"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(titled("Run"), vec![again["terminal_id"].clone()], "{list}");
    assert_eq!(
        titled("Setup"),
        vec![setup["terminal_id"].clone()],
        "{list}"
    );

    // Its previews: the repository's URLs, with the worktree's ports.
    h.ok(
        "repository.settings.update",
        json!({"workspace_id": wid, "values": {"preview.urls": [{"name": "App", "url": "http://localhost:$((ZWIIM_PORT + 1))"}]}}),
    )
    .await;
    let app = port.trim().parse::<u16>().unwrap() + 1;
    assert_eq!(
        h.ok("workspace.previews", json!({"workspace_id": wt_id}))
            .await,
        json!({"previews": [{"name": "App", "url": format!("http://localhost:{app}")}]})
    );
    assert_eq!(
        h.err("workspace.previews", json!({"workspace_id": wid}))
            .await
            .1,
        "root_workspace"
    );

    let removed = h
        .ok(
            "workspace.remove_worktree",
            json!({"workspace_id": wt_id, "force": true}),
        )
        .await;
    assert_eq!(
        removed["archive_script"],
        json!({"exit_code": 0, "timed_out": false, "output": "archiving"})
    );
}

#[tokio::test]
async fn agent_list_shows_the_host_defaults_it_offers() {
    let h = host(false).await;
    crate::db::service::app_metadata_service::upsert_value(
        &h.state.db.conn,
        "zwiim.agent_options:claude_code",
        &serde_json::to_string(&claude_options("default", "opus[1m]")).unwrap(),
    )
    .await
    .unwrap();
    let opus_effort = claude_options("default", "opus[1m]")
        .into_iter()
        .find(|o| o.id == "effort");
    crate::db::service::app_metadata_service::upsert_value(
        &h.state.db.conn,
        "zwiim.agent_model_effort:claude_code",
        &serde_json::to_string(&json!({"opus[1m]": opus_effort, "haiku": null})).unwrap(),
    )
    .await
    .unwrap();
    let claude = |list: Value| {
        list.as_array()
            .unwrap()
            .iter()
            .find(|a| a["agent"] == "claude_code")
            .unwrap()
            .clone()
    };
    let before = claude(h.ok("agent.list", json!({})).await);
    assert_eq!(before["default"], false);
    assert_eq!(
        before["defaults"],
        json!({"model": null, "effort": null, "mode_id": null})
    );

    h.ok(
        "settings.update",
        json!({"values": {
            "defaults.agent": "claude_code",
            "defaults.claude_code.mode": "plan",
            "defaults.claude_code.effort": "low",
        }}),
    )
    .await;
    let listed = h.ok("agent.list", json!({})).await;
    let codex = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["agent"] == "codex")
        .unwrap();
    assert_eq!(codex["default"], false);
    assert_eq!(
        codex["defaults"]["mode_id"],
        Value::Null,
        "no catalog, nothing offered"
    );
    let now = claude(listed);
    assert_eq!(now["default"], true);
    assert_eq!(
        now["defaults"],
        json!({"model": null, "effort": "low", "mode_id": "plan"})
    );
    assert_eq!(now["options"]["modes"]["current"], "plan");
    assert_eq!(now["options"]["effort"]["current"], "low");
    assert_eq!(now["effort_by_model"]["opus[1m]"]["current"], "low");

    // Haiku offers no effort: the default effort does not apply on it, and a
    // model the agent does not offer is ignored.
    h.ok(
        "settings.update",
        json!({"values": {"defaults.claude_code.model": "haiku"}}),
    )
    .await;
    let on_haiku = claude(h.ok("agent.list", json!({})).await);
    assert_eq!(
        on_haiku["defaults"],
        json!({"model": "haiku", "effort": null, "mode_id": "plan"})
    );
    assert_eq!(on_haiku["options"]["model"]["current"], "haiku");
    assert_eq!(on_haiku["options"]["effort"], Value::Null);
    h.ok(
        "settings.update",
        json!({"values": {"defaults.claude_code.model": "sonnet"}}),
    )
    .await;
    let dropped = claude(h.ok("agent.list", json!({})).await);
    assert_eq!(dropped["defaults"]["model"], Value::Null);
    assert_eq!(dropped["options"]["model"]["current"], "opus[1m]");
}

#[tokio::test]
async fn host_claim_and_owner() {
    let h = host(false).await;
    assert_eq!(h.ok("host.hello", json!({})).await["owner"], Value::Null);
    let alice = json!({"user_id": "u-alice", "email": "alice@example.com"});
    assert_eq!(h.ok("host.claim", alice.clone()).await["owner"], alice);
    let (status, code, details) = h
        .err_details(
            "host.claim",
            json!({"user_id": "u-bob", "email": "bob@example.com"}),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "host_owned")
    );
    assert_eq!(details.unwrap()["owner_email"], "alice@example.com");
    assert_eq!(h.ok("host.hello", json!({})).await["owner"], alice);
    assert_eq!(
        h.err("host.claim", json!({"user_id": " "})).await.1,
        "invalid_input"
    );
    assert_eq!(
        h.err("host.claim", json!({"user_id": "u", "access_token": "x"}))
            .await
            .1,
        "invalid_request"
    );
}

#[tokio::test]
async fn agent_list_reports_availability_only() {
    let h = host(false).await;
    let list = h.ok("agent.list", json!({})).await;
    let agents = list.as_array().unwrap();
    assert!(agents.len() >= 10);
    for a in agents {
        let available = a["available"].as_bool().unwrap();
        assert_eq!(available, a["reason"].is_null(), "{a}");
        assert!(a["name"].is_string());
        assert!(a["options"].is_null(), "no catalog before any session: {a}");
        assert!(
            a["commands"].is_null(),
            "no commands before any session: {a}"
        );
        assert_eq!(a["effort_by_model"], json!({}), "no model has run yet: {a}");
    }
    assert!(agents.iter().any(|a| a["agent"] == "claude_code"));
}

#[tokio::test]
async fn agent_list_marks_managed_agents_supported() {
    let h = host(false).await;
    let list = h.ok("agent.list", json!({})).await;
    for a in list.as_array().unwrap() {
        let managed = ["claude_code", "codex", "open_code"].contains(&a["agent"].as_str().unwrap());
        if managed {
            assert_eq!(a["support"], "supported", "{a}");
            let adapter = &a["adapter"];
            assert!(adapter["locked_version"].is_string(), "{a}");
            for key in ["installed", "authenticated", "usable"] {
                assert!(adapter[key].is_boolean(), "{key}: {a}");
            }
            assert!(adapter["setup"]["state"].is_string(), "{a}");
            // Installed or not, availability and the adapter agree.
            if !adapter["installed"].as_bool().unwrap() {
                assert_eq!(a["available"], false, "{a}");
            }
        } else {
            assert_eq!(a["support"], "experimental", "{a}");
            assert!(a["adapter"].is_null(), "{a}");
        }
    }
}

#[tokio::test]
async fn agent_setup_only_sets_up_host_managed_adapters() {
    let h = host(false).await;
    let (status, code) = h.err("agent.setup", json!({"agent": "gemini"})).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
    let (status, code) = h
        .err(
            "agent.setup",
            json!({"agent": "claude_code", "version": "9.9.9"}),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
}

#[tokio::test]
async fn agent_download_control_is_for_host_managed_adapters_only() {
    let h = host(false).await;
    for op in ["agent.cancel_setup", "agent.remove_download"] {
        let (status, code) = h.err(op, json!({"agent": "gemini"})).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_request"),
            "{op}"
        );
    }
    // Nothing downloading: a cancel changes nothing and answers the state.
    let status = h.ok("agent.cancel_setup", json!({"agent": "claude_code"})).await;
    assert!(status["setup"]["state"].is_string(), "{status}");
}

#[tokio::test]
async fn agent_sign_in_status_reaches_every_client_and_never_a_key() {
    let h = host(false).await;
    let codex_home = tempfile::tempdir().unwrap();
    // Saving clears a plaintext key Codex wrote to its own home: a temp one.
    temp_env::async_with_vars([("CODEX_HOME", Some(codex_home.path()))], async {
        let key = "sk-test-protocol-0001";
        let saved = h
            .ok("agent.save_key", json!({"agent": "codex", "key": key}))
            .await;
        assert_eq!(saved["agent"], "codex");
        assert_eq!(saved["saved_key"], true, "{saved}");
        assert!(!saved.to_string().contains(key), "{saved}");

        let all = h.ok("agent.auth_status", json!({})).await;
        let agents: Vec<_> = all
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["agent"].clone())
            .collect();
        assert_eq!(
            agents,
            [json!("claude_code"), json!("codex"), json!("open_code")]
        );
        assert!(!all.to_string().contains(key), "{all}");
        let mut fields: Vec<_> = all[1].as_object().unwrap().keys().cloned().collect();
        fields.sort();
        assert_eq!(
            fields,
            [
                "agent",
                "connected",
                "email",
                "method",
                "plan",
                "saved_key",
                "sign_in"
            ]
        );

        // A paired device reads the status too.
        let credential = bearer_device(&h, "dev-1").await;
        let (status, body) = h.call_as(&credential, "agent.auth_status", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body[1]["saved_key"], true);

        let removed = h.ok("agent.remove_key", json!({"agent": "codex"})).await;
        assert_eq!(removed["saved_key"], false, "{removed}");
    })
    .await;
}

#[tokio::test]
async fn save_key_for_open_code_needs_a_known_api_provider() {
    let h = host(false).await;
    let key = "sk-or-test-protocol-0001";
    // Without a provider, an OpenCode key has nowhere to go.
    let (status, value) = h
        .call("agent.save_key", json!({"agent": "open_code", "key": key}))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(value["error"]["code"], "invalid_request");
    assert!(!value.to_string().contains(key), "{value}");
    // A provider that is unknown, or signs in another way, takes no key.
    for provider in ["nope", "openai"] {
        let (status, value) = h
            .call(
                "agent.save_key",
                json!({"agent": "open_code", "key": key, "provider": provider}),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{provider}");
        assert_eq!(value["error"]["code"], "invalid_input", "{provider}");
        assert!(!value.to_string().contains(key), "{value}");
    }

    let saved = h
        .ok(
            "agent.save_key",
            json!({"agent": "open_code", "key": key, "provider": "openrouter"}),
        )
        .await;
    assert_eq!(saved["agent"], "open_code");
    assert_eq!(saved["connected"], true, "{saved}");
    assert_eq!(saved["saved_key"], true, "{saved}");
    assert_eq!(saved["saved_providers"], json!(["openrouter"]), "{saved}");
    assert!(!saved.to_string().contains(key), "{saved}");
    let all = h.ok("agent.auth_status", json!({})).await;
    assert!(!all.to_string().contains(key), "{all}");

    // A provider is needed to remove one too.
    let (status, code) = h
        .err("agent.remove_key", json!({"agent": "open_code"}))
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
    let removed = h
        .ok(
            "agent.remove_key",
            json!({"agent": "open_code", "provider": "openrouter"}),
        )
        .await;
    assert_eq!(removed["saved_key"], false, "{removed}");
    assert!(removed.get("saved_providers").is_none(), "{removed}");
}

#[tokio::test]
async fn save_key_refuses_a_provider_for_claude_and_codex() {
    let h = host(false).await;
    for agent in ["claude_code", "codex"] {
        let (status, code) = h
            .err(
                "agent.save_key",
                json!({"agent": agent, "key": "sk-ant-x-0001", "provider": "anthropic"}),
            )
            .await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_request"),
            "{agent}"
        );
        let (status, code) = h
            .err(
                "agent.remove_key",
                json!({"agent": agent, "provider": "anthropic"}),
            )
            .await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_request"),
            "{agent}"
        );
    }
}

#[tokio::test]
async fn open_code_has_no_browser_sign_in() {
    let h = host(false).await;
    let (status, code) = h.err("agent.sign_in", json!({"agent": "open_code"})).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
}

#[tokio::test]
async fn a_rejected_key_is_never_echoed() {
    let h = host(false).await;
    let (status, value) = h
        .call(
            "agent.save_key",
            json!({"agent": "claude_code", "key": "sk-proj-not-anthropic"}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(value["error"]["code"], "invalid_input");
    assert!(!value.to_string().contains("not-anthropic"), "{value}");
    // A key of the wrong type is a schema error that does not quote it either.
    let (status, value) = h
        .call(
            "agent.save_key",
            json!({"agent": "codex", "key": ["sk-test-in-array"]}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(!value.to_string().contains("sk-test-in-array"), "{value}");
    let (status, code) = h.err("agent.sign_in", json!({"agent": "gemini"})).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
}

fn own_channel() -> &'static str {
    if env!("CARGO_PKG_VERSION").contains('-') {
        "beta"
    } else {
        "stable"
    }
}

#[tokio::test]
async fn an_unsigned_unsupervised_host_reports_that_it_cannot_update() {
    let h = host(false).await;
    let status = h.ok("host.update.status", json!({})).await;
    assert_eq!(status["version"], env!("CARGO_PKG_VERSION"));
    // Until one is chosen, a Host follows its own version's channel.
    assert_eq!(status["channel"], own_channel());
    assert_eq!(status["supported"], false, "{status}");
    // Test builds carry no release key.
    assert_eq!(status["unsupported_reason"], "unsigned_build", "{status}");
    assert_eq!(status["restart_required"], false);
    assert_eq!(status["restart_pending"], false);
    assert_eq!(status["activity"]["state"], "idle");
    // Checking never reaches the network without a release key.
    let checked = h.ok("host.update.check", json!({})).await;
    assert_eq!(checked["supported"], false);
    assert!(checked["last_checked"].is_null(), "{checked}");
    let (status, code) = h.err("host.update.apply", json!({})).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::CONFLICT, "update_unavailable")
    );
    let (status, code) = h.err("host.update.apply", json!({"mode": "later"})).await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
    for body in [
        json!({"channel": "nightly"}),
        json!({}),
        json!({"channel": "beta", "extra": 1}),
    ] {
        let (status, code) = h.err("host.update.set_channel", body.clone()).await;
        assert_eq!(
            (status, code.as_str()),
            (StatusCode::BAD_REQUEST, "invalid_request"),
            "{body}"
        );
    }
    let hello = h.ok("host.hello", json!({})).await;
    let capabilities = hello["capabilities"].as_array().unwrap();
    assert!(capabilities.contains(&json!("host.update")));
    assert!(capabilities.contains(&json!("host.update.channel")));
}

#[tokio::test]
async fn acp_modes_are_set_through_session_mode() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    {
        let mut s = st.write().await;
        s.config_options = None;
        s.modes = Some(crate::session_options::tests::gemini("default"));
        s.selectors_ready = true;
    }
    let read = h.ok("session.options", json!({"session_id": sid})).await;
    assert_eq!(read["options"]["modes"]["current"], "default");

    let apply = async {
        match rx.recv().await {
            Some(ConnectionCommand::SetMode { mode_id }) => {
                assert_eq!(mode_id, "yolo");
                st.write().await.modes.as_mut().unwrap().current_mode_id = "yolo".into();
            }
            _ => panic!("expected SetMode"),
        }
    };
    let (set, ()) = tokio::join!(
        h.ok("session.set_options", json!({"session_id": sid, "mode_id": "yolo"})),
        apply
    );
    assert_eq!(set["options"]["modes"]["current"], "yolo");

    let (status, code, details) = h
        .err_details("session.set_options", json!({"session_id": sid, "mode_id": "plan"}))
        .await;
    assert_eq!((status, code.as_str()), (StatusCode::UNPROCESSABLE_ENTITY, "option_unavailable"));
    assert_eq!(details.unwrap(), json!({"option": "mode", "value": "plan"}));
}

#[tokio::test]
async fn a_new_codex_chat_starts_in_the_mode_agent_list_shows() {
    let h = host(false).await;
    crate::session_options::remember_agent_report(
        &h.state.db.conn,
        "codex",
        &crate::session_options::tests::codex("agent", "default"),
    )
    .await;
    let _config = crate::session_options::configured_start_for_test("codex", "agent-full-access");
    let listed = h.ok("agent.list", json!({})).await;
    let codex = listed.as_array().unwrap().iter().find(|a| a["agent"] == "codex").unwrap().clone();
    assert_eq!(codex["options"]["modes"]["current"], "agent-full-access");
    let start = crate::protocol::http::with_start_defaults(
        &h.state.db.conn,
        AgentType::Codex,
        crate::session_options::OptionsRequest::default(),
    )
    .await;
    assert_eq!(start.mode_id.as_deref(), Some("agent-full-access"));
    // A pick wins over the prediction.
    let picked = crate::session_options::OptionsRequest {
        mode_id: Some("workspace-write".into()),
        ..Default::default()
    };
    let start = crate::protocol::http::with_start_defaults(&h.state.db.conn, AgentType::Codex, picked).await;
    assert_eq!(start.mode_id.as_deref(), Some("workspace-write"));
}

#[tokio::test]
async fn the_agents_own_speed_is_shown_and_set_by_value() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    st.write().await.config_options = Some(crate::session_options::tests::codex_with_speed("off"));
    let read = h.ok("session.options", json!({"session_id": sid})).await;
    assert_eq!(read["options"]["speed"]["current"], "off");
    assert_eq!(read["options"]["speed"]["values"][1], json!({"value": "fast", "label": "Fast", "description": null}));
    let apply = async {
        match rx.recv().await {
            Some(ConnectionCommand::SetConfigOption { config_id, value_id }) => {
                assert_eq!((config_id.as_str(), value_id.as_str()), ("fast-mode", "fast"));
                st.write().await.config_options = Some(crate::session_options::tests::codex_with_speed("fast"));
            }
            _ => panic!("expected SetConfigOption"),
        }
    };
    let (set, ()) = tokio::join!(h.ok("session.set_options", json!({"session_id": sid, "speed": "fast"})), apply);
    assert_eq!(set["options"]["speed"]["current"], "fast");
    let (_, code, details) = h
        .err_details("session.set_options", json!({"session_id": sid, "speed": "turbo"}))
        .await;
    assert_eq!(code, "option_unavailable");
    assert_eq!(details.unwrap(), json!({"option": "speed", "value": "turbo"}));
    // An agent without speeds shows none.
    st.write().await.config_options = Some(claude_options("default", "opus[1m]"));
    let read = h.ok("session.options", json!({"session_id": sid})).await;
    assert_eq!(read["options"]["speed"], Value::Null);
    // New session lists each model's own speeds.
    crate::session_options::remember_agent_report(
        &h.state.db.conn,
        "codex",
        &crate::session_options::tests::codex_with_speed("ultrafast"),
    )
    .await;
    let listed = h.ok("agent.list", json!({})).await;
    let codex = listed.as_array().unwrap().iter().find(|a| a["agent"] == "codex").unwrap().clone();
    assert_eq!(codex["options"]["speed"]["current"], "off");
    assert_eq!(codex["speed_by_model"]["gpt-5.5"]["values"][2]["value"], "ultrafast");
}

/// An idle session's speed belongs to its model: a model without speeds
/// drops it, and back on a model with speeds the session starts at that
/// model's default again (the dropped speed is not kept for later).
#[tokio::test]
async fn an_idle_sessions_speed_follows_its_model() {
    use crate::session_options::tests::{codex, codex_speed};
    let h = host(false).await;
    let models = |current: &str| {
        let mut o = codex("agent", "default");
        o[2] = serde_json::from_value(json!({"id": "model", "name": "model", "description": null, "category": "model",
            "kind": {"type": "select", "current_value": current, "groups": [], "options": [
                {"value": "gpt-5.5", "name": "GPT-5.5", "description": null},
                {"value": "mini", "name": "Mini", "description": null}]}}))
        .unwrap();
        o
    };
    let mini = models("mini");
    let mut full = models("gpt-5.5");
    full.push(codex_speed("off"));
    crate::session_options::remember_agent_report(&h.state.db.conn, "codex", &mini).await;
    crate::session_options::remember_agent_report(&h.state.db.conn, "codex", &full).await;
    let conv = seed_conversation(&h.state.db, h.folder_id, AgentType::Codex).await;
    let idle = session_id_of(&h.state, conv).await;
    let set = |body: Value| {
        let mut body = body;
        body["session_id"] = json!(idle);
        h.ok("session.set_options", body)
    };
    let fast = set(json!({"speed": "fast"})).await;
    assert_eq!(fast["options"]["speed"]["current"], "fast");
    let stored = || async { crate::session_options::preferred_values(&h.state.db.conn, &idle).await };
    assert_eq!(stored().await.get("fast-mode").map(String::as_str), Some("fast"));
    let on_mini = set(json!({"model": "mini"})).await;
    assert_eq!(on_mini["options"]["speed"], Value::Null);
    assert!(!stored().await.contains_key("fast-mode"));
    let read = h.ok("session.options", json!({"session_id": idle})).await;
    assert_eq!(read["options"]["speed"], Value::Null);
    let back = set(json!({"model": "gpt-5.5"})).await;
    assert_eq!(back["options"]["speed"]["current"], "off");
}

#[tokio::test]
async fn a_new_codex_chat_starts_at_the_speed_agent_list_shows() {
    let h = host(false).await;
    crate::session_options::remember_agent_report(
        &h.state.db.conn,
        "codex",
        &crate::session_options::tests::codex_with_speed("off"),
    )
    .await;
    let _config = crate::session_options::configured_speed_for_test("codex", "fast");
    let listed = h.ok("agent.list", json!({})).await;
    let codex = listed.as_array().unwrap().iter().find(|a| a["agent"] == "codex").unwrap().clone();
    assert_eq!(codex["options"]["speed"]["current"], "fast");
    let start = crate::protocol::http::with_start_defaults(
        &h.state.db.conn,
        AgentType::Codex,
        crate::session_options::OptionsRequest::default(),
    )
    .await;
    assert_eq!(start.speed.as_deref(), Some("fast"));
    let picked = crate::session_options::OptionsRequest {
        speed: Some("off".into()),
        ..Default::default()
    };
    let start = crate::protocol::http::with_start_defaults(&h.state.db.conn, AgentType::Codex, picked).await;
    assert_eq!(start.speed.as_deref(), Some("off"));
}

#[tokio::test]
async fn the_old_mode_field_is_refused_by_name() {
    let h = host(false).await;
    let (sid, _rx) = h.live_session().await;
    let unknown_mode = Some(json!({"reason": "unknown_field", "field": "mode"}));
    let set = h
        .err_details("session.set_options", json!({"session_id": sid, "mode": "plan"}))
        .await;
    assert_eq!((set.1.as_str(), set.2), ("invalid_request", unknown_mode.clone()));
    let start = h
        .err_details(
            "session.start",
            json!({
                "workspace_id": h.workspace_id,
                "agent": "claude_code",
                "blocks": [{"type": "text", "text": "hi"}],
                "options": {"mode": "plan"},
            }),
        )
        .await;
    assert_eq!((start.1.as_str(), start.2), ("invalid_request", unknown_mode.clone()));
    let set_agent = h
        .err_details(
            "session.set_agent",
            json!({"session_id": sid, "agent": "codex", "options": {"mode": "plan"}}),
        )
        .await;
    assert_eq!((set_agent.1.as_str(), set_agent.2), ("invalid_request", unknown_mode));
    assert_eq!(
        h.err("settings.update", json!({"values": {"defaults.mode": "plan"}})).await.1,
        "invalid_input"
    );
}

#[tokio::test]
async fn session_options_live_and_idle() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    st.write().await.config_options = Some(claude_options("default", "opus[1m]"));

    let read = h.ok("session.options", json!({"session_id": sid})).await;
    let options = &read["options"];
    assert_eq!(options["model"]["current"], "opus[1m]");
    assert_eq!(options["effort"]["current"], "high");
    assert_eq!(options["modes"]["current"], "default");
    assert_eq!(
        options["modes"]["values"][3],
        json!({"value": "bypassPermissions", "label": "Bypass permissions", "description": null, "kind": "full_access"})
    );
    assert!(options.get("mode").is_none());
    assert_eq!(options["plan"], Value::Null);

    // A mode is set by the agent's own id, between turns.
    let apply = async {
        match rx.recv().await {
            Some(ConnectionCommand::SetConfigOption {
                config_id,
                value_id,
            }) => {
                assert_eq!(
                    (config_id.as_str(), value_id.as_str()),
                    ("mode", "bypassPermissions")
                );
                st.write().await.config_options =
                    Some(claude_options("bypassPermissions", "opus[1m]"));
            }
            _ => panic!("expected SetConfigOption"),
        }
    };
    let (set, ()) = tokio::join!(
        h.ok(
            "session.set_options",
            json!({"session_id": sid, "mode_id": "bypassPermissions"})
        ),
        apply
    );
    assert_eq!(set["options"]["modes"]["current"], "bypassPermissions");

    let (status, code, details) = h
        .err_details(
            "session.set_options",
            json!({"session_id": sid, "model": "bogus"}),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, "option_unavailable")
    );
    assert_eq!(
        details.unwrap(),
        json!({"option": "model", "value": "bogus"})
    );
    assert_eq!(
        h.err("session.set_options", json!({"session_id": sid}))
            .await
            .1,
        "invalid_input"
    );

    // Between turns only.
    st.write().await.status = crate::acp::types::ConnectionStatus::Prompting;
    assert_eq!(
        h.err(
            "session.set_options",
            json!({"session_id": sid, "effort": "low"})
        )
        .await,
        (StatusCode::CONFLICT, "turn_in_progress".into())
    );

    // Idle: nothing known about the agent yet.
    let idle_conv = seed_conversation(&h.state.db, h.folder_id, AgentType::ClaudeCode).await;
    let idle = session_id_of(&h.state, idle_conv).await;
    assert_eq!(
        h.ok("session.options", json!({"session_id": idle})).await["options"],
        Value::Null
    );
    assert_eq!(
        h.err_details(
            "session.set_options",
            json!({"session_id": idle, "mode_id": "plan"})
        )
        .await
        .1,
        "option_unavailable"
    );
    // Once the agent has advertised its options, an idle session's change is
    // kept for its next respawn.
    crate::db::service::app_metadata_service::upsert_value(
        &h.state.db.conn,
        "zwiim.agent_options:claude_code",
        &serde_json::to_string(&claude_options("default", "opus[1m]")).unwrap(),
    )
    .await
    .unwrap();
    let set = h
        .ok(
            "session.set_options",
            json!({"session_id": idle, "mode_id": "plan", "model": "haiku"}),
        )
        .await;
    assert_eq!(set["options"]["modes"]["current"], "plan");
    assert_eq!(set["options"]["model"]["current"], "haiku");
    let preferred = crate::session_options::preferred_values(&h.state.db.conn, &idle).await;
    assert_eq!(preferred.get("mode").map(String::as_str), Some("plan"));
    assert_eq!(preferred.get("model").map(String::as_str), Some("haiku"));
    let back = h
        .ok(
            "session.set_options",
            json!({"session_id": idle, "mode_id": "default"}),
        )
        .await;
    assert_eq!(back["options"]["modes"]["current"], "default");
    let preferred = crate::session_options::preferred_values(&h.state.db.conn, &idle).await;
    assert_eq!(preferred.get("mode").map(String::as_str), Some("default"));
    let listed = h.ok("agent.list", json!({})).await;
    let claude = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["agent"] == "claude_code")
        .unwrap()
        .clone();
    assert_eq!(claude["options"]["modes"]["current"], "default");

    // Effort belongs to the model: once Opus (with effort) and Haiku (without)
    // have run here, New Session sees each model's own, and the Host refuses
    // Haiku with an effort instead of letting the agent drop it.
    let opus_effort = claude_options("default", "opus[1m]")
        .into_iter()
        .find(|o| o.id == "effort");
    crate::db::service::app_metadata_service::upsert_value(
        &h.state.db.conn,
        "zwiim.agent_model_effort:claude_code",
        &serde_json::to_string(&json!({"opus[1m]": opus_effort, "haiku": null})).unwrap(),
    )
    .await
    .unwrap();
    let listed = h.ok("agent.list", json!({})).await;
    let claude = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["agent"] == "claude_code")
        .unwrap()
        .clone();
    assert_eq!(claude["effort_by_model"]["haiku"], Value::Null);
    assert_eq!(
        claude["effort_by_model"]["opus[1m]"]["values"][1]["value"],
        "high"
    );
    assert!(
        claude["options"]["effort"].is_object(),
        "the agent-wide effort stays"
    );
    let start = |model: &str, effort: Option<&str>| {
        let mut options = json!({"model": model});
        if let Some(e) = effort {
            options["effort"] = json!(e);
        }
        json!({"workspace_id": h.workspace_id, "agent": "claude_code", "blocks": [{"type": "text", "text": "hi"}], "options": options})
    };
    let (status, code, details) = h
        .err_details("session.start", start("haiku", Some("low")))
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, "option_unavailable")
    );
    assert_eq!(details, Some(json!({"option": "effort", "value": "low"})));

    // An idle session moved to Haiku drops Opus's effort instead of keeping
    // it for a model that has none, and gets Opus's own back on Opus.
    let set = h
        .ok(
            "session.set_options",
            json!({"session_id": idle, "model": "opus[1m]", "effort": "low"}),
        )
        .await;
    assert_eq!(set["options"]["effort"]["current"], "low");
    let on_haiku = h
        .ok(
            "session.set_options",
            json!({"session_id": idle, "model": "haiku"}),
        )
        .await;
    assert_eq!(on_haiku["options"]["model"]["current"], "haiku");
    assert_eq!(on_haiku["options"]["effort"], Value::Null);
    let preferred = crate::session_options::preferred_values(&h.state.db.conn, &idle).await;
    assert!(!preferred.contains_key("effort"), "{preferred:?}");
    assert_eq!(
        h.err_details(
            "session.set_options",
            json!({"session_id": idle, "effort": "low"})
        )
        .await
        .1,
        "option_unavailable"
    );
    let on_opus = h
        .ok(
            "session.set_options",
            json!({"session_id": idle, "model": "opus[1m]"}),
        )
        .await;
    assert_eq!(on_opus["options"]["effort"]["values"][0]["value"], "low");
    assert_eq!(
        h.ok("session.options", json!({"session_id": idle})).await["options"]["model"]["current"],
        "opus[1m]"
    );
}

// ─── devices ─────────────────────────────────────────────────────────────

fn device_key(byte: u8) -> String {
    URL_SAFE_NO_PAD.encode([byte; 32])
}

/// While held, the owner allows every device that asks: for tests about
/// something other than the asking.
pub(crate) struct Allowing(tokio::task::JoinHandle<()>);

impl Drop for Allowing {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(crate) fn allow_pairings(h: &Host) -> Allowing {
    let requests = h.state.pair_requests.clone();
    let mut events = requests.subscribe();
    Allowing(tokio::spawn(async move {
        while let Ok(event) = events.recv().await {
            if let crate::identity::pair_requests::PairEvent::Requested(r) = event {
                requests.answer(&r.request_id, true);
            }
        }
    }))
}

async fn pair_by_key(h: &Host, device_id: &str, key: u8) -> (StatusCode, Value) {
    let _allowing = allow_pairings(h);
    let invite = h.ok("device.pair_invite", json!({})).await;
    let res = h
        .server
        .post("/zwiim/v1/device.pair")
        .json(&json!({
            "code": invite["code"],
            "device_id": device_id,
            "device_name": "Phone",
            "device_pubkey": device_key(key),
        }))
        .await;
    (res.status_code(), res.json::<Value>())
}

/// A device paired the legacy way, holding a bearer credential.
async fn bearer_device(h: &Host, device_id: &str) -> String {
    crate::identity::trusted_devices::register(&h.state.db.conn, device_id, "Laptop")
        .await
        .unwrap()
}

#[tokio::test]
async fn device_pair_invite_list_and_revoke() {
    let h = host(false).await;
    let _allowing = allow_pairings(&h);
    let host_id = h.ok("host.hello", json!({})).await["host_id"].clone();
    let static_pubkey = h.state.host_keys.get().unwrap().static_pubkey();

    // The v2 QR payload: no addresses, no private material, and no Cloud
    // while the host is not enrolled (an enrolled host's is v3, naming it).
    let invite = h.ok("device.pair_invite", json!({})).await;
    let mut fields: Vec<_> = invite.as_object().unwrap().keys().cloned().collect();
    fields.sort();
    assert_eq!(
        fields,
        ["code", "expires_at", "host_id", "host_static_pubkey", "v"]
    );
    assert_eq!(invite["v"], 2);
    assert_eq!(invite["host_id"], host_id);
    assert_eq!(invite["host_static_pubkey"], static_pubkey);

    // `device.pair` needs no credential: the code authorizes it.
    let pair = |code: &Value, device_id: &str, key: u8| {
        h.server.post("/zwiim/v1/device.pair").json(&json!({
            "code": code,
            "device_id": device_id,
            "device_name": "Phone",
            "device_pubkey": device_key(key),
        }))
    };
    let res = pair(&invite["code"], "dev-1", 1).await;
    assert_eq!(res.status_code(), StatusCode::OK);
    assert_eq!(
        res.json::<Value>(),
        json!({"host_id": host_id, "device_id": "dev-1"})
    );

    // Reused code.
    let res = pair(&invite["code"], "dev-2", 2).await;
    assert_eq!(res.status_code(), StatusCode::FORBIDDEN);
    assert_eq!(res.json::<Value>()["error"]["code"], "permission_denied");
    // Unknown code.
    let res = pair(&json!("not-a-code"), "dev-2", 2).await;
    assert_eq!(res.json::<Value>()["error"]["code"], "permission_denied");
    // Malformed.
    let res = h
        .server
        .post("/zwiim/v1/device.pair")
        .json(&json!({"code": "x", "device_id": "dev-2", "device_pubkey": device_key(2), "secret": 1}))
        .await;
    assert_eq!(res.json::<Value>()["error"]["code"], "invalid_request");

    let listed = h.ok("device.list", json!({})).await;
    let devices = listed["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 1);
    let d = &devices[0];
    assert_eq!(d["device_id"], "dev-1");
    assert_eq!(d["device_name"], "Phone");
    assert_eq!(d["status"], "trusted");
    assert_eq!(d["device_pubkey"], device_key(1));
    assert!(d["revoked_at"].is_null());
    assert!(
        d.get("id").is_none() && d.get("credential_hash").is_none(),
        "{d}"
    );

    assert_eq!(
        h.ok("device.revoke", json!({"device_id": "dev-1"})).await,
        json!({})
    );
    let d = &h.ok("device.list", json!({})).await["devices"][0];
    assert_eq!(d["status"], "revoked");
    assert!(d["revoked_at"].is_string());
    assert_eq!(
        crate::identity::trusted_devices::authenticate_key(&h.state.db.conn, &device_key(1))
            .await
            .unwrap(),
        None
    );
    assert_eq!(
        h.err("device.revoke", json!({"device_id": "nope"})).await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    assert_eq!(h.err("device.revoke", json!({})).await.1, "invalid_request");
}

#[tokio::test]
async fn a_pairing_waits_for_the_owners_answer() {
    let h = host(false).await;
    for (allow, status) in [(true, StatusCode::OK), (false, StatusCode::FORBIDDEN)] {
        let invite = h.ok("device.pair_invite", json!({})).await;
        let pairing = h.server.post("/zwiim/v1/device.pair").json(&json!({
            "code": invite["code"],
            "device_id": "dev-1",
            "device_name": "Pixel 8",
            "device_pubkey": device_key(1),
        }));
        let answering = async {
            let request = loop {
                let waiting = h.ok("device.pair_requests", json!({})).await["requests"].clone();
                if let Some(r) = waiting.as_array().and_then(|w| w.first()).cloned() {
                    break r;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            };
            assert_eq!(request["device_name"], "Pixel 8");
            assert!(request["match_code"].is_null(), "no handshake over HTTP: {request}");
            assert_eq!(request["reused"], false);
            let id = request["request_id"].clone();
            assert_eq!(h.ok("device.pair_answer", json!({"request_id": id, "allow": allow})).await, json!({}));
            id
        };
        let (res, id) = tokio::join!(pairing, answering);
        assert_eq!(res.status_code(), status, "allow={allow}");
        assert_eq!(h.ok("device.pair_requests", json!({})).await["requests"], json!([]));
        assert_eq!(
            h.err("device.pair_answer", json!({"request_id": id, "allow": true})).await,
            (StatusCode::NOT_FOUND, "not_found".into())
        );
    }
}

#[tokio::test]
async fn device_key_conflicts_and_repairing() {
    let h = host(false).await;
    assert_eq!(pair_by_key(&h, "dev-1", 1).await.0, StatusCode::OK);
    // One key, one device.
    let (status, body) = pair_by_key(&h, "dev-2", 1).await;
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (StatusCode::CONFLICT, Some("already_exists"))
    );
    // A revoked device is trusted again only by pairing again.
    h.ok("device.revoke", json!({"device_id": "dev-1"})).await;
    assert_eq!(pair_by_key(&h, "dev-1", 1).await.0, StatusCode::OK);
    assert_eq!(
        h.ok("device.list", json!({})).await["devices"][0]["status"],
        "trusted"
    );
}

#[tokio::test]
async fn a_paired_device_cannot_manage_devices_or_claim_the_host() {
    let h = host(false).await;
    let credential = bearer_device(&h, "dev-1").await;

    // Normal operations stay available to a trusted device…
    let (status, _) = h.call_as(&credential, "workspace.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    // …and it is recorded as seen.
    let d = &h.ok("device.list", json!({})).await["devices"][0];
    assert!(d["last_seen_at"].is_string(), "{d}");

    // Local-authority operations are refused in the Zwiim shape.
    for (op, body) in [
        ("device.pair_invite", json!({})),
        ("device.list", json!({})),
        ("device.revoke", json!({"device_id": "dev-1"})),
        ("device.pair_requests", json!({})),
        ("device.pair_answer", json!({"request_id": "r", "allow": true})),
        ("host.claim", json!({"user_id": "u-mallory"})),
        ("host.restart", json!({"mode": "now"})),
        ("host.update.set_channel", json!({"channel": "beta"})),
        ("agent.setup", json!({"agent": "claude_code"})),
        ("agent.cancel_setup", json!({"agent": "codex"})),
        ("agent.remove_download", json!({"agent": "codex"})),
        ("agent.sign_in", json!({"agent": "codex"})),
        (
            "agent.save_key",
            json!({"agent": "codex", "key": "sk-test-device-0001"}),
        ),
        ("agent.remove_key", json!({"agent": "codex"})),
        ("agent.sign_out", json!({"agent": "codex"})),
        ("agent.registry", json!({})),
        ("agent.add_from_registry", json!({"registry_id": "goose"})),
        (
            "agent.save_custom",
            json!({"name": "Mine", "command": "/bin/sh"}),
        ),
        ("agent.remove_custom", json!({"id": "goose"})),
        ("host.recent_projects", json!({})),
        (
            "device.update",
            json!({"device_id": "dev-1", "browser_access": "control"}),
        ),
        ("browser.engine.reset", json!({})),
        (
            "browser.view.open",
            json!({"tab_id": "t", "viewport": {"width": 800, "height": 600}}),
        ),
        ("browser.view.close", json!({"stream_id": "s"})),
        ("browser.sites.get", json!({"session_id": "s"})),
        (
            "browser.sites.set",
            json!({"session_id": "s", "sites": ["example.com"]}),
        ),
        ("browser.login.get", json!({"session_id": "s"})),
        (
            "browser.login.save",
            json!({"session_id": "s", "sites": ["example.com"]}),
        ),
        ("browser.login.forget", json!({"session_id": "s"})),
        ("browser.timeline.list", json!({"session_id": "s"})),
        (
            "browser.timeline.image",
            json!({"session_id": "s", "seq": 1}),
        ),
        ("browser.downloads.location", json!({})),
        ("browser.downloads.set_location", json!({"root": "/tmp"})),
    ] {
        let (status, body) = h.call_as(&credential, op, body).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{op}");
        assert_eq!(
            body,
            json!({"error": {"code": "permission_denied", "message": "This operation requires local host authority"}}),
            "{op}"
        );
    }
    // Nothing changed.
    assert_eq!(h.state.lifecycle.requested(), None);
    assert_eq!(
        h.ok("device.list", json!({})).await["devices"][0]["status"],
        "trusted"
    );
    assert_eq!(h.ok("host.hello", json!({})).await["owner"], Value::Null);

    // The legacy `/api` device management is host-only too.
    for route in [
        "pairing_invitation_create",
        "trusted_device_list",
        "trusted_device_revoke",
    ] {
        let res = h
            .server
            .post(&format!("/api/{route}"))
            .authorization_bearer(&credential)
            .json(&json!({"deviceId": "dev-1"}))
            .await;
        assert_eq!(res.status_code(), StatusCode::FORBIDDEN, "{route}");
    }
    let res = h
        .server
        .post("/api/trusted_device_list")
        .authorization_bearer(HOST_TOKEN)
        .await;
    assert_eq!(res.status_code(), StatusCode::OK);

    // Unknown and revoked devices do not authenticate at all.
    assert_eq!(
        h.call_as("unknown-credential", "workspace.list", json!({}))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    h.ok("device.revoke", json!({"device_id": "dev-1"})).await;
    let (status, body) = h.call_as(&credential, "workspace.list", json!({})).await;
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (StatusCode::UNAUTHORIZED, Some("unauthenticated"))
    );
}

async fn expect_revoked_close(ws: &mut TestWebSocket) {
    use axum_test::WsMessage;
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(5), ws.receive_message())
            .await
            .expect("close within 5s");
        match msg {
            WsMessage::Close(Some(frame)) => {
                assert_eq!(
                    u16::from(frame.code),
                    crate::web::auth::WS_CLOSE_DEVICE_REVOKED
                );
                assert_eq!(frame.reason.as_str(), "device_revoked");
                return;
            }
            WsMessage::Close(None) => panic!("closed without the revocation code"),
            _ => {}
        }
    }
}

#[tokio::test]
async fn revoking_a_device_closes_its_open_sockets() {
    let h = host(true).await;
    let credential = bearer_device(&h, "dev-1").await;
    let other = bearer_device(&h, "dev-2").await;

    let mut zwiim_ws = h.ws_as("/zwiim/v1/ws", &credential).await;
    let mut legacy_ws = h.ws_as("/ws/events", &credential).await;
    let mut other_ws = h.ws_as("/zwiim/v1/ws", &other).await;
    let mut host_ws = h.ws().await;
    // Both sockets are live before the revocation.
    zwiim_ws.send_json(&json!({"op": "ping"})).await;
    recv(&mut zwiim_ws).await;
    tokio::time::sleep(Duration::from_millis(100)).await;

    h.ok("device.revoke", json!({"device_id": "dev-1"})).await;
    expect_revoked_close(&mut zwiim_ws).await;
    expect_revoked_close(&mut legacy_ws).await;

    // Other devices and the host keep their sockets.
    for ws in [&mut other_ws, &mut host_ws] {
        ws.send_json(&json!({"op": "ping"})).await;
        assert_eq!(recv(ws).await["type"], "pong");
    }

    // The revoked device cannot open a new one.
    let res = h
        .server
        .get("/zwiim/v1/ws")
        .add_header(
            "sec-websocket-protocol",
            format!(
                "zwiim-events, zwiim-token.{}",
                URL_SAFE_NO_PAD.encode(&credential)
            ),
        )
        .await;
    assert_eq!(res.status_code(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn pairing_invites_wait_for_the_host_identity() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::db::init_database(dir.path(), "test").await.unwrap();
    let mut state = AppState::new_for_test(db, dir.path().to_path_buf());
    state.host_keys = Default::default();
    let app = build_router(
        Arc::new(state),
        HOST_TOKEN.to_string(),
        dir.path().to_path_buf(),
        Arc::new(ShutdownSignal::new()),
    );
    let server = TestServer::new(app).unwrap();
    let res = server
        .post("/zwiim/v1/device.pair_invite")
        .authorization_bearer(HOST_TOKEN)
        .json(&json!({}))
        .await;
    assert_eq!(res.status_code(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(res.json::<Value>()["error"]["code"], "identity_unavailable");
}

#[tokio::test]
async fn hello_carries_the_compatibility_handshake() {
    let h = host(false).await;

    // An older client says nothing: every field is still served, no verdict.
    let hello = h.ok("host.hello", json!({})).await;
    assert_eq!(hello["protocol"], "zwiim/1");
    assert_eq!(hello["revision"], super::compat::PROTOCOL_REVISION);
    assert_eq!(
        hello["min_client_revision"],
        super::compat::MIN_CLIENT_REVISION
    );
    assert!(hello["capabilities"]
        .as_array()
        .is_some_and(|c| c.iter().any(|v| v == "session.usage")));
    assert_eq!(hello["compat"], Value::Null);

    // A client introduces itself; unknown fields never fail the handshake.
    let hello = h
        .ok(
            "host.hello",
            json!({"client": {"app": "mobile", "version": "9.9.9", "revision": 99,
                   "capabilities": ["from.the.future"], "brand_new": {"x": 1}},
                   "top_level_new": true}),
        )
        .await;
    assert_eq!(hello["compat"], "compatible");

    // No body at all is the same as `{}`.
    let res = h
        .server
        .post("/zwiim/v1/host.hello")
        .authorization_bearer(HOST_TOKEN)
        .await;
    assert_eq!(res.status_code(), StatusCode::OK);
    assert_eq!(
        res.json::<Value>()["revision"],
        super::compat::PROTOCOL_REVISION
    );
}

#[tokio::test]
async fn unknown_request_fields_are_named() {
    let h = host(false).await;
    let (status, code, details) = h
        .err_details(
            "workspace.open",
            json!({"workspace_id": h.workspace_id, "from_a_newer_client": 1}),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::BAD_REQUEST, "invalid_request")
    );
    assert_eq!(
        details,
        Some(json!({"reason": "unknown_field", "field": "from_a_newer_client"}))
    );
}

#[tokio::test]
async fn host_instructions_round_trip() {
    let h = host(false).await;
    assert_eq!(
        h.ok("host.instructions", json!({})).await,
        json!({"host": {"general": null, "resolve_conflicts": null}, "workspaces": {}})
    );
    h.ok(
        "host.instructions.set",
        json!({"scope": "host", "general": "Be brief."}),
    )
    .await;
    let saved = h
        .ok(
            "host.instructions.set",
            json!({"scope": "workspace", "workspace_id": h.workspace_id, "resolve_conflicts": "Keep ours."}),
        )
        .await;
    assert_eq!(saved["host"]["general"], "Be brief.");
    assert_eq!(
        saved["workspaces"][&h.workspace_id]["resolve_conflicts"],
        "Keep ours."
    );
    assert_eq!(h.ok("host.instructions", json!({})).await, saved);
    // A worktree has no texts of its own; it uses its root's.
    let (status, code) = h
        .err(
            "host.instructions.set",
            json!({"scope": "workspace", "workspace_id": h.wt_workspace_id, "general": "x"}),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::NOT_FOUND, "not_found")
    );
    let (status, code) = h
        .err(
            "host.instructions.set",
            json!({"scope": "host", "general": "x".repeat(8 * 1024 + 1)}),
        )
        .await;
    assert_eq!(
        (status, code.as_str()),
        (StatusCode::PAYLOAD_TOO_LARGE, "too_large")
    );
}

#[tokio::test]
async fn diagnostics_report_versions_and_state_without_secrets() {
    let h = host(false).await;
    let d = h.ok("host.diagnostics", json!({})).await;
    assert_eq!(d["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(d["channel"], own_channel());
    assert_eq!(
        d["protocol"]["revision"],
        crate::protocol::compat::PROTOCOL_REVISION
    );
    assert_eq!(d["update"]["supported"], false, "{d}");
    assert_eq!(d["update"]["unsupported_reason"], "unsigned_build");
    assert_eq!(d["database"]["schema"]["state"], "current", "{d}");
    for adapter in ["claude", "codex", "opencode"] {
        let a = &d["adapters"][adapter];
        assert!(a["locked_version"].is_string(), "{d}");
        assert!(a["authenticated"].is_boolean(), "{d}");
    }
    let text = d.to_string();
    for secret in [HOST_TOKEN, CONN, "sk-", "token\":", "api_key", "password"] {
        assert!(!text.contains(secret), "{secret} in diagnostics: {text}");
    }
    assert!(
        !text.contains(&h.state.data_dir.to_string_lossy().to_string()),
        "paths leak: {text}"
    );
}

fn b64(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[tokio::test]
async fn attachments_upload_into_the_workspace_and_download_back() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();

    let up = h
        .ok(
            "attachments.upload",
            json!({"workspace_id": wid, "name": "../Q3 report.pdf", "data": b64(b"%PDF-1.7")}),
        )
        .await;
    let id = up["attachment_id"].as_str().unwrap().to_string();
    assert!(crate::attachments::valid_id(&id));
    assert_eq!(
        up,
        json!({"attachment_id": id, "name": "Q3 report.pdf", "size": 8, "mime_type": "application/pdf"})
    );
    let rel = format!(".zwiim/attachments/{id}/Q3 report.pdf");
    assert_eq!(
        std::fs::read(std::path::Path::new(&h.wt).join(&rel)).unwrap(),
        b"%PDF-1.7"
    );

    let down = h
        .ok("files.download", json!({"workspace_id": wid, "path": rel}))
        .await;
    assert_eq!(
        down,
        json!({"name": "Q3 report.pdf", "mime_type": "application/pdf", "size": 8, "data": b64(b"%PDF-1.7")})
    );

    assert_eq!(
        h.err(
            "attachments.upload",
            json!({"workspace_id": wid, "name": "a.txt", "data": "%%%"})
        )
        .await
        .1,
        "invalid_request"
    );
    assert_eq!(
        h.err(
            "attachments.upload",
            json!({"workspace_id": wid, "name": "..", "data": b64(b"x")})
        )
        .await
        .1,
        "invalid_name"
    );
    assert_eq!(
        h.err(
            "attachments.upload",
            json!({"workspace_id": "nope", "name": "a", "data": b64(b"x")})
        )
        .await
        .1,
        "not_found"
    );
}

#[tokio::test]
async fn attachments_upload_into_a_session_s_own_folder() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let scratch = tempfile::tempdir().unwrap();
    let chat = crate::db::service::folder_service::add_chat_folder(
        &h.state.db.conn,
        scratch.path().to_str().unwrap(),
    )
    .await
    .unwrap();
    let free = seed_conversation(&h.state.db, chat.id, AgentType::ClaudeCode).await;
    let free = session_id_of(&h.state, free).await;
    let (in_workspace, _rx) = h.live_session().await;

    // A free session stores in its scratch folder, a workspace session in its
    // worktree.
    for (sid, dir) in [(&free, scratch.path().to_str().unwrap()), (&in_workspace, h.wt.as_str())] {
        let up = h
            .ok(
                "attachments.upload",
                json!({"session_id": sid, "name": "n.txt", "data": b64(b"note")}),
            )
            .await;
        let id = up["attachment_id"].as_str().unwrap();
        let path = std::path::Path::new(dir).join(format!(".zwiim/attachments/{id}/n.txt"));
        assert_eq!(std::fs::read(path).unwrap(), b"note");
    }

    let data = b64(b"x");
    for body in [
        json!({"name": "a", "data": data}),
        json!({"workspace_id": wid, "session_id": free, "name": "a", "data": data}),
    ] {
        assert_eq!(h.err("attachments.upload", body).await.1, "invalid_request");
    }
    assert_eq!(
        h.err(
            "attachments.upload",
            json!({"session_id": "nope", "name": "a", "data": data})
        )
        .await
        .1,
        "not_found"
    );
}

/// A draft for a free session's first message: made by the first upload, added
/// to by later ones, and taken over by `session.start`.
#[tokio::test]
async fn attachments_upload_into_a_draft_that_a_free_start_can_use() {
    let h = host(false).await;
    let scratch_root = h.state.data_dir.join(crate::constants::CHAT_SESSIONS_DIR);

    let first = h
        .ok(
            "attachments.upload",
            json!({"draft": true, "name": "a.txt", "data": b64(b"one")}),
        )
        .await;
    let draft_id = first["draft_id"].as_str().unwrap().to_string();
    let dir = scratch_root.join(&draft_id);
    let id = first["attachment_id"].as_str().unwrap();
    assert_eq!(
        std::fs::read(dir.join(format!(".zwiim/attachments/{id}/a.txt"))).unwrap(),
        b"one"
    );
    // No database rows: the draft is only a directory.
    assert!(crate::db::service::folder_service::list_live_chat_folder_paths(&h.state.db.conn)
        .await
        .unwrap()
        .is_empty());

    let second = h
        .ok(
            "attachments.upload",
            json!({"draft_id": draft_id, "name": "b.txt", "data": b64(b"two")}),
        )
        .await;
    assert_eq!(second["draft_id"], draft_id);
    let id = second["attachment_id"].as_str().unwrap();
    assert_eq!(
        std::fs::read(dir.join(format!(".zwiim/attachments/{id}/b.txt"))).unwrap(),
        b"two"
    );
    let dates: Vec<_> = std::fs::read_dir(&scratch_root).unwrap().flatten().collect();
    assert_eq!(dates.len(), 1);
    assert_eq!(std::fs::read_dir(dates[0].path()).unwrap().count(), 1);

    // A start naming the draft finds the draft's attachments, and no others,
    // and runs in the draft's folder.
    assert_eq!(
        h.err(
            "session.start",
            json!({
                "agent": "claude_code",
                "draft_id": draft_id,
                "blocks": [{"type": "attachment", "attachment_id": "k3F9a2Qx"}],
            }),
        )
        .await
        .1,
        "attachment_not_found"
    );
    let (status, started) = h
        .call(
            "session.start",
            json!({
                "agent": "claude_code",
                "draft_id": draft_id,
                "blocks": [{"type": "attachment", "attachment_id": id}],
            }),
        )
        .await;
    // Without Claude Code installed (as on CI) the start stops at the agent,
    // after the draft's attachment was found. Running in the draft is
    // `session::tests::start_free_in_a_draft_runs_in_that_directory`.
    if status != StatusCode::OK {
        assert_eq!(started["error"]["code"], "agent_not_installed", "{started}");
        return;
    }
    let row = crate::session::resolve(&h.state.db.conn, started["session_id"].as_str().unwrap())
        .await
        .unwrap();
    let folder = crate::db::service::folder_service::get_folder_by_id(&h.state.db.conn, row.folder_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(folder.path, dir.to_string_lossy());
    assert!(dir.join(format!(".zwiim/attachments/{id}/b.txt")).is_file());
}

#[tokio::test]
async fn a_refused_first_file_leaves_no_draft_behind() {
    let h = host(false).await;
    for body in [
        json!({"draft": true, "name": "..", "data": b64(b"x")}),
        json!({"draft": true, "name": "a.txt", "data": "%%%"}),
    ] {
        assert!(h.err("attachments.upload", body).await.1.starts_with("invalid_"));
    }
    let max = crate::attachments::ATTACHMENT_MAX_BYTES;
    assert_eq!(
        h.err(
            "attachments.upload",
            json!({"draft": true, "name": "big", "data": b64(&vec![0u8; max + 1])})
        )
        .await
        .1,
        "attachment_too_large"
    );
    let scratch = h.state.data_dir.join(crate::constants::CHAT_SESSIONS_DIR);
    assert!(!scratch.exists() || std::fs::read_dir(&scratch).unwrap().next().is_none());
}

#[tokio::test]
async fn a_draft_id_is_only_ever_a_draft() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let data = b64(b"x");
    let draft = h
        .ok("attachments.upload", json!({"draft": true, "name": "a", "data": data}))
        .await["draft_id"]
        .as_str()
        .unwrap()
        .to_string();
    let uuid = draft.split_once('/').unwrap().1.to_string();
    let missing = format!("2020-01-01/{uuid}");

    for (case, bad) in [
        "..".to_string(),
        "../..".to_string(),
        format!("../{uuid}"),
        format!("2020-01-01/../{uuid}"),
        format!("/{draft}"),
        h.state.data_dir.to_string_lossy().to_string(),
        format!("{draft}/"),
        format!("{draft}/x"),
        uuid.clone(),
        format!("2020-1-1/{uuid}"),
        format!("{}/{}", draft.split_once('/').unwrap().0, uuid.to_uppercase()),
        format!("{}/{}", draft.split_once('/').unwrap().0, &uuid[1..]),
        String::new(),
    ]
    .into_iter()
    .enumerate()
    {
        for (op, body) in [
            (
                "attachments.upload",
                json!({"draft_id": bad, "name": "a", "data": data}),
            ),
            (
                "session.start",
                json!({"agent": "claude_code", "draft_id": bad, "blocks": [{"type": "text", "text": "hi"}]}),
            ),
        ] {
            assert_eq!(h.err(op, body).await.1, "invalid_input", "{op}, case {case}");
        }
    }
    // Well formed, but no such directory.
    for (op, body) in [
        (
            "attachments.upload",
            json!({"draft_id": missing, "name": "a", "data": data}),
        ),
        (
            "session.start",
            json!({"agent": "claude_code", "draft_id": missing, "blocks": [{"type": "text", "text": "hi"}]}),
        ),
    ] {
        assert_eq!(h.err(op, body).await.1, "not_found", "{op}");
    }
    assert!(!h.state.data_dir.join(crate::constants::CHAT_SESSIONS_DIR).join(&missing).exists());

    // One target at a time, and a workspace session takes no draft.
    for body in [
        json!({"draft": true, "draft_id": draft, "name": "a", "data": data}),
        json!({"draft": true, "workspace_id": wid, "name": "a", "data": data}),
        json!({"draft_id": draft, "workspace_id": wid, "name": "a", "data": data}),
        json!({"draft": false, "name": "a", "data": data}),
    ] {
        assert_eq!(h.err("attachments.upload", body).await.1, "invalid_request");
    }
    assert_eq!(
        h.err(
            "session.start",
            json!({"workspace_id": wid, "agent": "claude_code", "draft_id": draft, "blocks": [{"type": "text", "text": "hi"}]})
        )
        .await
        .1,
        "invalid_input"
    );

    // A directory a Chat folder already holds is no draft any more.
    let dir = h.state.data_dir.join(crate::constants::CHAT_SESSIONS_DIR).join(&draft);
    crate::db::service::folder_service::add_chat_folder(
        &h.state.db.conn,
        dir.to_str().unwrap(),
    )
    .await
    .unwrap();
    for (op, body) in [
        (
            "attachments.upload",
            json!({"draft_id": draft, "name": "a", "data": data}),
        ),
        (
            "session.start",
            json!({"agent": "claude_code", "draft_id": draft, "blocks": [{"type": "text", "text": "hi"}]}),
        ),
    ] {
        assert_eq!(h.err(op, body).await.1, "invalid_input", "{op}");
    }
}

#[tokio::test]
async fn attachments_take_ten_mebibytes_and_refuse_more() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let max = crate::attachments::ATTACHMENT_MAX_BYTES;

    let up = h
        .ok(
            "attachments.upload",
            json!({"workspace_id": wid, "name": "big.bin", "data": b64(&vec![7u8; max])}),
        )
        .await;
    assert_eq!(up["size"], max);
    assert_eq!(
        h.err(
            "attachments.upload",
            json!({"workspace_id": wid, "name": "big.bin", "data": b64(&vec![7u8; max + 1])})
        )
        .await,
        (StatusCode::PAYLOAD_TOO_LARGE, "attachment_too_large".into())
    );

    // Downloads share the cap.
    std::fs::write(
        std::path::Path::new(&h.wt).join("huge.bin"),
        vec![0u8; max + 1],
    )
    .unwrap();
    assert_eq!(
        h.err(
            "files.download",
            json!({"workspace_id": wid, "path": "huge.bin"})
        )
        .await
        .1,
        "file_too_large"
    );
}

#[tokio::test]
async fn files_download_stays_inside_the_workspace() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let outside = h._dir.path().join("secret.txt");
    std::fs::write(&outside, "secret").unwrap();
    #[cfg(unix)]
    crate::test_support::symlink(&outside, std::path::Path::new(&h.wt).join("link.txt"));

    for path in [
        "../secret.txt",
        outside.to_str().unwrap(),
        "link.txt",
        "missing.txt",
        "",
    ] {
        let (status, _) = h
            .err("files.download", json!({"workspace_id": wid, "path": path}))
            .await;
        assert!(status.is_client_error(), "{path}: {status}");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn files_download_guard_keeps_a_link_away_from_hidden_files() {
    use std::os::unix::fs::symlink;
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let wt = std::path::Path::new(&h.wt);
    std::fs::write(wt.join(".env"), "secret").unwrap();
    std::fs::create_dir(wt.join(".keys")).unwrap();
    std::fs::write(wt.join(".keys/a"), "secret").unwrap();
    std::fs::write(wt.join("plain.txt"), "plain").unwrap();
    symlink(".env", wt.join("env.txt")).unwrap();
    symlink(".keys", wt.join("keys")).unwrap();
    symlink("plain.txt", wt.join("same.txt")).unwrap();
    let guarded = |path: &str| json!({"workspace_id": wid, "path": path, "guard_hidden": true});

    for path in ["env.txt", "keys/a"] {
        let (status, _) = h.err("files.download", guarded(path)).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
    }
    // The client decides what a path may name; the guard is about what a link
    // turns it into. So a hidden path asked for by name still reads.
    for path in ["plain.txt", "same.txt", ".env", ".keys/a"] {
        h.ok("files.download", guarded(path)).await;
    }
    // Every other caller keeps following links.
    h.ok(
        "files.download",
        json!({"workspace_id": wid, "path": "env.txt"}),
    )
    .await;
}

#[tokio::test]
async fn the_tree_hides_ignored_and_hidden_files_unless_asked() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let wt = std::path::Path::new(&h.wt);
    std::fs::write(wt.join(".gitignore"), "build/\n").unwrap();
    std::fs::create_dir(wt.join("build")).unwrap();
    std::fs::write(wt.join("build/out.js"), "x").unwrap();
    std::fs::write(wt.join(".env"), "x").unwrap();
    let names = |tree: &Value| -> Vec<(String, bool)> {
        tree.as_array()
            .unwrap()
            .iter()
            .map(|n| (n["name"].as_str().unwrap().to_string(), n["ignored"] == true))
            .collect()
    };
    // A caller from before the rules, sending neither, lists everything as it did.
    let old = names(&h.ok("workspace.tree", json!({"workspace_id": wid, "max_depth": 1})).await);
    assert!(old.contains(&("build".into(), false)), "{old:?}");
    assert!(old.contains(&(".env".into(), false)), "{old:?}");
    let plain = names(
        &h.ok(
            "workspace.tree",
            json!({"workspace_id": wid, "max_depth": 1, "include_ignored": false, "include_hidden": false}),
        )
        .await,
    );
    assert!(!plain.iter().any(|(n, _)| n == "build" || n.starts_with('.')), "{plain:?}");
    // One rule given: the other is as before, all listed.
    let hidden_only = names(
        &h.ok("workspace.tree", json!({"workspace_id": wid, "max_depth": 1, "include_hidden": false}))
            .await,
    );
    assert!(hidden_only.contains(&("build".into(), true)), "{hidden_only:?}");
    assert!(!hidden_only.iter().any(|(n, _)| n.starts_with('.')), "{hidden_only:?}");
    let all = names(
        &h.ok(
            "workspace.tree",
            json!({"workspace_id": wid, "max_depth": 1, "include_ignored": true, "include_hidden": true}),
        )
        .await,
    );
    assert!(all.contains(&("build".into(), true)), "{all:?}");
    assert!(all.contains(&(".env".into(), false)), "{all:?}");
}

#[tokio::test]
async fn find_and_search_list_matches_and_stay_inside_the_workspace() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let wt = std::path::Path::new(&h.wt);
    std::fs::create_dir_all(wt.join("src")).unwrap();
    std::fs::write(wt.join("src/needle.txt"), "one\nfind the needle here\n").unwrap();
    let outside = h._dir.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("needle-secret.txt"), "needle outside\n").unwrap();
    #[cfg(unix)]
    crate::test_support::symlink(&outside, wt.join("away"));

    let found = h
        .ok("files.find", json!({"workspace_id": wid, "query": "needle", "query_id": "panel"}))
        .await;
    assert_eq!(found["files"], json!([{"name": "needle.txt", "path": "src/needle.txt"}]), "{found}");
    assert_eq!(found["truncated"], false);
    let hits = h
        .ok("files.search", json!({"workspace_id": wid, "query": "NEEDLE"}))
        .await;
    assert_eq!(
        hits["matches"],
        json!([{"path": "src/needle.txt", "line": 2, "text": "find the needle here", "start": 9, "end": 15}]),
        "{hits}"
    );
    let scoped = h
        .ok("files.search", json!({"workspace_id": wid, "query": "needle", "path": "src", "limit": 1}))
        .await;
    assert_eq!(scoped["matches"].as_array().unwrap().len(), 1);

    let outside_path = outside.to_string_lossy().into_owned();
    for op in ["files.find", "files.search"] {
        for path in ["../", outside_path.as_str(), "away", "src/../.."] {
            let (status, _) = h
                .err(op, json!({"workspace_id": wid, "query": "needle", "path": path}))
                .await;
            assert!(status.is_client_error(), "{op} {path}: {status}");
        }
        assert_eq!(
            h.err(op, json!({"workspace_id": wid, "query": ""})).await.1,
            "invalid_input",
            "{op}"
        );
    }
    assert_eq!(
        h.err("files.search", json!({"workspace_id": wid, "query": "(", "regex": true}))
            .await
            .1,
        "invalid_input"
    );
}

#[tokio::test]
async fn rename_and_delete_stay_inside_the_workspace() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let wt = std::path::Path::new(&h.wt);
    std::fs::create_dir_all(wt.join("dir/sub")).unwrap();
    std::fs::write(wt.join("dir/sub/a.txt"), "a").unwrap();
    std::fs::write(wt.join("b.txt"), "b").unwrap();

    let renamed = h
        .ok("files.rename", json!({"workspace_id": wid, "path": "dir/sub/a.txt", "new_name": "c.txt"}))
        .await;
    assert_eq!(renamed["path"], "dir/sub/c.txt");
    assert!(wt.join("dir/sub/c.txt").is_file() && !wt.join("dir/sub/a.txt").exists());
    assert_eq!(
        h.err("files.rename", json!({"workspace_id": wid, "path": "b.txt", "new_name": "dir"}))
            .await
            .1,
        "already_exists"
    );
    for new_name in ["../b.txt", "x/y", "", ".git", " .git"] {
        let (status, _) = h
            .err("files.rename", json!({"workspace_id": wid, "path": "b.txt", "new_name": new_name}))
            .await;
        assert!(status.is_client_error(), "{new_name}: {status}");
    }

    let outside = h._dir.path().join("keep");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("precious.txt"), "keep me").unwrap();
    let outside_file = outside.join("precious.txt").to_string_lossy().into_owned();
    #[cfg(unix)]
    crate::test_support::symlink(&outside, wt.join("away"));
    for path in [
        "../keep/precious.txt",
        outside_file.as_str(),
        "away/precious.txt",
        "",
        ".git",
        ".git/HEAD",
        ".GIT",
        ".Git/HEAD",
    ] {
        for (op, body) in [
            ("files.delete", json!({"workspace_id": wid, "path": path})),
            ("files.rename", json!({"workspace_id": wid, "path": path, "new_name": "z"})),
        ] {
            let (status, _) = h.err(op, body).await;
            assert!(status.is_client_error(), "{op} {path}: {status}");
        }
    }
    // Nothing is made in Git's own folder, nor a new one at the top.
    for (path, name) in [
        (".git", "z"),
        (".GIT/hooks", "z"),
        ("", ".git"),
        ("", ".Git"),
        ("dir", ".git"),
        ("dir", " .git"),
    ] {
        let body = json!({"workspace_id": wid, "path": path, "name": name, "kind": "file"});
        let (status, _) = h.err("files.create", body).await;
        assert!(status.is_client_error(), "files.create {path}/{name}: {status}");
    }
    assert!(!wt.join(".git/z").exists() && !wt.join("dir/.git").exists());
    assert!(outside.join("precious.txt").is_file());

    // A dangling link at the new name blocks the rename, untouched.
    #[cfg(unix)]
    {
        crate::test_support::symlink(wt.join("nowhere"), wt.join("dangling"));
        // Nor is a file made through it.
        assert_eq!(
            h.err("files.create", json!({"workspace_id": wid, "path": "", "name": "dangling", "kind": "file"}))
                .await
                .1,
            "already_exists"
        );
        assert!(!wt.join("nowhere").exists());
        assert_eq!(
            h.err("files.rename", json!({"workspace_id": wid, "path": "b.txt", "new_name": "dangling"}))
                .await
                .1,
            "already_exists"
        );
        assert!(std::fs::symlink_metadata(wt.join("dangling")).unwrap().file_type().is_symlink());
        assert!(wt.join("b.txt").is_file());
    }
    // Changing only a name's case works, on a case-insensitive disk too.
    let renamed = h
        .ok("files.rename", json!({"workspace_id": wid, "path": "b.txt", "new_name": "B.txt"}))
        .await;
    assert_eq!(renamed["path"], "B.txt");
    let listed: Vec<String> = std::fs::read_dir(wt)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(listed.contains(&"B.txt".to_string()) && !listed.contains(&"b.txt".to_string()), "{listed:?}");

    // A link goes, never what it points at.
    #[cfg(unix)]
    {
        h.ok("files.delete", json!({"workspace_id": wid, "path": "away"})).await;
        assert!(!wt.join("away").exists() && outside.join("precious.txt").is_file());
    }
    h.ok("files.delete", json!({"workspace_id": wid, "path": "dir"})).await;
    assert!(!wt.join("dir").exists());
    assert_eq!(
        h.err("files.delete", json!({"workspace_id": wid, "path": "dir"})).await.1,
        "not_found"
    );
}

#[tokio::test]
async fn files_download_reads_ranges_past_the_whole_file_cap() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let max = crate::attachments::ATTACHMENT_MAX_BYTES;
    let range_max = crate::protocol::http::RANGE_MAX_BYTES as usize;
    let bytes: Vec<u8> = (0..max + 10).map(|i| (i % 251) as u8).collect();
    std::fs::write(std::path::Path::new(&h.wt).join("big.bin"), &bytes).unwrap();
    let size = bytes.len() as u64;
    let range = |offset: Option<u64>, length: Option<u64>| {
        let mut body = json!({"workspace_id": wid, "path": "big.bin"});
        if let Some(o) = offset {
            body["offset"] = json!(o);
        }
        if let Some(l) = length {
            body["length"] = json!(l);
        }
        body
    };

    // The whole file is still refused past 10 MiB.
    assert_eq!(
        h.err("files.download", range(None, None)).await.1,
        "file_too_large"
    );

    // A small range, from the start.
    let r = h.ok("files.download", range(Some(0), Some(4))).await;
    assert_eq!(
        r,
        json!({"name": "big.bin", "mime_type": "application/octet-stream", "size": size, "offset": 0, "data": b64(&bytes[..4])})
    );

    // `length` alone starts at 0.
    let r = h.ok("files.download", range(None, Some(3))).await;
    assert_eq!(
        (r["offset"].clone(), r["data"].clone()),
        (json!(0), json!(b64(&bytes[..3])))
    );

    // No length, or a huge one, is clamped to 8 MiB.
    for length in [None, Some(u64::MAX)] {
        let r = h.ok("files.download", range(Some(3), length)).await;
        assert_eq!(
            r["data"],
            json!(b64(&bytes[3..3 + range_max])),
            "{length:?}"
        );
    }

    // The tail, the exact end, and past the end.
    let r = h
        .ok("files.download", range(Some(size - 2), Some(10)))
        .await;
    assert_eq!(r["data"], json!(b64(&bytes[bytes.len() - 2..])));
    let r = h.ok("files.download", range(Some(size), Some(10))).await;
    assert_eq!(
        (r["data"].clone(), r["size"].clone()),
        (json!(""), json!(size))
    );
    assert_eq!(
        h.err("files.download", range(Some(size + 1), None)).await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
}

#[tokio::test]
async fn ranged_reads_keep_the_workspace_jail() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let outside = h._dir.path().join("secret.txt");
    std::fs::write(&outside, "secret").unwrap();
    #[cfg(unix)]
    crate::test_support::symlink(&outside, std::path::Path::new(&h.wt).join("link.txt"));
    for path in [
        "../secret.txt",
        outside.to_str().unwrap(),
        "link.txt",
        "missing.txt",
        "",
        ".",
    ] {
        let (status, _) = h
            .err(
                "files.download",
                json!({"workspace_id": wid, "path": path, "offset": 0, "length": 4}),
            )
            .await;
        assert!(status.is_client_error(), "{path}: {status}");
    }
}

#[tokio::test]
async fn the_host_offers_file_ranges() {
    let h = host(false).await;
    let hello = h.ok("host.hello", json!({})).await;
    assert!(hello["capabilities"]
        .as_array()
        .is_some_and(|c| c.iter().any(|v| v == "file_ranges")));
}

#[tokio::test]
async fn attachment_blocks_reach_the_agent_as_one_note() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let (sid, mut rx) = h.live_session().await;

    assert_eq!(
        h.err(
            "session.send",
            json!({"session_id": sid, "blocks": [{"type": "attachment", "attachment_id": "k3F9a2Qx"}]})
        )
        .await,
        (StatusCode::NOT_FOUND, "attachment_not_found".into())
    );
    assert_eq!(
        h.err(
            "session.send",
            json!({"session_id": sid, "blocks": [{"type": "attachment", "attachment_id": "../../etc"}]})
        )
        .await
        .1,
        "attachment_not_found"
    );

    let mut ids = Vec::new();
    for name in ["a.pdf", "b.xlsx"] {
        let up = h
            .ok(
                "attachments.upload",
                json!({"workspace_id": wid, "name": name, "data": b64(b"x")}),
            )
            .await;
        ids.push(up["attachment_id"].as_str().unwrap().to_string());
    }
    h.ok(
        "session.send",
        json!({"session_id": sid, "blocks": [
            {"type": "attachment", "attachment_id": ids[0]},
            {"type": "text", "text": "compare these"},
            {"type": "attachment", "attachment_id": ids[1]},
        ]}),
    )
    .await;
    let Some(ConnectionCommand::Prompt { blocks, .. }) = rx.recv().await else {
        panic!("no prompt");
    };
    let texts: Vec<_> = blocks
        .iter()
        .map(|b| match b {
            PromptInputBlock::Text { text } => text.clone(),
            other => panic!("unexpected block {other:?}"),
        })
        .collect();
    assert_eq!(texts.len(), 2);
    assert_eq!(texts[0], "compare these");
    let wt = std::path::Path::new(&h.wt);
    assert_eq!(
        texts[1],
        crate::attachments::note(&[
            wt.join(format!(".zwiim/attachments/{}/a.pdf", ids[0])),
            wt.join(format!(".zwiim/attachments/{}/b.xlsx", ids[1])),
        ])
    );
}

#[tokio::test]
async fn an_attachment_alone_is_a_prompt() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let up = h
        .ok(
            "attachments.upload",
            json!({"workspace_id": h.wt_workspace_id, "name": "data.csv", "data": b64(b"a,b")}),
        )
        .await;
    h.ok(
        "session.send",
        json!({"session_id": sid, "blocks": [{"type": "attachment", "attachment_id": up["attachment_id"]}]}),
    )
    .await;
    let Some(ConnectionCommand::Prompt { blocks, .. }) = rx.recv().await else {
        panic!("no prompt");
    };
    assert!(
        matches!(&blocks[..], [PromptInputBlock::Text { text }] if text.starts_with(crate::attachments::NOTE_OPEN))
    );
}

/// The follow-ups queued on session `sid`, as `session.list` shows them.
async fn follow_ups_of(h: &Host, sid: &str) -> Value {
    let list = h
        .ok(
            "session.list",
            json!({"workspace_id": h.wt_workspace_id.clone()}),
        )
        .await;
    let row = list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["session_id"] == sid)
        .expect("listed")
        .clone();
    row.get("follow_ups").cloned().unwrap_or(json!([]))
}

fn prompt_text(cmd: Option<ConnectionCommand>) -> String {
    match cmd {
        Some(ConnectionCommand::Prompt { blocks, .. }) => match &blocks[..] {
            [PromptInputBlock::Text { text }, ..] => text.clone(),
            other => panic!("prompt without text: {other:?}"),
        },
        _ => panic!("no prompt"),
    }
}

#[tokio::test]
async fn follow_up_goes_out_at_once_to_an_idle_session() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let sent = h
        .ok(
            "session.follow_up",
            json!({"session_id": sid, "blocks": [{"type": "text", "text": "next"}]}),
        )
        .await;
    assert_eq!(sent, json!({"outcome": "sent"}));
    assert_eq!(prompt_text(rx.recv().await), "next");
    assert_eq!(follow_ups_of(&h, &sid).await, json!([]));

    assert_eq!(
        h.err(
            "session.follow_up",
            json!({"session_id": sid, "blocks": []})
        )
        .await
        .1,
        "invalid_input"
    );
    assert_eq!(
        h.err(
            "session.follow_up",
            json!({"session_id": "nope", "blocks": [{"type": "text", "text": "x"}]})
        )
        .await
        .1,
        "not_found"
    );
}

#[tokio::test]
async fn follow_ups_queue_behind_a_running_turn_and_can_be_changed() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    st.write().await.turn_in_flight = true;

    for (text, image) in [("first", false), ("second", true), ("third", false)] {
        let mut blocks = vec![json!({"type": "text", "text": text})];
        if image {
            blocks.push(json!({"type": "image", "data": "AAAA", "mime_type": "image/png"}));
        }
        let queued = h
            .ok(
                "session.follow_up",
                json!({"session_id": sid, "blocks": blocks}),
            )
            .await;
        assert_eq!(queued, json!({"outcome": "queued"}));
    }
    assert!(rx.try_recv().is_err(), "nothing reaches the busy agent");
    let queue = follow_ups_of(&h, &sid).await;
    let texts: Vec<_> = queue
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["text"].clone())
        .collect();
    assert_eq!(texts, [json!("first"), json!("second"), json!("third")]);
    assert_eq!(queue[1]["attachments"], 1);
    let id = |i: usize| queue[i]["follow_up_id"].as_str().unwrap().to_string();

    h.ok(
        "session.follow_up_edit",
        json!({"session_id": sid, "follow_up_id": id(0), "text": "first, edited"}),
    )
    .await;
    // Text is all the first one has, so clearing it would leave nothing.
    assert_eq!(
        h.err(
            "session.follow_up_edit",
            json!({"session_id": sid, "follow_up_id": id(0), "text": "  "})
        )
        .await
        .1,
        "invalid_input"
    );
    assert_eq!(
        h.err(
            "session.follow_up_edit",
            json!({"session_id": sid, "follow_up_id": "gone", "text": "x"})
        )
        .await
        .1,
        "not_found"
    );
    h.ok(
        "session.follow_up_remove",
        json!({"session_id": sid, "follow_up_id": id(2)}),
    )
    .await;
    // Already gone is fine: another device may have sent or removed it.
    h.ok(
        "session.follow_up_remove",
        json!({"session_id": sid, "follow_up_id": id(2)}),
    )
    .await;

    // Sending one while the turn runs puts it first.
    let moved = h
        .ok(
            "session.follow_up_send",
            json!({"session_id": sid, "follow_up_id": id(1)}),
        )
        .await;
    assert_eq!(moved, json!({"outcome": "queued"}));
    let queue = follow_ups_of(&h, &sid).await;
    let texts: Vec<_> = queue
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["text"].clone())
        .collect();
    assert_eq!(texts, [json!("second"), json!("first, edited")]);

    // Idle, it goes out now.
    st.write().await.turn_in_flight = false;
    let sent = h
        .ok(
            "session.follow_up_send",
            json!({"session_id": sid, "follow_up_id": id(0)}),
        )
        .await;
    assert_eq!(sent, json!({"outcome": "sent"}));
    assert_eq!(prompt_text(rx.recv().await), "first, edited");
    let queue = follow_ups_of(&h, &sid).await;
    assert_eq!(queue.as_array().unwrap().len(), 1);
    assert_eq!(
        h.err(
            "session.follow_up_send",
            json!({"session_id": sid, "follow_up_id": id(0)})
        )
        .await
        .1,
        "not_found"
    );
}

#[tokio::test]
async fn the_next_follow_up_goes_out_when_a_turn_ends() {
    let h = host(false).await;
    crate::follow_ups::spawn_tracker(h.state.clone());
    let (sid, mut rx) = h.live_session().await;
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    st.write().await.turn_in_flight = true;
    for text in ["one", "two"] {
        h.ok(
            "session.follow_up",
            json!({"session_id": sid, "blocks": [{"type": "text", "text": text}]}),
        )
        .await;
    }

    // A stopped turn holds the queue.
    h.emit(AcpEvent::TurnComplete {
        session_id: "agent-native".into(),
        stop_reason: "cancelled".into(),
        agent_type: "claude_code".into(),
    })
    .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(rx.try_recv().is_err(), "held after a stop");
    assert_eq!(follow_ups_of(&h, &sid).await.as_array().unwrap().len(), 2);

    st.write().await.turn_in_flight = true;
    h.emit(AcpEvent::TurnComplete {
        session_id: "agent-native".into(),
        stop_reason: "end_turn".into(),
        agent_type: "claude_code".into(),
    })
    .await;
    let next = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .expect("the queue drains");
    assert_eq!(prompt_text(next), "one");
    for _ in 0..50 {
        if follow_ups_of(&h, &sid).await.as_array().unwrap().len() == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let queue = follow_ups_of(&h, &sid).await;
    assert_eq!(queue[0]["text"], "two");
    assert_eq!(queue.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_steer_the_agent_cannot_take_goes_through_the_queue() {
    let h = host(false).await;
    let (sid, mut rx) = h.live_session().await;
    let steer = |text: &str| json!({"session_id": sid, "blocks": [{"type": "text", "text": text}], "steer": true});

    // Idle: there is no turn to steer, so it starts one.
    assert_eq!(
        h.ok("session.follow_up", steer("now")).await,
        json!({"outcome": "sent"})
    );
    assert_eq!(prompt_text(rx.recv().await), "now");

    // Running, on an agent that cannot take messages mid-turn: it waits.
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    st.write().await.turn_in_flight = true;
    assert_eq!(
        h.ok("session.follow_up", steer("later")).await,
        json!({"outcome": "queued"})
    );
    assert!(rx.try_recv().is_err());
    assert_eq!(follow_ups_of(&h, &sid).await[0]["text"], "later");
}

#[tokio::test]
async fn a_steer_goes_into_the_running_turn() {
    use crate::acp::connection::SteerOutcome;
    let h = host(true).await;
    let (sid, mut rx) = h.live_session().await;
    let st = h.state.connection_manager.get_state(CONN).await.unwrap();
    {
        let mut s = st.write().await;
        s.turn_in_flight = true;
        s.native_steering_available = true;
    }
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "session.subscribe", "subscription_id": "a", "session_id": sid}))
        .await;
    assert_eq!(recv(&mut ws).await["type"], "snapshot");

    // The agent takes the first; its turn has settled by the second.
    let agent = tokio::spawn(async move {
        let mut outcomes = [SteerOutcome::Injected, SteerOutcome::PromptRequired].into_iter();
        let mut sent = vec![];
        while let Some(outcome) = outcomes.next() {
            match rx.recv().await {
                Some(ConnectionCommand::Steer { blocks, reply }) => {
                    sent.push(blocks);
                    let _ = reply.send(Ok(outcome));
                }
                _ => panic!("expected a steer"),
            }
        }
        sent
    });
    let steer = |text: &str| json!({"session_id": sid, "blocks": [{"type": "text", "text": text}], "steer": true});
    assert_eq!(
        h.ok("session.follow_up", steer("use the cache")).await,
        json!({"outcome": "steered"})
    );
    let ev = recv(&mut ws).await;
    assert_eq!(ev["event"]["type"], "agent.steered", "{ev}");
    assert_eq!(
        ev["event"]["payload"]["blocks"],
        json!([{"type": "text", "text": "use the cache"}])
    );
    assert_eq!(follow_ups_of(&h, &sid).await, json!([]));

    // The turn ended before the agent took it: it keeps its place in line.
    assert_eq!(
        h.ok("session.follow_up", steer("and tests")).await,
        json!({"outcome": "queued"})
    );
    assert_eq!(follow_ups_of(&h, &sid).await[0]["text"], "and tests");
    let sent = agent.await.unwrap();
    assert!(matches!(&sent[0][..], [PromptInputBlock::Text { text }] if text == "use the cache"));
}

// ─── browser ─────────────────────────────────────────────────────────────

/// Give the Host a browser on a fake engine.
async fn fake_browser(h: &Host) -> crate::browser::engine::fake::FakeEngine {
    use crate::browser::engine::{fake::FakeEngine, manager::EngineManager};
    let fake = FakeEngine::default();
    let service = crate::browser::service::BrowserService::start(
        EngineManager::new(fake.start_fn()),
        h.state.db.conn.clone(),
        None,
    )
    .await
    .unwrap();
    assert!(h.state.browser.set(service).is_ok());
    fake
}

#[tokio::test]
async fn browser_tabs_over_http() {
    let h = host(false).await;
    let fake = fake_browser(&h).await;
    assert_eq!(
        h.ok("browser.tabs.list", json!({})).await,
        json!({"tabs": [], "engine": {"state": "stopped"}})
    );

    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let owner = json!({"kind": "session", "session_id": sid});
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": owner, "url": "http://localhost:5173/"}),
        )
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    assert_eq!(tab["owner"], owner);
    assert_eq!(tab["url"], "http://localhost:5173/");
    assert_eq!(tab["discarded"], false);
    let personal = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    assert_eq!(personal["url"], "about:blank");

    let listed = h.ok("browser.tabs.list", json!({"session_id": sid})).await;
    assert_eq!(listed["tabs"].as_array().unwrap().len(), 1);
    assert_eq!(listed["tabs"][0]["tab_id"], tab_id.as_str());
    assert_eq!(listed["engine"]["state"], "running");
    assert!(listed["engine"]["version"].is_string());
    assert_eq!(
        h.ok("browser.tabs.list", json!({})).await["tabs"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    h.ok(
        "browser.tab.navigate",
        json!({"tab_id": tab_id, "url": "https://example.com/"}),
    )
    .await;
    fake.wait_url("https://example.com/").await;
    h.ok(
        "browser.tab.navigate",
        json!({"tab_id": tab_id, "action": "reload"}),
    )
    .await;
    assert_eq!(fake.calls("Page.reload").len(), 1);

    for body in [
        json!({"tab_id": tab_id}),
        json!({"tab_id": tab_id, "url": "https://example.com/", "action": "back"}),
        json!({"tab_id": tab_id, "action": "sideways"}),
    ] {
        assert_eq!(
            h.err("browser.tab.navigate", body).await,
            (StatusCode::BAD_REQUEST, "invalid_request".into())
        );
    }
    assert_eq!(
        h.err(
            "browser.tab.navigate",
            json!({"tab_id": tab_id, "url": "file:///etc/passwd"}),
        )
        .await,
        (StatusCode::UNPROCESSABLE_ENTITY, "unsupported_url".into())
    );
    assert_eq!(
        h.err(
            "browser.tab.open",
            json!({"owner": {"kind": "session", "session_id": "nope"}}),
        )
        .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );

    h.ok("browser.tab.close", json!({"tab_id": tab_id})).await;
    assert_eq!(
        h.err("browser.tab.close", json!({"tab_id": tab_id})).await,
        (StatusCode::NOT_FOUND, "tab_not_found".into())
    );
    assert_eq!(
        h.err(
            "browser.tab.navigate",
            json!({"tab_id": tab_id, "action": "stop"})
        )
        .await,
        (StatusCode::NOT_FOUND, "tab_not_found".into())
    );
    assert_eq!(
        h.ok("browser.engine.reset", json!({})).await["engine"]["state"],
        "running"
    );
}

/// Frames until one of `kind` that `matches`; panics after 50 others.
async fn browser_frame(
    ws: &mut TestWebSocket,
    kind: &str,
    matches: impl Fn(&Value) -> bool,
) -> Value {
    for _ in 0..50 {
        let frame = recv(ws).await;
        if frame["type"] == kind && matches(&frame) {
            return frame;
        }
    }
    panic!("no {kind} frame");
}

#[tokio::test]
async fn browser_subscribe_streams_tabs_and_the_engine() {
    let h = host(true).await;
    let _fake = fake_browser(&h).await;
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "browser.subscribe"})).await;
    assert_eq!(
        recv(&mut ws).await,
        json!({"type": "browser.snapshot", "tabs": [], "engine": {"state": "stopped"}, "ui_requests": [], "signin": false, "signin_site": null, "signin_browser": null, "signin_auto": false})
    );

    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "personal"}, "url": "https://example.com/"}),
        )
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    let running = browser_frame(&mut ws, "browser.engine.state", |f| {
        f["engine"]["state"] == "running"
    })
    .await;
    assert!(running["engine"]["version"].is_string());
    let state = browser_frame(&mut ws, "browser.tab.state", |f| {
        f["tab"]["tab_id"] == tab_id.as_str()
    })
    .await;
    assert_eq!(state["tab"]["owner"], json!({"kind": "personal"}));
    assert_no_internal_keys(&state);

    h.ok("browser.tab.close", json!({"tab_id": tab_id})).await;
    assert_eq!(
        browser_frame(&mut ws, "browser.tab.removed", |_| true).await,
        json!({"type": "browser.tab.removed", "tab_id": tab_id, "owner": {"kind": "personal"}})
    );

    // Subscribing again starts over from a snapshot.
    ws.send_json(&json!({"op": "browser.subscribe"})).await;
    let again = browser_frame(&mut ws, "browser.snapshot", |_| true).await;
    assert_eq!(again["tabs"], json!([]));
    assert_eq!(again["engine"]["state"], "running");
}

#[tokio::test]
async fn a_page_dialog_reaches_clients_and_the_first_answer_wins() {
    let h = host(true).await;
    let fake = fake_browser(&h).await;
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "personal"}, "url": "https://example.com/"}),
        )
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "browser.subscribe"})).await;
    browser_frame(&mut ws, "browser.snapshot", |_| true).await;

    let target = fake.wait_url("https://example.com/").await;
    let session = fake.lock().targets[&target].session.clone().unwrap();
    fake.emit(
        "Page.javascriptDialogOpening",
        json!({"type": "confirm", "message": "Leave?", "url": "https://example.com/"}),
        Some(&session),
    );
    let request = browser_frame(&mut ws, "browser.ui.request", |_| true).await["request"].clone();
    let request_id = request["request_id"].as_str().unwrap().to_string();
    assert_eq!(
        request,
        json!({"request_id": request_id, "tab_id": tab_id, "owner": {"kind": "personal"},
               "kind": "dialog", "dialog": "confirm", "message": "Leave?",
               "url": "https://example.com/"})
    );

    // A client that subscribes now still sees it.
    let mut late = h.ws().await;
    late.send_json(&json!({"op": "browser.subscribe"})).await;
    let snapshot = browser_frame(&mut late, "browser.snapshot", |_| true).await;
    assert_eq!(snapshot["ui_requests"], json!([request]));

    let answer = json!({"request_id": request_id, "answer": {"kind": "dialog", "accept": false}});
    assert_eq!(h.ok("browser.ui.answer", answer.clone()).await, json!({}));
    assert_eq!(
        fake.calls("Page.handleJavaScriptDialog"),
        vec![json!({"accept": false})]
    );
    assert_eq!(
        browser_frame(&mut ws, "browser.ui.done", |_| true).await,
        json!({"type": "browser.ui.done", "request_id": request_id, "tab_id": tab_id})
    );
    assert_eq!(
        h.err("browser.ui.answer", answer).await,
        (StatusCode::NOT_FOUND, "request_not_found".into())
    );
    assert_eq!(
        h.err(
            "browser.ui.answer",
            json!({"request_id": request_id, "answer": {"kind": "dialog"}}),
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_request".into())
    );
}

#[tokio::test]
async fn a_file_chooser_gets_files_of_its_sessions_workspace_only() {
    let h = host(true).await;
    let fake = fake_browser(&h).await;
    let wt = std::path::Path::new(&h.wt);
    std::fs::write(wt.join("photo.png"), b"png").unwrap();
    std::fs::write(wt.join(".env"), b"SECRET=1").unwrap();
    crate::test_support::symlink(wt.join(".env"), wt.join("notes.txt"));
    crate::test_support::symlink("/etc/hosts", wt.join("hosts"));

    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "session", "session_id": sid}, "url": "https://example.com/"}),
        )
        .await;
    let target = fake.wait_url("https://example.com/").await;
    let session = fake.lock().targets[&target].session.clone().unwrap();
    let mut ws = h.ws().await;
    ws.send_json(&json!({"op": "browser.subscribe"})).await;
    browser_frame(&mut ws, "browser.snapshot", |_| true).await;
    fake.emit(
        "Page.fileChooserOpened",
        json!({"frameId": target, "mode": "selectSingle", "backendNodeId": 7}),
        Some(&session),
    );
    let request = browser_frame(&mut ws, "browser.ui.request", |_| true).await["request"].clone();
    assert_eq!(request["kind"], "file_chooser");
    assert_eq!(request["tab_id"], tab["tab_id"]);
    assert_eq!(request["multiple"], false);
    let request_id = request["request_id"].as_str().unwrap().to_string();

    let answer = |workspace_id: &str, path: &str| {
        json!({"request_id": request_id, "answer":
               {"kind": "file_chooser", "accept": true, "workspace_id": workspace_id, "paths": [path]}})
    };
    for (body, refused) in [
        (
            answer(&h.workspace_id, "photo.png"),
            (StatusCode::FORBIDDEN, "permission_denied"),
        ),
        (
            answer(&h.wt_workspace_id, "../photo.png"),
            (StatusCode::BAD_REQUEST, "invalid_input"),
        ),
        (
            answer(&h.wt_workspace_id, "missing.png"),
            (StatusCode::NOT_FOUND, "not_found"),
        ),
        (
            answer(&h.wt_workspace_id, "hosts"),
            (StatusCode::NOT_FOUND, "not_found"),
        ),
        (
            answer(&h.wt_workspace_id, "notes.txt"),
            (StatusCode::NOT_FOUND, "not_found"),
        ),
        (
            json!({"request_id": request_id, "answer": {"kind": "file_chooser", "accept": true,
                   "workspace_id": h.wt_workspace_id, "paths": ["photo.png"], "files": ["/etc/hosts"]}}),
            (StatusCode::BAD_REQUEST, "invalid_request"),
        ),
    ] {
        assert_eq!(
            h.err("browser.ui.answer", body.clone()).await,
            (refused.0, refused.1.into()),
            "{body}"
        );
    }
    assert!(fake.calls("DOM.setFileInputFiles").is_empty());

    h.ok("browser.ui.answer", answer(&h.wt_workspace_id, "photo.png"))
        .await;
    let photo = zwiim_platform::paths::resolve(wt.join("photo.png")).unwrap();
    assert_eq!(
        fake.calls("DOM.setFileInputFiles"),
        vec![json!({"files": [photo], "backendNodeId": 7})]
    );
    browser_frame(&mut ws, "browser.ui.done", |_| true).await;
}

#[tokio::test]
async fn files_dropped_on_a_tab_come_from_its_sessions_workspace() {
    let h = host(true).await;
    let fake = fake_browser(&h).await;
    let wt = std::path::Path::new(&h.wt);
    std::fs::write(wt.join("photo.png"), b"png").unwrap();
    let uploaded = crate::attachments::store(wt, "scan.pdf", b"pdf")
        .await
        .unwrap();

    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "session", "session_id": sid}, "url": "https://example.com/"}),
        )
        .await;
    let drop = |workspace_id: &str, extra: Value| {
        let mut body =
            json!({"tab_id": tab["tab_id"], "x": 5, "y": 6, "workspace_id": workspace_id});
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        body
    };
    for (body, refused) in [
        (
            drop(&h.workspace_id, json!({"paths": ["photo.png"]})),
            (StatusCode::FORBIDDEN, "permission_denied"),
        ),
        (
            drop(&h.wt_workspace_id, json!({})),
            (StatusCode::BAD_REQUEST, "invalid_request"),
        ),
        (
            drop(&h.wt_workspace_id, json!({"attachment_ids": ["nope"]})),
            (StatusCode::NOT_FOUND, "attachment_not_found"),
        ),
    ] {
        assert_eq!(
            h.err("browser.tab.drop", body.clone()).await,
            (refused.0, refused.1.into()),
            "{body}"
        );
    }
    assert!(fake.calls("Input.dispatchDragEvent").is_empty());

    h.ok(
        "browser.tab.drop",
        drop(
            &h.wt_workspace_id,
            json!({"paths": ["photo.png"], "attachment_ids": [uploaded.attachment_id]}),
        ),
    )
    .await;
    let dropped = fake.calls("Input.dispatchDragEvent");
    assert_eq!(dropped.len(), 3);
    let files = dropped[2]["data"]["files"].as_array().unwrap();
    assert_eq!(
        files[0],
        json!(zwiim_platform::paths::resolve(wt.join("photo.png")).unwrap())
    );
    assert!(files[1].as_str().unwrap().ends_with("scan.pdf"));
}

#[tokio::test]
async fn printing_a_missing_tab_is_not_found() {
    let h = host(false).await;
    let _fake = fake_browser(&h).await;
    assert_eq!(
        h.err("browser.tab.print", json!({"tab_id": "nope"})).await,
        (StatusCode::NOT_FOUND, "tab_not_found".into())
    );
}

#[tokio::test]
async fn browser_downloads_list_the_tabs_folder_newest_first() {
    let h = host(false).await;
    let _fake = fake_browser(&h).await;
    assert_eq!(
        h.err("browser.downloads.list", json!({"tab_id": "nope"}))
            .await,
        (StatusCode::NOT_FOUND, "tab_not_found".into())
    );
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "session", "session_id": sid}}),
        )
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    let own = std::path::Path::new(&h.wt)
        .join(".zwiim/browser")
        .join(&sid[..8]);
    // The Mac learns its own folder, so this skips `ok`'s path check.
    let list = || async {
        let (status, body) = h
            .call_as(HOST_TOKEN, "browser.downloads.list", json!({"tab_id": tab_id}))
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    };
    // Nothing saved yet: the folder, and no files.
    assert_eq!(list().await, json!({"folder": own, "files": []}));

    std::fs::create_dir_all(own.join("sub")).unwrap();
    for (name, secs) in [("old.csv", 1_000), ("new.pdf", 2_000), (".hidden", 3_000)] {
        let path = own.join(name);
        std::fs::write(&path, "abc").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs))
            .unwrap();
    }
    let files = json!([
        {"name": "new.pdf", "size": 3, "modified_ms": 2_000_000},
        {"name": "old.csv", "size": 3, "modified_ms": 1_000_000},
    ]);
    assert_eq!(list().await, json!({"folder": own, "files": files}));

    // A paired device sees what is there, never where on the Mac.
    let device = bearer_device(&h, "dev-1").await;
    let (status, body) = h
        .call_as(&device, "browser.downloads.list", json!({"tab_id": tab_id}))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({"folder": "", "files": files}));
}

#[tokio::test]
async fn a_sessions_strict_site_list_is_kept_and_checked() {
    let h = host(false).await;
    let _fake = fake_browser(&h).await;
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    assert_eq!(
        h.ok("browser.sites.get", json!({"session_id": sid})).await,
        json!({"sites": []})
    );
    assert_eq!(
        h.ok(
            "browser.sites.set",
            json!({"session_id": sid, "sites": ["https://GitHub.com/zwiim", "*.example.com"]})
        )
        .await,
        json!({"sites": ["github.com", "*.example.com"]})
    );
    assert_eq!(
        h.ok("browser.sites.get", json!({"session_id": sid})).await,
        json!({"sites": ["github.com", "*.example.com"]})
    );
    let (status, body) = h
        .call(
            "browser.sites.set",
            json!({"session_id": sid, "sites": ["not a site"]}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_site");
    let (status, _) = h
        .call("browser.sites.get", json!({"session_id": "nope"}))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_workspace_login_is_listed_saved_and_forgotten_by_site() {
    use crate::browser::engine::{fake::FakeEngine, manager::EngineManager};
    let h = host(false).await;
    let dir = tempfile::tempdir().unwrap();
    let fake = FakeEngine::default();
    let service = crate::browser::service::BrowserService::start(
        EngineManager::new(fake.start_fn()),
        h.state.db.conn.clone(),
        Some(crate::browser::snapshot::Snapshot::with_key(
            dir.path().join("personal.snapshot"),
            [5; 32],
        )),
    )
    .await
    .unwrap();
    assert!(h.state.browser.set(service.clone()).is_ok());
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    assert_eq!(
        h.ok("browser.login.get", json!({"session_id": sid})).await,
        json!({"available": [], "saved": []})
    );
    h.ok(
        "browser.tab.open",
        json!({"owner": {"kind": "session", "session_id": sid}}),
    )
    .await;
    let ctx = fake.tab_targets()[0]["browserContextId"]
        .as_str()
        .unwrap()
        .to_string();
    fake.lock().cookies.insert(
        ctx,
        vec![json!({ "name": "sid", "value": "secret", "domain": "app.example", "path": "/" })],
    );
    assert_eq!(
        h.ok("browser.login.get", json!({"session_id": sid})).await,
        json!({"available": ["app.example"], "saved": []})
    );
    assert_eq!(
        h.err(
            "browser.login.save",
            json!({"session_id": sid, "sites": ["x.example"]})
        )
        .await,
        (StatusCode::CONFLICT, "nothing_to_save".into())
    );
    assert_eq!(
        h.ok(
            "browser.login.save",
            json!({"session_id": sid, "sites": ["app.example"]})
        )
        .await,
        json!({"saved": ["app.example"]})
    );
    assert_eq!(
        h.ok("browser.login.get", json!({"session_id": sid})).await["saved"],
        json!(["app.example"])
    );
    assert_eq!(
        h.ok("browser.login.forget", json!({"session_id": sid}))
            .await,
        json!({"saved": []})
    );
    assert_eq!(
        h.err(
            "browser.login.save",
            json!({"session_id": sid, "sites": []})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let (status, _) = h
        .call("browser.login.get", json!({"session_id": "nope"}))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_sessions_browser_steps_are_listed_with_their_pictures() {
    let h = host(false).await;
    let _fake = fake_browser(&h).await;
    let dir = tempfile::tempdir().unwrap();
    let browser = h.state.browser.get().unwrap().clone();
    browser.keep_timeline(dir.path().to_path_buf());
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    assert_eq!(
        h.ok("browser.timeline.list", json!({"session_id": sid}))
            .await,
        json!({"steps": []})
    );
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "session", "session_id": sid}}),
        )
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap();
    browser.record_step(&sid, tab_id, "Clicked".into()).await;
    browser
        .record_step(&sid, tab_id, "Pressed Enter".into())
        .await;
    let listed = h
        .ok("browser.timeline.list", json!({"session_id": sid}))
        .await;
    let steps = listed["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[0]["action"], "Pressed Enter");
    assert_eq!(steps[0]["seq"], 2);
    assert_eq!(steps[0]["tab_id"], tab_id);
    let older = h
        .ok(
            "browser.timeline.list",
            json!({"session_id": sid, "before": 2, "limit": 5}),
        )
        .await;
    assert_eq!(older["steps"][0]["action"], "Clicked");
    assert_eq!(
        h.ok(
            "browser.timeline.image",
            json!({"session_id": sid, "seq": 1})
        )
        .await,
        json!({"jpeg": crate::browser::engine::fake::screenshot_base64()})
    );
    assert_eq!(
        h.err(
            "browser.timeline.image",
            json!({"session_id": sid, "seq": 9})
        )
        .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
}

#[tokio::test]
async fn browser_downloads_go_to_the_worktree_or_the_chosen_root() {
    let h = host(false).await;
    let fake = fake_browser(&h).await;
    assert_eq!(
        h.ok("browser.downloads.location", json!({})).await,
        json!({"root": null})
    );
    // A repository with its own browser profile: its chats' contexts save
    // straight into their folders.
    h.ok(
        "repository.settings.update",
        json!({"workspace_id": h.wt_workspace_id, "values": {"browser.profile": "own"}}),
    )
    .await;
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    h.ok(
        "browser.tab.open",
        json!({"owner": {"kind": "session", "session_id": sid}}),
    )
    .await;
    let own = std::path::Path::new(&h.wt)
        .join(".zwiim/browser")
        .join(&sid[..8]);
    // The chat's own context's, not the shared profile's.
    let own_ctx = fake.tab_targets()[0]["browserContextId"].clone();
    let path_of = |i: usize| {
        let own: Vec<Value> = fake
            .calls("Browser.setDownloadBehavior")
            .into_iter()
            .filter(|c| c["browserContextId"] == own_ctx)
            .collect();
        std::path::PathBuf::from(own[i]["downloadPath"].as_str().unwrap())
    };
    assert_eq!(path_of(0), own);

    for (root, refused) in [
        ("relative/dir", (StatusCode::BAD_REQUEST, "invalid_input")),
        ("/no/such/folder/here", (StatusCode::NOT_FOUND, "not_found")),
    ] {
        assert_eq!(
            h.err("browser.downloads.set_location", json!({"root": root}))
                .await,
            (refused.0, refused.1.into())
        );
    }
    let chosen = tempfile::tempdir().unwrap();
    let chosen_path = zwiim_platform::paths::resolve(chosen.path()).unwrap();
    assert_eq!(
        h.ok(
            "browser.downloads.set_location",
            json!({"root": chosen.path()})
        )
        .await,
        json!({"root": chosen_path})
    );
    // Open tabs follow at once, to the repository's shared folder.
    let repo = std::path::Path::new(&h.root).file_name().unwrap();
    assert_eq!(
        path_of(1),
        chosen_path.join("zwiim").join(repo).join("downloads")
    );

    // Back to the default; deleting the session removes its own folder.
    h.ok("browser.downloads.set_location", json!({"root": null}))
        .await;
    assert_eq!(path_of(2), own);
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(own.join("report.pdf"), "x").unwrap();
    h.ok("session.delete", json!({"session_id": sid})).await;
    assert!(!own.exists());
    assert!(std::path::Path::new(&h.wt).join(".zwiim").exists());
}

/// The Mac clears Google's cookies from the profile a tab uses; a paired
/// device may not, even for its own session's tab.
#[tokio::test]
async fn the_mac_clears_a_tabs_browser_profile() {
    let h = host(false).await;
    let fake = fake_browser(&h).await;
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "session", "session_id": sid}}),
        )
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    let shared = fake.tab_targets()[0]["browserContextId"]
        .as_str()
        .unwrap()
        .to_string();
    fake.lock().cookies.insert(
        shared.clone(),
        vec![
            json!({"name": "SID", "value": "g", "domain": ".google.com", "path": "/"}),
            json!({"name": "a", "value": "x", "domain": "x.com", "path": "/"}),
        ],
    );
    assert_eq!(
        h.ok("browser.profile.clear", json!({"tab_id": tab_id, "scope": "google"}))
            .await,
        json!({"cookies": 1, "shared": true})
    );
    assert_eq!(
        h.err("browser.profile.clear", json!({"tab_id": tab_id, "scope": "some"}))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        h.err("browser.profile.clear", json!({"tab_id": "nope", "scope": "all"}))
            .await,
        (StatusCode::NOT_FOUND, "tab_not_found".into())
    );
    let device = bearer_device(&h, "dev-1").await;
    let (status, _) = h
        .call_as(&device, "browser.profile.clear", json!({"tab_id": tab_id, "scope": "all"}))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(fake.lock().cookies[&shared].len(), 1);
}

/// The sign-in window is the Mac's to open and close; a device is
/// refused, and an unknown tab is not found.
#[tokio::test]
async fn only_the_mac_opens_the_sign_in_window() {
    let h = host(false).await;
    let _fake = fake_browser(&h).await;
    let tab = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    let device = bearer_device(&h, "dev-1").await;
    for (op, body) in [
        ("browser.signin.open", json!({"tab_id": tab_id})),
        ("browser.signin.done", json!({})),
        ("browser.signin.cancel", json!({})),
    ] {
        assert_eq!(h.call_as(&device, op, body).await.0, StatusCode::FORBIDDEN, "{op}");
    }
    assert_eq!(
        h.err("browser.signin.open", json!({"tab_id": "nope"})).await,
        (StatusCode::NOT_FOUND, "tab_not_found".into())
    );
    // Ending a window that is not open is nothing.
    assert_eq!(h.ok("browser.signin.cancel", json!({})).await, json!({}));
    assert_eq!(h.ok("browser.signin.done", json!({})).await, json!({}));
}

/// In the shared profile every download lands in the person's Downloads,
/// and a chat's then moves into the chat's own folder.
#[tokio::test]
async fn a_shared_profile_download_moves_into_the_chats_folder() {
    let h = host(false).await;
    let fake = fake_browser(&h).await;
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    h.ok(
        "browser.tab.open",
        json!({"owner": {"kind": "session", "session_id": sid}}),
    )
    .await;
    let target = fake.target_of_url("about:blank").unwrap();
    let landing = tempfile::tempdir().unwrap();
    let saved = landing.path().join("9e2f-guid");
    std::fs::write(&saved, "csv").unwrap();
    fake.emit(
        "Browser.downloadWillBegin",
        json!({"guid": "9e2f-guid", "frameId": target, "url": "https://example.com/a.csv",
               "suggestedFilename": "a.csv"}),
        None,
    );
    fake.emit(
        "Browser.downloadProgress",
        json!({"guid": "9e2f-guid", "totalBytes": 3, "receivedBytes": 3, "state": "completed",
               "filePath": saved}),
        None,
    );
    let own = std::path::Path::new(&h.wt)
        .join(".zwiim/browser")
        .join(&sid[..8])
        .join("a.csv");
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while !own.is_file() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the download reaches the chat's folder");
    assert_eq!(std::fs::read_to_string(&own).unwrap(), "csv");
    assert!(!saved.exists());
}

#[tokio::test]
async fn a_session_tab_reloads_when_its_worktree_changes() {
    let h = host(false).await;
    let fake = fake_browser(&h).await;
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "session", "session_id": sid}, "url": "http://localhost:5173/"}),
        )
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    assert_eq!(tab["reload_on_save"], false);

    let on = h
        .ok(
            "browser.tab.reload_on_save",
            json!({"tab_id": tab_id, "on": true}),
        )
        .await;
    assert_eq!(on["reload_on_save"], true);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    std::fs::write(
        std::path::Path::new(&h.wt).join("index.html"),
        "<p>saved</p>",
    )
    .unwrap();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    while fake.calls("Page.reload").is_empty() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(fake.calls("Page.reload").len(), 1);

    let off = h
        .ok(
            "browser.tab.reload_on_save",
            json!({"tab_id": tab_id, "on": false}),
        )
        .await;
    assert_eq!(off["reload_on_save"], false);
    std::fs::write(
        std::path::Path::new(&h.wt).join("index.html"),
        "<p>again</p>",
    )
    .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    assert_eq!(fake.calls("Page.reload").len(), 1);

    // The person's tabs have no worktree to follow.
    let personal = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    assert_eq!(
        h.err(
            "browser.tab.reload_on_save",
            json!({"tab_id": personal["tab_id"], "on": true}),
        )
        .await,
        (StatusCode::BAD_REQUEST, "session_tab_only".into())
    );
}

#[tokio::test]
async fn a_tab_is_previewed_as_a_phone_and_back_as_a_desktop_page() {
    let h = host(false).await;
    let fake = fake_browser(&h).await;
    let tab = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    assert!(tab.get("preview").is_none());
    h.ok(
        "browser.view.open",
        json!({"tab_id": tab_id, "viewport": {"width": 900, "height": 700, "scale": 2.0}}),
    )
    .await;

    let phone = h
        .ok(
            "browser.tab.preview",
            json!({"tab_id": tab_id, "preview": "iphone"}),
        )
        .await;
    assert_eq!(phone["preview"], "iphone");
    let metrics = fake.calls("Emulation.setDeviceMetricsOverride");
    let last = &metrics.last().unwrap();
    assert_eq!(
        (last["width"].as_u64(), last["mobile"].as_bool()),
        (Some(393), Some(true))
    );
    assert_eq!(
        fake.calls("Emulation.setTouchEmulationEnabled")
            .last()
            .unwrap()["enabled"],
        true
    );
    let ua = fake.calls("Emulation.setUserAgentOverride");
    assert!(ua.last().unwrap()["userAgent"]
        .as_str()
        .unwrap()
        .contains("iPhone"));

    // The viewer resizing leaves the phone's size alone.
    let before = fake.calls("Emulation.setDeviceMetricsOverride").len();
    let stream = h
        .ok(
            "browser.view.open",
            json!({"tab_id": tab_id, "viewport": {"width": 1000, "height": 700, "scale": 2.0}}),
        )
        .await;
    assert!(stream.get("stream_id").is_some());
    assert_eq!(
        fake.calls("Emulation.setDeviceMetricsOverride").len(),
        before
    );

    let desktop = h
        .ok(
            "browser.tab.preview",
            json!({"tab_id": tab_id, "preview": null}),
        )
        .await;
    assert!(desktop.get("preview").is_none());
    assert_eq!(fake.calls("Emulation.clearDeviceMetricsOverride").len(), 1);
    // Back at the size its viewer asked for, with the desktop agent.
    let metrics = fake.calls("Emulation.setDeviceMetricsOverride");
    let last = &metrics.last().unwrap();
    assert_eq!(
        (last["width"].as_u64(), last["mobile"].as_bool()),
        (Some(1000), Some(false))
    );
    let ua = fake.calls("Emulation.setUserAgentOverride");
    assert!(!ua.last().unwrap()["userAgent"]
        .as_str()
        .unwrap()
        .contains("iPhone"));

    assert_eq!(
        h.err(
            "browser.tab.preview",
            json!({"tab_id": tab_id, "preview": "fridge"})
        )
        .await,
        (StatusCode::BAD_REQUEST, "unknown_preview".into())
    );
}

/// Lane tabs are a run's (spec 14.1): the Mac sees them, a device does
/// not, and no client opens one.
#[tokio::test]
async fn lane_tabs_show_on_the_mac_only_and_runs_alone_open_them() {
    let h = host(false).await;
    let _fake = fake_browser(&h).await;
    let lane = crate::browser::store::TabOwner::Lane {
        site: "jobsy.example".into(),
        account: "main".into(),
    };
    let tab = h.state.browser().await.unwrap().open(lane, None).await.unwrap();

    let listed = h.ok("browser.tabs.list", json!({})).await;
    assert_eq!(listed["tabs"][0]["tab_id"], tab.id.as_str());
    assert_eq!(
        listed["tabs"][0]["owner"],
        json!({"kind": "lane", "site": "jobsy.example", "account": "main"})
    );
    let device = bearer_device(&h, "dev-1").await;
    let (status, listed) = h.call_as(&device, "browser.tabs.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["tabs"], json!([]));

    let owner = json!({"kind": "lane", "site": "jobsy.example", "account": "main"});
    assert_eq!(
        h.err("browser.tab.open", json!({"owner": owner})).await,
        (StatusCode::BAD_REQUEST, "invalid_input".into())
    );
}

#[tokio::test]
async fn a_device_reaches_its_sessions_tabs_by_its_browser_access() {
    let h = host(false).await;
    let fake = fake_browser(&h).await;
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let owner = json!({"kind": "session", "session_id": sid});
    let tab = h.ok("browser.tab.open", json!({"owner": owner})).await;
    let tab_id = tab["tab_id"].as_str().unwrap().to_string();
    let personal = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    let personal_id = personal["tab_id"].as_str().unwrap().to_string();
    let device = bearer_device(&h, "dev-1").await;
    let refused = |body: Value| {
        body["error"]["code"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    };

    // A newly paired device watches: it lists its sessions' tabs, never the
    // person's, and can't steer them.
    assert_eq!(
        h.ok("device.list", json!({})).await["devices"][0]["browser_access"],
        "view"
    );
    let (status, listed) = h.call_as(&device, "browser.tabs.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    let ids: Vec<&str> = listed["tabs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["tab_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [tab_id.as_str()]);
    let navigate = json!({"tab_id": tab_id, "action": "reload"});
    let (status, body) = h
        .call_as(&device, "browser.tab.navigate", navigate.clone())
        .await;
    assert_eq!(
        (status, refused(body.clone())),
        (StatusCode::FORBIDDEN, "permission_denied".into())
    );
    assert_eq!(
        body["error"]["message"],
        "This device can only watch the Mac's browser. Allow it to steer on the Mac."
    );
    assert!(fake.calls("Page.reload").is_empty());

    // Allowed to steer on the Mac, it does, from its next request.
    h.ok(
        "device.update",
        json!({"device_id": "dev-1", "browser_access": "control"}),
    )
    .await;
    assert_eq!(
        h.ok("device.list", json!({})).await["devices"][0]["browser_access"],
        "control"
    );
    assert_eq!(
        h.call_as(&device, "browser.tab.navigate", navigate).await.0,
        StatusCode::OK
    );
    assert_eq!(fake.calls("Page.reload").len(), 1);
    let (status, opened) = h
        .call_as(&device, "browser.tab.open", json!({"owner": owner}))
        .await;
    assert_eq!((status, &opened["owner"]), (StatusCode::OK, &owner));

    // The person's tabs stay hidden: as if they weren't there.
    for (op, body) in [
        (
            "browser.tab.navigate",
            json!({"tab_id": personal_id, "action": "reload"}),
        ),
        ("browser.tab.close", json!({"tab_id": personal_id})),
        (
            "browser.tab.find",
            json!({"tab_id": personal_id, "query": "a"}),
        ),
        ("browser.tab.print", json!({"tab_id": personal_id})),
        ("browser.downloads.list", json!({"tab_id": personal_id})),
        (
            "browser.tab.drop",
            json!({"tab_id": personal_id, "x": 1, "y": 1, "workspace_id": h.workspace_id, "paths": ["a"]}),
        ),
    ] {
        let (status, body) = h.call_as(&device, op, body).await;
        assert_eq!(
            (status, refused(body)),
            (StatusCode::NOT_FOUND, "tab_not_found".into()),
            "{op}"
        );
    }
    let (status, body) = h
        .call_as(
            &device,
            "browser.tab.open",
            json!({"owner": {"kind": "personal"}}),
        )
        .await;
    assert_eq!(
        (status, refused(body)),
        (StatusCode::FORBIDDEN, "permission_denied".into())
    );
    let (status, body) = h
        .call_as(
            &device,
            "browser.ui.answer",
            json!({"request_id": "ui-1", "answer": {"kind": "dialog", "accept": true}}),
        )
        .await;
    assert_eq!(
        (status, refused(body)),
        (StatusCode::NOT_FOUND, "request_not_found".into())
    );
    assert_eq!(
        h.ok("browser.tabs.list", json!({})).await["tabs"]
            .as_array()
            .unwrap()
            .len(),
        3,
        "the person's tab is still open"
    );

    // Taken away, the browser is closed to it.
    h.ok(
        "device.update",
        json!({"device_id": "dev-1", "browser_access": "none"}),
    )
    .await;
    let (status, body) = h.call_as(&device, "browser.tabs.list", json!({})).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        body["error"]["message"],
        "This device can't use the Mac's browser. Allow it on the Mac."
    );

    assert_eq!(
        h.err(
            "device.update",
            json!({"device_id": "nope", "browser_access": "view"})
        )
        .await,
        (StatusCode::NOT_FOUND, "not_found".into())
    );
    assert_eq!(
        h.err(
            "device.update",
            json!({"device_id": "dev-1", "browser_access": "admin"})
        )
        .await
        .1,
        "invalid_request"
    );
}

#[tokio::test]
async fn a_paired_device_cannot_subscribe_to_the_browser() {
    let h = host(true).await;
    let _fake = fake_browser(&h).await;
    let credential = bearer_device(&h, "dev-1").await;
    let mut ws = h.ws_as("/zwiim/v1/ws", &credential).await;
    ws.send_json(&json!({"op": "browser.subscribe"})).await;
    assert_eq!(
        recv(&mut ws).await,
        json!({"type": "browser.error", "error": {
            "code": "permission_denied",
            "message": "This operation requires local host authority",
        }})
    );
    h.ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    assert_silent(&mut ws).await;
}

/// A viewer's socket on `stream_id`, with `token`.
async fn stream_socket(h: &Host, stream_id: &str, token: &str) -> axum_test::TestResponse {
    let proto = format!(
        "zwiim-browser-stream, zwiim-token.{}",
        URL_SAFE_NO_PAD.encode(token)
    );
    h.server
        .get_websocket(&format!("/zwiim/v1/browser/stream/{stream_id}"))
        .add_header("sec-websocket-protocol", proto)
        .await
}

#[tokio::test]
async fn browser_frames_reach_the_stream_socket() {
    let h = host(true).await;
    let fake = fake_browser(&h).await;
    let tab = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap();
    let view = json!({"tab_id": tab_id, "viewport": {"width": 800, "height": 600, "scale": 2}});
    let stream_id = h.ok("browser.view.open", view).await["stream_id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut ws = stream_socket(&h, &stream_id, HOST_TOKEN)
        .await
        .into_websocket()
        .await;
    // One viewer per stream.
    let again = stream_socket(&h, &stream_id, HOST_TOKEN).await;
    assert_eq!(again.status_code(), StatusCode::CONFLICT);
    assert_eq!(again.json::<Value>()["error"]["code"], "stream_attached");

    let (_, session) = h
        .state
        .browser
        .get()
        .unwrap()
        .session(tab_id)
        .await
        .unwrap();
    for _ in 0..200 {
        if !fake.calls("Page.startScreencast").is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    fake.emit(
        "Page.screencastFrame",
        json!({
            "data": base64::engine::general_purpose::STANDARD.encode(b"JPEG"),
            "sessionId": 9,
            "metadata": {"deviceWidth": 800, "deviceHeight": 600, "pageScaleFactor": 1,
                "scrollOffsetX": 0, "scrollOffsetY": 0, "offsetTop": 0, "timestamp": 1.0}
        }),
        Some(&session),
    );
    let frame = tokio::time::timeout(Duration::from_secs(5), ws.receive_bytes())
        .await
        .unwrap();
    assert_eq!(&frame[..2], &[1, 1]);
    assert_eq!(&frame[crate::browser::stream::HEADER_LEN..], b"JPEG");
    for _ in 0..200 {
        if fake.calls("Page.screencastFrameAck") == vec![json!({"sessionId": 9})] {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(
        fake.calls("Page.screencastFrameAck"),
        vec![json!({"sessionId": 9})]
    );

    // Closing the view ends the socket.
    h.ok("browser.view.close", json!({"stream_id": stream_id}))
        .await;
    let closed = tokio::time::timeout(Duration::from_secs(5), ws.receive_message())
        .await
        .unwrap();
    assert!(
        matches!(closed, axum_test::WsMessage::Close(_)),
        "{closed:?}"
    );
    assert_eq!(
        h.err("browser.view.close", json!({"stream_id": stream_id}))
            .await,
        (StatusCode::NOT_FOUND, "stream_not_found".into())
    );
}

/// A page slow to take input holds back neither its frames nor the
/// viewer's next input.
#[tokio::test]
async fn browser_frames_keep_coming_while_input_waits_on_the_page() {
    let h = host(true).await;
    let fake = fake_browser(&h).await;
    let tab = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    let tab_id = tab["tab_id"].as_str().unwrap();
    let view = json!({"tab_id": tab_id, "viewport": {"width": 800, "height": 600}});
    let stream_id = h.ok("browser.view.open", view).await["stream_id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut ws = stream_socket(&h, &stream_id, HOST_TOKEN)
        .await
        .into_websocket()
        .await;
    let (_, session) = h
        .state
        .browser
        .get()
        .unwrap()
        .session(tab_id)
        .await
        .unwrap();
    for _ in 0..200 {
        if !fake.calls("Page.startScreencast").is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    fake.lock().hold_input = true;
    let wheel = json!({"type": "mouse", "action": "wheel", "x": 10, "y": 10, "delta_y": 120});
    ws.send_text(wheel.to_string()).await;
    ws.send_text(wheel.to_string()).await;
    for _ in 0..200 {
        if !fake.calls("Input.dispatchMouseEvent").is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    fake.emit(
        "Page.screencastFrame",
        json!({
            "data": base64::engine::general_purpose::STANDARD.encode(b"JPEG"),
            "sessionId": 9,
            "metadata": {"deviceWidth": 800, "deviceHeight": 600, "pageScaleFactor": 1,
                "scrollOffsetX": 0, "scrollOffsetY": 0, "offsetTop": 0, "timestamp": 1.0}
        }),
        Some(&session),
    );
    let frame = tokio::time::timeout(Duration::from_secs(5), ws.receive_bytes())
        .await
        .expect("the frame came while the wheel waited on the page");
    assert_eq!(&frame[crate::browser::stream::HEADER_LEN..], b"JPEG");
    // In order: the second wheel waits for the first.
    assert_eq!(fake.calls("Input.dispatchMouseEvent").len(), 1);
}

#[tokio::test]
async fn browser_views_refuse_bad_input_and_devices() {
    let h = host(true).await;
    let _fake = fake_browser(&h).await;
    let tab = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    assert_eq!(
        h.err(
            "browser.view.open",
            json!({"tab_id": tab["tab_id"], "viewport": {"width": 5, "height": 600}})
        )
        .await,
        (StatusCode::BAD_REQUEST, "invalid_viewport".into())
    );
    assert_eq!(
        h.err(
            "browser.view.open",
            json!({"tab_id": "nope", "viewport": {"width": 800, "height": 600}})
        )
        .await,
        (StatusCode::NOT_FOUND, "tab_not_found".into())
    );
    let unknown = stream_socket(&h, "nope", HOST_TOKEN).await;
    assert_eq!(unknown.status_code(), StatusCode::NOT_FOUND);
    assert_eq!(unknown.json::<Value>()["error"]["code"], "stream_not_found");

    let stream_id = h
        .ok(
            "browser.view.open",
            json!({"tab_id": tab["tab_id"], "viewport": {"width": 800, "height": 600}}),
        )
        .await["stream_id"]
        .as_str()
        .unwrap()
        .to_string();
    let credential = bearer_device(&h, "dev-1").await;
    let device = stream_socket(&h, &stream_id, &credential).await;
    assert_eq!(device.status_code(), StatusCode::FORBIDDEN);
    assert_eq!(device.json::<Value>()["error"]["code"], "permission_denied");
}

#[tokio::test]
async fn the_stream_socket_takes_input() {
    let h = host(true).await;
    let fake = fake_browser(&h).await;
    let tab = h
        .ok("browser.tab.open", json!({"owner": {"kind": "personal"}}))
        .await;
    let view = json!({"tab_id": tab["tab_id"], "viewport": {"width": 800, "height": 600}});
    let stream_id = h.ok("browser.view.open", view).await["stream_id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut ws = stream_socket(&h, &stream_id, HOST_TOKEN)
        .await
        .into_websocket()
        .await;

    ws.send_json(&json!({"type": "mouse", "action": "down", "x": 5, "y": 6, "button": "left", "click_count": 1}))
        .await;
    ws.send_json(&json!({"type": "text", "text": "hi"})).await;
    ws.send_json(&json!({"type": "viewport", "width": 1024, "height": 700}))
        .await;
    ws.send_json(&json!({"type": "teleport"})).await;
    let err: Value = tokio::time::timeout(Duration::from_secs(5), ws.receive_json())
        .await
        .unwrap();
    assert_eq!(err["type"], "error");
    assert_eq!(err["error"]["code"], "invalid_request");
    // Messages are handled in order, so the good ones are in by now.
    assert_eq!(
        fake.calls("Input.dispatchMouseEvent")[0]["type"],
        "mousePressed"
    );
    assert_eq!(fake.calls("Input.insertText"), vec![json!({"text": "hi"})]);
    assert_eq!(
        fake.calls("Emulation.setDeviceMetricsOverride")
            .last()
            .unwrap()["width"],
        1024
    );

    ws.send_json(&json!({"type": "viewport", "width": 5, "height": 700}))
        .await;
    let err: Value = tokio::time::timeout(Duration::from_secs(5), ws.receive_json())
        .await
        .unwrap();
    assert_eq!(err["error"]["code"], "invalid_viewport");
}

// ─── playbooks (automation engine, revision 40) ──────────────────────────

/// Seed one playbook the store's shape and enable the Labs switch.
async fn seed_playbook(h: &Host) -> crate::automation::playbook_store::Playbook {
    let store = crate::automation::PlaybookStore::new(h.state.db.conn.clone());
    let pb = store.create("Apply", "goal: apply").await.unwrap();
    h.call(
        "settings.update",
        json!({ "values": { "playbooks.enabled": true } }),
    )
    .await;
    pb
}

/// The row id behind a run's public id, for seeding rows directly.
async fn run_row_id(h: &Host, run_id: &str) -> i32 {
    use crate::automation::entities::playbook_run;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    playbook_run::Entity::find()
        .filter(playbook_run::Column::PublicId.eq(run_id))
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap()
        .id
}

/// Seed one item of run row `run` directly, in `status`.
async fn seed_item(h: &Host, playbook: i32, run: i32, key: &str, status: &str) -> String {
    use crate::automation::entities::playbook_item;
    use sea_orm::{EntityTrait, Set};
    let now = chrono::Utc::now();
    let public_id = uuid::Uuid::new_v4().to_string();
    playbook_item::Entity::insert(playbook_item::ActiveModel {
        public_id: Set(public_id.clone()),
        run_id: Set(run),
        playbook_id: Set(playbook),
        site: Set("jobs.localhost".into()),
        account: Set("main".into()),
        item_key: Set(key.into()),
        status: Set(status.into()),
        epoch: Set(0),
        created_at: Set(now),
        updated_at: Set(now),
        ..Default::default()
    })
    .exec(&h.state.db.conn)
    .await
    .unwrap();
    public_id
}

#[tokio::test]
async fn playbook_operations_are_off_until_the_labs_switch() {
    let h = host(false).await;
    let store = crate::automation::PlaybookStore::new(h.state.db.conn.clone());
    let pb = store.create("Apply", "goal").await.unwrap();

    let (status, body) = h.call("playbook.list", json!({})).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "playbooks_disabled");

    let (status, body) = h.call("run.start", json!({ "playbook_id": pb.public_id })).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "playbooks_disabled");
}

#[tokio::test]
async fn a_playbook_lists_reads_and_saves_with_a_new_version() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();

    let (status, body) = h.call("playbook.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body[0]["name"], "Apply");
    assert_eq!(body[0]["version"], 1);
    assert!(body[0]["playbook_id"].is_string());

    let (status, body) = h.call("playbook.get", json!({ "playbook_id": id })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["source"], "goal: apply");

    // A valid format 1 playbook saves and bumps the version.
    let source = crate::automation::playbook_format::EXAMPLE_PLAYBOOK;
    let (status, body) = h
        .call(
            "playbook.save",
            json!({ "playbook_id": id, "source": source }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["playbook"]["version"], 2);
    let (_, body) = h.call("playbook.get", json!({ "playbook_id": id })).await;
    assert_eq!(body["source"], source);
}

#[tokio::test]
async fn a_playbook_lists_its_sites_and_their_risk() {
    let h = host(false).await;
    seed_playbook(&h).await;
    let source = crate::automation::playbook_format::EXAMPLE_PLAYBOOK.replace(
        "sites:\n  - fixture.zwiim.test\n",
        "sites:\n  - fixture.zwiim.test\n  - apply.zwiim.test\n",
    );
    let (status, created) = h.call("playbook.create", json!({ "source": source })).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(
        created["playbook"]["sites"],
        json!([
            { "site": "fixture.zwiim.test", "risk_accepted": false },
            { "site": "apply.zwiim.test", "risk_accepted": false },
        ])
    );
    h.call("site.risk_accept", json!({ "site": "apply.zwiim.test" }))
        .await;

    let (status, list) = h.call("playbook.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        list[1]["sites"],
        json!([
            { "site": "fixture.zwiim.test", "risk_accepted": false },
            { "site": "apply.zwiim.test", "risk_accepted": true },
        ])
    );
    let id = created["playbook"]["playbook_id"].clone();
    let (_, got) = h.call("playbook.get", json!({ "playbook_id": id })).await;
    assert_eq!(got["playbook"]["sites"][1]["risk_accepted"], true);
}

#[tokio::test]
async fn a_playbook_that_no_longer_parses_lists_no_sites() {
    let h = host(false).await;
    // The seeded text is not a valid playbook.
    seed_playbook(&h).await;
    let (status, list) = h.call("playbook.list", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list[0]["sites"], json!([]));
}

#[tokio::test]
async fn saving_a_playbook_takes_its_new_name() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let source = crate::automation::playbook_format::EXAMPLE_PLAYBOOK
        .replace("name: Apply to fixture jobs", "name: Renamed jobs");

    let (status, body) = h
        .call(
            "playbook.save",
            json!({ "playbook_id": id, "source": source }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["playbook"]["name"], "Renamed jobs");
    let (_, body) = h.call("playbook.get", json!({ "playbook_id": id })).await;
    assert_eq!(body["playbook"]["name"], "Renamed jobs");
}

/// Seed one ended run of `playbook` (row id) created at `at`; its public id.
async fn seed_run(h: &Host, playbook: i32, at: chrono::DateTime<chrono::Utc>) -> String {
    use crate::automation::entities::playbook_run;
    use sea_orm::{EntityTrait, Set};
    let public_id = uuid::Uuid::new_v4().to_string();
    playbook_run::Entity::insert(playbook_run::ActiveModel {
        public_id: Set(public_id.clone()),
        playbook_id: Set(playbook),
        playbook_version: Set(1),
        trigger: Set("mac".into()),
        status: Set("done".into()),
        items_total: Set(0),
        items_done: Set(0),
        created_at: Set(at),
        ended_at: Set(Some(at)),
        ..Default::default()
    })
    .exec(&h.state.db.conn)
    .await
    .unwrap();
    public_id
}

#[tokio::test]
async fn runs_list_newest_first_per_playbook() {
    let h = host(false).await;
    let a = seed_playbook(&h).await;
    let store = crate::automation::PlaybookStore::new(h.state.db.conn.clone());
    let b = store.create("Reply", "goal: reply").await.unwrap();
    let t0 = chrono::Utc::now();
    let a1 = seed_run(&h, a.id, t0).await;
    let b1 = seed_run(&h, b.id, t0 + chrono::Duration::seconds(1)).await;
    let a2 = seed_run(&h, a.id, t0 + chrono::Duration::seconds(2)).await;
    let a3 = seed_run(&h, a.id, t0 + chrono::Duration::seconds(3)).await;

    let (status, page) = h
        .call("run.list", json!({ "playbook_id": a.public_id }))
        .await;
    assert_eq!(status, StatusCode::OK);
    let ids: Vec<&str> = page["runs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["run_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec![a3.as_str(), a2.as_str(), a1.as_str()]);
    assert_eq!(page["runs"][0]["playbook_id"], a.public_id);
    assert!(page["next_cursor"].is_null());

    let (_, page) = h.call("run.list", json!({})).await;
    assert_eq!(page["runs"].as_array().unwrap().len(), 4);
    assert_eq!(page["runs"][2]["run_id"], b1);

    let (status, body) = h
        .call("run.list", json!({ "playbook_id": "nope" }))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");
}

#[tokio::test]
async fn runs_page_without_gaps_when_times_tie() {
    let h = host(false).await;
    let a = seed_playbook(&h).await;
    let at = chrono::Utc::now();
    let mut seeded = Vec::new();
    for _ in 0..5 {
        seeded.push(seed_run(&h, a.id, at).await);
    }
    let mut seen = Vec::new();
    let mut sizes = Vec::new();
    let mut cursor = serde_json::Value::Null;
    loop {
        let mut params = json!({ "playbook_id": a.public_id, "limit": 2 });
        if !cursor.is_null() {
            params["cursor"] = cursor.clone();
        }
        let (status, page) = h.call("run.list", params).await;
        assert_eq!(status, StatusCode::OK);
        let runs = page["runs"].as_array().unwrap();
        sizes.push(runs.len());
        seen.extend(runs.iter().map(|r| r["run_id"].as_str().unwrap().to_string()));
        cursor = page["next_cursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    assert_eq!(sizes, vec![2, 2, 1]);
    seeded.reverse();
    assert_eq!(seen, seeded);
}

#[tokio::test]
async fn a_run_list_page_holds_at_most_a_hundred() {
    let h = host(false).await;
    let a = seed_playbook(&h).await;
    let at = chrono::Utc::now();
    for _ in 0..101 {
        seed_run(&h, a.id, at).await;
    }
    let (_, page) = h.call("run.list", json!({ "limit": 1000 })).await;
    assert_eq!(page["runs"].as_array().unwrap().len(), 100);
    assert!(page["next_cursor"].is_string());
}

#[tokio::test]
async fn a_running_run_counts_its_items_live() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let (_, body) = h
        .call("run.start", json!({ "playbook_id": pb.public_id }))
        .await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    let run = run_row_id(&h, &run_id).await;
    seed_item(&h, pb.id, run, "job-1", "done").await;
    seed_item(&h, pb.id, run, "job-2", "queued").await;
    seed_item(&h, pb.id, run, "job-3", "waiting_approval").await;

    let (status, body) = h.call("run.get", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["items_total"], 3);
    assert_eq!(body["items_done"], 1);

    // A stopped run never reaches `finish`; its counts still hold.
    let (_, body) = h.call("run.stop", json!({ "run_id": run_id })).await;
    assert_eq!(body["status"], "stopped");
    assert_eq!(body["items_total"], 3);
    assert_eq!(body["items_done"], 1);
}

#[tokio::test]
async fn items_carry_their_tab_site_url_and_question() {
    use crate::automation::entities::playbook_item;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let (_, body) = h
        .call("run.start", json!({ "playbook_id": pb.public_id }))
        .await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    let run = run_row_id(&h, &run_id).await;
    let item = seed_item(&h, pb.id, run, "job-1", "waiting_person").await;
    playbook_item::Entity::update_many()
        .col_expr(
            playbook_item::Column::TabId,
            sea_orm::sea_query::Expr::value("tab-7"),
        )
        .col_expr(
            playbook_item::Column::Url,
            sea_orm::sea_query::Expr::value("http://jobs.localhost/jobs/a"),
        )
        .filter(playbook_item::Column::PublicId.eq(item.as_str()))
        .exec(&h.state.db.conn)
        .await
        .unwrap();
    let row = playbook_item::Entity::find()
        .filter(playbook_item::Column::PublicId.eq(item.as_str()))
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap();
    crate::automation::knowledge::ask(
        &h.state.db.conn,
        pb.id,
        "jobs.localhost",
        row.id,
        "Expected salary?",
    )
    .await
    .unwrap();

    let (_, page) = h.call("run.items", json!({ "run_id": run_id })).await;
    assert_eq!(page["items"][0]["tab_id"], "tab-7");

    // The feed's item view, which `run.item_changed` carries.
    let (_, items) = crate::automation::run_views::read(&h.state.db.conn, &[run])
        .await
        .unwrap();
    let view = serde_json::to_value(&items[0]).unwrap();
    assert_eq!(view["site"], "jobs.localhost");
    assert_eq!(view["url"], "http://jobs.localhost/jobs/a");
    assert_eq!(view["question"], "Expected salary?");
    assert_eq!(view["tab_id"], "tab-7");
}

#[tokio::test]
async fn a_failed_run_says_why() {
    use crate::automation::entities::playbook_run;
    use sea_orm::{ActiveModelTrait, EntityTrait, Set};
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let (_, body) = h
        .call("run.start", json!({ "playbook_id": pb.public_id }))
        .await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    let row = run_row_id(&h, &run_id).await;
    let mut m: playbook_run::ActiveModel = playbook_run::Entity::find_by_id(row)
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap()
        .into();
    m.status = Set("failed".into());
    // As the run loop stores it: a code, plus Host-only text and trace.
    let stored = crate::automation::RunError {
        code: "agent_unavailable".into(),
        message: "spawn failed: /opt/agents/claude".into(),
        context: json!({ "playbook_version": 1 }),
        trace_path: Some("/Users/x/zwiim/trace.log".into()),
    };
    m.error = Set(Some(serde_json::to_string(&stored).unwrap()));
    m.update(&h.state.db.conn).await.unwrap();

    let (_, body) = h.call("run.get", json!({ "run_id": run_id })).await;
    assert_eq!(body["error"], "agent_unavailable");
    assert!(!body.to_string().contains("spawn failed"));
    assert!(!body.to_string().contains("trace.log"));
    // The feed's view of the run says it too.
    let (views, _) = crate::automation::run_views::read(&h.state.db.conn, &[row])
        .await
        .unwrap();
    let view = serde_json::to_value(&views[0]).unwrap();
    assert_eq!(view["error"], "agent_unavailable");
}

#[tokio::test]
async fn a_run_starts_from_the_mac_only_and_answers_run_active() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();

    // A client cannot ask for a Host-owned trigger: only `mac` is accepted,
    // and the phone/schedule forms are refused as invalid input.
    for trigger in ["phone", "schedule", "agent"] {
        let (status, body) = h
            .call(
                "run.start",
                json!({ "playbook_id": id, "trigger": trigger }),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{trigger}");
        assert_eq!(body["error"]["code"], "invalid_input", "{trigger}");
    }

    let (status, body) = h.call("run.start", json!({ "playbook_id": id })).await;
    assert_eq!(status, StatusCode::OK);
    let run_id = body["run_id"].as_str().unwrap().to_string();

    // A second start while one is active names the active run.
    let (status, body) = h.call("run.start", json!({ "playbook_id": id })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "run_active");
    assert_eq!(body["error"]["details"]["run_id"], run_id);

    let (status, body) = h.call("run.get", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "discovering");
    assert_eq!(body["run_id"], run_id);
}

#[tokio::test]
async fn a_run_pages_its_items_and_pauses_resumes_and_stops() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let (_, body) = h.call("run.start", json!({ "playbook_id": id })).await;
    let run_id = body["run_id"].as_str().unwrap().to_string();

    // Seed three items directly; the page caps at `limit`.
    use crate::automation::entities::playbook_item;
    use sea_orm::{EntityTrait, Set};
    for n in 1..=3 {
        let now = chrono::Utc::now();
        playbook_item::Entity::insert(playbook_item::ActiveModel {
            public_id: Set(uuid::Uuid::new_v4().to_string()),
            run_id: Set(run_row_id(&h, &run_id).await),
            playbook_id: Set(pb.id),
            site: Set("indeed.com".into()),
            account: Set("main".into()),
            item_key: Set(format!("job-{n}")),
            status: Set("queued".into()),
            epoch: Set(0),
            created_at: Set(now),
            updated_at: Set(now),
            ..Default::default()
        })
        .exec(&h.state.db.conn)
        .await
        .unwrap();
    }
    let (status, page) = h
        .call("run.items", json!({ "run_id": run_id, "limit": 2 }))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(page["items"].as_array().unwrap().len(), 2);
    let cursor = page["next_cursor"].as_str().unwrap().to_string();
    let (_, page2) = h
        .call(
            "run.items",
            json!({ "run_id": run_id, "limit": 2, "cursor": cursor }),
        )
        .await;
    assert_eq!(page2["items"].as_array().unwrap().len(), 1);
    assert!(page2["next_cursor"].is_null());

    // Pause is idempotent; resume then stop.
    let (status, body) = h.call("run.pause", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "paused");
    assert_eq!(body["pause_reason"], "person");
    let (status, _) = h.call("run.pause", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = h.call("run.resume", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "running");
    // Resume is idempotent too (spec 8.5.4, 18.5): a second one, as from
    // the phone racing the Mac, answers with the running run.
    let (status, body) = h.call("run.resume", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "running");
    let (status, body) = h.call("run.stop", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "stopped");
    // A stopped run was never paused: resuming it is refused.
    let (status, body) = h.call("run.resume", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "run_not_paused");
}

#[tokio::test]
async fn a_site_pauses_resumes_and_records_risk() {
    let h = host(false).await;
    seed_playbook(&h).await;

    let (status, _) = h.call("site.resume", json!({ "site": "indeed.com" })).await;
    assert_eq!(status, StatusCode::CONFLICT);

    let (status, body) = h
        .call(
            "site.pause",
            json!({ "site": "indeed.com", "cause": "captcha" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["paused"], true);

    let (_, list) = h.call("site.list", json!({})).await;
    let site = list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["site"] == "indeed.com")
        .expect("site listed");
    assert_eq!(site["paused_cause"], "captcha");

    let (status, _) = h.call("site.resume", json!({ "site": "indeed.com" })).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = h.call("site.resume", json!({ "site": "indeed.com" })).await;
    assert_eq!(status, StatusCode::CONFLICT);

    let (status, _) = h
        .call("site.risk_accept", json!({ "site": "indeed.com" }))
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, list) = h.call("site.list", json!({})).await;
    let site = list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["site"] == "indeed.com")
        .unwrap();
    assert_eq!(site["risk_accepted"], true);
}

#[tokio::test]
async fn a_playbook_is_created_from_valid_text_only() {
    let h = host(false).await;
    seed_playbook(&h).await;
    let (status, body) = h
        .call("playbook.create", json!({ "source": "format: 1\nname: \n" }))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"]["code"], "playbook_invalid");

    let source = crate::automation::playbook_format::EXAMPLE_PLAYBOOK;
    let (status, body) = h
        .call("playbook.create", json!({ "source": source }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["playbook"]["name"], "Apply to fixture jobs");
    assert_eq!(body["playbook"]["version"], 1);
    let id = body["playbook"]["playbook_id"].as_str().unwrap().to_string();
    let (_, body) = h.call("playbook.get", json!({ "playbook_id": id })).await;
    assert_eq!(body["source"], source);
    let (_, body) = h.call("playbook.list", json!({})).await;
    assert_eq!(body.as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn saving_an_invalid_playbook_is_refused_with_line_anchored_errors() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let (status, body) = h
        .call(
            "playbook.save",
            json!({ "playbook_id": id, "source": "format: 1\nname: \n" }),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"]["code"], "playbook_invalid");
    let details = body["error"]["details"].as_array().expect("details");
    assert!(!details.is_empty());
    for e in details {
        assert!(e["line"].as_u64().unwrap() >= 1);
        assert!(!e["field"].as_str().unwrap().is_empty());
        assert!(!e["fix"].as_str().unwrap().is_empty());
    }
    // The text was not saved.
    let (_, body) = h.call("playbook.get", json!({ "playbook_id": id })).await;
    assert_eq!(body["source"], "goal: apply");
}

#[tokio::test]
async fn a_run_waits_for_the_risk_step_on_each_of_its_sites() {
    // Spec 14.5: nothing runs on a site before the person accepts its risk.
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let (status, _) = h
        .call(
            "playbook.save",
            json!({
                "playbook_id": id,
                "source": crate::automation::playbook_format::EXAMPLE_PLAYBOOK,
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    for op in ["run.start", "run.try"] {
        let (status, body) = h.call(op, json!({ "playbook_id": id })).await;
        assert_eq!(status, StatusCode::CONFLICT, "{op}");
        assert_eq!(body["error"]["code"], "site_risk_not_accepted", "{op}");
        assert_eq!(
            body["error"]["details"]["sites"],
            json!(["fixture.zwiim.test"]),
            "{op}"
        );
    }
    let (status, _) = h
        .call("site.risk_accept", json!({ "site": "fixture.zwiim.test" }))
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = h.call("run.start", json!({ "playbook_id": id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

#[tokio::test]
async fn try_on_one_item_starts_a_one_item_run() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let (status, body) = h.call("run.try", json!({ "playbook_id": id })).await;
    assert_eq!(status, StatusCode::OK);
    let run_id = body["run_id"].as_str().unwrap().to_string();
    let (_, run) = h.call("run.get", json!({ "run_id": run_id })).await;
    // Try is a normal run; the item cap lives at dispatch, not the run row.
    assert_eq!(run["playbook_id"], id);
}

#[tokio::test]
async fn a_paired_device_cannot_start_a_run() {
    // The trigger comes from the authenticated principal, not the body: a
    // device is refused in 1a-i (spec 6.1, 19.3).
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let device = bearer_device(&h, "dev-run").await;
    let (status, body) = h
        .call_as(&device, "run.start", json!({ "playbook_id": id }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "run_start_requires_mac");
    let (status, body) = h
        .call_as(&device, "run.try", json!({ "playbook_id": id }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "run_start_requires_mac");
}

#[tokio::test]
async fn a_second_approval_answer_is_approval_not_pending() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let (_, body) = h.call("run.start", json!({ "playbook_id": id })).await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    // Seed an item and a pending approval the way the runner does.
    use crate::automation::declaration::{
        ControlKind, Declaration, DeclaredField, DeclaredValue, Target,
    };
    use crate::automation::entities::{playbook_approval, playbook_item};
    use sea_orm::{EntityTrait, Set};
    let now = chrono::Utc::now();
    let item = playbook_item::Entity::insert(playbook_item::ActiveModel {
        public_id: Set(uuid::Uuid::new_v4().to_string()),
        run_id: Set(run_row_id(&h, &run_id).await),
        playbook_id: Set(pb.id),
        site: Set("indeed.com".into()),
        account: Set("main".into()),
        item_key: Set("job-1".into()),
        status: Set("waiting_approval".into()),
        epoch: Set(1),
        created_at: Set(now),
        updated_at: Set(now),
        ..Default::default()
    })
    .exec_with_returning(&h.state.db.conn)
    .await
    .unwrap();
    let decl = Declaration {
        kind: crate::automation::ActionKind::SubmitApplication,
        summary: "Apply".into(),
        fields: vec![DeclaredField {
            target: Target::new("textbox", "Name"),
            control: ControlKind::Text,
            value: DeclaredValue::Text {
                text: "Asha".into(),
            },
            prefilled: false,
        }],
        submit_target: Target::new("button", "Submit"),
    };
    let a = crate::automation::approvals::create(&h.state.db.conn, run_row_id(&h, &run_id).await, item.id, &decl)
        .await
        .unwrap();

    let (status, body) = h.call("run.approve", json!({ "approval_id": a.public_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["state"], "approved");
    // The item continued to `working` (the Host click comes next).
    let row = playbook_item::Entity::find_by_id(item.id)
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(row.status, "working");

    // The second answer loses.
    let (status, body) = h.call("run.reject", json!({ "approval_id": a.public_id })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "approval_not_pending");
    assert_eq!(body["error"]["details"]["state"], "approved");
    let _ = playbook_approval::Entity::find_by_id(a.id)
        .one(&h.state.db.conn)
        .await
        .unwrap();
}

/// An item waiting on a question shows it in `run.items`; `run.answer`
/// saves the answer for the site and puts the item back in the queue.
#[tokio::test]
async fn an_answer_puts_the_waiting_item_back_in_the_queue() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let (_, body) = h
        .call("run.start", json!({ "playbook_id": pb.public_id.clone() }))
        .await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    use crate::automation::entities::playbook_item;
    use sea_orm::{EntityTrait, Set};
    let now = chrono::Utc::now();
    let item = playbook_item::Entity::insert(playbook_item::ActiveModel {
        public_id: Set(uuid::Uuid::new_v4().to_string()),
        run_id: Set(run_row_id(&h, &run_id).await),
        playbook_id: Set(pb.id),
        site: Set("indeed.com".into()),
        account: Set("main".into()),
        item_key: Set("job-1".into()),
        status: Set("waiting_person".into()),
        reason_code: Set(Some("form_field_unanswerable".into())),
        epoch: Set(1),
        created_at: Set(now),
        updated_at: Set(now),
        ..Default::default()
    })
    .exec_with_returning(&h.state.db.conn)
    .await
    .unwrap();
    crate::automation::knowledge::ask(&h.state.db.conn, pb.id, "indeed.com", item.id, "Expected salary?")
        .await
        .unwrap();

    let (status, body) = h.call("run.items", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["items"][0]["question"], "Expected salary?");

    let (status, body) = h
        .call("run.answer", json!({ "item_id": item.public_id, "answer": " " }))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let (status, body) = h
        .call("run.answer", json!({ "item_id": item.public_id, "answer": "20 LPA" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["requeued"], true);
    let answers = crate::automation::knowledge::answers(&h.state.db.conn, pb.id, "indeed.com")
        .await
        .unwrap();
    assert_eq!(answers, [("Expected salary?".to_string(), "20 LPA".to_string())]);
    let (_, body) = h.call("run.items", json!({ "run_id": run_id })).await;
    assert_eq!(body["items"][0]["status"], "queued");
    assert!(body["items"][0].get("question").is_none());

    // Nothing left to answer.
    let (status, body) = h
        .call("run.answer", json!({ "item_id": item.public_id, "answer": "20 LPA" }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "no_open_question");
    let (status, _) = h
        .call("run.answer", json!({ "item_id": "nope", "answer": "x" }))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// An item waiting on the person with no question, as the runner leaves it:
/// `outward` marks one whose send may have gone out, with its key reserved.
async fn seed_waiting_item(
    h: &Host,
    run_id: &str,
    playbook_id: i32,
    key: &str,
    reason: &str,
    outward: bool,
) -> crate::automation::entities::playbook_item::Model {
    use crate::automation::entities::playbook_item;
    use sea_orm::{EntityTrait, Set};
    let now = chrono::Utc::now();
    let item = playbook_item::Entity::insert(playbook_item::ActiveModel {
        public_id: Set(uuid::Uuid::new_v4().to_string()),
        run_id: Set(run_row_id(h, run_id).await),
        playbook_id: Set(playbook_id),
        site: Set("indeed.com".into()),
        account: Set("main".into()),
        item_key: Set(key.into()),
        status: Set("waiting_person".into()),
        reason_code: Set(Some(reason.into())),
        epoch: Set(1),
        outward_started_at: Set(outward.then_some(now)),
        created_at: Set(now),
        updated_at: Set(now),
        ..Default::default()
    })
    .exec_with_returning(&h.state.db.conn)
    .await
    .unwrap();
    if outward {
        crate::automation::engine::LedgerKey::reserve(&h.state.db.conn, &ledger_key(key), item.id)
            .await
            .unwrap();
    }
    item
}

fn ledger_key(key: &str) -> crate::automation::engine::LedgerKey {
    crate::automation::engine::LedgerKey {
        site: "indeed.com".into(),
        account: "main".into(),
        action_kind: "submit_application".into(),
        item_key: key.into(),
    }
}

async fn ledger_state(h: &Host, key: &str) -> Option<String> {
    use crate::automation::entities::never_twice_ledger;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    never_twice_ledger::Entity::find()
        .filter(never_twice_ledger::Column::ItemKey.eq(key))
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .map(|m| m.state)
}

/// Spec 8.9 "May have been sent": It was sent ends the item `done` with its
/// key done; Not sent, redo queues it with its key released; Skip ends it
/// `skipped` on the skip list with the key kept.
#[tokio::test]
async fn a_may_have_been_sent_item_is_resolved_by_the_person() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let (_, body) = h
        .call("run.start", json!({ "playbook_id": pb.public_id.clone() }))
        .await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    let sent = seed_waiting_item(&h, &run_id, pb.id, "job-sent", "check_failed", true).await;
    let redo = seed_waiting_item(&h, &run_id, pb.id, "job-redo", "check_failed", true).await;
    let skip = seed_waiting_item(&h, &run_id, pb.id, "job-skip", "check_failed", true).await;

    let (_, body) = h.call("run.items", json!({ "run_id": run_id })).await;
    assert!(body["items"].as_array().unwrap().iter().all(|i| i["may_have_sent"] == true), "{body}");

    let (status, body) = h
        .call("run.resolve", json!({ "item_id": sent.public_id, "choice": "sent" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "done");
    assert_eq!(ledger_state(&h, "job-sent").await.as_deref(), Some("done"));

    let (status, body) = h
        .call("run.resolve", json!({ "item_id": redo.public_id, "choice": "not_sent" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "queued");
    assert_eq!(ledger_state(&h, "job-redo").await, None);

    let (status, body) = h
        .call("run.resolve", json!({ "item_id": skip.public_id, "choice": "skip" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "skipped");
    assert_eq!(ledger_state(&h, "job-skip").await.as_deref(), Some("reserved"));
    let store = crate::automation::PlaybookStore::new(h.state.db.conn.clone());
    assert!(store.is_skipped(pb.id, "indeed.com", "main", "job-skip").await.unwrap());

    // Resolved once: a second answer finds it no longer waiting.
    let (status, body) = h
        .call("run.resolve", json!({ "item_id": sent.public_id, "choice": "not_sent" }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "item_not_waiting");
}

/// An item whose page needs the person before anything went out tries
/// again with Not sent; It was sent is refused, as nothing went out.
#[tokio::test]
async fn an_item_with_nothing_sent_tries_again() {
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let (_, body) = h
        .call("run.start", json!({ "playbook_id": pb.public_id.clone() }))
        .await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    let item = seed_waiting_item(&h, &run_id, pb.id, "job-1", "page_needs_person", false).await;

    let (_, body) = h.call("run.items", json!({ "run_id": run_id })).await;
    assert_eq!(body["items"][0]["may_have_sent"], false, "{body}");

    let (status, body) = h
        .call("run.resolve", json!({ "item_id": item.public_id, "choice": "sent" }))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let (status, body) = h
        .call("run.resolve", json!({ "item_id": item.public_id, "choice": "not_sent" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "queued");

    let (status, _) = h
        .call("run.resolve", json!({ "item_id": "nope", "choice": "skip" }))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = h
        .call("run.resolve", json!({ "item_id": item.public_id, "choice": "maybe" }))
        .await;
    assert_ne!(status, StatusCode::OK);
}

/// A run with one item parked on a pending approval, as the runner leaves it.
async fn seed_parked_item(h: &Host) -> (String, i32, String) {
    use crate::automation::declaration::{
        ControlKind, Declaration, DeclaredField, DeclaredValue, Target,
    };
    use crate::automation::entities::playbook_item;
    use sea_orm::{EntityTrait, Set};
    let pb = seed_playbook(h).await;
    let id = pb.public_id.clone();
    let (_, body) = h.call("run.start", json!({ "playbook_id": id })).await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    let now = chrono::Utc::now();
    let item = playbook_item::Entity::insert(playbook_item::ActiveModel {
        public_id: Set(uuid::Uuid::new_v4().to_string()),
        run_id: Set(run_row_id(h, &run_id).await),
        playbook_id: Set(pb.id),
        site: Set("indeed.com".into()),
        account: Set("main".into()),
        item_key: Set("job-1".into()),
        status: Set("waiting_approval".into()),
        epoch: Set(1),
        created_at: Set(now),
        updated_at: Set(now),
        ..Default::default()
    })
    .exec_with_returning(&h.state.db.conn)
    .await
    .unwrap();
    let decl = Declaration {
        kind: crate::automation::ActionKind::SubmitApplication,
        summary: "Apply".into(),
        fields: vec![DeclaredField {
            target: Target::new("textbox", "Name"),
            control: ControlKind::Text,
            value: DeclaredValue::Text {
                text: "Asha".into(),
            },
            prefilled: false,
        }],
        submit_target: Target::new("button", "Submit"),
    };
    let a = crate::automation::approvals::create(&h.state.db.conn, run_row_id(h, &run_id).await, item.id, &decl)
        .await
        .unwrap();
    (run_id, item.id, a.public_id)
}

async fn item_status(h: &Host, item_id: i32) -> String {
    use crate::automation::entities::playbook_item;
    use sea_orm::EntityTrait;
    playbook_item::Entity::find_by_id(item_id)
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap()
        .status
}

async fn approval_state(h: &Host, approval_id: &str) -> String {
    use crate::automation::entities::playbook_approval;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    playbook_approval::Entity::find()
        .filter(playbook_approval::Column::PublicId.eq(approval_id))
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap()
        .state
}

#[tokio::test]
async fn an_approval_is_not_used_up_when_its_item_has_moved_on() {
    // The answer and the item move commit together: an item no longer
    // parked turns its approval `stopped`, and the item is untouched.
    let h = host(false).await;
    let (_, item_id, approval_id) = seed_parked_item(&h).await;
    use crate::automation::entities::playbook_item;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    playbook_item::Entity::update_many()
        .col_expr(
            playbook_item::Column::Status,
            sea_orm::sea_query::Expr::value("skipped"),
        )
        .filter(playbook_item::Column::Id.eq(item_id))
        .exec(&h.state.db.conn)
        .await
        .unwrap();
    let (status, body) = h.call("run.approve", json!({ "approval_id": approval_id })).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "approval_not_pending");
    assert_eq!(body["error"]["details"]["state"], "stopped");
    assert_eq!(approval_state(&h, &approval_id).await, "stopped");
    assert_eq!(item_status(&h, item_id).await, "skipped");
}

#[tokio::test]
async fn an_approval_given_while_paused_acts_on_resume() {
    // Spec 8.8.3: recorded while the person has the run paused, it moves
    // the item only when the run resumes.
    let h = host(false).await;
    let (run_id, item_id, approval_id) = seed_parked_item(&h).await;
    let (status, body) = h.call("run.pause", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = h.call("run.approve", json!({ "approval_id": approval_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(approval_state(&h, &approval_id).await, "approved");
    assert_eq!(item_status(&h, item_id).await, "waiting_approval");
    let (status, body) = h.call("run.resume", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(item_status(&h, item_id).await, "working");
}

#[tokio::test]
async fn a_repeated_resume_still_releases_approvals_given_while_paused() {
    // A resume that moved the run but not its approvals (a crash between
    // the two writes) is finished by the next, idempotent, resume.
    let h = host(false).await;
    let (run_id, item_id, approval_id) = seed_parked_item(&h).await;
    h.call("run.pause", json!({ "run_id": run_id })).await;
    h.call("run.approve", json!({ "approval_id": approval_id })).await;
    crate::automation::AutomationEngine::new(h.state.db.conn.clone())
        .transition_run(
            run_row_id(&h, &run_id).await,
            crate::automation::RunStatus::Paused,
            crate::automation::RunStatus::Running,
            None,
        )
        .await
        .unwrap();
    assert_eq!(item_status(&h, item_id).await, "waiting_approval");
    let (status, body) = h.call("run.resume", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(item_status(&h, item_id).await, "working");
}

#[tokio::test]
async fn answering_an_unknown_approval_is_not_found() {
    let h = host(false).await;
    seed_playbook(&h).await;
    let (status, body) = h.call("run.approve", json!({ "approval_id": "no-such-approval" })).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
}

#[tokio::test]
async fn turning_playbooks_off_pauses_active_runs() {
    // Spec 6.5.9, 10.12.2: the switch going off pauses active runs as the
    // person would (`pause_reason: person`); tables stay.
    let h = host(false).await;
    let store = crate::automation::PlaybookStore::new(h.state.db.conn.clone());
    let discovering = seed_playbook(&h).await;
    let running = store.create("Post", "goal: post").await.unwrap().public_id;
    let (_, a) = h.call("run.start", json!({ "playbook_id": discovering.public_id })).await;
    let (_, b) = h.call("run.start", json!({ "playbook_id": running })).await;
    let (a, b) = (
        run_row_id(&h, a["run_id"].as_str().unwrap()).await,
        run_row_id(&h, b["run_id"].as_str().unwrap()).await,
    );
    crate::automation::AutomationEngine::new(h.state.db.conn.clone())
        .transition_run(
            b,
            crate::automation::RunStatus::Discovering,
            crate::automation::RunStatus::Running,
            None,
        )
        .await
        .unwrap();

    let (status, _) = h
        .call(
            "settings.update",
            json!({ "values": { "playbooks.enabled": false } }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    use crate::automation::entities::playbook_run;
    use sea_orm::EntityTrait;
    for id in [a, b] {
        let run = playbook_run::Entity::find_by_id(id)
            .one(&h.state.db.conn)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(run.status, "paused", "run {id}");
        assert_eq!(run.pause_reason.as_deref(), Some("person"), "run {id}");
    }
}

#[tokio::test]
async fn pause_and_stop_answer_with_the_run_when_playbooks_are_off() {
    // Spec 10.12.2: turning the switch off never strands a run, so Pause and
    // Stop work and report the run they changed.
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let (_, body) = h.call("run.start", json!({ "playbook_id": id })).await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    h.call(
        "settings.update",
        json!({ "values": { "playbooks.enabled": false } }),
    )
    .await;
    let (status, body) = h.call("run.pause", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "paused");
    let (status, body) = h.call("run.stop", json!({ "run_id": run_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "stopped");
}

#[tokio::test]
async fn an_edited_approval_binds_to_the_edited_text() {
    // Spec 8.5.2-3: the person edits then sends; what goes out is the edited
    // text, and the approval's hash is the edited content's.
    let h = host(false).await;
    let (_, item_id, approval_id) = seed_parked_item(&h).await;
    let (status, body) = h
        .call(
            "run.approve",
            json!({
                "approval_id": approval_id,
                "edits": [{ "role": "textbox", "name": "Name", "text": "Asha K" }]
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let approved = crate::automation::approvals::approved_declaration(&h.state.db.conn, item_id)
        .await
        .unwrap()
        .expect("approved");
    assert_eq!(
        approved.fields[0].value,
        crate::automation::declaration::DeclaredValue::Text {
            text: "Asha K".into()
        }
    );
    use crate::automation::entities::playbook_approval;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
    let row = playbook_approval::Entity::find()
        .filter(playbook_approval::Column::PublicId.eq(approval_id))
        .one(&h.state.db.conn)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(row.hash, crate::automation::approvals::binding_hash(&approved));
}

#[tokio::test]
async fn an_edit_to_a_field_the_agent_did_not_declare_is_refused() {
    let h = host(false).await;
    let (_, item_id, approval_id) = seed_parked_item(&h).await;
    let (status, body) = h
        .call(
            "run.approve",
            json!({
                "approval_id": approval_id,
                "edits": [{ "role": "textbox", "name": "Salary", "text": "1" }]
            }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"]["code"], "invalid_input");
    assert_eq!(approval_state(&h, &approval_id).await, "pending");
    assert_eq!(item_status(&h, item_id).await, "waiting_approval");
}

#[tokio::test]
async fn answering_an_approval_tells_the_feed() {
    // The feed re-reads pending approvals when an answer changes them.
    let h = host(false).await;
    let (_, _, approval_id) = seed_parked_item(&h).await;
    let before = *h.state.playbook_changes.borrow();
    let (status, body) = h.call("run.reject", json!({ "approval_id": approval_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(*h.state.playbook_changes.borrow() > before);
}

#[tokio::test]
async fn run_operations_tell_the_feed() {
    // Spec 11.4.1: each run change reaches the feed.
    let h = host(false).await;
    let pb = seed_playbook(&h).await;
    let id = pb.public_id.clone();
    let mut last = *h.state.playbook_changes.borrow();
    let mut changed = |h: &Host, op: &str| {
        let now = *h.state.playbook_changes.borrow();
        assert!(now > last, "{op} did not tell the feed");
        last = now;
    };
    let (_, body) = h.call("run.start", json!({ "playbook_id": id })).await;
    let run_id = body["run_id"].as_str().unwrap().to_string();
    changed(&h, "run.start");
    h.call("run.pause", json!({ "run_id": run_id })).await;
    changed(&h, "run.pause");
    h.call("run.resume", json!({ "run_id": run_id })).await;
    changed(&h, "run.resume");
    h.call(
        "settings.update",
        json!({ "values": { "playbooks.enabled": false } }),
    )
    .await;
    changed(&h, "playbooks off");
    h.call("run.stop", json!({ "run_id": run_id })).await;
    changed(&h, "run.stop");
}

fn is_public_id(v: &Value) -> bool {
    v.as_str().is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
}

#[tokio::test]
async fn playbooks_runs_items_and_approvals_have_public_ids() {
    // protocol/mod.rs: clients address everything by opaque ids; internal
    // row ids never cross the protocol.
    let h = host(false).await;
    let (run_id, _, approval_id) = seed_parked_item(&h).await;
    let (_, list) = h.call("playbook.list", json!({})).await;
    assert!(is_public_id(&list[0]["playbook_id"]), "{list}");
    let (_, run) = h.call("run.get", json!({ "run_id": run_id })).await;
    assert!(is_public_id(&run["run_id"]), "{run}");
    assert!(is_public_id(&run["playbook_id"]), "{run}");
    let (_, page) = h.call("run.items", json!({ "run_id": run_id })).await;
    assert!(is_public_id(&page["items"][0]["item_id"]), "{page}");
    let (status, body) = h
        .call("run.items", json!({ "run_id": run_id, "cursor": "nope" }))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let (status, body) = h.call("run.approve", json!({ "approval_id": approval_id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(is_public_id(&body["approval_id"]), "{body}");
    // A row id is not an id a client can use.
    let (status, _) = h.call("run.get", json!({ "run_id": 1 })).await;
    assert!(status.is_client_error(), "{status}");
}

// ── playbook.file.* (recording design §4) ────────────────────────────────

const FILE_PLAYBOOK: &str = "format: 1\nname: Apply\ngoal: Apply to jobs\n\
    main_kind: submit_application\nsites:\n  - jobs.test\n\
    sources:\n  - type: list\n    items:\n      - https://jobs.test/j/1\n\
    inputs:\n  - type: fact\n    name: Email\n    value: me@example.com\n\
    steps:\n  - Fill \"Email\" with input Email\n\
    checks:\n  - kind: text_present\n    text: Sent\n";

/// A playbook from `source`, with Playbooks on.
async fn file_playbook(h: &Host, source: &str) -> String {
    seed_playbook(h).await;
    let (status, body) = h.call("playbook.create", json!({ "source": source })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body["playbook"]["playbook_id"].as_str().unwrap().to_string()
}

fn a_file(dir: &std::path::Path, name: &str, bytes: &[u8]) -> String {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path.to_string_lossy().into_owned()
}

async fn source_of(h: &Host, id: &str) -> crate::automation::PlaybookDoc {
    let (_, body) = h.call("playbook.get", json!({ "playbook_id": id })).await;
    crate::automation::validate_playbook(body["source"].as_str().unwrap()).unwrap()
}

fn stored(doc: &crate::automation::PlaybookDoc, name: &str) -> (Option<String>, Option<String>, Option<String>) {
    doc.inputs
        .iter()
        .find_map(|i| match i {
            crate::automation::playbook_format::Input::File { name: n, path, file, sha256 } if n == name => {
                Some((path.clone(), file.clone(), sha256.clone()))
            }
            _ => None,
        })
        .expect("file input")
}

#[tokio::test]
async fn setting_a_file_stores_it_and_saves_a_version() {
    let h = host(false).await;
    let id = file_playbook(&h, FILE_PLAYBOOK).await;
    let src = tempfile::tempdir().unwrap();
    let path = a_file(src.path(), "resume.pdf", b"v1");
    let (status, body) = h
        .call(
            "playbook.file.set",
            json!({ "playbook_id": id, "input_name": "Resume", "path": path }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["playbook"]["version"], 2);
    assert_eq!(body["file"]["file"], "resume.pdf");
    assert_eq!(body["file"]["size"], 2);
    let sha = body["file"]["sha256"].as_str().unwrap().to_string();
    let doc = source_of(&h, &id).await;
    assert_eq!(stored(&doc, "Resume"), (None, Some("resume.pdf".into()), Some(sha.clone())));
    // Everything else is as it was.
    let before = crate::automation::validate_playbook(FILE_PLAYBOOK).unwrap();
    assert_eq!(doc.steps, before.steps);
    assert_eq!(doc.goal, before.goal);
    assert_eq!(doc.inputs[0], before.inputs[0]);
    // The Host keeps the bytes, so the original may go.
    std::fs::remove_file(&path).unwrap();
    let store = crate::automation::input_files::InputFileStore::new(&h.state.data_dir);
    assert_eq!(std::fs::read(store.path_of(&sha, "resume.pdf")).unwrap(), b"v1");

    let (status, body) = h.call("playbook.inputs", json!({ "playbook_id": id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["files"][0]["input_name"], "Resume");
    assert_eq!(body["files"][0]["file"], "resume.pdf");
    assert_eq!(body["files"][0]["size"], 2);
    assert!(body["files"][0]["added_at"].is_string());
    assert_eq!(body["files"][0]["used_by_steps"], json!([]));
}

#[tokio::test]
async fn replacing_a_file_changes_its_sha() {
    let h = host(false).await;
    let id = file_playbook(&h, FILE_PLAYBOOK).await;
    let src = tempfile::tempdir().unwrap();
    let set = |bytes: &'static [u8]| {
        let path = a_file(src.path(), "resume.pdf", bytes);
        let id = id.clone();
        let h = &h;
        async move {
            let (status, body) = h
                .call(
                    "playbook.file.set",
                    json!({ "playbook_id": id, "input_name": "Resume", "path": path }),
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{body}");
            body
        }
    };
    let one = set(b"one").await;
    let two = set(b"two").await;
    assert_ne!(one["file"]["sha256"], two["file"]["sha256"]);
    assert_eq!(two["playbook"]["version"], 3);
    let doc = source_of(&h, &id).await;
    assert_eq!(doc.inputs.len(), 2, "replaced, not added again");
}

#[tokio::test]
async fn a_path_input_becomes_a_stored_file_on_set() {
    let h = host(false).await;
    let with_path = FILE_PLAYBOOK.replace(
        "steps:",
        "  - type: file\n    name: Resume\n    path: ~/old/resume.pdf\nsteps:",
    );
    let id = file_playbook(&h, &with_path).await;
    let (_, body) = h.call("playbook.inputs", json!({ "playbook_id": id })).await;
    assert_eq!(body["files"][0]["path"], "~/old/resume.pdf");
    assert!(body["files"][0]["sha256"].is_null());
    let src = tempfile::tempdir().unwrap();
    let path = a_file(src.path(), "cv.pdf", b"cv");
    let (status, _) = h
        .call(
            "playbook.file.set",
            json!({ "playbook_id": id, "input_name": "Resume", "path": path }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (path, file, sha) = stored(&source_of(&h, &id).await, "Resume");
    assert_eq!((path, file), (None, Some("cv.pdf".into())));
    assert!(sha.is_some());
}

#[tokio::test]
async fn a_file_a_step_uses_cannot_be_removed() {
    let h = host(false).await;
    let with_step = FILE_PLAYBOOK.replace(
        "steps:\n",
        "steps:\n  - Attach input Resume to \"CV\"\n",
    ).replace(
        "steps:",
        "  - type: file\n    name: Resume\n    path: ~/resume.pdf\nsteps:",
    );
    let id = file_playbook(&h, &with_step).await;
    let (status, body) = h
        .call(
            "playbook.file.remove",
            json!({ "playbook_id": id, "input_name": "Resume" }),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "input_in_use");
    let (_, body) = h.call("playbook.inputs", json!({ "playbook_id": id })).await;
    assert_eq!(body["files"][0]["used_by_steps"], json!([0]));
}

#[tokio::test]
async fn an_unused_file_is_removed() {
    let h = host(false).await;
    let with_file = FILE_PLAYBOOK.replace(
        "steps:",
        "  - type: file\n    name: Resume\n    path: ~/resume.pdf\nsteps:",
    );
    let id = file_playbook(&h, &with_file).await;
    let (status, body) = h
        .call(
            "playbook.file.remove",
            json!({ "playbook_id": id, "input_name": "Resume" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["playbook"]["version"], 2);
    let doc = source_of(&h, &id).await;
    assert_eq!(doc.inputs.len(), 1);
    let (_, body) = h.call("playbook.inputs", json!({ "playbook_id": id })).await;
    assert_eq!(body["files"], json!([]));
}

#[tokio::test]
async fn a_file_over_the_limit_or_missing_is_refused() {
    let h = host(false).await;
    let id = file_playbook(&h, FILE_PLAYBOOK).await;
    let src = tempfile::tempdir().unwrap();
    let big = src.path().join("big.zip");
    std::fs::File::create(&big)
        .unwrap()
        .set_len(crate::automation::input_files::MAX_FILE_BYTES + 1)
        .unwrap();
    let (status, body) = h
        .call(
            "playbook.file.set",
            json!({ "playbook_id": id, "input_name": "Big", "path": big }),
        )
        .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{body}");
    assert_eq!(body["error"]["code"], "file_too_large");
    let (status, body) = h
        .call(
            "playbook.file.set",
            json!({ "playbook_id": id, "input_name": "Gone", "path": src.path().join("gone.pdf") }),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
    assert_eq!(body["error"]["code"], "file_not_found");
    assert_eq!(source_of(&h, &id).await.inputs.len(), 1, "nothing saved");
}

// ── browser.record.* (recording design §1) ───────────────────────────────

#[tokio::test]
async fn a_tab_of_ones_own_records_and_stops() {
    let h = host(false).await;
    let _fake = fake_browser(&h).await;
    let mine = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "personal"}, "url": "https://jobs.example/search"}),
        )
        .await;
    let tab_id = mine["tab_id"].as_str().unwrap().to_string();
    h.ok("browser.record.start", json!({ "tab_id": tab_id })).await;
    let (status, body) = h.call("browser.record.start", json!({ "tab_id": tab_id })).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "already_recording");
    let stopped = h.ok("browser.record.stop", json!({ "tab_id": tab_id })).await;
    assert_eq!(stopped["recording"]["tab_id"], tab_id.as_str());
    assert_eq!(stopped["recording"]["steps"], json!([]));
    assert_eq!(stopped["draft"]["source"], json!({ "type": "list", "urls": ["https://jobs.example/search"] }));
    assert!(stopped["draft"]["send_step"].is_null());
    let (status, body) = h.call("browser.record.stop", json!({ "tab_id": tab_id })).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "not_recording");
}

#[tokio::test]
async fn a_session_tab_does_not_record() {
    let h = host(false).await;
    let _fake = fake_browser(&h).await;
    let conv = seed_conversation(&h.state.db, h.wt_folder_id, AgentType::ClaudeCode).await;
    let sid = session_id_of(&h.state, conv).await;
    let tab = h
        .ok(
            "browser.tab.open",
            json!({"owner": {"kind": "session", "session_id": sid}}),
        )
        .await;
    let (status, body) = h
        .call("browser.record.start", json!({ "tab_id": tab["tab_id"] }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "not_personal");
}

/// A reviewed draft: the job form the person recorded, the file chosen in
/// review at `cv`.
fn reviewed_draft(cv: &str) -> serde_json::Value {
    json!({
        "name": "Apply on jobs.test",
        "goal": "Do what I did on jobs.test: Submit.",
        "source": { "type": "list", "urls": ["https://jobs.test/j/1"] },
        "sites": ["jobs.test"],
        "steps": [
            { "action": "fill", "target": "Email", "role": "textbox", "url": "https://jobs.test/j/1",
              "value": { "kind": "my_info", "input": "Email", "value": "ada@example.com" } },
            { "action": "file", "target": "CV", "role": "button", "url": "https://jobs.test/j/1",
              "value": { "kind": "file", "input": "CV", "path": cv } },
            { "action": "click", "target": "Submit", "role": "button", "url": "https://jobs.test/j/1",
              "value": { "kind": "none" } }
        ],
        "send_step": 2,
        "send_kind": "submit_application",
        "check_text": "Application sent"
    })
}

#[tokio::test]
async fn a_draft_becomes_a_playbook_with_stored_files() {
    let h = host(false).await;
    seed_playbook(&h).await;
    let src = tempfile::tempdir().unwrap();
    let cv = a_file(src.path(), "cv.pdf", b"my cv");
    let (status, body) = h
        .call("playbook.create_from_draft", json!({ "draft": reviewed_draft(&cv) }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["playbook"]["name"], "Apply on jobs.test");
    assert_eq!(body["playbook"]["version"], 1);
    let id = body["playbook"]["playbook_id"].as_str().unwrap().to_string();
    let doc = source_of(&h, &id).await;
    assert_eq!(doc.steps[2], "Click \"Submit\" (the send)");
    let (path, file, sha) = stored(&doc, "CV");
    assert_eq!((path, file.as_deref()), (None, Some("cv.pdf")));
    std::fs::remove_file(&cv).unwrap();
    let store = crate::automation::input_files::InputFileStore::new(&h.state.data_dir);
    assert_eq!(std::fs::read(store.path_of(&sha.unwrap(), "cv.pdf")).unwrap(), b"my cv");
}

#[tokio::test]
async fn a_draft_without_a_send_or_a_file_is_refused() {
    let h = host(false).await;
    seed_playbook(&h).await;
    let src = tempfile::tempdir().unwrap();
    let mut draft = reviewed_draft(&a_file(src.path(), "cv.pdf", b"cv"));
    draft["send_step"] = json!(null);
    let (status, body) = h.call("playbook.create_from_draft", json!({ "draft": draft })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"]["code"], "invalid_input");
    assert_eq!(body["error"]["message"], "Choose which step sends.");
    let mut draft = reviewed_draft("");
    draft["steps"][1]["value"]["path"] = json!(null);
    let (status, body) = h.call("playbook.create_from_draft", json!({ "draft": draft })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"]["message"], "Pick the file for CV.");
    let (_, list) = h.call("playbook.list", json!({})).await;
    assert_eq!(list.as_array().unwrap().len(), 1, "nothing created");
}

/// The text that shows a send worked is listed with the inputs and can be
/// changed or cleared (the agent then judges); checks written by hand that
/// are more than that one line are left to the playbook text.
#[tokio::test]
async fn a_playbooks_success_check_is_listed_and_set() {
    use crate::automation::playbook_format::CheckSpec;
    let h = host(false).await;
    let id = file_playbook(&h, FILE_PLAYBOOK).await;
    let (_, body) = h
        .call("playbook.inputs", json!({ "playbook_id": id }))
        .await;
    assert_eq!(body["check"], json!({ "text": "Sent", "editable": true }));

    let (status, body) = h
        .call(
            "playbook.check.set",
            json!({ "playbook_id": id, "text": "  Order placed " }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["playbook"]["version"], 2);
    assert_eq!(
        source_of(&h, &id).await.checks,
        vec![CheckSpec::TextPresent {
            text: "Order placed".into()
        }]
    );

    h.ok(
        "playbook.check.set",
        json!({ "playbook_id": id, "text": null }),
    )
    .await;
    assert!(matches!(
        &source_of(&h, &id).await.checks[..],
        [CheckSpec::AgentJudged { .. }]
    ));
    let (_, body) = h
        .call("playbook.inputs", json!({ "playbook_id": id }))
        .await;
    assert_eq!(body["check"], json!({ "text": null, "editable": true }));

    let two = FILE_PLAYBOOK.replace(
        "checks:\n  - kind: text_present\n    text: Sent\n",
        "checks:\n  - kind: text_present\n    text: Sent\n  - kind: url_matches\n    pattern: /done\n",
    );
    let other = file_playbook(&h, &two.replace("name: Apply", "name: Apply two")).await;
    let (_, body) = h
        .call("playbook.inputs", json!({ "playbook_id": other }))
        .await;
    assert_eq!(body["check"], json!({ "text": "Sent", "editable": false }));
    let (status, body) = h
        .call(
            "playbook.check.set",
            json!({ "playbook_id": other, "text": "x" }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
}

#[tokio::test]
async fn a_playbooks_facts_are_listed_and_set() {
    let h = host(false).await;
    let id = file_playbook(&h, FILE_PLAYBOOK).await;
    let (status, body) = h.call("playbook.inputs", json!({ "playbook_id": id })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["facts"],
        json!([{ "input_name": "Email", "value": "me@example.com", "used_by_steps": [0] }])
    );
    let (status, body) = h
        .call(
            "playbook.input.set_fact",
            json!({ "playbook_id": id, "input_name": "Email", "value": "new@example.com" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["playbook"]["version"], 2);
    let doc = source_of(&h, &id).await;
    assert_eq!(
        doc.inputs,
        vec![crate::automation::playbook_format::Input::Fact {
            name: "Email".into(),
            value: "new@example.com".into()
        }]
    );
    // A new fact is added; a file input is not a fact.
    h.ok(
        "playbook.input.set_fact",
        json!({ "playbook_id": id, "input_name": "Phone", "value": "123" }),
    )
    .await;
    assert_eq!(source_of(&h, &id).await.inputs.len(), 2);
    let src = tempfile::tempdir().unwrap();
    let cv = a_file(src.path(), "cv.pdf", b"cv");
    h.ok(
        "playbook.file.set",
        json!({ "playbook_id": id, "input_name": "CV", "path": cv }),
    )
    .await;
    let (status, body) = h
        .call(
            "playbook.input.set_fact",
            json!({ "playbook_id": id, "input_name": "CV", "value": "x" }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
}

#[tokio::test]
async fn git_diff_takes_scopes_renames_whitespace_whole_files_and_images() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let wt = std::path::Path::new(&h.wt);
    std::fs::write(wt.join("old.txt"), "one\ntwo\nthree\n").unwrap();
    std::fs::write(wt.join("pic.png"), b"\x89PNG\r\n\x1a\n\0a").unwrap();
    git(wt, &["add", "-A"]);
    git(wt, &["commit", "-q", "-m", "Add old"]);
    git(wt, &["mv", "old.txt", "new.txt"]);
    std::fs::write(wt.join("pic.png"), b"\x89PNG\r\n\x1a\n\0b").unwrap();

    let all = h
        .ok(
            "git.diff",
            json!({"workspace_id": wid, "scope": "uncommitted", "renames": true}),
        )
        .await;
    let files = all["files"].as_array().unwrap();
    let moved = files.iter().find(|f| f["path"] == "new.txt").unwrap();
    assert_eq!(moved["change"], "renamed", "{all}");
    assert_eq!(moved["old_path"], "old.txt");
    assert!(all.get("commit").is_none());
    // Without `renames`, as before: no file says renamed or has an old path.
    let plain = h
        .ok("git.diff", json!({"workspace_id": wid, "scope": "uncommitted"}))
        .await;
    assert!(plain["files"]
        .as_array()
        .unwrap()
        .iter()
        .all(|f| f.get("old_path").is_none() && f["change"] != "renamed"));

    let one = h
        .ok(
            "git.diff",
            json!({"workspace_id": wid, "scope": "uncommitted", "file": "pic.png", "images": true,
                   "whole_file": true, "ignore_whitespace": true}),
        )
        .await;
    assert_eq!(one["images"]["before"], "iVBORw0KGgoAYQ==", "{one}");
    assert_eq!(one["images"]["after"], "iVBORw0KGgoAYg==");

    let last = h
        .ok("git.diff", json!({"workspace_id": wid, "scope": "last_commit"}))
        .await;
    assert_eq!(last["commit"]["subject"], "Add old", "{last}");
    let paths: Vec<_> = last["files"].as_array().unwrap().iter().map(|f| f["path"].clone()).collect();
    assert_eq!(paths, [json!("old.txt"), json!("pic.png")]);

    // Scopes are names, never commits or refs.
    for scope in [json!("HEAD~1"), json!("branch"), json!(1)] {
        assert_eq!(
            h.err("git.diff", json!({"workspace_id": wid, "scope": scope})).await,
            (StatusCode::BAD_REQUEST, "invalid_request".into()),
            "{scope}"
        );
    }
}

#[tokio::test]
async fn git_log_carries_parents_and_refs_for_the_branch_or_all_branches() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let wt = std::path::Path::new(&h.wt);
    git(wt, &["commit", "-q", "--allow-empty", "-m", "on the branch"]);
    let head = String::from_utf8(
        std::process::Command::new("git")
            .args(["rev-parse", "HEAD"])
            .current_dir(wt)
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_string();
    git(wt, &["tag", "v-test"]);
    git(wt, &["branch", "elsewhere", "HEAD~1"]);
    git(wt, &["switch", "-q", "elsewhere"]);
    git(wt, &["commit", "-q", "--allow-empty", "-m", "only elsewhere"]);
    git(wt, &["switch", "-q", "-"]);

    // The call as older clients make it: today's rows, for the branch only.
    let log = h
        .ok("git.log", json!({"workspace_id": wid, "limit": 5}))
        .await;
    let top = &log["entries"][0];
    assert_eq!(top["message"], "on the branch", "{log}");
    for key in ["hash", "full_hash", "author", "date", "files", "pushed"] {
        assert!(top.get(key).is_some(), "{key}: {top}");
    }
    assert!(log.get("has_upstream").is_some());
    assert!(!log.to_string().contains("only elsewhere"), "{log}");
    // Additive: the parents and the refs pointing at each row.
    assert_eq!(top["full_hash"], head.as_str());
    assert_eq!(top["parents"].as_array().unwrap().len(), 1);
    let refs = top["refs"].as_array().unwrap();
    assert!(refs.iter().any(|r| r["kind"] == "head"), "{top}");
    assert!(refs.contains(&json!({"name": "v-test", "kind": "tag"})), "{top}");

    let all = h
        .ok(
            "git.log",
            json!({"workspace_id": wid, "limit": 10, "all_branches": true, "with_files": false}),
        )
        .await;
    let only = all["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["message"] == "only elsewhere")
        .expect("all branches lists the other branch");
    assert_eq!(only["refs"], json!([{"name": "elsewhere", "kind": "local"}]));
    assert_eq!(only["files"], json!([]));
}

#[tokio::test]
async fn git_diff_shows_one_commit_by_hash_never_by_ref() {
    let h = host(false).await;
    let wid = h.wt_workspace_id.clone();
    let wt = std::path::Path::new(&h.wt);
    std::fs::write(wt.join("one.txt"), "one\n").unwrap();
    git(wt, &["add", "-A"]);
    git(wt, &["commit", "-q", "-m", "Add one"]);
    std::fs::write(wt.join("two.txt"), "two\n").unwrap();
    git(wt, &["add", "-A"]);
    git(wt, &["commit", "-q", "-m", "Add two"]);
    let log = h
        .ok("git.log", json!({"workspace_id": wid, "limit": 2}))
        .await;
    let older = log["entries"][1]["full_hash"].as_str().unwrap().to_string();

    let shown = h
        .ok(
            "git.diff",
            json!({"workspace_id": wid, "scope": "commit", "commit": older}),
        )
        .await;
    assert_eq!(shown["commit"]["subject"], "Add one", "{shown}");
    assert_eq!(shown["commit"]["sha"], older.as_str());
    let paths: Vec<_> = shown["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].clone())
        .collect();
    assert_eq!(paths, [json!("one.txt")]);
    let one = h
        .ok(
            "git.diff",
            json!({"workspace_id": wid, "scope": "commit", "commit": older, "file": "one.txt"}),
        )
        .await;
    assert!(one["patch"].as_str().unwrap().contains("+one"), "{one}");

    // A branch named like a short hash.
    git(wt, &["branch", "cafe", &older]);
    for commit in [
        json!("HEAD"),
        json!("--output=x"),
        json!("abc..def"),
        json!(null),
        json!("cafe"),
        json!(&older[..7]),
        json!(&older[..39]),
    ] {
        assert_eq!(
            h.err(
                "git.diff",
                json!({"workspace_id": wid, "scope": "commit", "commit": commit})
            )
            .await,
            (StatusCode::BAD_REQUEST, "invalid_input".into()),
            "{commit}"
        );
    }
    assert_eq!(
        h.err(
            "git.diff",
            json!({"workspace_id": wid, "scope": "commit", "commit": "d".repeat(40)})
        )
        .await
        .1,
        "not_found"
    );
}

#[cfg(unix)]
fn git_tree(root: &std::path::Path, rev: &str) -> String {
    let out = std::process::Command::new("git")
        .args(["rev-parse", &format!("{rev}^{{tree}}")])
        .current_dir(root)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

#[tokio::test]
async fn review_keeps_what_the_person_writes_out_of_it() {
    let h = host(false).await;
    let wid = h.workspace_id.clone();
    let root = std::path::Path::new(&h.root).to_path_buf();
    for file in ["old.txt", "del.txt", "disc.txt"] {
        std::fs::write(root.join(file), "base\n").unwrap();
    }
    git(&root, &["add", "."]);
    git(&root, &["commit", "-q", "-m", "files"]);
    let empty = h.ok("review.list", json!({"workspace_id": wid})).await;
    assert_eq!(empty["files"], json!([]));

    crate::git_harness::review::start(&root, &wid, None).await.unwrap();
    std::fs::write(root.join("agent.txt"), "one\ntwo\n").unwrap();
    std::fs::write(root.join("disc.txt"), "agent\n").unwrap();
    h.ok("files.create", json!({"workspace_id": wid, "path": "", "name": "mine", "kind": "dir"})).await;
    h.ok("files.create", json!({"workspace_id": wid, "path": "mine", "name": "a.txt", "kind": "file"})).await;
    h.ok("files.write", json!({"workspace_id": wid, "path": "mine/a.txt", "content": "mine\n"})).await;
    h.ok("files.rename", json!({"workspace_id": wid, "path": "old.txt", "new_name": "new.txt"})).await;
    h.ok("files.delete", json!({"workspace_id": wid, "path": "del.txt"})).await;
    h.ok("git.discard", json!({"workspace_id": wid, "file": "disc.txt"})).await;
    #[cfg(unix)]
    {
        crate::test_support::symlink("mine", root.join("link"));
        crate::git_harness::review::wrote(&root, &wid, &git_tree(&root, "HEAD"), &["link".into()]).await.unwrap();
        h.ok("files.write", json!({"workspace_id": wid, "path": "link/a.txt", "content": "mine, by a link\n"})).await;
    }
    let list = h.ok("review.list", json!({"workspace_id": wid})).await;
    assert_eq!(list["files"].as_array().unwrap().len(), 1, "{list}");
    assert_eq!(list["files"][0]["path"], "agent.txt");
    assert_eq!(list["files"][0]["changes"], 1);
    assert_eq!(list["files"][0]["yours"], false);

    let file = h.ok("review.file", json!({"workspace_id": wid, "file": "agent.txt"})).await;
    assert_eq!(file["changes"], json!([{"old": [0, 0], "new": [1, 2]}]));
    assert_eq!(file["reasons"], json!([]), "off unless turned on");
    let on = json!({"values": {"review.explain_changes": true}});
    assert_eq!(h.ok("settings.update", on).await["values"]["review.explain_changes"], true);
    assert!(crate::settings::user_preferences(&h.state.db.conn).await.explain_changes);
    let file = h.ok("review.file", json!({"workspace_id": wid, "file": "agent.txt"})).await;
    assert_eq!(file["reasons"], json!([null]));
    let seen = json!({"kept_id": file["kept_id"], "now_id": file["now_id"]});
    let change = file["changes"][0].clone();
    for (params, code) in [
        (json!({"workspace_id": wid, "file": "agent.txt", "change": change}), "invalid_request"),
        (json!({"workspace_id": wid, "change": change, "seen": seen}), "invalid_request"),
        (
            json!({"workspace_id": wid, "file": "agent.txt", "seen": {"kept_id": null, "now_id": null}}),
            "review_moved",
        ),
        (json!({"workspace_id": wid, "file": "../x"}), "review_moved"),
    ] {
        assert_eq!(h.err("review.undo", params.clone()).await.1, code, "{params}");
    }
    let undone = h
        .ok("review.undo", json!({"workspace_id": wid, "file": "agent.txt", "change": change, "seen": seen}))
        .await;
    assert_eq!(undone["left"], json!([]));
    assert!(!root.join("agent.txt").exists());
    let back = json!({"workspace_id": wid, "put_back": undone["put_back"]});
    h.ok("review.put_back", back.clone()).await;
    assert_eq!(h.err("review.put_back", back).await.1, "review_moved");
    h.ok("review.keep", json!({"workspace_id": wid})).await;
    let list = h.ok("review.list", json!({"workspace_id": wid})).await;
    assert_eq!(list["files"], json!([]));
    assert_eq!(std::fs::read_to_string(root.join("agent.txt")).unwrap(), "one\ntwo\n");
}
